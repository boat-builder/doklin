//! The Drive's client against an in-memory Drive: uploads in parts, their
//! resume and their questions, downloads into the cache.

use std::collections::BTreeMap;
use std::path::Path;
use std::sync::{Arc, Mutex};
use std::time::Duration;

use futures_util::StreamExt;
use serde_json::{json, Value};
use sha2::{Digest, Sha256};

use super::*;
use crate::cloud::drive_uploads::JobState;
use crate::cloud::pace::{Limits, Pacer, Usage};
use crate::cloud::status::{Events, EV_DRIVE_UPLOADED};

fn sha(bytes: &[u8]) -> String {
    Sha256::digest(bytes).iter().map(|b| format!("{:02x}", b)).collect()
}

fn file_json(name: &str, version: u64, bytes: &[u8]) -> Value {
    json!({
        "id": "d-1", "space": "", "folder": "", "name": name, "size": bytes.len(), "type": "svg", "kind": "vector",
        "view": "svg", "version": version, "sha256": sha(bytes), "by": "m-1", "at": 1, "createdBy": "m-1",
        "createdAt": 1, "description": "", "thumb": { "state": "none" }, "seen": version,
    })
}

#[derive(Default)]
struct FakeUpload {
    size: u64,
    parts: BTreeMap<u64, Vec<u8>>,
    state: &'static str,
}

/// A Drive with one file, `d-1`, in Library.
#[derive(Default)]
struct Fake {
    part_bytes: u64,
    uploads: BTreeMap<String, FakeUpload>,
    /// The file's versions: number `i + 1` is `versions[i]`.
    versions: Vec<Vec<u8>>,
    /// Every request: its method and path, a download's with where it began.
    log: Vec<String>,
    /// The requests that said they were sent again.
    again: Vec<String>,
    /// How often each part still fails before it lands, the domain unreached.
    failing_parts: BTreeMap<u64, u32>,
    /// A commit without `ifRev` is asked this.
    question: Option<Value>,
    /// A download stops, once, after this many bytes.
    cut_at: Option<usize>,
    /// The next download says another SHA-256 than its bytes have.
    damaged: bool,
    /// The bodies uploads were started with.
    starts: Vec<Value>,
    /// What the next asks of a JSON route are answered, first to last,
    /// before the Drive itself answers.
    scripted: Vec<DriveError>,
}

#[derive(Clone, Default)]
struct FakeWire(Arc<Mutex<Fake>>);

impl FakeWire {
    fn with<T>(&self, f: impl FnOnce(&mut Fake) -> T) -> T {
        f(&mut self.0.lock().unwrap())
    }

    fn asked(&self, what: &str) -> usize {
        self.with(|fake| fake.log.iter().filter(|line| line.starts_with(what)).count())
    }

    /// How many uploads were started.
    fn started(&self) -> usize {
        self.with(|fake| fake.log.iter().filter(|line| *line == "POST drive/uploads").count())
    }
}

fn refused(status: u16, code: &str, error: &str, more: Value) -> DriveError {
    let mut body = json!({ "error": error, "code": code });
    for (key, value) in more.as_object().cloned().unwrap_or_default() {
        body[key] = value;
    }
    DriveError::Refused(Refusal { status, code: code.to_string(), error: error.to_string(), body })
}

fn gone() -> DriveError {
    refused(404, "upload_gone", "That upload is gone. Start it again.", json!({}))
}

impl Fake {
    fn upload_json(&self, id: &str) -> DriveResult<Value> {
        let upload = self.uploads.get(id).ok_or_else(gone)?;
        Ok(json!({ "upload": {
            "id": id, "file": "d-1", "size": upload.size, "partBytes": self.part_bytes,
            "parts": upload.size.div_ceil(self.part_bytes), "received": upload.parts.keys().collect::<Vec<_>>(),
            "state": upload.state,
        }}))
    }

    fn ask(&mut self, method: &str, path: &str, body: Option<&Value>) -> DriveResult<Value> {
        let parts: Vec<&str> = path.split('/').collect();
        match (method, parts.as_slice()) {
            ("POST", ["drive", "uploads"]) => {
                let id = format!("v-{:016x}", self.uploads.len() + 1);
                let size = body.and_then(|b| b["size"].as_u64()).unwrap_or(0);
                self.starts.push(body.cloned().unwrap_or(Value::Null));
                self.uploads.insert(id.clone(), FakeUpload { size, parts: BTreeMap::new(), state: "open" });
                self.upload_json(&id)
            }
            ("GET", ["drive", "uploads", id]) => self.upload_json(id),
            ("DELETE", ["drive", "uploads", id]) => {
                self.uploads.remove(*id);
                Ok(Value::Null)
            }
            ("POST", ["drive", "uploads", id, "commit"]) => {
                let body = body.cloned().unwrap_or_default();
                let part_bytes = self.part_bytes;
                let upload = self.uploads.get_mut(*id).ok_or_else(gone)?;
                let missing: Vec<u64> =
                    (1..=upload.size.div_ceil(part_bytes)).filter(|n| !upload.parts.contains_key(n)).collect();
                if !missing.is_empty() {
                    return Err(refused(409, "parts", "This upload is missing parts.", json!({ "missing": missing })));
                }
                if let (Some(question), None) = (&self.question, body["ifRev"].as_u64()) {
                    return Err(refused(409, "unseen", "Maya uploaded a newer logo.svg.", question.clone()));
                }
                let bytes: Vec<u8> = upload.parts.values().flatten().copied().collect();
                assert_eq!(body["sha256"], json!(sha(&bytes)), "the commit carries the file's SHA-256");
                upload.state = "done";
                self.versions.push(bytes.clone());
                let n = self.versions.len() as u64;
                Ok(json!({
                    "file": file_json("logo.svg", n, &bytes),
                    "version": { "id": id, "version": n, "size": bytes.len(), "sha256": sha(&bytes), "by": "m-1", "at": 1,
                                 "thumb": { "state": "none" } },
                    "created": n == 1, "usedIn": [],
                }))
            }
            ("GET", ["drive", "files", "d-1"]) => {
                let bytes = self.versions.last().ok_or(DriveError::Remote(RemoteError::NotFound))?;
                Ok(json!({ "file": file_json("logo.svg", self.versions.len() as u64, bytes), "trail": [], "usedIn": [], "links": [] }))
            }
            ("POST", ["spaces", "s-1a2b3c4d", "drive", "links", "words"]) => {
                let body = body.cloned().unwrap_or_default();
                assert_eq!((body["file"].as_str(), body["from"].as_str(), body["to"].as_str()), (Some("d-1"), Some("logo.svg"), Some("brand.svg")));
                Ok(match body["after"].as_str() {
                    None => json!({ "rewritten": 16, "left": 3, "next": "n-16" }),
                    Some(after) => {
                        assert_eq!(after, "n-16", "the round goes on from where the last stopped");
                        json!({ "rewritten": 3, "left": 0 })
                    }
                })
            }
            ("GET", ["spaces", "s-1a2b3c4d", "drive", "files", "d-1", "comments"]) => Ok(json!({ "threads": [
                { "id": "c-000000000001", "version": 2, "comments": [
                    { "id": "c-000000000001", "by": "m-1", "at": 1, "body": "@Sherin is this right?",
                      "people": [{ "name": "sherin", "id": "m-2" }] },
                    { "id": "c-000000000002", "by": "m-2", "at": 2, "body": "Yes." },
                ]},
                { "id": "c-000000000003", "version": 3, "resolved": { "by": "m-2", "at": 4 }, "comments": [
                    { "id": "c-000000000003", "by": "m-1", "at": 3, "body": "Thicker?" },
                ]},
            ]})),
            ("POST", ["drive", "files", "d-1", "comments"]) => {
                let body = body.cloned().unwrap_or_default();
                Ok(json!({ "thread": body["thread"].as_str().unwrap_or("c-000000000009"), "comment": "c-000000000009", "version": 3,
                           "mentions": ["Sherin"], "newMentions": ["Sherin"], "notMentions": [{ "name": "Drive bot", "why": "An agent." }] }))
            }
            ("POST", ["drive", "comments", "c-000000000003"]) => {
                let resolved = body.and_then(|b| b["resolved"].as_bool()).unwrap_or(false);
                let mut thread = json!({ "id": "c-000000000003", "version": 3, "comments": [] });
                if resolved {
                    thread["resolved"] = json!({ "by": "m-1", "at": 5 });
                }
                Ok(json!({ "thread": thread }))
            }
            ("DELETE", ["drive", "comments", "c-000000000003"]) => Ok(json!({ "removed": "c-000000000003" })),
            ("POST", ["drive", "files", "d-1", "tags"]) => {
                let body = body.cloned().unwrap_or_default();
                let mut file = file_json("logo.svg", 1, b"x");
                file["tags"] = json!([
                    { "name": "Status", "value": "Final", "known": true },
                    { "name": "Owner", "value": "Maya Chen", "known": true, "person": "m-2" },
                ]);
                assert_eq!(body["today"].as_str(), Some("2026-12-18"));
                assert_eq!(body["set"][2], json!({ "name": "Due", "value": null }), "a tag removed is said as null");
                Ok(json!({ "file": file, "told": ["m-2"] }))
            }
            ("GET", ["drive", found]) if found.starts_with("search?") => {
                let mut file = file_json("logo.svg", 5, b"x");
                file["description"] = json!("The primary mark.");
                file["trail"] = json!([{ "id": "g-1", "name": "Brand" }]);
                file["inName"] = json!(true);
                Ok(json!({ "files": [file], "more": 2, "where": [{ "name": "Status", "value": "Final" }] }))
            }
            ("POST", ["drive", "tags", "rename"]) => Ok(Value::Null),
            _ => Err(DriveError::Remote(RemoteError::NotFound)),
        }
    }
}

impl DriveWire for FakeWire {
    async fn ask(&self, method: &'static str, path: &str, body: Option<&Value>, again: bool) -> DriveResult<Value> {
        self.with(|fake| {
            fake.log.push(format!("{} {}", method, path));
            if again {
                fake.again.push(format!("{} {}", method, path));
            }
            if !fake.scripted.is_empty() {
                return Err(fake.scripted.remove(0));
            }
            fake.ask(method, path, body)
        })
    }

    async fn put_part(&self, path: &str, part: Part) -> DriveResult<Value> {
        let bytes = {
            let mut stream = std::pin::pin!(part_stream(part));
            let mut bytes = Vec::new();
            while let Some(chunk) = stream.next().await {
                bytes.extend(chunk.map_err(|e| DriveError::Remote(RemoteError::Offline(e.to_string())))?);
            }
            bytes
        };
        self.with(|fake| {
            fake.log.push(format!("PUT {}", path));
            let parts: Vec<&str> = path.split('/').collect();
            let (id, n) = (parts[2], parts[4].parse::<u64>().unwrap());
            if let Some(left) = fake.failing_parts.get_mut(&n).filter(|left| **left > 0) {
                *left -= 1;
                return Err(DriveError::Remote(RemoteError::Offline("the connection dropped".into())));
            }
            let part_bytes = fake.part_bytes;
            let upload = fake.uploads.get_mut(id).ok_or_else(gone)?;
            let want = part_bytes.min(upload.size - (n - 1) * part_bytes);
            assert_eq!(bytes.len() as u64, want, "part {} is as long as the upload wants", n);
            upload.parts.insert(n, bytes);
            Ok(json!({ "n": n, "received": upload.parts.keys().collect::<Vec<_>>() }))
        })
    }

    async fn get(&self, path: &str, from: u64, sink: &mut dyn Sink) -> DriveResult<Head> {
        let (bytes, said, cut) = self.with(|fake| {
            fake.log.push(format!("GET {} from {}", path, from));
            let n: usize = path.rsplit("v=").next().and_then(|n| n.parse().ok()).unwrap_or(0);
            let bytes = fake.versions.get(n.wrapping_sub(1)).cloned().ok_or(DriveError::Remote(RemoteError::NotFound))?;
            let said = if std::mem::take(&mut fake.damaged) { sha(b"something else") } else { sha(&bytes) };
            Ok::<_, DriveError>((bytes, said, fake.cut_at.take()))
        })?;
        if from as usize > bytes.len() {
            return Err(DriveError::NoSuchRange);
        }
        let head = Head { start: from, total: Some(bytes.len() as u64), sha256: Some(said) };
        sink.begin(&head).map_err(|m| DriveError::Remote(RemoteError::Other(m)))?;
        let mut sent = from as usize;
        for chunk in bytes[sent..].chunks(3) {
            if cut.is_some_and(|cut| sent >= cut) {
                return Err(DriveError::Remote(RemoteError::Offline("the connection dropped".into())));
            }
            sink.chunk(chunk).map_err(|m| DriveError::Remote(RemoteError::Other(m)))?;
            sent += chunk.len();
        }
        Ok(head)
    }
}

/// What the client told the app.
#[derive(Default)]
struct Heard(Mutex<Vec<(String, Value)>>);

impl Events for Heard {
    fn emit_json(&self, event: &str, payload: Value) {
        self.0.lock().unwrap().push((event.to_string(), payload));
    }
}

impl Heard {
    fn last(&self, event: &str) -> Option<Value> {
        self.0.lock().unwrap().iter().rev().find(|(name, _)| name == event).map(|(_, payload)| payload.clone())
    }
}

struct Bench {
    drive: Arc<Drive<FakeWire>>,
    heard: Arc<Heard>,
    pacer: Arc<Mutex<Pacer>>,
}

fn bench(dir: &Path, wire: &FakeWire) -> Bench {
    let heard = Arc::new(Heard::default());
    let pacer = Arc::new(Mutex::new(Pacer::new(Usage::default())));
    let drive = Drive::new(wire.clone(), "/ws", "doklin.example", dir.join("drive"), pacer.clone(), heard.clone(), Box::new(|| {}));
    Bench { drive, heard, pacer }
}

fn limits(drive: Option<Value>) -> Limits {
    let mut said = json!({ "plan": "free", "bulkPerSecond": 4.0, "deviceCeiling": 100000, "manyNew": 100 });
    if let Some(drive) = drive {
        said["drive"] = drive;
    }
    serde_json::from_value(said).unwrap()
}

/// Wait until `ready` says so: virtual time, so a retry's pause is no wait.
async fn until(what: &str, mut ready: impl FnMut() -> bool) {
    for _ in 0..20_000 {
        if ready() {
            return;
        }
        tokio::time::sleep(Duration::from_millis(20)).await;
    }
    panic!("never happened: {}", what);
}

/// What a command answered, where it was no refusal.
trait Done<T> {
    fn done(self) -> T;
}

impl<T> Done<T> for crate::cloud::drive::Told<T> {
    fn done(self) -> T {
        match self {
            crate::cloud::drive::Told::Done(t) => t,
            crate::cloud::drive::Told::Refused(r) => panic!("refused: {:?}", r),
        }
    }
}

fn local(dir: &Path, name: &str, bytes: &[u8]) -> String {
    let path = dir.join(name);
    std::fs::write(&path, bytes).unwrap();
    path.to_string_lossy().to_string()
}

#[tokio::test(start_paused = true)]
async fn an_upload_goes_in_parts_and_becomes_a_version() {
    let dir = tempfile::tempdir().unwrap();
    let wire = FakeWire::default();
    wire.with(|fake| fake.part_bytes = 4);
    let Bench { drive, heard, .. } = bench(dir.path(), &wire);
    tokio::spawn(drive.clone().run_uploads());
    let path = local(dir.path(), "logo.svg", b"0123456789");
    let job = drive.add(String::new(), path, None, None, None, None, false, false, false).await.unwrap().done();
    assert_eq!((job.name.as_str(), job.folder.as_deref(), job.state), ("logo.svg", Some(""), JobState::Waiting));
    until("the upload is committed", || heard.last(EV_DRIVE_UPLOADED).is_some()).await;
    let told = heard.last(EV_DRIVE_UPLOADED).unwrap();
    assert_eq!(told["root"], "/ws");
    assert_eq!(told["committed"]["file"]["version"], 1);
    assert_eq!(told["committed"]["created"], true);
    assert_eq!(wire.with(|fake| fake.versions.clone()), vec![b"0123456789".to_vec()]);
    assert_eq!(wire.asked("PUT "), 3, "ten bytes in parts of four");
    assert!(drive.jobs().is_empty(), "a committed upload leaves the list");
    drive.stop();
}

#[tokio::test(start_paused = true)]
async fn a_file_put_into_a_note_is_started_at_once_and_keeps_its_id_through_a_start_over() {
    let dir = tempfile::tempdir().unwrap();
    let wire = FakeWire::default();
    wire.with(|fake| {
        fake.part_bytes = 4;
        fake.failing_parts.insert(2, u32::MAX);
    });
    let Bench { drive, heard, .. } = bench(dir.path(), &wire);
    let path = local(dir.path(), "shot.png", b"0123456789");
    // Started before the answer, so the note has the id before any part goes.
    let job =
        drive.add(String::new(), path.clone(), None, Some(String::new()), None, None, true, false, true).await.unwrap().done();
    assert_eq!((job.reserved.as_deref(), job.upload.is_some(), wire.started()), (Some("d-1"), true, 1));
    assert_eq!(wire.with(|fake| fake.starts[0]["keepBoth"].clone()), json!(true));
    tokio::spawn(drive.clone().run_uploads());
    until("the upload stalls", || drive.jobs().first().is_some_and(|job| job.stalled.is_some())).await;
    assert_eq!(wire.started(), 1, "the runner goes on with the upload the note started");
    // The file changes on the device: a new upload asks for the same id,
    // and the old one is dropped only once the new one has started.
    std::fs::write(&path, b"another picture").unwrap();
    wire.with(|fake| fake.failing_parts.clear());
    drive.pause(&job.id, true).unwrap();
    drive.pause(&job.id, false).unwrap();
    until("the upload is committed", || heard.last(EV_DRIVE_UPLOADED).is_some()).await;
    assert_eq!(wire.with(|fake| fake.starts[1]["id"].clone()), json!("d-1"));
    let order: Vec<String> = wire.with(|fake| {
        fake.log.iter().filter(|line| *line == "POST drive/uploads" || line.starts_with("DELETE drive/uploads")).cloned().collect()
    });
    assert_eq!(order, vec!["POST drive/uploads", "POST drive/uploads", "DELETE drive/uploads/v-0000000000000001"]);
    drive.stop();
}

#[tokio::test(start_paused = true)]
async fn an_upload_goes_on_after_a_restart_with_only_the_parts_that_are_missing() {
    let dir = tempfile::tempdir().unwrap();
    let wire = FakeWire::default();
    wire.with(|fake| {
        fake.part_bytes = 4;
        fake.failing_parts.insert(2, u32::MAX);
    });
    let path = local(dir.path(), "logo.svg", b"0123456789");
    let first = bench(dir.path(), &wire);
    tokio::spawn(first.drive.clone().run_uploads());
    first.drive.add(String::new(), path, None, Some("g-1".into()), Some("mark.svg".into()), None, false, false, false).await.unwrap().done();
    until("the upload stalls", || first.drive.jobs().first().is_some_and(|job| job.stalled == Some(Stall::Offline))).await;
    let job = first.drive.jobs().remove(0);
    assert_eq!((job.state, job.sent, job.name.as_str()), (JobState::Uploading, 6, "mark.svg"));
    first.drive.stop();
    tokio::time::sleep(Duration::from_secs(1)).await;

    // The app runs again: the list is read off the device, and the upload
    // asks the domain which parts it holds.
    wire.with(|fake| {
        fake.failing_parts.clear();
        fake.log.clear();
    });
    let second = bench(dir.path(), &wire);
    assert_eq!(second.drive.jobs().len(), 1);
    tokio::spawn(second.drive.clone().run_uploads());
    until("the upload is committed", || second.heard.last(EV_DRIVE_UPLOADED).is_some()).await;
    let sent: Vec<String> = wire.with(|fake| fake.log.iter().filter(|line| line.starts_with("PUT ")).cloned().collect());
    assert_eq!(sent, vec!["PUT drive/uploads/v-0000000000000001/parts/2".to_string()]);
    assert_eq!(wire.started(), 0, "no second upload was started");
    assert_eq!(wire.with(|fake| fake.versions.clone()), vec![b"0123456789".to_vec()]);
    second.drive.stop();
}

#[tokio::test(start_paused = true)]
async fn a_question_at_the_commit_keeps_the_bytes_and_its_answer_sends_the_upload_on() {
    let dir = tempfile::tempdir().unwrap();
    let wire = FakeWire::default();
    wire.with(|fake| {
        fake.part_bytes = 4;
        fake.question = Some(json!({ "current": { "version": 4, "by": "m-2", "byName": "Maya", "at": 1, "size": 9 } }));
    });
    let Bench { drive, heard, .. } = bench(dir.path(), &wire);
    tokio::spawn(drive.clone().run_uploads());
    let path = local(dir.path(), "logo.svg", b"0123456789");
    let job = drive.add(String::new(), path, Some("d-1".into()), None, None, None, false, false, false).await.unwrap().done();
    until("the upload asks", || drive.jobs().first().is_some_and(|job| job.state == JobState::Asking)).await;
    let asking = drive.jobs().remove(0);
    let question = asking.question.unwrap();
    assert_eq!((question.code.as_str(), question.body["current"]["version"].as_u64()), ("unseen", Some(4)));
    assert_eq!(asking.sent, 10, "the domain holds every byte");
    // Paused or answered, never both: a pause of a question changes nothing.
    drive.pause(&job.id, true).unwrap();
    assert_eq!(drive.jobs()[0].state, JobState::Asking);

    drive.answer(&job.id, None, Some(4), false, false).unwrap();
    until("the upload is committed", || heard.last(EV_DRIVE_UPLOADED).is_some()).await;
    assert_eq!(wire.asked("PUT "), 3, "no byte went twice");
    assert_eq!(wire.started(), 1);
    drive.stop();
}

#[tokio::test(start_paused = true)]
async fn a_paused_upload_waits_and_a_cancelled_one_is_dropped_on_the_domain() {
    let dir = tempfile::tempdir().unwrap();
    let wire = FakeWire::default();
    wire.with(|fake| {
        fake.part_bytes = 4;
        fake.failing_parts.insert(3, u32::MAX);
    });
    let Bench { drive, heard, .. } = bench(dir.path(), &wire);
    tokio::spawn(drive.clone().run_uploads());
    let first = drive.add(String::new(), local(dir.path(), "a.bin", b"0123456789"), None, None, None, None, false, false, false).await.unwrap().done();
    let second = drive.add(String::new(), local(dir.path(), "b.bin", b"abc"), None, None, None, None, false, false, false).await.unwrap().done();
    until("the first stalls", || drive.jobs()[0].stalled.is_some()).await;
    assert_eq!(drive.jobs()[1].state, JobState::Waiting, "one file at a time");
    // Paused, it gives its turn to the next.
    drive.pause(&first.id, true).unwrap();
    until("the second is committed", || heard.last(EV_DRIVE_UPLOADED).is_some()).await;
    assert_eq!(heard.last(EV_DRIVE_UPLOADED).unwrap()["job"]["id"], json!(second.id));
    assert_eq!(drive.jobs().iter().map(|job| job.state).collect::<Vec<_>>(), vec![JobState::Paused]);
    drive.cancel(&first.id).await.unwrap();
    assert!(drive.jobs().is_empty());
    assert_eq!(wire.asked("DELETE drive/uploads/v-0000000000000001"), 1);
    assert!(wire.with(|fake| !fake.uploads.contains_key("v-0000000000000001")));
    drive.stop();
}

#[tokio::test(start_paused = true)]
async fn a_version_is_downloaded_once_resumed_where_it_stopped_and_checked() {
    let dir = tempfile::tempdir().unwrap();
    let wire = FakeWire::default();
    let bytes = b"<svg>twenty bytes!</svg>".to_vec();
    wire.with(|fake| {
        fake.versions = vec![bytes.clone(), b"second".to_vec()];
        fake.cut_at = Some(7);
    });
    let Bench { drive, heard, .. } = bench(dir.path(), &wire);
    let Told::Done(opened) = drive.open("", "d-1", Some(1), Some("logo.svg".into())).await.unwrap() else { panic!("refused") };
    assert_eq!(std::fs::read(&opened.path).unwrap(), bytes);
    assert!(opened.path.ends_with("cache/d-1-1/logo.svg"), "{}", opened.path);
    let asked: Vec<String> = wire.with(|fake| fake.log.clone());
    assert_eq!(asked, vec!["GET drive/files/d-1/bytes?v=1 from 0", "GET drive/files/d-1/bytes?v=1 from 9"]);
    let told = heard.last(EV_DRIVE_LOADING).unwrap();
    assert_eq!((told["file"].as_str(), told["done"].as_u64(), told["total"].as_u64()), (Some("d-1"), Some(24), Some(24)));

    // Held: the same version costs no request, whatever it is called now.
    let Told::Done(again) = drive.open("", "d-1", Some(1), Some("mark.svg".into())).await.unwrap() else { panic!("refused") };
    assert!(again.path.ends_with("cache/d-1-1/mark.svg"));
    assert_eq!(wire.with(|fake| fake.log.len()), 2);

    // Damaged on the way: nothing is kept, and the next try starts clean.
    wire.with(|fake| fake.damaged = true);
    let failed = drive.open("", "d-1", Some(2), Some("logo.svg".into())).await.unwrap_err();
    assert_eq!(failed, "logo.svg arrived damaged, so it was not saved. Try again.");
    assert_eq!(drive.cache_usage().bytes, 24);
    // With no version named, the file's current one is asked for first.
    let Told::Done(current) = drive.open("", "d-1", None, None).await.unwrap() else { panic!("refused") };
    assert_eq!((current.version, std::fs::read(&current.path).unwrap()), (2, b"second".to_vec()));

    // A copy where its person chose is theirs to change.
    let dest = dir.path().join("mine.svg").to_string_lossy().to_string();
    drive.save("", "d-1", Some(1), Some("mark.svg".into()), dest.clone()).await.unwrap();
    assert!(!std::fs::metadata(&dest).unwrap().permissions().readonly());
    assert_eq!(std::fs::read(&dest).unwrap(), bytes);
}

/// A domain whose every answer is `body` under `headers`, in pieces and with
/// no length given: an HTML file as Cloudflare hands it on, which takes the
/// worker's `ETag` and `Content-Length` off it.
fn domain_answering(headers: String, body: Vec<u8>) -> HttpRemote {
    use std::io::{Read, Write};
    let listener = std::net::TcpListener::bind("127.0.0.1:0").unwrap();
    let endpoint = format!("http://{}", listener.local_addr().unwrap());
    std::thread::spawn(move || {
        for stream in listener.incoming() {
            let Ok(mut stream) = stream else { continue };
            let _ = stream.read(&mut [0u8; 8192]);
            let _ = write!(stream, "HTTP/1.1 200 OK\r\n{}transfer-encoding: chunked\r\nconnection: close\r\n\r\n", headers);
            for piece in body.chunks(10) {
                let _ = write!(stream, "{:x}\r\n", piece.len());
                let _ = stream.write_all(piece);
                let _ = write!(stream, "\r\n");
            }
            let _ = write!(stream, "0\r\n\r\n");
        }
    });
    HttpRemote::new(&endpoint, "a-sign-in", "d-mac", "test")
}

#[tokio::test]
async fn an_html_file_opens_without_the_headers_cloudflare_takes_off_it() {
    let page = b"<!doctype html><title>Letterhead</title><p>hello@example.com</p>".to_vec();
    let html = "content-type: text/html; charset=utf-8\r\naccept-ranges: bytes\r\nx-doklin-version: 2\r\n";
    let drive_on = |dir: &Path, wire: HttpRemote| {
        let pacer = Arc::new(Mutex::new(Pacer::new(Usage::default())));
        Drive::new(wire, "/ws", "doklin.example", dir.join("drive"), pacer, Arc::new(Heard::default()), Box::new(|| {}))
    };

    let dir = tempfile::tempdir().unwrap();
    let wire = domain_answering(format!("{}x-doklin-sha256: {}\r\n", html, sha(&page)), page.clone());
    let opened = drive_on(dir.path(), wire).open("", "d-1", Some(2), Some("letterhead.html".into())).await.unwrap().done();
    assert!(opened.path.ends_with("cache/d-1-2/letterhead.html"), "{}", opened.path);
    assert_eq!(std::fs::read(&opened.path).unwrap(), page);

    // With nothing to check the bytes by, it is no answer of a worker's.
    let dir = tempfile::tempdir().unwrap();
    let unsaid = drive_on(dir.path(), domain_answering(html.to_string(), page)).open("", "d-1", Some(2), Some("letterhead.html".into())).await;
    assert_eq!(unsaid.unwrap_err(), "doklin.example answered something a Doklin worker does not send. Try again.");
}

#[tokio::test(start_paused = true)]
async fn nothing_is_asked_of_a_worker_from_before_the_drive_and_transfers_wait_with_bulk() {
    let dir = tempfile::tempdir().unwrap();
    let wire = FakeWire::default();
    wire.with(|fake| fake.versions = vec![b"x".to_vec()]);
    let Bench { drive, pacer, .. } = bench(dir.path(), &wire);
    assert_eq!(drive.state().state, DriveReady::Unknown);
    pacer.lock().unwrap().set_limits(limits(None));
    assert_eq!(drive.state().state, DriveReady::NeedsWorker);
    let refused = drive.read::<DriveFileInfo>("drive/files/d-1").await.unwrap_err();
    assert_eq!(refused, "Update this workspace's worker to use the Drive.");
    assert!(drive.open("", "d-1", Some(1), Some("x".into())).await.is_err());
    assert!(wire.with(|fake| fake.log.is_empty()));

    let said = json!({ "maxFileBytes": 10, "capBytes": 100, "partBytes": 4 });
    pacer.lock().unwrap().set_limits(limits(Some(said)));
    assert_eq!(drive.state().limits.map(|l| l.part_bytes), Some(4));
    assert!(matches!(drive.read::<DriveFileInfo>("drive/files/d-1").await, Ok(Told::Done(_))));

    // Past the device's ceiling bulk waits, and a transfer is bulk work.
    let mut slow = limits(Some(json!({ "maxFileBytes": 10, "capBytes": 100, "partBytes": 4 })));
    slow.device_ceiling = 0;
    pacer.lock().unwrap().set_limits(slow);
    assert_eq!(drive.bulk_leave().await, Err(Stall::BulkWaits));
    let waits = drive.open("", "d-1", Some(1), Some("x".into())).await.unwrap_err();
    assert!(waits.starts_with("Downloads wait until 00:00 UTC"), "{}", waits);
}

#[tokio::test(start_paused = true)]
async fn a_change_cut_off_is_sent_again_marked_and_a_refusal_with_a_code_is_handed_over() {
    let dir = tempfile::tempdir().unwrap();
    let wire = FakeWire::default();
    wire.with(|fake| {
        fake.scripted = vec![
            DriveError::Remote(RemoteError::CutOff),
            refused(409, "exists", "A file named logo.svg is already in Brand.", json!({})),
        ];
    });
    let Bench { drive, .. } = bench(dir.path(), &wire);
    let told = drive.change::<DriveFileAnswer>("PATCH", "drive/files/d-1", Some(json!({ "name": "logo.svg" }))).await;
    let Ok(Told::Refused(refusal)) = told else { panic!("{:?}", told) };
    assert_eq!((refusal.status, refusal.code.as_str()), (409, "exists"));
    assert_eq!(wire.with(|fake| fake.again.clone()), vec!["PATCH drive/files/d-1"]);
    // A read cut off is asked again too, and says nothing of it.
    wire.with(|fake| {
        fake.versions = vec![b"x".to_vec()];
        fake.scripted = vec![DriveError::Remote(RemoteError::CutOff)];
    });
    assert!(matches!(drive.read::<DriveFileInfo>("drive/files/d-1").await, Ok(Told::Done(_))));
    assert_eq!(wire.with(|fake| fake.again.len()), 1);
    // What is not there is a refusal the apps tell by its code.
    let told = drive.read::<DriveListing>("spaces/s-gone/drive/list?folder=").await;
    let Ok(Told::Refused(refusal)) = told else { panic!("{:?}", told) };
    assert_eq!((refusal.status, refusal.code.as_str()), (404, "gone"));
    assert!(refusal.error.starts_with("That isn't in the Drive any more"));
}

#[test]
fn a_refusal_is_read_by_its_code_and_a_sentence_is_kept() {
    let remote = HttpRemote::new("https://doklin.example", "token", "d-000000000000", "test");
    let body = r#"{"error":"Maya uploaded a newer logo.svg.","code":"unseen","current":{"version":5}}"#;
    let DriveError::Refused(refusal) = remote.drive_failure(409, None, body) else { panic!("not a refusal") };
    assert_eq!((refusal.code.as_str(), refusal.body["current"]["version"].as_u64()), ("unseen", Some(5)));
    assert_eq!(refusal.error, "Maya uploaded a newer logo.svg.");
    // The documents' codes stay the documents'.
    assert!(matches!(remote.drive_failure(409, None, r#"{"code":"id_taken"}"#), DriveError::Remote(RemoteError::IdTaken)));
    // Why this person may not, as the worker says it.
    let leave = r#"{"error":"Only the people of Growth team can delete Brand. Leave it instead."}"#;
    assert!(matches!(remote.drive_failure(403, None, leave), DriveError::Remote(RemoteError::Other(m)) if m.starts_with("Only the people")));
    assert!(matches!(remote.drive_failure(404, None, r#"{"error":"not found"}"#), DriveError::Remote(RemoteError::NotFound)));
    assert!(matches!(remote.drive_failure(429, Some(7), ""), DriveError::Remote(RemoteError::Slowed(7))));
    assert_eq!(d(""), "drive");
    assert_eq!(d("s-0a1b2c3d"), "spaces/s-0a1b2c3d/drive");
    assert_eq!(query(&[("folder", Some("".into())), ("after", Some("logo 2.svg".into()))]), "?folder=&after=logo%202.svg");
    assert_eq!(cursor(&Some(json!(12))).as_deref(), Some("12"));
}

#[tokio::test]
async fn a_part_is_the_file_s_bytes_from_its_offset() {
    let dir = tempfile::tempdir().unwrap();
    let path = dir.path().join("f.bin");
    let bytes: Vec<u8> = (0..700_000u32).map(|i| (i % 251) as u8).collect();
    std::fs::write(&path, &bytes).unwrap();
    let counted = Arc::new(std::sync::atomic::AtomicU64::new(0));
    let sent = counted.clone();
    let part = Part {
        path,
        offset: 100_000,
        len: 500_000,
        sent: Arc::new(move |n| {
            sent.fetch_add(n, Ordering::Relaxed);
        }),
    };
    let mut stream = std::pin::pin!(part_stream(part));
    let mut got = Vec::new();
    while let Some(chunk) = stream.next().await {
        got.extend(chunk.unwrap());
    }
    assert_eq!(got, bytes[100_000..600_000]);
    assert_eq!(counted.load(Ordering::Relaxed), 500_000);
}

#[tokio::test(start_paused = true)]
async fn a_renames_links_go_on_in_rounds_until_none_is_left() {
    let dir = tempfile::tempdir().unwrap();
    let wire = FakeWire::default();
    let Bench { drive, .. } = bench(dir.path(), &wire);
    let mut after = None;
    let mut rounds = Vec::new();
    loop {
        let (path, body) = links_words_ask("s-1a2b3c4d", "d-1", "logo.svg", "brand.svg", after.take());
        let Ok(Told::Done(round)) = drive.change::<LinksAnswer>("POST", &path, Some(body)).await else { panic!("a round") };
        after = round.next.clone();
        rounds.push(round);
        if after.is_none() {
            break;
        }
    }
    assert_eq!(
        rounds,
        vec![
            LinksAnswer { rewritten: 16, left: Some(3), next: Some("n-16".into()), skipped: None },
            LinksAnswer { rewritten: 3, left: Some(0), next: None, skipped: None },
        ]
    );
    // As the app is told it: `next` only while there is more.
    assert_eq!(serde_json::to_value(&rounds[1]).unwrap(), json!({ "rewritten": 3, "left": 0 }));
    // Library's Drive is `drive`, a section's its own.
    assert_eq!(links_words_ask("", "d-1", "a", "b", None).0, "drive/links/words");
}

#[tokio::test(start_paused = true)]
async fn a_files_comments_are_read_written_resolved_and_removed_and_a_comment_keeps_whom_its_names_mean() {
    let dir = tempfile::tempdir().unwrap();
    let wire = FakeWire::default();
    let Bench { drive, .. } = bench(dir.path(), &wire);
    let Ok(Told::Done(read)) = drive.read::<DriveThreads>("spaces/s-1a2b3c4d/drive/files/d-1/comments").await else {
        panic!("the threads")
    };
    assert_eq!(read.threads.len(), 2);
    let first = &read.threads[0];
    assert_eq!(first.comments[0].people, Some(vec![DrivePerson { name: "sherin".into(), id: "m-2".into() }]));
    assert_eq!(first.comments[1].people, None);
    assert_eq!(read.threads[1].resolved, Some(DriveResolved { by: "m-2".into(), at: 4 }));
    // As the app is told it: `people` and `resolved` only when there are.
    let told = serde_json::to_value(&read).unwrap();
    assert_eq!(told["threads"][0]["comments"][1], json!({ "id": "c-000000000002", "by": "m-2", "at": 2, "body": "Yes." }));
    assert!(told["threads"][0].get("resolved").is_none());

    // A new thread says no thread, and no people when the @ list picked nobody.
    let (path, body) = comment_ask("", "d-1", "Thicker?", None, Some(vec![]));
    assert_eq!((path.as_str(), &body), ("drive/files/d-1/comments", &json!({ "body": "Thicker?" })));
    let picked = vec![DrivePerson { name: "Sherin".into(), id: "m-2".into() }];
    let (path, body) = comment_ask("", "d-1", "@Sherin yes", Some("c-000000000001".into()), Some(picked));
    assert_eq!(body, json!({ "body": "@Sherin yes", "thread": "c-000000000001", "people": [{ "name": "Sherin", "id": "m-2" }] }));
    let Ok(Told::Done(said)) = drive.change::<DriveCommented>("POST", &path, Some(body)).await else { panic!("written") };
    assert_eq!((said.thread.as_str(), said.version), ("c-000000000001", 3));
    assert_eq!(
        serde_json::to_value(&said).unwrap(),
        json!({ "thread": "c-000000000001", "comment": "c-000000000009", "version": 3, "mentions": ["Sherin"],
                "newMentions": ["Sherin"], "notMentions": [{ "name": "Drive bot", "why": "An agent." }] })
    );

    let done = drive.change::<DriveThreadAnswer>("POST", "drive/comments/c-000000000003", Some(json!({ "resolved": true }))).await;
    let Ok(Told::Done(done)) = done else { panic!("resolved") };
    assert_eq!(done.thread.resolved.map(|r| r.by), Some("m-1".into()));
    let removed = drive.change::<DriveThreadRemoved>("DELETE", "drive/comments/c-000000000003", None).await;
    assert!(matches!(removed, Ok(Told::Done(DriveThreadRemoved { removed })) if removed == "c-000000000003"));
    // A thread that is not there is the one refusal the apps tell by its code.
    let gone = drive.change::<DriveThreadRemoved>("DELETE", "drive/comments/c-00000000000f", None).await;
    assert!(matches!(gone, Ok(Told::Refused(r)) if r.code == "gone"));
}

#[tokio::test(start_paused = true)]
async fn a_file_handed_over_as_bytes_is_kept_until_its_upload_leaves_the_list() {
    let dir = tempfile::tempdir().unwrap();
    let wire = FakeWire::default();
    wire.with(|fake| fake.part_bytes = 4);
    let Bench { drive, .. } = bench(dir.path(), &wire);
    assert!(drive.hold("", b"x").is_err(), "a file with no name is refused in words");
    let path = drive.hold("Screenshot 1.png", b"a picture").unwrap();
    assert_eq!(std::fs::read(&path).unwrap(), b"a picture");
    let job = drive.add(String::new(), path.clone(), None, Some(String::new()), None, None, true, false, false).await.unwrap().done();
    drive.cancel(&job.id).await.unwrap();
    assert!(!Path::new(&path).parent().unwrap().exists(), "cancelled, what was held for it goes");
    // One the list no longer names goes when the list is read again.
    let left = drive.hold("left.png", b"left").unwrap();
    drive.stop();
    let again = bench(dir.path(), &wire);
    assert!(!Path::new(&left).exists());
    again.drive.stop();
}

/// A file's tags are set in one change, and a search is asked as the worker
/// reads it: what was left out is not said, and Library's top is.
#[tokio::test(start_paused = true)]
async fn a_files_tags_are_set_and_the_drive_is_searched_as_the_worker_reads_it() {
    let dir = tempfile::tempdir().unwrap();
    let wire = FakeWire::default();
    let Bench { drive, .. } = bench(dir.path(), &wire);

    let set = vec![
        DriveTagSet { name: "Status".into(), value: Some("Final".into()), person: None },
        DriveTagSet { name: "Owner".into(), value: Some("Maya Chen".into()), person: Some("m-2".into()) },
        DriveTagSet { name: "Due".into(), value: None, person: None },
    ];
    let (path, body) = tags_ask("", "d-1", &set, Some("2026-12-18".into()));
    assert_eq!(path, "drive/files/d-1/tags");
    assert_eq!(body["set"][1], json!({ "name": "Owner", "value": "Maya Chen", "person": "m-2" }));
    assert_eq!(tags_ask("s-1a2b3c4d", "d-1", &[], None), ("spaces/s-1a2b3c4d/drive/files/d-1/tags".to_string(), json!({ "set": [] })));
    let Ok(Told::Done(tagged)) = drive.change::<DriveTagged>("POST", &path, Some(body)).await else { panic!("tagged") };
    assert_eq!(tagged.told, Some(vec!["m-2".to_string()]));
    assert_eq!(tagged.file.tags[1], DriveTag { name: "Owner".into(), value: "Maya Chen".into(), known: true, person: Some("m-2".into()) });
    // As the app is told it: `person` only on a person tag's.
    assert_eq!(serde_json::to_value(&tagged.file.tags[0]).unwrap(), json!({ "name": "Status", "value": "Final", "known": true }));

    let path = search_ask(
        Some("logo mark".into()),
        vec!["Status:Final".into(), "Due:<=friday".into()],
        Some("image".into()),
        None,
        Some(":g-1".into()),
        None,
        None,
        Some("50".into()),
        Some("2026-12-18".into()),
        Some("Europe/Berlin".into()),
    );
    assert_eq!(
        path,
        "drive/search?q=logo%20mark&where=Status%3AFinal&where=Due%3A%3C%3Dfriday&kind=image&in=%3Ag-1&after=50&today=2026-12-18&zone=Europe%2FBerlin"
    );
    assert_eq!(search_ask(None, vec![], None, Some("svg".into()), Some(String::new()), None, None, None, None, None), "drive/search?type=svg&in=");
    let Ok(Told::Done(found)) = drive.read::<DriveSearchAnswer>(&path).await else { panic!("found") };
    assert_eq!((found.files.len(), found.more), (1, 2));
    assert_eq!((found.files[0].file.name.as_str(), found.files[0].in_name, found.files[0].trail[0].name.as_str()), ("logo.svg", Some(true), "Brand"));
    // As the app is told it: the file's own fields beside where it is.
    let told = serde_json::to_value(&found).unwrap();
    assert_eq!((told["files"][0]["name"].as_str(), told["files"][0]["inName"].as_bool()), (Some("logo.svg"), Some(true)));
    assert_eq!(told["where"], json!([{ "name": "Status", "value": "Final" }]));
    assert!(told["files"][0].get("line").is_none());

    // A tag renamed, and one of its values.
    assert_eq!(rename_tag_ask("Status", "State", None, None), json!({ "name": "Status", "to": "State" }));
    assert_eq!(
        rename_tag_ask("Status", "Status", Some("Final".into()), Some("Done".into())),
        json!({ "name": "Status", "to": "Status", "value": "Final", "toValue": "Done" })
    );
    assert!(matches!(drive.change::<()>("POST", "drive/tags/rename", Some(json!({}))).await, Ok(Told::Done(()))));
}

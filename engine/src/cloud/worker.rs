//! The domain's worker updating itself to the latest Doklin release, walked
//! through its steps from this device (cloud-worker/src/update.ts). The
//! worker does the work — it holds the Cloudflare token and passes the
//! release's bytes along — and this device asks for each step in turn, since
//! a request on Workers Free has 10 ms of CPU and an update is many of them.
//!
//! The steps, and what a client checks between them, are a contract the
//! browser keeps too (src/web/worker.ts; change both):
//!
//! 1. `POST update`: nothing newer (`current`), the files Cloudflare doesn't
//!    hold yet (`files`), or an update already staged (`staged`).
//! 2. `POST update/file` for each file, a few at a time.
//! 3. `POST update/stage`: the new version beside the running one, nobody
//!    sent to it, and the header that reaches it.
//! 4. `GET /api/meta` with that header until the new version answers with
//!    its WORKER_VERSION and a database, for up to `PATIENCE`: Cloudflare
//!    takes a moment to know of a version.
//! 5. `POST update/switch {ok}`: everyone to it — or, when it never answered
//!    as it should, nobody, with why.
//! 6. `GET /api/meta` until the domain answers with the new version.
//! 7. `POST update/finish` until it answers that no section's file list is
//!    left to move into the domain's database (cloud-worker/src/filesMove.ts)
//!    — and while any is, step 1 answers `finish`, so the next update
//!    finishes one this device left.
//!
//! A step that fails where asking again may help is asked again, waits
//! doubling; any other failure stops the update with the worker's sentence.
//! Nothing changes for anybody before step 5, so a device that stops halfway
//! leaves the old worker serving, and the next update carries on.

use std::future::Future;
use std::time::{Duration, Instant};

use futures_util::stream::{FuturesUnordered, StreamExt};
use serde::Deserialize;
use serde_json::json;

use super::flows;
use super::remote::{HttpRemote, RemoteError, StepFailure, WorkerAnswer};
use super::status::{Events, EV_PROGRESS};

/// How many of the release's files are on their way at once.
const AT_ONCE: usize = 3;
/// How many times a step is asked when asking again may help.
const TRIES: u32 = 5;
/// Where a worker too old to update itself is told to look.
const REPO: &str = "https://github.com/boat-builder/doklin";

/// How long an update waits, and for what.
#[derive(Clone, Copy)]
pub(crate) struct Patience {
    /// How long the new version is given to answer as it should, and then
    /// the domain to answer as the new version…
    pub check_for: Duration,
    /// …and how often each is asked.
    pub check_every: Duration,
    /// The first wait before a step is asked again; each after doubles.
    pub again_after: Duration,
}

pub(crate) const PATIENCE: Patience =
    Patience { check_for: Duration::from_secs(45), check_every: Duration::from_millis(1500), again_after: Duration::from_secs(1) };

/// What `POST update` answers.
#[derive(Deserialize)]
#[serde(tag = "phase", rename_all = "lowercase")]
enum Started {
    Current {},
    Files { worker: u32, files: Vec<String> },
    Staged { worker: u32, header: String },
    Finish { left: u64 },
}

#[derive(Deserialize)]
struct Staged {
    worker: u32,
    header: String,
}

#[derive(Deserialize)]
struct Left {
    left: u64,
}

/// Where an update is, for the Cloud panel: `cloud-progress` with
/// `kind: "worker"` and the step under way — `files`, `stage`, `check`,
/// `switch` — `done` of `total`, which is the files and the three steps
/// after; or `finish`, `done` of `total` the sections whose lists move.
fn progress(events: &dyn Events, root: &str, step: &str, done: usize, total: usize) {
    events.emit_json(EV_PROGRESS, json!({ "root": root, "kind": "worker", "step": step, "done": done, "total": total }));
}

/// Ask until the answer is one that asking again won't change.
async fn again<T, F, Fut>(patience: Patience, mut ask: F) -> Result<T, StepFailure>
where
    F: FnMut() -> Fut,
    Fut: Future<Output = Result<T, StepFailure>>,
{
    let mut wait = patience.again_after;
    let mut tries = 1;
    loop {
        match ask().await {
            Err(StepFailure::Again(_)) if tries < TRIES => {
                tokio::time::sleep(wait).await;
                wait *= 2;
            }
            Err(StepFailure::Slowed(seconds)) if tries < TRIES => {
                tokio::time::sleep(Duration::from_secs(seconds.clamp(1, 30))).await;
            }
            answer => return answer,
        }
        tries += 1;
    }
}

/// One of the release's files, from the release to Cloudflare.
async fn send_file(remote: &HttpRemote, hash: &str, patience: Patience) -> Result<Left, StepFailure> {
    again(patience, || remote.worker_step::<Left>("update/file", json!({ "hash": hash }))).await
}

/// The update's last step, once everyone is on the new worker: each
/// section's file list into the domain's database, one a request, until
/// none is left. A worker that stops getting there is left to the next
/// update to finish.
async fn finish(remote: &HttpRemote, root: &str, events: &dyn Events, patience: Patience, left: u64) -> Result<(), StepFailure> {
    let total = left;
    let (mut left, mut stalled) = (left, 0);
    while left > 0 {
        progress(events, root, "finish", total.saturating_sub(left) as usize, total as usize);
        let now = again(patience, || remote.worker_step::<Left>("update/finish", json!({}))).await?.left;
        stalled = if now < left { 0 } else { stalled + 1 };
        if stalled >= TRIES {
            return Err(StepFailure::Said(
                "The domain's file lists didn't finish moving into its database. Press Update again to finish them.".into(),
            ));
        }
        left = now;
    }
    Ok(())
}

/// Walk the domain's worker through an update to the latest release, and
/// answer its status after: switched, failed, or nothing newer.
pub(crate) async fn update(remote: &HttpRemote, root: &str, events: &dyn Events, patience: Patience) -> Result<WorkerAnswer, StepFailure> {
    let before = again(patience, || remote.worker_status()).await?;
    let (worker, header, total) = match again(patience, || remote.worker_step::<Started>("update", json!({}))).await? {
        Started::Current {} => return Ok(before),
        Started::Finish { left } => {
            finish(remote, root, events, patience, left).await?;
            return again(patience, || remote.worker_status()).await;
        }
        Started::Staged { worker, header } => {
            progress(events, root, "check", 1, 3);
            (worker, header, 3)
        }
        Started::Files { worker, files } => {
            let total = files.len() + 3;
            progress(events, root, "files", 0, total);
            let mut done = 0;
            let mut waiting = files.iter();
            let mut sending = FuturesUnordered::new();
            for hash in waiting.by_ref().take(AT_ONCE) {
                sending.push(send_file(remote, hash, patience));
            }
            while let Some(sent) = sending.next().await {
                sent?;
                done += 1;
                progress(events, root, if done < files.len() { "files" } else { "stage" }, done, total);
                if let Some(hash) = waiting.next() {
                    sending.push(send_file(remote, hash, patience));
                }
            }
            if files.is_empty() {
                progress(events, root, "stage", 0, total);
            }
            let staged = again(patience, || remote.worker_step::<Staged>("update/stage", json!({}))).await?;
            progress(events, root, "check", total - 2, total);
            (staged.worker.max(worker), staged.header, total)
        }
    };

    // Asked by its id alone, until it answers as the release's worker.
    let deadline = Instant::now() + patience.check_for;
    let checked = loop {
        let why = match remote.meta_of(Some(&header)).await {
            Ok((version, Some(_))) if version == worker => break Ok(()),
            Ok((version, None)) if version == worker => "its database didn't answer".to_string(),
            Ok((version, _)) => format!("v{} answered in its place", version),
            Err(said) => said,
        };
        if Instant::now() >= deadline {
            break Err(why);
        }
        tokio::time::sleep(patience.check_every).await;
    };
    if let Err(why) = checked {
        let why = format!(
            "The new worker (v{}) didn't answer as it should — {}. The domain keeps v{}; try the update again later.",
            worker, why, before.version
        );
        again(patience, || remote.worker_step::<WorkerAnswer>("update/switch", json!({ "ok": false, "why": why }))).await?;
        return Err(StepFailure::Said(why));
    }

    progress(events, root, "switch", total - 1, total);
    again(patience, || remote.worker_step::<WorkerAnswer>("update/switch", json!({ "ok": true }))).await?;
    // Every request goes to it once Cloudflare has the deployment everywhere.
    let deadline = Instant::now() + patience.check_for;
    while Instant::now() < deadline {
        if matches!(remote.meta_of(None).await, Ok((version, _)) if version == worker) {
            break;
        }
        tokio::time::sleep(patience.check_every).await;
    }
    let moving = again(patience, || remote.worker_status()).await?.moving;
    finish(remote, root, events, patience, moving).await?;
    progress(events, root, "done", total, total);
    again(patience, || remote.worker_status()).await
}

/// A failure as the Cloud panel says it.
pub(crate) fn describe(domain: &str, e: StepFailure) -> String {
    match e {
        StepFailure::Said(said) => said,
        StepFailure::Again(why) => format!("{} couldn't finish just now ({}). Try again in a moment.", domain, why),
        StepFailure::Slowed(seconds) => format!("{} asks this device to slow down — try again in {} seconds.", domain, seconds),
        StepFailure::Remote(RemoteError::Forbidden) => "Only the workspace's superadmin can update its worker.".to_string(),
        // A worker from before v61 has no /api/worker: it is deployed over
        // by hand once (cloud-worker/README.md, *Deploying*).
        StepFailure::Remote(RemoteError::NotFound) => format!(
            "{}'s worker is older than v61, so it can't update itself. Deploy the latest release's worker over it once with wrangler (\"Deploying\" in {}/tree/main/cloud-worker), and every update after is this button.",
            domain, REPO
        ),
        StepFailure::Remote(other) => flows::describe(domain, other.into()),
    }
}

/// Why the account's usage couldn't be read, in a sentence. The worker's
/// own (`Said`) says what is missing — a token, or the analytics permission
/// on it — and whose it is to add.
pub(crate) fn describe_usage(domain: &str, e: StepFailure) -> String {
    match e {
        StepFailure::Said(said) => said,
        StepFailure::Again(why) => format!("{} couldn't say just now ({}). Try again in a moment.", domain, why),
        StepFailure::Slowed(seconds) => format!("{} asks this device to slow down — try again in {} seconds.", domain, seconds),
        StepFailure::Remote(RemoteError::Forbidden) => "Only the workspace's superadmin and owners can see its Cloudflare usage.".to_string(),
        // A worker from before v63 has no /api/usage.
        StepFailure::Remote(RemoteError::NotFound) => format!(
            "{}'s worker is older than this app, so it can't show the usage yet. It does once the worker is updated.",
            domain
        ),
        StepFailure::Remote(other) => flows::describe(domain, other.into()),
    }
}

#[cfg(test)]
mod tests {
    use std::collections::BTreeSet;
    use std::io::{Read, Write};
    use std::sync::{Arc, Mutex};

    use serde_json::{json, Value};

    use super::*;

    /// One request the fake worker heard.
    #[derive(Debug)]
    struct Asked {
        method: String,
        path: String,
        overrides: Option<String>,
        client: Option<String>,
        body: Value,
    }

    /// A domain's worker as far as an update asks it, on a loopback address
    /// the engine speaks plain http to.
    #[derive(Default)]
    struct Fake {
        running: u32,
        current: bool,
        files: Vec<String>,
        sent: BTreeSet<String>,
        /// The first file sent is cut off by Cloudflare once.
        cut_once: bool,
        staged: bool,
        /// How many times the staged version is asked for before Cloudflare knows of it; None: never.
        known_after: Option<usize>,
        checks: usize,
        switched: Option<bool>,
        /// Sections whose file lists the new worker still has to move in.
        lists: u64,
        asked: Vec<Asked>,
    }

    const NEW: u32 = 62;
    const HEADER: &str = r#"doklin-notes-example-com="00000000-0000-4000-8000-000000000062""#;

    impl Fake {
        fn status(&self) -> Value {
            let phase = match (self.switched, self.staged) {
                (Some(true), _) => "switched",
                (Some(false), _) => "failed",
                (None, true) => "staged",
                (None, false) => "files",
            };
            let mut said = json!({ "version": self.running, "connected": true, "latest": { "worker": NEW, "tag": "v0.1.300" },
                    "update": { "phase": phase, "worker": NEW, "tag": "v0.1.300", "files": self.files.len(), "sent": self.sent.len(),
                                "by": "m-1", "at": 1, "error": null } });
            // A worker before v62 doesn't say its name, nor one before v63
            // what is left to move, and is read all the same.
            if self.running >= 62 {
                said["script"] = json!("doklin-notes-example-com");
            }
            if self.running >= NEW {
                said["moving"] = json!(self.lists);
            }
            said
        }

        fn answer(&mut self, asked: &Asked) -> (u16, String) {
            let ok = |v: Value| (200, v.to_string());
            match (asked.method.as_str(), asked.path.as_str()) {
                ("GET", "/api/worker") => ok(self.status()),
                ("POST", "/api/worker/update") if self.running >= NEW && self.lists > 0 => ok(json!({ "phase": "finish", "left": self.lists })),
                ("POST", "/api/worker/update") if self.current => ok(json!({ "phase": "current", "worker": self.running })),
                ("POST", "/api/worker/update") if self.staged && self.switched.is_none() => {
                    ok(json!({ "phase": "staged", "worker": NEW, "tag": "v0.1.300", "header": HEADER }))
                }
                ("POST", "/api/worker/update") => {
                    let left: Vec<&String> = self.files.iter().filter(|f| !self.sent.contains(*f)).collect();
                    ok(json!({ "phase": "files", "worker": NEW, "tag": "v0.1.300", "files": left }))
                }
                ("POST", "/api/worker/update/file") => {
                    if self.cut_once {
                        self.cut_once = false;
                        return (503, "<html>error code: 1102</html>".into());
                    }
                    self.sent.insert(asked.body["hash"].as_str().unwrap().to_string());
                    ok(json!({ "left": self.files.len() - self.sent.len() }))
                }
                ("POST", "/api/worker/update/stage") => {
                    assert_eq!(self.sent.len(), self.files.len(), "staged only once every file is there");
                    self.staged = true;
                    ok(json!({ "phase": "staged", "worker": NEW, "tag": "v0.1.300", "header": HEADER }))
                }
                ("POST", "/api/worker/update/switch") => {
                    let yes = asked.body["ok"].as_bool().unwrap();
                    self.switched = Some(yes);
                    if yes {
                        self.running = NEW;
                    }
                    ok(self.status())
                }
                ("POST", "/api/worker/update/finish") => {
                    assert_eq!(self.running, NEW, "lists move once everyone is on the new worker");
                    self.lists = self.lists.saturating_sub(1);
                    ok(json!({ "left": self.lists }))
                }
                ("GET", "/api/meta") if asked.overrides.is_some() => {
                    assert_eq!(asked.overrides.as_deref(), Some(HEADER));
                    assert_eq!(asked.client, None, "the new worker is asked about itself, not about this app");
                    self.checks += 1;
                    let known = self.known_after.is_some_and(|n| self.checks > n);
                    ok(json!({ "version": if known { NEW } else { self.running }, "d1": 18 }))
                }
                ("GET", "/api/meta") => ok(json!({ "version": self.running, "d1": 18 })),
                _ => (404, json!({ "error": "not found" }).to_string()),
            }
        }
    }

    fn serve(fake: Arc<Mutex<Fake>>) -> String {
        let listener = std::net::TcpListener::bind("127.0.0.1:0").unwrap();
        let endpoint = format!("http://{}", listener.local_addr().unwrap());
        std::thread::spawn(move || {
            for stream in listener.incoming() {
                let Ok(mut stream) = stream else { continue };
                let fake = fake.clone();
                std::thread::spawn(move || {
                    let mut got = Vec::new();
                    let mut buf = [0u8; 4096];
                    let head_end = loop {
                        let Ok(n) = stream.read(&mut buf) else { return };
                        if n == 0 {
                            return;
                        }
                        got.extend_from_slice(&buf[..n]);
                        if let Some(at) = got.windows(4).position(|w| w == b"\r\n\r\n") {
                            break at + 4;
                        }
                    };
                    let head = String::from_utf8_lossy(&got[..head_end]).to_string();
                    let mut lines = head.split("\r\n");
                    let mut first = lines.next().unwrap().split(' ');
                    let (method, path) = (first.next().unwrap().to_string(), first.next().unwrap().to_string());
                    let header = |name: &str| {
                        head.split("\r\n")
                            .find_map(|l| l.split_once(':').filter(|(k, _)| k.eq_ignore_ascii_case(name)).map(|(_, v)| v.trim().to_string()))
                    };
                    let length: usize = header("content-length").and_then(|n| n.parse().ok()).unwrap_or(0);
                    while got.len() < head_end + length {
                        let Ok(n) = stream.read(&mut buf) else { return };
                        if n == 0 {
                            break;
                        }
                        got.extend_from_slice(&buf[..n]);
                    }
                    let body = serde_json::from_slice(&got[head_end..]).unwrap_or(Value::Null);
                    let asked = Asked { method, path, overrides: header("cloudflare-workers-version-overrides"), client: header("x-doklin-client"), body };
                    let (status, text) = {
                        let mut fake = fake.lock().unwrap();
                        let said = fake.answer(&asked);
                        fake.asked.push(asked);
                        said
                    };
                    let _ = write!(
                        stream,
                        "HTTP/1.1 {} X\r\ncontent-type: application/json\r\ncontent-length: {}\r\nconnection: close\r\n\r\n{}",
                        status,
                        text.len(),
                        text
                    );
                });
            }
        });
        endpoint
    }

    #[derive(Default)]
    struct Heard(Mutex<Vec<Value>>);

    impl Events for Heard {
        fn emit_json(&self, event: &str, payload: Value) {
            assert_eq!(event, EV_PROGRESS);
            self.0.lock().unwrap().push(payload);
        }
    }

    const QUICK: Patience =
        Patience { check_for: Duration::from_millis(600), check_every: Duration::from_millis(50), again_after: Duration::from_millis(20) };

    fn files(n: usize) -> Vec<String> {
        (0..n).map(|i| format!("{:032x}", i + 1)).collect()
    }

    #[tokio::test(flavor = "multi_thread")]
    async fn an_update_sends_the_files_stages_checks_the_new_version_by_its_id_switches_then_moves_the_lists() {
        let fake = Arc::new(Mutex::new(Fake { running: 61, files: files(7), cut_once: true, known_after: Some(2), lists: 3, ..Fake::default() }));
        let remote = HttpRemote::new(&serve(fake.clone()), "a-sign-in", "d-mac", "0.1.299");
        let heard = Heard::default();
        let after = update(&remote, "/ws", &heard, QUICK).await.expect("updated");
        assert_eq!(after.version, NEW);
        assert_eq!(after.script.as_deref(), Some("doklin-notes-example-com"), "v61 said no name; the new one does");
        assert_eq!(after.update.unwrap().phase, "switched");
        assert_eq!(after.moving, 0, "every list moved");

        let fake = fake.lock().unwrap();
        assert_eq!(fake.sent.len(), 7);
        assert_eq!(fake.switched, Some(true));
        assert_eq!(fake.checks, 3, "asked until Cloudflare knew of it");
        let files_asked = fake.asked.iter().filter(|a| a.path == "/api/worker/update/file").count();
        assert_eq!(files_asked, 8, "the one Cloudflare cut short was sent again");
        let steps: Vec<String> = fake.asked.iter().map(|a| format!("{} {}", a.method, a.path)).filter(|s| !s.ends_with("/file")).collect();
        assert_eq!(
            steps,
            [
                "GET /api/worker",
                "POST /api/worker/update",
                "POST /api/worker/update/stage",
                "GET /api/meta",
                "GET /api/meta",
                "GET /api/meta",
                "POST /api/worker/update/switch",
                "GET /api/meta",
                "GET /api/worker",
                "POST /api/worker/update/finish",
                "POST /api/worker/update/finish",
                "POST /api/worker/update/finish",
                "GET /api/worker"
            ]
        );
        let progress = heard.0.lock().unwrap();
        assert!(progress.iter().all(|p| p["root"] == "/ws" && p["kind"] == "worker"));
        assert!(progress.iter().all(|p| p["total"] == if p["step"] == "finish" { 3 } else { 10 }), "the lists are counted apart");
        let said: Vec<(String, u64)> = progress.iter().map(|p| (p["step"].as_str().unwrap().to_string(), p["done"].as_u64().unwrap())).collect();
        assert_eq!(said.first(), Some(&("files".to_string(), 0)));
        assert_eq!(
            &said[said.len() - 7..],
            [
                ("stage".into(), 7),
                ("check".into(), 8),
                ("switch".into(), 9),
                ("finish".into(), 0),
                ("finish".into(), 1),
                ("finish".into(), 2),
                ("done".into(), 10)
            ]
        );
    }

    #[tokio::test(flavor = "multi_thread")]
    async fn an_update_another_app_switched_and_left_is_finished_by_the_next() {
        let fake = Arc::new(Mutex::new(Fake { running: NEW, switched: Some(true), lists: 2, ..Fake::default() }));
        let remote = HttpRemote::new(&serve(fake.clone()), "a-sign-in", "d-mac", "0.1.299");
        let before = remote.worker_status().await.expect("status");
        assert_eq!(before.moving, 2, "the card offers to finish it");
        let heard = Heard::default();
        let after = update(&remote, "/ws", &heard, QUICK).await.expect("finished");
        assert_eq!((after.version, after.moving), (NEW, 0));
        let steps: Vec<String> = fake.lock().unwrap().asked.iter().skip(1).map(|a| format!("{} {}", a.method, a.path)).collect();
        assert_eq!(
            steps,
            ["GET /api/worker", "POST /api/worker/update", "POST /api/worker/update/finish", "POST /api/worker/update/finish", "GET /api/worker"]
        );
        let said: Vec<(String, u64, u64)> = heard
            .0
            .lock()
            .unwrap()
            .iter()
            .map(|p| (p["step"].as_str().unwrap().to_string(), p["done"].as_u64().unwrap(), p["total"].as_u64().unwrap()))
            .collect();
        assert_eq!(said, [("finish".into(), 0, 2), ("finish".into(), 1, 2)]);

        // A worker before v63 says nothing of lists: there are none to move.
        let older = Arc::new(Mutex::new(Fake { running: 61, ..Fake::default() }));
        let remote = HttpRemote::new(&serve(older), "a-sign-in", "d-mac", "0.1.299");
        assert_eq!(remote.worker_status().await.expect("status").moving, 0);
    }

    #[tokio::test(flavor = "multi_thread")]
    async fn a_new_version_that_never_answers_as_itself_is_switched_to_by_nobody() {
        let fake = Arc::new(Mutex::new(Fake { running: 61, files: files(2), known_after: None, ..Fake::default() }));
        let remote = HttpRemote::new(&serve(fake.clone()), "a-sign-in", "d-mac", "0.1.299");
        let failed = update(&remote, "/ws", &Heard::default(), QUICK).await.unwrap_err();
        let StepFailure::Said(why) = failed else { panic!("a sentence: {:?}", failed) };
        assert_eq!(why, "The new worker (v62) didn't answer as it should — v61 answered in its place. The domain keeps v61; try the update again later.");
        let fake = fake.lock().unwrap();
        assert_eq!(fake.switched, Some(false));
        assert_eq!(fake.running, 61);
        let switch = fake.asked.iter().find(|a| a.path == "/api/worker/update/switch").unwrap();
        assert_eq!(switch.body, json!({ "ok": false, "why": why }));
    }

    #[tokio::test(flavor = "multi_thread")]
    async fn an_update_already_staged_is_checked_and_switched_and_nothing_newer_is_nothing_to_do() {
        let fake = Arc::new(Mutex::new(Fake { running: 61, files: files(1), staged: true, known_after: Some(0), ..Fake::default() }));
        fake.lock().unwrap().sent.insert(files(1)[0].clone());
        let remote = HttpRemote::new(&serve(fake.clone()), "a-sign-in", "d-mac", "0.1.299");
        assert_eq!(update(&remote, "/ws", &Heard::default(), QUICK).await.unwrap().version, NEW);
        assert!(!fake.lock().unwrap().asked.iter().any(|a| a.path.ends_with("/stage") || a.path.ends_with("/file")));

        let current = Arc::new(Mutex::new(Fake { running: 62, current: true, ..Fake::default() }));
        let remote = HttpRemote::new(&serve(current.clone()), "a-sign-in", "d-mac", "0.1.299");
        let heard = Heard::default();
        assert_eq!(update(&remote, "/ws", &heard, QUICK).await.unwrap().version, 62);
        assert_eq!(current.lock().unwrap().asked.len(), 2, "the status and the start, nothing else");
        assert!(heard.0.lock().unwrap().is_empty());
    }
}

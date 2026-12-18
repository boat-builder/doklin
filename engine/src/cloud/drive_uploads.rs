//! The Drive's uploads on one device: a list that outlives the window and
//! the app, sent one file at a time, each in parts.
//!
//! An upload is the worker's (`POST D/uploads`, docs/drive-plan.md,
//! *Uploading*): its id is kept here beside the file's path, size and
//! modified time, so an upload stopped by a pause, a lost connection or a
//! quit goes on with the parts that have not landed, and a file that changed
//! since starts over. Parts go up to `PARALLEL` at once, each a bulk request
//! (pace.rs); the SHA-256 the commit carries is computed off the file while
//! they go.
//!
//! A refusal that is a question (*Replacing a file*) stops the upload where
//! it is, bytes kept on the domain: its person's answer sends the same
//! upload on, and no byte goes twice.

use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};
use std::sync::Arc;
use std::time::Duration;

use futures_util::StreamExt;
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};

use super::drive::{
    d, hash_file, hex, seg, Drive, DriveCommitted, DriveError, DriveUpload, DriveWire, Part, Refusal, Stall, Told, TOLD_EVERY_MS,
};
use super::remote::RemoteError;
use super::scan::{now_ms, random_id, read_json, stat_pair, write_json};
use super::status::{EV_DRIVE_UPLOADED, EV_DRIVE_UPLOADS};
use super::unit::lock;

/// How many parts of one upload go at once (`DRIVE_PARALLEL`, the
/// contract's: each is a request of its own).
const PARALLEL: usize = 3;
/// The pauses before a part that did not land is sent again; after them the
/// upload waits (`RETRY`) and goes on with what is missing.
const PART_PAUSES: [Duration; 2] = [Duration::from_secs(2), Duration::from_secs(5)];
/// How long an upload that cannot move waits before it tries again: this
/// long at first, doubling up to the most.
const RETRY: Duration = Duration::from_secs(5);
const RETRY_MOST: Duration = Duration::from_secs(60);
/// How often an upload starts over before it is given up: its upload gone
/// from the domain, or its file changed under it.
const RESTARTS: u32 = 3;

const FILE: &str = "uploads.json";
/// Where files handed over as bytes are kept for their uploads (`hold`):
/// one folder each, removed when its upload leaves the list.
const HELD: &str = "held";

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "kebab-case")]
pub enum JobState {
    /// Its turn has not come.
    Waiting,
    Uploading,
    Paused,
    /// The worker refused it with something for its person (`question`): a
    /// question to answer, or a limit to hear of.
    Asking,
    /// It cannot go on as it is (`error`). *Try again* sends it once more.
    Failed,
}

/// The upload the worker holds for a job.
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Started {
    pub id: String,
    pub part_bytes: u64,
    pub parts: u64,
}

/// One upload on this device.
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct UploadJob {
    /// This device's name for it: `u-` and 12 hex.
    pub id: String,
    pub space: String,
    /// The Drive file it is a new version of, when it is aimed at one.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub file: Option<String>,
    /// Else the folder ("" the top) and the name it is aimed at.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub folder: Option<String>,
    /// The name it is shown by: the one it is aimed at, or its file's own.
    pub name: String,
    /// The file on this device, absolute, and what it was when its upload
    /// began: another size or modified time starts the upload over.
    pub path: String,
    pub size: u64,
    pub mtime: u64,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub if_rev: Option<u64>,
    #[serde(default)]
    pub keep_both: bool,
    #[serde(default)]
    pub restore: bool,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub upload: Option<Started>,
    /// The id the new file is to have, as the domain answered the start of a
    /// job aimed by name (docs/drive-plan.md, *Files in notes*): a note links
    /// to it before the upload lands, and a start over asks for it again.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub reserved: Option<String>,
    /// An upload of this job's the domain still holds after a start over,
    /// dropped once the new one is started: while it is there the domain
    /// keeps `reserved` for the job.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub stale: Option<String>,
    /// The file's SHA-256, once it has been read through.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub sha256: Option<String>,
    pub state: JobState,
    /// Bytes the domain holds, and those on their way.
    #[serde(default)]
    pub sent: u64,
    /// Why it is uploading and not moving.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub stalled: Option<Stall>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub question: Option<Refusal>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub error: Option<String>,
}

/// The uploads' list, in the order they were added, as `uploads.json` keeps it.
pub(crate) struct Queue {
    path: PathBuf,
    jobs: Vec<UploadJob>,
    /// Bytes of the upload under way that left this device and have not
    /// landed as a part yet.
    flying: Arc<AtomicU64>,
}

impl Queue {
    pub(crate) fn read(dir: &Path) -> Queue {
        let path = dir.join(FILE);
        let mut jobs: Vec<UploadJob> = read_json(&path).unwrap_or_default();
        for job in &mut jobs {
            job.stalled = None;
            job.path = crate::paths::resolved(&job.path);
        }
        // What was held for an upload no longer in the list goes.
        if let Ok(entries) = std::fs::read_dir(dir.join(HELD)) {
            for entry in entries.flatten() {
                let kept = entry.path();
                if !jobs.iter().any(|job| Path::new(&job.path).starts_with(&kept)) {
                    let _ = std::fs::remove_dir_all(&kept);
                }
            }
        }
        Queue { path, jobs, flying: Arc::new(AtomicU64::new(0)) }
    }

    /// The folder `hold` keeps files in.
    fn held_dir(&self) -> PathBuf {
        self.path.with_file_name(HELD)
    }

    /// Written down with each file's path relative to the app's folder,
    /// which iOS moves on an update (engine/src/paths.rs): an iPhone's
    /// upload waiting through one goes on from where its file is now.
    fn save(&self) {
        let kept: Vec<UploadJob> =
            self.jobs.iter().cloned().map(|job| UploadJob { path: crate::paths::stored(&job.path), ..job }).collect();
        let _ = write_json(&self.path, &kept);
    }

    fn job(&mut self, id: &str) -> Option<&mut UploadJob> {
        self.jobs.iter_mut().find(|job| job.id == id)
    }
}

/// How one run at an upload ended.
enum Outcome {
    Done(Box<DriveCommitted>),
    Asked(Refusal),
    Failed(String),
    /// It cannot move now and is tried again: after the wait the domain
    /// asked for, when it asked for one.
    Stalled(Stall, Option<Duration>),
    /// It was paused or cancelled, or the client stopped.
    Interrupted,
}

/// What one step of a run says: go on, start the run over, or end it.
enum Halt {
    Restart,
    Out(Outcome),
}

/// Sets its flag when it is dropped: a hash nobody waits for any more stops.
struct CancelOnDrop(Arc<AtomicBool>);

impl Drop for CancelOnDrop {
    fn drop(&mut self) {
        self.0.store(true, Ordering::Relaxed);
    }
}

impl<W: DriveWire> Drive<W> {
    /* ---------- The list ---------- */

    /// Keep `bytes` as a file called `name` for an upload (a file pasted
    /// into a note, a screenshot among them: *Files in notes*), and answer
    /// its path. It is removed when the upload it is for leaves the list.
    pub(crate) fn hold(&self, name: &str, bytes: &[u8]) -> Result<String, String> {
        let name = name.rsplit(['/', '\\']).next().unwrap_or("").trim();
        if name.is_empty() || name == "." || name == ".." {
            return Err("That file has no name, so it can't be uploaded.".to_string());
        }
        let dir = lock(&self.queue).held_dir().join(random_id("h"));
        let path = dir.join(name);
        std::fs::create_dir_all(&dir)
            .and_then(|_| std::fs::write(&path, bytes))
            .map_err(|e| format!("{} couldn't be kept for its upload: {}.", name, e))?;
        Ok(path.to_string_lossy().to_string())
    }

    /// A job left the list: what was held for it goes.
    fn let_go(&self, job: &UploadJob) {
        let held = lock(&self.queue).held_dir();
        if let Some(dir) = Path::new(&job.path).parent().filter(|dir| dir.parent() == Some(held.as_path())) {
            let _ = std::fs::remove_dir_all(dir);
        }
    }

    /// The uploads, the one under way with its bytes in flight counted.
    pub(crate) fn jobs(&self) -> Vec<UploadJob> {
        let queue = lock(&self.queue);
        let flying = queue.flying.load(Ordering::Relaxed);
        queue
            .jobs
            .iter()
            .cloned()
            .map(|mut job| {
                if job.state == JobState::Uploading {
                    job.sent = (job.sent + flying).min(job.size);
                }
                job
            })
            .collect()
    }

    fn tell(&self) {
        self.told_at.store(now_ms(), Ordering::Relaxed);
        self.events.emit_json(EV_DRIVE_UPLOADS, json!({ "root": self.root, "uploads": self.jobs() }));
    }

    /// Tell the list as bytes go: not more often than `TOLD_EVERY_MS`.
    fn tell_bytes(&self) {
        if now_ms().saturating_sub(self.told_at.load(Ordering::Relaxed)) >= TOLD_EVERY_MS {
            self.tell();
        }
    }

    /// Change the job called `id`, write the list down and tell it. False
    /// when there is no such job.
    fn change_job(&self, id: &str, f: impl FnOnce(&mut UploadJob)) -> bool {
        let changed = {
            let mut queue = lock(&self.queue);
            let found = queue.job(id).map(f).is_some();
            if found {
                queue.save();
            }
            found
        };
        if changed {
            self.tell();
        }
        changed
    }

    fn job(&self, id: &str) -> Option<UploadJob> {
        lock(&self.queue).job(id).map(|job| job.clone())
    }

    /// Add an upload to the list. `reserve`: a file put into a note, whose
    /// link the note writes at once: the upload is started with the domain
    /// before it is added, so its job says the id the new file will have
    /// (`reserved`), and a refusal of the start (a limit) is the answer.
    #[allow(clippy::too_many_arguments)]
    pub(crate) async fn add(
        &self,
        space: String,
        path: String,
        file: Option<String>,
        folder: Option<String>,
        name: Option<String>,
        if_rev: Option<u64>,
        keep_both: bool,
        restore: bool,
        reserve: bool,
    ) -> Result<Told<UploadJob>, String> {
        let mut job = self.job_for(space, path, file, folder, name, if_rev, keep_both, restore)?;
        if reserve {
            if job.file.is_some() {
                return Err("Only a new file is reserved an id.".to_string());
            }
            let mut body = Self::aim_of(&job);
            body["size"] = json!(job.size);
            let answer = match self.asked("POST", &format!("{}/uploads", d(&job.space)), Some(&body)).await {
                Ok(answer) => answer,
                Err(DriveError::Refused(refusal)) => return Ok(Told::Refused(refusal)),
                Err(e) => return Err(self.describe(e)),
            };
            let upload = self.upload_of(&answer).map_err(|_| {
                format!("{} couldn't be uploaded: the domain's answer was not what a Doklin worker sends.", job.name)
            })?;
            job.reserved = Some(upload.file.clone());
            job.upload = Some(Started { id: upload.id, part_bytes: upload.part_bytes, parts: upload.parts });
        }
        {
            let mut queue = lock(&self.queue);
            queue.jobs.push(job.clone());
            queue.save();
        }
        self.tell();
        self.wake.notify_one();
        Ok(Told::Done(job))
    }

    /// A job for the file at `path`, not in the list yet.
    #[allow(clippy::too_many_arguments)]
    fn job_for(
        &self,
        space: String,
        path: String,
        file: Option<String>,
        folder: Option<String>,
        name: Option<String>,
        if_rev: Option<u64>,
        keep_both: bool,
        restore: bool,
    ) -> Result<UploadJob, String> {
        let local = Path::new(&path);
        if !local.is_file() {
            return Err(format!("{} is not a file on this device, so it can't be uploaded.", path));
        }
        let own = local.file_name().map(|n| n.to_string_lossy().to_string()).unwrap_or_default();
        let (size, mtime) = stat_pair(local);
        let job = UploadJob {
            id: random_id("u"),
            space,
            folder: if file.is_some() { None } else { Some(folder.unwrap_or_default()) },
            file,
            name: name.filter(|n| !n.is_empty()).unwrap_or(own),
            path,
            size,
            mtime,
            if_rev,
            keep_both,
            restore,
            upload: None,
            reserved: None,
            stale: None,
            sha256: None,
            state: JobState::Waiting,
            sent: 0,
            stalled: None,
            question: None,
            error: None,
        };
        Ok(job)
    }

    /// What says where a job's upload is aimed, and what its person
    /// answered.
    fn aim_of(job: &UploadJob) -> Value {
        let mut aim = match (&job.file, &job.folder) {
            (Some(file), _) => json!({ "file": file }),
            (None, folder) => json!({ "folder": folder.clone().unwrap_or_default(), "name": job.name }),
        };
        if let Some(n) = job.if_rev {
            aim["ifRev"] = json!(n);
        }
        if job.keep_both {
            aim["keepBoth"] = json!(true);
        }
        if job.restore {
            aim["restore"] = json!(true);
        }
        aim
    }

    pub(crate) fn pause(&self, id: &str, paused: bool) -> Result<(), String> {
        let found = self.change_job(id, |job| match (paused, job.state) {
            (true, JobState::Waiting | JobState::Uploading) => {
                job.state = JobState::Paused;
                job.stalled = None;
            }
            (false, JobState::Paused) => job.state = JobState::Waiting,
            _ => {}
        });
        self.wake.notify_one();
        found.then_some(()).ok_or_else(|| "That upload is no longer in the list.".to_string())
    }

    pub(crate) async fn cancel(&self, id: &str) -> Result<(), String> {
        let job = {
            let mut queue = lock(&self.queue);
            let at = queue.jobs.iter().position(|job| job.id == id);
            let job = at.map(|at| queue.jobs.remove(at));
            queue.save();
            job
        };
        self.tell();
        self.wake.notify_one();
        // The domain drops its parts now; one it does not hear of is dropped
        // by its sweep.
        if let Some(job) = job {
            self.let_go(&job);
            for upload in job.upload.iter().map(|u| u.id.clone()).chain(job.stale.clone()) {
                self.drop_upload(&job.space, &upload).await;
            }
        }
        Ok(())
    }

    pub(crate) fn answer(
        &self,
        id: &str,
        file: Option<String>,
        if_rev: Option<u64>,
        keep_both: bool,
        restore: bool,
    ) -> Result<(), String> {
        let found = self.change_job(id, |job| {
            if !matches!(job.state, JobState::Asking | JobState::Failed) {
                return;
            }
            if let Some(file) = file {
                job.file = Some(file);
                job.folder = None;
            }
            if if_rev.is_some() {
                job.if_rev = if_rev;
            }
            job.keep_both |= keep_both;
            job.restore |= restore;
            job.question = None;
            job.error = None;
            job.state = JobState::Waiting;
        });
        self.wake.notify_one();
        found.then_some(()).ok_or_else(|| "That upload is no longer in the list.".to_string())
    }

    async fn drop_upload(&self, space: &str, upload: &str) {
        let _ = self.asked("DELETE", &format!("{}/uploads/{}", d(space), seg(upload)), None).await;
    }

    /* ---------- The runner ---------- */

    /// The upload whose turn it is: the one under way, else the first that
    /// waits, which is under way from now on.
    fn next_job(&self) -> Option<String> {
        let (id, began) = {
            let mut queue = lock(&self.queue);
            if let Some(job) = queue.jobs.iter().find(|job| job.state == JobState::Uploading) {
                (job.id.clone(), false)
            } else {
                let job = queue.jobs.iter_mut().find(|job| job.state == JobState::Waiting)?;
                job.state = JobState::Uploading;
                let id = job.id.clone();
                queue.save();
                (id, true)
            }
        };
        if began {
            self.tell();
        }
        Some(id)
    }

    /// Ends once the job is no longer to be uploaded: paused, cancelled, or
    /// the client stopped.
    async fn interrupted(&self, id: &str) {
        loop {
            self.wake.notified().await;
            if self.is_stopped() || self.job(id).is_none_or(|job| job.state != JobState::Uploading) {
                return;
            }
        }
    }

    /// Send the uploads, one at a time, until the client stops. One task a
    /// workspace runs this (`spawn_engine`).
    pub(crate) async fn run_uploads(self: Arc<Self>) {
        let mut wait = RETRY;
        loop {
            if self.is_stopped() {
                return;
            }
            let Some(id) = self.next_job() else {
                self.wake.notified().await;
                continue;
            };
            let outcome = tokio::select! {
                outcome = self.run_job(&id) => outcome,
                _ = self.interrupted(&id) => Outcome::Interrupted,
            };
            lock(&self.queue).flying.store(0, Ordering::Relaxed);
            let stalled = matches!(outcome, Outcome::Stalled(..));
            match outcome {
                Outcome::Done(committed) => {
                    let job = {
                        let mut queue = lock(&self.queue);
                        let at = queue.jobs.iter().position(|job| job.id == id);
                        let job = at.map(|at| queue.jobs.remove(at));
                        queue.save();
                        job
                    };
                    self.tell();
                    if let Some(job) = job {
                        self.let_go(&job);
                        self.events.emit_json(
                            EV_DRIVE_UPLOADED,
                            json!({ "root": self.root, "job": job, "committed": committed }),
                        );
                    }
                }
                Outcome::Asked(refusal) => {
                    self.change_job(&id, |job| {
                        job.state = JobState::Asking;
                        job.question = Some(refusal);
                    });
                }
                Outcome::Failed(sentence) => {
                    self.change_job(&id, |job| {
                        job.state = JobState::Failed;
                        job.error = Some(sentence);
                    });
                }
                Outcome::Stalled(stall, asked) => {
                    self.change_job(&id, |job| job.stalled = Some(stall));
                    tokio::select! {
                        _ = tokio::time::sleep(asked.unwrap_or(wait)) => {}
                        _ = self.wake.notified() => {}
                    }
                    wait = (wait * 2).min(RETRY_MOST);
                }
                Outcome::Interrupted => {}
            }
            if !stalled {
                wait = RETRY;
            }
        }
    }

    async fn run_job(&self, id: &str) -> Outcome {
        for _ in 0..=RESTARTS {
            let Some(job) = self.job(id) else { return Outcome::Interrupted };
            match self.attempt(job).await {
                Err(Halt::Restart) => continue,
                Err(Halt::Out(outcome)) => return outcome,
                Ok(committed) => return Outcome::Done(Box::new(committed)),
            }
        }
        let name = self.job(id).map(|job| job.name).unwrap_or_default();
        Outcome::Failed(format!("{} couldn't be uploaded: its upload kept starting over. Try again.", name))
    }

    /// What a failed request means for the run.
    fn halt(&self, e: DriveError) -> Halt {
        Halt::Out(match e {
            DriveError::Refused(refusal) => Outcome::Asked(refusal),
            e if e.passing() || e.wait().is_some() => Outcome::Stalled(Stall::Offline, e.wait()),
            e => Outcome::Failed(self.describe(e)),
        })
    }

    /// Forget the job's upload, so the next run starts one: the domain no
    /// longer holds it, or the file is no longer what it was sent from.
    async fn start_over(&self, job: &UploadJob, drop_it: bool) -> Halt {
        // The id a new file was given stays the job's while the domain holds
        // an upload of it: the old one goes once the new one has started.
        let keep = job.reserved.is_some() && job.stale.is_none();
        if let (true, false, Some(upload)) = (drop_it, keep, &job.upload) {
            self.drop_upload(&job.space, &upload.id).await;
        }
        let stale = if drop_it && keep { job.upload.as_ref().map(|u| u.id.clone()) } else { job.stale.clone() };
        let (size, mtime) = stat_pair(Path::new(&job.path));
        self.change_job(&job.id, |job| {
            job.stale = stale;
            job.upload = None;
            job.sha256 = None;
            job.sent = 0;
            job.size = size;
            job.mtime = mtime;
        });
        Halt::Restart
    }

    /// One run at an upload: start it or find it, send what is missing,
    /// commit.
    async fn attempt(&self, job: UploadJob) -> Result<DriveCommitted, Halt> {
        let local = PathBuf::from(&job.path);
        if !local.is_file() {
            return Err(Halt::Out(Outcome::Failed(format!(
                "{} is no longer at {}, so it was not uploaded.",
                job.name, job.path
            ))));
        }
        if stat_pair(&local) != (job.size, job.mtime) {
            return Err(self.start_over(&job, true).await);
        }
        let uploads = format!("{}/uploads", d(&job.space));
        // What says where the upload is aimed, and what its person answered.
        let aim = Self::aim_of(&job);

        let upload: DriveUpload = match &job.upload {
            Some(started) => match self.asked("GET", &format!("{}/{}", uploads, seg(&started.id)), None).await {
                Ok(answer) => self.upload_of(&answer)?,
                Err(e) if e.code() == Some("upload_gone") || matches!(e, DriveError::Remote(RemoteError::NotFound)) => {
                    return Err(self.start_over(&job, false).await);
                }
                Err(e) => return Err(self.halt(e)),
            },
            None => {
                let mut body = aim.clone();
                body["size"] = json!(job.size);
                if let Some(sha256) = &job.sha256 {
                    body["sha256"] = json!(sha256);
                }
                // A start over of a new file asks for the id it was given.
                if let (None, Some(reserved)) = (&job.file, &job.reserved) {
                    body["id"] = json!(reserved);
                }
                let answer = self.asked("POST", &uploads, Some(&body)).await.map_err(|e| self.halt(e))?;
                if answer.get("unchanged").and_then(Value::as_bool) == Some(true) {
                    return self.committed(answer);
                }
                let upload = self.upload_of(&answer)?;
                let started = Started { id: upload.id.clone(), part_bytes: upload.part_bytes, parts: upload.parts };
                let named = job.file.is_none().then(|| upload.file.clone());
                self.change_job(&job.id, |job| {
                    job.upload = Some(started);
                    // The domain's word: a reserved id it no longer keeps is
                    // another now, and a note that links to it is told.
                    if named.is_some() {
                        job.reserved = named;
                    }
                    job.stale = None;
                });
                if let Some(stale) = &job.stale {
                    self.drop_upload(&job.space, stale).await;
                }
                upload
            }
        };
        if upload.part_bytes == 0 {
            return Err(Halt::Out(Outcome::Failed(self.describe(DriveError::Remote(RemoteError::Other(format!(
                "{} couldn't be uploaded: the domain named no size for its parts.",
                job.name
            )))))));
        }
        let part_len = |n: u64| upload.part_bytes.min(job.size.saturating_sub((n - 1) * upload.part_bytes));
        let landed: u64 = upload.received.iter().map(|n| part_len(*n)).sum();
        let whole = upload.state != "open";
        self.change_job(&job.id, |job| {
            job.sent = if whole { job.size } else { landed };
            job.stalled = None;
        });

        // The file is read through once for its SHA-256, beside its parts.
        let cancelled = Arc::new(AtomicBool::new(false));
        let _cancel = CancelOnDrop(cancelled.clone());
        let hashing = job.sha256.is_none().then(|| {
            let local = local.clone();
            tokio::task::spawn_blocking(move || hash_file(&local, &cancelled))
        });

        let mut missing: Vec<u64> =
            if whole { Vec::new() } else { (1..=upload.parts).filter(|n| !upload.received.contains(n)).collect() };
        let mut sha256 = job.sha256.clone();
        let commit = format!("{}/{}/commit", uploads, seg(&upload.id));
        let mut hashing = hashing;
        // A commit names the parts the domain misses at most this often.
        for _ in 0..3 {
            let mut sending = futures_util::stream::iter(std::mem::take(&mut missing))
                .map(|n| self.send_part(&job, &upload, n, part_len(n)))
                .buffer_unordered(PARALLEL);
            while let Some(sent) = sending.next().await {
                sent?;
            }
            drop(sending);
            if let Some(hashing) = hashing.take() {
                let read = hashing.await.ok().and_then(|read| read.ok());
                match read {
                    Some((hasher, size)) if size == job.size => {
                        let said = hex(hasher);
                        self.change_job(&job.id, |job| job.sha256 = Some(said.clone()));
                        sha256 = Some(said);
                    }
                    // It could not be read through, or is another size now.
                    _ => return Err(self.start_over(&job, true).await),
                }
            }
            // Changed while it went: the parts are not one file's.
            if stat_pair(&local) != (job.size, job.mtime) {
                return Err(self.start_over(&job, true).await);
            }
            let mut body = aim.clone();
            body["sha256"] = json!(sha256);
            match self.asked("POST", &commit, Some(&body)).await {
                Ok(answer) => return self.committed(answer),
                Err(DriveError::Refused(refusal)) if refusal.code == "parts" => {
                    missing = serde_json::from_value(refusal.body["missing"].clone()).unwrap_or_default();
                    if missing.is_empty() {
                        return Err(Halt::Out(Outcome::Failed(refusal.error)));
                    }
                    let back: u64 = missing.iter().map(|n| part_len(*n)).sum();
                    self.change_job(&job.id, |job| job.sent = job.size.saturating_sub(back));
                }
                Err(e) if e.code() == Some("upload_gone") => return Err(self.start_over(&job, false).await),
                Err(e) => return Err(self.halt(e)),
            }
        }
        Err(Halt::Out(Outcome::Failed(format!("{} couldn't be uploaded: the domain kept missing parts of it. Try again.", job.name))))
    }

    fn upload_of(&self, answer: &Value) -> Result<DriveUpload, Halt> {
        serde_json::from_value(answer["upload"].clone()).map_err(|_| {
            Halt::Out(Outcome::Failed(self.describe(DriveError::Remote(RemoteError::Other(
                "The domain's answer about that upload was not what a Doklin worker sends. Try again.".to_string(),
            )))))
        })
    }

    fn committed(&self, answer: Value) -> Result<DriveCommitted, Halt> {
        serde_json::from_value(answer).map_err(|_| {
            Halt::Out(Outcome::Failed(
                "The domain's answer about that upload was not what a Doklin worker sends. Look in the folder before trying again."
                    .to_string(),
            ))
        })
    }

    /// Send part `n`, `len` bytes long: again after a pause when it did not
    /// land, and the run stalls when it still does not.
    async fn send_part(&self, job: &UploadJob, upload: &DriveUpload, n: u64, len: u64) -> Result<(), Halt> {
        let path = format!("{}/uploads/{}/parts/{}", d(&job.space), seg(&upload.id), n);
        let flying = lock(&self.queue).flying.clone();
        let mut pauses = PART_PAUSES.iter();
        loop {
            if let Err(stall) = self.bulk_leave().await {
                return Err(Halt::Out(Outcome::Stalled(stall, None)));
            }
            // This try's bytes in flight: taken back when it ends, landed or not.
            let mine = Arc::new(AtomicU64::new(0));
            let part = Part {
                path: PathBuf::from(&job.path),
                offset: (n - 1) * upload.part_bytes,
                len,
                sent: {
                    let (flying, mine) = (flying.clone(), mine.clone());
                    Arc::new(move |bytes| {
                        flying.fetch_add(bytes, Ordering::Relaxed);
                        mine.fetch_add(bytes, Ordering::Relaxed);
                    })
                },
            };
            // The bytes are told as they go, beside the request.
            let answer = {
                let put = self.wire.put_part(&path, part);
                tokio::pin!(put);
                loop {
                    tokio::select! {
                        answer = &mut put => break answer,
                        _ = tokio::time::sleep(Duration::from_millis(TOLD_EVERY_MS)) => self.tell_bytes(),
                    }
                }
            };
            flying.fetch_sub(mine.load(Ordering::Relaxed), Ordering::Relaxed);
            self.hear(&answer);
            match answer {
                Ok(_) => {
                    self.change_job(&job.id, |job| job.sent = (job.sent + len).min(job.size));
                    return Ok(());
                }
                Err(e) if e.code() == Some("upload_gone") => return Err(self.start_over(job, false).await),
                Err(e) if e.passing() => match pauses.next() {
                    Some(pause) => tokio::time::sleep(*pause).await,
                    None => return Err(Halt::Out(Outcome::Stalled(Stall::Offline, None))),
                },
                Err(e) if e.wait().is_some() => return Err(Halt::Out(Outcome::Stalled(Stall::Offline, e.wait()))),
                // A part of another length than the upload wants is refused:
                // the file is not what the upload was started for.
                Err(_) if stat_pair(Path::new(&job.path)) != (job.size, job.mtime) => {
                    return Err(self.start_over(job, true).await);
                }
                Err(DriveError::Refused(refusal)) => return Err(Halt::Out(Outcome::Failed(refusal.error))),
                Err(e) => return Err(Halt::Out(Outcome::Failed(self.describe(e)))),
            }
        }
    }
}

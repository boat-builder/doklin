//! Tagging an agent of one's own in a comment. The domain calls the agent
//! (cloud-worker/src/webhooks.ts); what calls is this device saying so, for
//! a comment its person just wrote (`cloud_agent_tag`), and never the
//! comment itself: an agent, or a teammate, can write an `@` and that name
//! too.
//!
//! The agent opens the thread the moment it is called, so it is called once
//! the comment is on the domain: the task looks after each pass whether what
//! this device last synced of the note's sidecar holds it
//! (`Engine::release_tags`). Until then the tag is owed, on disk, across a
//! quit and a day without a connection, and it follows its note by the
//! file's id. A comment deleted before it synced, or that no longer names
//! the agent, calls nobody.
//!
//! The domain answers once the agent's service has, which takes seconds: so
//! the call is made beside the task (`Desk::run`). What became of each tag is
//! the domain's to say; what it said is kept while the app runs, and with the
//! ones still owed here it is the line only this person sees under their
//! comment.
//!
//! A browser does the same over its own saves (src/web/agentTags.ts).

use std::collections::BTreeMap;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex};

use serde::{Deserialize, Serialize};
use serde_json::json;
use tokio::sync::{mpsc, Notify};

use super::engine::EngineCmd;
use super::located::Located;
use super::mentions::{fold_name, mentions_in};
use super::remote::{AgentTag, NewAgentTag, Remote, RemoteError};
use super::scan::{now_ms, read_json, write_json};
use super::status::{Events, EV_AGENT_TAGS};
use super::unit::lock;

/// The tags this device still owes the domain, beside the shared section's
/// state.
const TAGS_FILE: &str = "agent-tags.json";

/// How long a comment that is not in its note's sidecar is waited for: the
/// app says the tag before it has saved the note.
const UNWRITTEN_MS: u64 = 10 * 60 * 1000;

/// How long a tag the domain would not take is shown as not delivered.
const FAILED_MS: u64 = 24 * 3600 * 1000;

/// How often a tag is said to a domain that answers, and does not take it.
const TRIES: u8 = 3;

/// A tag the domain has not taken yet.
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
struct Owed {
    agent: String,
    /// The note, workspace-relative, where it was last seen.
    path: String,
    /// Its file's id, once a list carries it.
    #[serde(default)]
    file: Option<String>,
    thread: String,
    /// When the comment was written, in whole seconds as milliseconds: how a
    /// comment is told from the others of its thread.
    comment: u64,
    /// When the tag was made, or tried again.
    at: u64,
    #[serde(default)]
    tries: u8,
    #[serde(skip)]
    step: Step,
}

#[derive(Clone, Debug, Default, PartialEq)]
enum Step {
    /// Its comment is not on the domain yet, or was not when last looked.
    #[default]
    Waits,
    /// It is, and says this: the call is the desk's to make.
    Ready { space: String, said: String },
    /// The call is being made.
    Sent,
}

impl Owed {
    fn is(&self, agent: &str, thread: &str, comment: u64) -> bool {
        self.agent == agent && self.thread == thread && self.comment == comment
    }

    fn failed(&self) -> bool {
        self.tries >= TRIES
    }

    /// As the apps are told it.
    fn told(&self) -> AgentTag {
        AgentTag {
            agent: self.agent.clone(),
            thread: self.thread.clone(),
            comment: self.comment,
            state: if self.failed() { "failed" } else { "waiting" }.to_string(),
            why: None,
            at: self.at,
        }
    }
}

/// What a look at one owed tag found (`Engine::release_tags`).
pub(crate) enum Look {
    /// The comment is on the domain, in the note `file` of `space`, now at
    /// `path`, and names the agent.
    Synced { space: String, file: String, path: String, said: String },
    /// It is on its way there: here, and not synced yet. With the note's id
    /// when it has one.
    Here { file: Option<String>, path: String },
    /// This device's note says no such thing, or is gone.
    Nowhere,
}

/// What a look is given: which comment, and where.
pub(crate) struct Sought<'a> {
    pub agent: &'a str,
    pub path: &'a str,
    pub file: Option<&'a str>,
    pub thread: &'a str,
    pub comment: u64,
}

/// The tags of one workspace's person, as this device knows them.
pub(crate) struct Tags {
    owed: Vec<Owed>,
    file: PathBuf,
    /// What the domain last said of each note's, by the note's file id.
    known: BTreeMap<String, Vec<AgentTag>>,
    wake: Arc<Notify>,
}

impl Tags {
    pub(crate) fn new(state_dir: &Path) -> Self {
        let file = state_dir.join(TAGS_FILE);
        Tags { owed: read_json(&file).unwrap_or_default(), file, known: BTreeMap::new(), wake: Arc::new(Notify::new()) }
    }

    fn save(&self) {
        let _ = write_json(&self.file, &self.owed);
    }

    /// The app moved a note, or a folder with it, before a list carried it.
    pub(crate) fn moved(&mut self, from: &str, to: &str) {
        let mut any = false;
        for owed in &mut self.owed {
            let rest = match owed.path.strip_prefix(from) {
                Some(rest) if rest.is_empty() || rest.starts_with('/') => rest.to_string(),
                _ => continue,
            };
            owed.path = format!("{to}{rest}");
            any = true;
        }
        if any {
            self.save();
        }
    }

    /// Look at each tag that waits: one whose comment is on the domain is the
    /// desk's to say.
    pub(crate) fn release(&mut self, look: impl Fn(&Sought) -> Look) {
        if self.owed.is_empty() {
            return;
        }
        let was = self.owed.clone();
        let now = now_ms();
        self.owed.retain_mut(|owed| {
            let age = now.saturating_sub(owed.at);
            if owed.failed() {
                return age < FAILED_MS;
            }
            if owed.step != Step::Waits {
                return true;
            }
            let sought =
                Sought { agent: &owed.agent, path: &owed.path, file: owed.file.as_deref(), thread: &owed.thread, comment: owed.comment };
            match look(&sought) {
                Look::Synced { space, file, path, said } => {
                    (owed.file, owed.path) = (Some(file), path);
                    owed.step = Step::Ready { space, said };
                    true
                }
                Look::Here { file, path } => {
                    (owed.file, owed.path) = (file, path);
                    true
                }
                Look::Nowhere => age < UNWRITTEN_MS,
            }
        });
        if self.owed != was {
            self.save();
        }
        if self.owed.iter().any(|owed| matches!(owed.step, Step::Ready { .. })) {
            self.wake.notify_one();
        }
    }

    /// The tags on the note at `path`, `file` once it has an id: what the
    /// domain said, and over it what it was not told yet.
    fn on(&self, path: &str, file: Option<&str>) -> Vec<AgentTag> {
        let here = |owed: &&Owed| if owed.file.is_some() && file.is_some() { owed.file.as_deref() == file } else { owed.path == path };
        let owed: Vec<&Owed> = self.owed.iter().filter(here).collect();
        let known = file.and_then(|file| self.known.get(file)).into_iter().flatten();
        let known = known.filter(|tag| !owed.iter().any(|o| o.is(&tag.agent, &tag.thread, tag.comment)));
        owed.iter().map(|o| o.told()).chain(known.cloned()).collect()
    }
}

/// Whether a comment that says `body` names `agent`, called that now.
pub(crate) fn names_agent(body: &str, agent: &str) -> bool {
    let name = fold_name(agent);
    !mentions_in(body, [name.as_str()]).is_empty()
}

/// A comment's time as the tags have it: a sidecar and an app both write it
/// in milliseconds, and a note's own text in whole seconds.
pub(crate) fn whole_second(at: u64) -> u64 {
    at / 1000 * 1000
}

/// Where the tags of one workspace are said and read, beside its engine's
/// task.
pub(crate) struct Desk<R: Remote> {
    pub(crate) remote: Arc<R>,
    pub(crate) tags: Arc<Mutex<Tags>>,
    pub(crate) located: Arc<Mutex<Located>>,
    pub(crate) events: Arc<dyn Events>,
    /// The engine's: once it is stopped, nothing here is written down.
    pub(crate) stopped: Arc<AtomicBool>,
    pub(crate) root: String,
    /// The task, for what only it can do. None for an engine a test drives by
    /// hand.
    pub(crate) task: Option<mpsc::UnboundedSender<EngineCmd>>,
}

impl<R: Remote> Desk<R> {
    /// This person tagged `agent` in a comment of the note at `path`, or
    /// wants a tag that was not delivered tried again: it is owed until the
    /// domain has it. Answers the note's tags as they are now.
    pub(crate) fn tag(&self, path: &str, agent: &str, thread: &str, comment: u64) -> Vec<AgentTag> {
        let comment = whole_second(comment);
        let file = self.file_at(path).map(|(_, file)| file);
        {
            let mut tags = lock(&self.tags);
            tags.owed.retain(|owed| !owed.is(agent, thread, comment) || owed.step == Step::Sent);
            if !tags.owed.iter().any(|owed| owed.is(agent, thread, comment)) {
                tags.owed.push(Owed {
                    agent: agent.to_string(),
                    path: path.to_string(),
                    file: file.clone(),
                    thread: thread.to_string(),
                    comment,
                    at: now_ms(),
                    tries: 0,
                    step: Step::Waits,
                });
            }
            tags.save();
        }
        // It may be on the domain already: a tag tried again, or a pass that
        // was quicker than this.
        self.tell(EngineCmd::AgentTagged);
        lock(&self.tags).on(path, file.as_deref())
    }

    /// The tags on the note at `path`, asked of the domain. One that can't be
    /// asked leaves what this device knows.
    pub(crate) async fn on(&self, path: &str) -> Vec<AgentTag> {
        let at = self.file_at(path);
        if let Some((space, file)) = &at {
            match self.remote.agent_tags(space, file).await {
                Ok(told) => {
                    lock(&self.tags).known.insert(file.clone(), told);
                }
                Err(e) if e.about_this_device() => self.tell(EngineCmd::Heard(e)),
                Err(_) => {}
            }
        }
        lock(&self.tags).on(path, at.as_ref().map(|(_, file)| file.as_str()))
    }

    /// Make the calls as they come due, until the engine stops. One task a
    /// workspace runs this (`spawn_engine`).
    pub(crate) async fn run(self: Arc<Self>) {
        let wake = lock(&self.tags).wake.clone();
        while !self.stopped.load(Ordering::SeqCst) {
            self.deliver().await;
            wake.notified().await;
        }
    }

    /// The engine stopped: so does `run`.
    pub(crate) fn stop(&self) {
        lock(&self.tags).wake.notify_one();
    }

    /// As if each tag owed was made `ms` earlier.
    #[cfg(test)]
    pub(crate) fn age_for_test(&self, ms: u64) {
        for owed in &mut lock(&self.tags).owed {
            owed.at -= ms;
        }
    }

    /// Say every tag that is ready, at once: an agent whose service is slow
    /// keeps no other waiting.
    pub(crate) async fn deliver(&self) {
        let ready: Vec<(Owed, String, NewAgentTag)> = {
            let mut tags = lock(&self.tags);
            let ready = tags.owed.iter_mut().filter_map(|owed| {
                let (Step::Ready { space, said }, Some(file)) = (owed.step.clone(), owed.file.clone()) else { return None };
                owed.step = Step::Sent;
                let tag = NewAgentTag { space, file: file.clone(), thread: owed.thread.clone(), comment: owed.comment, said };
                Some((owed.clone(), file, tag))
            });
            ready.collect()
        };
        futures_util::future::join_all(ready.iter().map(|(owed, file, tag)| async move {
            let answer = self.remote.tag_agent(&owed.agent, tag).await;
            self.answered(owed, file, answer);
        }))
        .await;
    }

    fn answered(&self, sent: &Owed, file: &str, answer: Result<AgentTag, RemoteError>) {
        if self.stopped.load(Ordering::SeqCst) {
            return;
        }
        let tags = {
            let mut tags = lock(&self.tags);
            let same = |owed: &Owed| owed.is(&sent.agent, &sent.thread, sent.comment);
            match &answer {
                Ok(told) => {
                    tags.owed.retain(|owed| !same(owed));
                    let known = tags.known.entry(file.to_string()).or_default();
                    known.retain(|tag| (&tag.agent, &tag.thread, tag.comment) != (&told.agent, &told.thread, told.comment));
                    known.insert(0, told.clone());
                }
                Err(e) => {
                    // Not said, or not known to be: owed still. The domain
                    // calls an agent once for a tag, however often it is said.
                    let refused = !matches!(e, RemoteError::Offline(_) | RemoteError::CutOff) && !e.about_this_device();
                    for owed in tags.owed.iter_mut().filter(|owed| same(owed)) {
                        owed.step = Step::Waits;
                        owed.tries += u8::from(refused);
                    }
                }
            }
            tags.save();
            tags.on(&sent.path, Some(file))
        };
        if let Err(e) = answer {
            if e.about_this_device() {
                self.tell(EngineCmd::Heard(e));
            }
        }
        self.events.emit_json(EV_AGENT_TAGS, json!({ "root": self.root, "path": sent.path, "tags": tags }));
    }

    /// The section and the id of the note at `path`, workspace-relative.
    fn file_at(&self, path: &str) -> Option<(String, String)> {
        lock(&self.located).file_at(path)
    }

    fn tell(&self, cmd: EngineCmd) {
        if let Some(task) = &self.task {
            let _ = task.send(cmd);
        }
    }
}

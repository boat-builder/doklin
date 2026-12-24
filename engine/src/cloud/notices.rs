//! What a device knows of its person's notifications, where the app's list
//! reads and marks them without the engine's task (`cloud_notifications`,
//! `cloud_notifications_read`). The task can be in a pass or a poll for
//! seconds — at launch its first contact and full pass, and whenever the app
//! comes to the front — and a list it answered waited all of that out before
//! its own request even went. So the task writes down between its turns what
//! a row is named with (`Naming`), as it writes down where each file is
//! (`located.rs`), and the list asks the domain itself and names its rows
//! from those two. The count the domain last said and what this device has
//! shown are kept here, for both.
//!
//! What only the task can do is handed to it: the directory a stranger had
//! the list ask for (`EngineCmd::Met`), and what the domain said of this
//! device (`EngineCmd::Heard`).
//!
//! The list is never blank while the domain is asked: the newest page this
//! device last read is kept, on disk, and shown the moment the list opens
//! (`List::held`), named as this device has things then. The domain's
//! answer, a round trip later, replaces it in place.

use std::collections::{BTreeMap, BTreeSet};
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex};

use tokio::sync::mpsc;
use tokio::time::Instant;

use super::engine::EngineCmd;
use super::located::Located;
use super::manifest::Unread;
use super::remote::{NotificationKind, NotificationRecord, NotificationsPage, Remote, RemoteError};
use super::scan::{read_json, write_json};
use super::space::split_name;
use super::status::{emit_statuses, Events, Notification, NotificationDrive, Notifications, StatusTable};
use super::unit::lock;

/// The newest notification this device has shown (`Shown`), beside the
/// shared section's state.
const NOTIFIED_FILE: &str = "notified.json";

/// The newest page of the list this device last read (`Held`), beside
/// `NOTIFIED_FILE`.
const HELD_FILE: &str = "notifications.json";

/// The newest notification this device has shown its person, by when it was
/// written: a banner is only ever for one newer. Kept across restarts, so
/// nothing is shown twice; a device with none has shown nothing yet, and its
/// first poll shows none.
#[derive(Clone, Copy, Debug, PartialEq, serde::Serialize, serde::Deserialize)]
struct Shown {
    at: u64,
}

/// The newest page of the list as this device last read it, kept across
/// restarts: what the list shows the moment it opens, while it reads the
/// page again (`List::held`). The domain's rows as they came, named when
/// they are shown, as this device has things then; and what each one's
/// actor was called when it was read, which names them until the directory
/// is heard — at launch, not before the task's first contact.
#[derive(Clone, Debug, Default, PartialEq, serde::Serialize, serde::Deserialize)]
struct Held {
    rows: Vec<NotificationRecord>,
    /// How many were unread, as the page said, and since a mark made here.
    unread: u32,
    next: Option<String>,
    /// Actor id → what they were called.
    people: BTreeMap<String, String>,
}

/// A section as a row names it.
#[derive(Clone, Debug, PartialEq)]
pub(crate) struct Section {
    /// In words: `Library`, `My files`, or what a private library or a
    /// share is called.
    pub name: String,
    /// It is a private library.
    pub library: bool,
    /// Where its own item is on this device, workspace-relative, and whether
    /// that is a folder: a shared document's file, else the section's
    /// folder. None while it is not here.
    pub item: Option<(String, bool)>,
}

/// What a row is named with.
#[derive(Clone, Debug, Default)]
pub(crate) struct Naming {
    /// Who is who: a person's or an agent's id → what they are called.
    pub people: BTreeMap<String, String>,
    /// When that directory was heard: a newer one replaces it, never an
    /// older one.
    pub heard: Option<Instant>,
    /// Every section this device holds or a poll listed, by id, as the task
    /// last wrote them down.
    pub sections: BTreeMap<String, Section>,
}

/// What a device knows of its person's notifications.
pub(crate) struct Notices {
    /// What is unread, as the domain last said: a poll, a page read, a mark
    /// made.
    unread: Unread,
    /// When the newest notification this device has shown was written. None
    /// until its first poll that could say.
    shown: Option<u64>,
    /// Where `shown` is kept.
    shown_file: PathBuf,
    /// The newest page the list last read. None until this device has read
    /// one.
    held: Option<Held>,
    /// Where `held` is kept.
    held_file: PathBuf,
    /// Who did something this person was told of, whom the directory asked
    /// for then did not name: asked about once a run (`strangers`).
    unnamed: BTreeSet<String>,
    naming: Naming,
}

impl Notices {
    /// As the device left them: what it showed, and the page it last read,
    /// are kept in `state_dir`.
    pub(crate) fn new(state_dir: &Path) -> Self {
        let shown_file = state_dir.join(NOTIFIED_FILE);
        let shown = read_json::<Shown>(&shown_file).map(|shown| shown.at);
        let held_file = state_dir.join(HELD_FILE);
        let held = read_json::<Held>(&held_file);
        Notices {
            unread: Unread::default(),
            shown,
            shown_file,
            held,
            held_file,
            unnamed: BTreeSet::new(),
            naming: Naming::default(),
        }
    }

    pub(crate) fn unread(&self) -> Unread {
        self.unread
    }

    /// The count a poll said. True when it moved.
    pub(crate) fn set_unread(&mut self, now: Unread) -> bool {
        let moved = now != self.unread;
        self.unread = now;
        moved
    }

    /// The domain said how many are unread outside a poll: a page read, or
    /// a mark made. `newest` is the newest unread one's time where the
    /// answer showed it; with none unread there is none. True when the count
    /// moved.
    pub(crate) fn hear_unread(&mut self, unread: u32, newest: Option<u64>) -> bool {
        let latest = if unread == 0 { 0 } else { newest.unwrap_or(self.unread.latest) };
        self.set_unread(Unread { unread, latest })
    }

    pub(crate) fn shown(&self) -> Option<u64> {
        self.shown
    }

    /// This device has shown its person everything written up to `at`, and
    /// never less than it had: the list and a poll's banners both move it.
    pub(crate) fn show_up_to(&mut self, at: u64) {
        let at = self.shown.map_or(at, |was| was.max(at));
        if self.shown == Some(at) {
            return;
        }
        self.shown = Some(at);
        let _ = write_json(&self.shown_file, &Shown { at });
    }

    /// The newest page was read: the list shows it at once from now on. Its
    /// actors are called what the directory calls them now, or one it does
    /// not name what the page held before called them.
    pub(crate) fn hold(&mut self, page: &NotificationsPage) {
        let people = page
            .notifications
            .iter()
            .filter_map(|row| {
                let name = self.naming.people.get(&row.actor).or_else(|| self.held.as_ref()?.people.get(&row.actor))?;
                Some((row.actor.clone(), name.clone()))
            })
            .collect();
        self.keep(Held { rows: page.notifications.clone(), unread: page.unread, next: page.next.clone(), people });
    }

    /// These were marked read — with none named, every one — and `unread`
    /// are left: the held page says so too.
    pub(crate) fn held_read(&mut self, ids: Option<&[String]>, unread: u32) {
        let Some(mut held) = self.held.clone() else { return };
        for row in &mut held.rows {
            if ids.is_none_or(|ids| ids.contains(&row.id)) {
                row.read = true;
            }
        }
        held.unread = unread;
        self.keep(held);
    }

    fn keep(&mut self, held: Held) {
        if self.held.as_ref() == Some(&held) {
            return;
        }
        let _ = write_json(&self.held_file, &held);
        self.held = Some(held);
    }

    /// The page held, and what its rows are named with: the directory as
    /// heard, and for an actor it does not name, what the page was read
    /// with.
    fn held(&self) -> Option<(Held, Naming)> {
        let held = self.held.clone()?;
        let mut naming = self.naming();
        for (actor, name) in &held.people {
            naming.people.entry(actor.clone()).or_insert_with(|| name.clone());
        }
        Some((held, naming))
    }

    /// What a row is named with now.
    pub(crate) fn naming(&self) -> Naming {
        self.naming.clone()
    }

    /// The sections as the task last wrote them down.
    pub(crate) fn name_sections(&mut self, sections: BTreeMap<String, Section>) {
        if sections != self.naming.sections {
            self.naming.sections = sections;
        }
    }

    /// The directory, heard at `heard`: it names from now on, unless a newer
    /// one was heard first.
    pub(crate) fn met(&mut self, people: BTreeMap<String, String>, heard: Instant) {
        if self.naming.heard.is_some_and(|was| was > heard) {
            return;
        }
        self.naming.people = people;
        self.naming.heard = Some(heard);
    }

    /// The actors of `actors` this device cannot name, and has not asked
    /// about since it started: whom to ask the directory for.
    pub(crate) fn strangers<'a>(&self, actors: impl IntoIterator<Item = &'a str>) -> BTreeSet<String> {
        actors
            .into_iter()
            .filter(|actor| !self.naming.people.contains_key(*actor) && !self.unnamed.contains(*actor))
            .map(str::to_string)
            .collect()
    }

    /// The directory was asked for `asked`: whoever it did not name is not
    /// asked about again while the app runs.
    pub(crate) fn asked_about(&mut self, asked: BTreeSet<String>) {
        let unnamed: Vec<String> = asked.into_iter().filter(|actor| !self.naming.people.contains_key(actor)).collect();
        self.unnamed.extend(unnamed);
    }
}

/// A notification as the apps are told it: the domain's row, which holds
/// ids alone, with what it is about named as this device has it now — off
/// what its task last wrote down, asking the domain nothing, as a link is
/// followed (`Located::find`). Something shared is its share, wherever that
/// sits here — a private library its folder; a mention is its document, in
/// whichever section it is now. What is not here yet has no path, and a
/// document no name: the row says its section until a pass has brought it.
/// A private library left with nobody is not here at all, and is named by
/// the row itself. None for a kind this app does not know. A mention on a
/// Drive file, and a person tag of one, are named by the row: "Sherin
/// mentioned you on logo.svg", "Sherin made you Owner of “logo.svg”"
/// (`notificationText`, `onFile`, cloud-worker/src/notificationWords.ts).
/// So is a Drive share, which the poll never lists: "Sherin shared
/// “logo.svg” with you", opening in the Drive. A browser names one the same
/// way (`named`, src/web/workspace.ts): change both. An integration that
/// stopped, and an agent that is not called any more, are about no place at
/// all: each opens its own page (`integration_text`, `webhook_text`).
pub(crate) fn named(naming: &Naming, located: &Located, row: &NotificationRecord) -> Option<Notification> {
    let kind = row.kind()?;
    let section = naming.sections.get(&row.space);
    let library = section.is_some_and(|section| section.library);
    // A mention in a comment on a Drive file, or a person tag of one: its
    // `file` a `d-` id, its name the worker's (docs/drive.md,
    // *Comments* and *Tags, descriptions and search*).
    let on_file = matches!(kind, NotificationKind::Mention | NotificationKind::Tagged)
        && row.file.as_deref().is_some_and(super::link::is_drive_file);
    let drive_share = kind == NotificationKind::Shared && row.drive.is_some();
    let drive = (on_file || drive_share).then(|| NotificationDrive {
        space: row.space.clone(),
        file: row.file.clone().filter(|file| super::link::is_drive_file(file)),
    });
    let (name, path, dir) = match kind {
        _ if drive.is_some() => (row.name.clone(), None, false),
        NotificationKind::Unowned => (row.name.clone(), None, false),
        NotificationKind::Integration | NotificationKind::Webhook => (None, None, false),
        NotificationKind::Shared => {
            let item = section.and_then(|section| section.item.clone());
            let dir = item.as_ref().is_some_and(|(_, dir)| *dir);
            (section.map(|section| section.name.clone()), item.map(|(path, _)| path), dir)
        }
        NotificationKind::Mention | NotificationKind::Tagged | NotificationKind::Answered => {
            let path = row.file.as_deref().and_then(|file| located.find(Some(&row.space), file));
            let name = path.as_deref().map(|path| split_name(path.rsplit('/').next().unwrap_or(path)).0.to_string());
            (name, path, false)
        }
    };
    let by = naming.people.get(&row.actor).cloned().unwrap_or_else(|| row.actor.clone());
    let nowhere = matches!(kind, NotificationKind::Integration | NotificationKind::Webhook);
    let section = section.filter(|_| !nowhere).map(|section| section.name.clone());
    // A `tagged` one says its tag; the worker always gives one.
    let made = row.tag.as_deref().map_or_else(|| "named you on".to_string(), |tag| format!("made you {tag} of"));
    let text = match (kind, &name, &section) {
        (NotificationKind::Integration, _, _) => integration_text(&by, row.trouble.as_deref()),
        (NotificationKind::Webhook, _, _) => webhook_text(&by, row.trouble.as_deref()),
        (NotificationKind::Tagged, Some(name), _) if on_file => format!("{by} {made} “{name}”"),
        (NotificationKind::Tagged, None, Some(section)) if on_file => format!("{by} {made} a file in {section}"),
        (NotificationKind::Tagged, None, None) if on_file => format!("{by} {made} a file"),
        (_, Some(name), _) if on_file => format!("{by} mentioned you on {name}"),
        (_, None, Some(section)) if on_file => format!("{by} mentioned you on a file in {section}"),
        (_, None, None) if on_file => format!("{by} mentioned you on a file"),
        (NotificationKind::Shared, Some(name), _) if library => format!("{by} added you to “{name}”"),
        (NotificationKind::Shared, Some(name), _) => format!("{by} shared “{name}” with you"),
        (NotificationKind::Unowned, Some(name), _) => format!("“{name}” has nobody in it now: {by} was removed"),
        (NotificationKind::Unowned, None, _) => format!("A private library has nobody in it now: {by} was removed"),
        (NotificationKind::Shared, None, _) => format!("{by} shared something with you"),
        (NotificationKind::Mention, Some(name), _) => format!("{by} mentioned you in “{name}”"),
        (NotificationKind::Mention, None, Some(section)) => format!("{by} mentioned you in a document in {section}"),
        (NotificationKind::Mention, None, None) => format!("{by} mentioned you in a document"),
        (NotificationKind::Tagged, Some(name), _) => format!("{by} {made} “{name}”"),
        (NotificationKind::Tagged, None, Some(section)) => format!("{by} {made} a document in {section}"),
        (NotificationKind::Tagged, None, None) => format!("{by} {made} a document"),
        (NotificationKind::Answered, Some(name), _) => format!("{by} answered you in “{name}”"),
        (NotificationKind::Answered, None, Some(section)) => format!("{by} answered you in a document in {section}"),
        (NotificationKind::Answered, None, None) => format!("{by} answered you in a document"),
    };
    Some(Notification {
        id: row.id.clone(),
        kind,
        actor: row.actor.clone(),
        by,
        text,
        name,
        path,
        dir,
        section,
        library: library || kind == NotificationKind::Unowned,
        drive,
        at: row.at,
        read: row.read,
    })
}

/// What an integration that stopped says: why nothing arrives, and what its
/// person does about it. The browser and the worker say the same
/// (`integrationText`, cloud-worker/src/notificationWords.ts): change both.
fn integration_text(service: &str, trouble: Option<&str>) -> String {
    match trouble {
        Some("key") => format!("{service} no longer accepts your API key, so nothing new arrives. Paste a new key"),
        Some("signin") => format!("{service} signed you out, so nothing new arrives. Sign in again"),
        Some("down") => format!("{service} hasn't answered for a day, so nothing new arrives. Doklin keeps trying"),
        Some("folder") => format!("The folder {service} puts your notes in can't be opened. Choose another one"),
        Some("full") => format!("The folder {service} puts your notes in is full. Choose another one"),
        _ => format!("{service} stopped bringing in your notes for a while"),
    }
}

/// What an agent that is not called any more says: why, and what its person
/// does about it. The browser and the worker say the same (`webhookText`,
/// cloud-worker/src/notificationWords.ts): change both.
fn webhook_text(agent: &str, trouble: Option<&str>) -> String {
    match trouble {
        Some("limit") => format!("Calls to {agent} about files are paused: there were as many today as you allow"),
        Some("unreachable") => format!("{agent} can't be reached, so calls to it about files are paused"),
        Some("key") => format!("The key for {agent} was refused, so calls to it are paused. Paste a new one"),
        Some("folder") => format!("You can't open a folder {agent} is called about any more. Choose another one"),
        _ => format!("Calls to {agent} are paused"),
    }
}

/// Every row of `rows` named, as `named` names one.
pub(crate) fn all_named<'a>(
    notices: &Mutex<Notices>,
    located: &Mutex<Located>,
    rows: impl IntoIterator<Item = &'a NotificationRecord>,
) -> Vec<Notification> {
    let naming = lock(notices).naming();
    let located = lock(located);
    rows.into_iter().filter_map(|row| named(&naming, &located, row)).collect()
}

/// The list of one workspace, read and marked beside its engine's task:
/// what `cloud_notifications` and `cloud_notifications_read` answer with.
pub(crate) struct List<R: Remote> {
    pub(crate) remote: Arc<R>,
    pub(crate) notices: Arc<Mutex<Notices>>,
    pub(crate) located: Arc<Mutex<Located>>,
    pub(crate) statuses: StatusTable,
    pub(crate) events: Arc<dyn Events>,
    /// The engine's: once it is stopped, nothing here is written down.
    pub(crate) stopped: Arc<AtomicBool>,
    /// The workspace's folder, as the status table keys it.
    pub(crate) root: String,
    pub(crate) domain: String,
    /// The task, for what only it can do. None for an engine a test drives
    /// by hand.
    pub(crate) task: Option<mpsc::UnboundedSender<EngineCmd>>,
}

impl<R: Remote> List<R> {
    /// The newest page this device last read, each row named as it has
    /// things now, at once and asking the domain nothing: what the list
    /// shows the moment it opens, while `page` reads it again. None before
    /// this device has read one.
    pub(crate) fn held(&self) -> Option<Notifications> {
        let (held, naming) = lock(&self.notices).held()?;
        let located = lock(&self.located);
        Some(Notifications {
            items: held.rows.iter().filter_map(|row| named(&naming, &located, row)).collect(),
            unread: held.unread,
            next: held.next,
        })
    }

    /// One page of what this person was told, newest first — the newest, or
    /// the one a page's `next` leads to — each row named. The newest page
    /// read is this device showing it: nothing in it is then shown as new
    /// (`Engine::show_new`). It is also what the list shows the next time it
    /// opens (`held`).
    pub(crate) async fn page(&self, before: Option<&str>) -> Result<Notifications, String> {
        let page = self.remote.notifications(before).await.map_err(|e| self.failed(e))?;
        if !self.stopped.load(Ordering::SeqCst) {
            if before.is_none() {
                lock(&self.notices).show_up_to(page.notifications.first().map_or(0, |n| n.at));
            }
            let newest_unread = page.notifications.iter().find(|n| !n.read).map(|n| n.at);
            self.heard_unread(page.unread, newest_unread.filter(|_| before.is_none()));
        }
        self.learn_actors(&page.notifications).await;
        if before.is_none() && !self.stopped.load(Ordering::SeqCst) {
            lock(&self.notices).hold(&page);
        }
        Ok(Notifications {
            items: all_named(&self.notices, &self.located, &page.notifications),
            unread: page.unread,
            next: page.next,
        })
    }

    /// Mark these read — or, with none named, every one this person is
    /// shown — for this person on every device of theirs. The status has the
    /// count at once. Answers how many are unread.
    pub(crate) async fn read(&self, ids: Option<&[String]>) -> Result<u32, String> {
        if ids.is_some_and(|ids| ids.is_empty()) {
            return Ok(lock(&self.notices).unread().unread);
        }
        let unread = self.remote.read_notifications(ids).await.map_err(|e| self.failed(e))?;
        if !self.stopped.load(Ordering::SeqCst) {
            self.heard_unread(unread, None);
            lock(&self.notices).held_read(ids, unread);
        }
        Ok(unread)
    }

    /// The domain said how many are unread: the status says so at once.
    /// Under the status table's lock, which is where the task reads the
    /// count for its own status (`Engine::refresh_status`): neither then
    /// writes over the other with an older one.
    fn heard_unread(&self, unread: u32, newest: Option<u64>) {
        let moved = {
            let mut table = lock(&self.statuses);
            let mut notices = lock(&self.notices);
            let moved = notices.hear_unread(unread, newest);
            let now = notices.unread();
            match table.get_mut(&self.root) {
                Some(status) if moved => {
                    status.notifications = now;
                    true
                }
                _ => false,
            }
        };
        if moved {
            emit_statuses(self.events.as_ref(), &self.statuses);
        }
    }

    /// Ask who an actor of `rows` is when this device has no name for them:
    /// a person invited, or an agent added, since its task last asked. A
    /// notification is a sentence that says who, so this does not wait out
    /// `DIRECTORY_MIN_GAP` as a stranger in a list does; an id the answer
    /// does not name is asked about once a run, never once a page. The task
    /// is handed the answer, which is the directory it names everyone else
    /// with. The task does the same for a banner (`Engine::learn_actors`),
    /// and a browser too (`learnActors`, src/web/workspace.ts): change all
    /// three.
    async fn learn_actors(&self, rows: &[NotificationRecord]) {
        let strangers = lock(&self.notices).strangers(rows.iter().map(|row| row.actor.as_str()));
        if strangers.is_empty() {
            return;
        }
        match self.remote.meta().await {
            Ok(meta) => {
                let heard = Instant::now();
                {
                    let mut notices = lock(&self.notices);
                    notices.met(meta.names(), heard);
                    notices.asked_about(strangers);
                }
                self.tell(EngineCmd::Met(Box::new(meta), heard));
            }
            Err(e) => {
                if e.about_this_device() {
                    self.tell(EngineCmd::Heard(e));
                }
            }
        }
    }

    /// A failed call, in a sentence. What it says of this device is the
    /// status as well, whichever request heard it: the task is told.
    fn failed(&self, e: RemoteError) -> String {
        let words = match &e {
            // Only a worker from before notifications has no such route.
            RemoteError::NotFound => format!("{} has no notifications yet: its worker needs an update first.", self.domain),
            other => super::flows::describe(&self.domain, other.clone().into()),
        };
        if e.about_this_device() {
            self.tell(EngineCmd::Heard(e));
        }
        words
    }

    fn tell(&self, cmd: EngineCmd) {
        if let Some(task) = &self.task {
            let _ = task.send(cmd);
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn what_was_shown_only_moves_forward_and_is_kept() {
        let dir = tempfile::tempdir().unwrap();
        let mut notices = Notices::new(dir.path());
        assert_eq!(notices.shown(), None, "a device that never showed anything");
        notices.show_up_to(20);
        notices.show_up_to(10);
        assert_eq!(notices.shown(), Some(20), "a page read after a newer banner moves nothing back");
        assert_eq!(Notices::new(dir.path()).shown(), Some(20), "kept across a restart");
    }

    fn row(id: &str, actor: &str, at: u64) -> NotificationRecord {
        NotificationRecord {
            id: id.into(),
            kind: "shared".into(),
            actor: actor.into(),
            space: "s-1".into(),
            file: None,
            name: None,
            tag: None,
            drive: None,
            trouble: None,
            at,
            read: false,
        }
    }

    #[test]
    fn the_page_last_read_is_kept_with_what_its_actors_were_called() {
        let dir = tempfile::tempdir().unwrap();
        let mut notices = Notices::new(dir.path());
        assert!(notices.held().is_none(), "nothing read yet");
        notices.met(BTreeMap::from([("m-cy".to_string(), "Cy".to_string())]), Instant::now());
        let page = NotificationsPage { notifications: vec![row("n-2", "m-cy", 20), row("n-1", "m-dee", 10)], unread: 2, next: Some("n-1".into()) };
        notices.hold(&page);
        notices.held_read(Some(&["n-2".to_string()]), 1);

        // Restarted: the directory is not heard yet.
        let mut again = Notices::new(dir.path());
        let (held, naming) = again.held().expect("kept across a restart");
        assert_eq!(held.rows.iter().map(|r| (r.id.as_str(), r.read)).collect::<Vec<_>>(), [("n-2", true), ("n-1", false)]);
        assert_eq!((held.unread, held.next.as_deref()), (1, Some("n-1")));
        assert_eq!(naming.people.get("m-cy").map(String::as_str), Some("Cy"), "called what they were when it was read");
        assert_eq!(naming.people.get("m-dee"), None, "nobody could name her then");

        // A page read before the directory is heard keeps the names it had;
        // the directory, once heard, names first.
        again.hold(&NotificationsPage { notifications: vec![row("n-3", "m-cy", 30)], unread: 1, next: None });
        assert_eq!(again.held().unwrap().1.people.get("m-cy").map(String::as_str), Some("Cy"));
        again.met(BTreeMap::from([("m-cy".to_string(), "Cy Twombly".to_string())]), Instant::now());
        assert_eq!(again.held().unwrap().1.people.get("m-cy").map(String::as_str), Some("Cy Twombly"));
        again.held_read(None, 0);
        let (held, _) = Notices::new(dir.path()).held().unwrap();
        assert!(held.rows.iter().all(|r| r.read) && held.unread == 0, "every one marked");
    }

    #[test]
    fn an_older_directory_never_replaces_a_newer_one() {
        let dir = tempfile::tempdir().unwrap();
        let mut notices = Notices::new(dir.path());
        let earlier = Instant::now();
        let later = earlier + std::time::Duration::from_secs(1);
        notices.met(BTreeMap::from([("m-cy".to_string(), "Cy".to_string())]), later);
        notices.met(BTreeMap::new(), earlier);
        assert_eq!(notices.strangers(["m-cy", "m-dee"]), BTreeSet::from(["m-dee".to_string()]));
        notices.asked_about(BTreeSet::from(["m-dee".to_string()]));
        assert!(notices.strangers(["m-dee"]).is_empty(), "asked about once a run");
    }
}

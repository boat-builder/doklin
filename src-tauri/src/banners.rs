//! macOS-only: the Mac's own banners, for what this person was told while no
//! window of the workspace was in front. The engine says so (`cloud-notified`
//! with `front: false`, handed here by `MacHost::emit`); with a window in
//! front the app says it itself, in a toast (src/App.tsx), and nothing is
//! posted here. A Mac that shows no banners hears neither
//! (`cloud_set_banners`).
//!
//! A notification is one banner, by its row's id, so one told again replaces
//! itself; more than `EACH_MOST` at once are one line. A banner carries its
//! workspace's folder as its thread, and the notification itself, as the
//! engine wrote it, in its `userInfo`. Choosing one brings the workspace's
//! window forward (external_open.rs), and the window opens the notification
//! as its row in the list would: read from then on, and what it is about
//! opened. The one line for many shows the list.
//!
//! Posted through `UNUserNotificationCenter`, with the Mac's default sound,
//! which asks the person once, the first time a banner would show. An app run outside a bundle (`tauri dev`)
//! has no notification center, and posts nothing.

use std::path::Path;
use std::sync::OnceLock;

use block2::{DynBlock, RcBlock};
use objc2::rc::Retained;
use objc2::runtime::{Bool, ProtocolObject};
use objc2::{define_class, msg_send, AnyThread};
use objc2_foundation::{NSBundle, NSDictionary, NSError, NSObject, NSObjectProtocol, NSString};
use objc2_user_notifications::{
    UNAuthorizationOptions, UNMutableNotificationContent, UNNotification, UNNotificationContent,
    UNNotificationPresentationOptions, UNNotificationRequest, UNNotificationResponse, UNNotificationSound,
    UNUserNotificationCenter, UNUserNotificationCenterDelegate,
};
use serde::Deserialize;
use tauri::AppHandle;

use crate::engine::try_core;
use crate::external_open::{self, Show};

/// How many notifications at once are each a banner; past it, one line says
/// how many (`NOTIFIED_EACH`, src/cloud.ts: change both).
const EACH_MOST: usize = 3;

/// What the one line for many is posted as, in place of a row's id.
const MANY_ID: &str = "doklin-new";

/// Where a banner's `userInfo` holds its notification, as JSON text. Of what
/// is posted, macOS hands back to a banner chosen its id, its thread and its
/// `userInfo`; `targetContentIdentifier` is iOS-only and comes back empty.
const ITEM_KEY: &str = "item";

/// The app, for a banner chosen: the notification center calls a delegate
/// that was handed nothing else.
static APP: OnceLock<AppHandle> = OnceLock::new();

/// `cloud-notified`, as much of it as a banner needs (`EV_NOTIFIED`,
/// engine/src/cloud/status.rs).
#[derive(Deserialize)]
struct Notified {
    root: String,
    /// Each as the engine wrote it (`CloudNotification`, src/cloud.ts): a
    /// banner carries it whole, for the window to open.
    items: Vec<serde_json::Value>,
    front: bool,
}

/// As much of a notification as its banner says.
#[derive(Deserialize)]
struct Told {
    id: String,
    text: String,
}

/// One banner to post.
#[derive(Debug, PartialEq)]
struct Banner {
    id: String,
    body: String,
    /// The workspace's folder.
    root: String,
    /// The notification, as JSON text; None for the one line for many.
    item: Option<String>,
}

/// That one line (`newNotifications`, src/cloud.ts: change both).
fn many(count: usize) -> String {
    format!("{count} new notifications")
}

/// The banners for what a `cloud-notified` told, oldest first so the newest
/// ends on top; none when a window of the workspace is in front.
fn banners(told: Notified) -> Vec<Banner> {
    if told.front {
        return Vec::new();
    }
    let root = told.root;
    if told.items.len() > EACH_MOST {
        return vec![Banner { id: MANY_ID.to_string(), body: many(told.items.len()), root, item: None }];
    }
    told.items
        .into_iter()
        .rev()
        .filter_map(|item| {
            let said = Told::deserialize(&item).ok()?;
            Some(Banner { id: said.id, body: said.text, root: root.clone(), item: Some(item.to_string()) })
        })
        .collect()
}

/// Whether this process is an app in a bundle: only then is there a
/// notification center to ask for (asking without one raises). By where the
/// app is, not by its identifier: a development build has its Info.plist
/// embedded, and so an identifier, and still no bundle.
fn bundled() -> bool {
    NSBundle::mainBundle().bundlePath().to_string().ends_with(".app")
}

/// Called once from the app's setup, on the main thread: banners chosen from
/// here on, and ones still in Notification Center from before a relaunch,
/// come to this app.
pub(crate) fn init(app: &AppHandle) {
    if !bundled() || APP.set(app.clone()).is_err() {
        return;
    }
    let delegate = Delegate::new();
    UNUserNotificationCenter::currentNotificationCenter().setDelegate(Some(ProtocolObject::from_ref(&*delegate)));
    // The center holds its delegate weakly, and this one is for the app's
    // whole life.
    std::mem::forget(delegate);
}

/// The engine told this person something (`cloud-notified`): post it, unless
/// a window of the workspace is in front. Never blocks the engine: the
/// posting is done on a thread of its own.
pub(crate) fn notified(app: &AppHandle, payload: &serde_json::Value) {
    let Ok(told) = serde_json::from_value::<Notified>(payload.clone()) else { return };
    let root = told.root.clone();
    let banners = banners(told);
    if banners.is_empty() || !bundled() {
        return;
    }
    let app = app.clone();
    tauri::async_runtime::spawn_blocking(move || post(workspace_name(&app, &root), banners));
}

/// What the workspace is called: a banner's title. Its folder's name until
/// the engine can say.
fn workspace_name(app: &AppHandle, root: &str) -> String {
    try_core(app)
        .and_then(|core| doklin_engine::cloud::cloud_status(&core).ok())
        .and_then(|statuses| statuses.into_iter().find(|s| s.root == root).map(|s| s.name))
        .filter(|name| !name.is_empty())
        .unwrap_or_else(|| Path::new(root).file_name().map(|n| n.to_string_lossy().to_string()).unwrap_or_default())
}

/// Ask macOS whether banners may show (it asks the person the first time,
/// and answers from what they said after that), and post these if so.
fn post(title: String, banners: Vec<Banner>) {
    let allowed = RcBlock::new(move |granted: Bool, _error: *mut NSError| {
        if !granted.as_bool() {
            return;
        }
        let center = UNUserNotificationCenter::currentNotificationCenter();
        for banner in &banners {
            let request = UNNotificationRequest::requestWithIdentifier_content_trigger(
                &NSString::from_str(&banner.id),
                &content(&title, banner),
                None,
            );
            center.addNotificationRequest_withCompletionHandler(&request, None);
        }
    });
    UNUserNotificationCenter::currentNotificationCenter().requestAuthorizationWithOptions_completionHandler(
        UNAuthorizationOptions::Alert | UNAuthorizationOptions::Sound,
        &allowed,
    );
}

/// What a banner is posted as: titled with the workspace's name, with the
/// default sound (the person can turn it off for Doklin in System
/// Settings), threaded by its folder, and its notification in `userInfo`.
fn content(title: &str, banner: &Banner) -> Retained<UNMutableNotificationContent> {
    let content = UNMutableNotificationContent::new();
    content.setTitle(&NSString::from_str(title));
    content.setBody(&NSString::from_str(&banner.body));
    content.setSound(Some(&UNNotificationSound::defaultSound()));
    content.setThreadIdentifier(&NSString::from_str(&banner.root));
    if let Some(item) = &banner.item {
        let info = NSDictionary::<NSString, NSString>::from_retained_objects(
            &[&*NSString::from_str(ITEM_KEY)],
            &[NSString::from_str(item)],
        );
        // SAFETY: `userInfo` is a dictionary of property-list objects, and
        // strings keyed by strings are.
        unsafe { content.setUserInfo(&Retained::cast_unchecked::<NSDictionary>(info)) };
    }
    content
}

/// What a banner chosen asks its workspace's window to show: the
/// notification it said, or the list where it said none of its own (the
/// one line for many).
fn chosen_show(content: &UNNotificationContent) -> Show {
    let root = content.threadIdentifier().to_string();
    let item = content
        .userInfo()
        .objectForKey(&NSString::from_str(ITEM_KEY))
        .and_then(|item| item.downcast::<NSString>().ok())
        .and_then(|item| serde_json::from_str(&item.to_string()).ok());
    match item {
        Some(item) => Show::notification(root, item),
        None => Show::notifications(root),
    }
}

/// A banner was chosen: its workspace's window comes forward and opens it.
fn chosen(show: Show) {
    let Some(app) = APP.get() else { return };
    // Windows are made and brought forward on the main thread.
    let handle = app.clone();
    let _ = app.run_on_main_thread(move || external_open::show_chosen(&handle, show));
}

define_class!(
    // SAFETY: `NSObject` has no subclassing requirements, and `Delegate` has
    // no `Drop`.
    #[unsafe(super(NSObject))]
    #[name = "DoklinBannerDelegate"]
    struct Delegate;

    unsafe impl NSObjectProtocol for Delegate {}

    unsafe impl UNUserNotificationCenterDelegate for Delegate {
        /// A banner is shown while the app itself is in front too: the
        /// window in front is then another workspace's, or none.
        #[unsafe(method(userNotificationCenter:willPresentNotification:withCompletionHandler:))]
        fn will_present(
            &self,
            _center: &UNUserNotificationCenter,
            _notification: &UNNotification,
            done: &DynBlock<dyn Fn(UNNotificationPresentationOptions)>,
        ) {
            done.call((UNNotificationPresentationOptions::Banner | UNNotificationPresentationOptions::List,));
        }

        #[unsafe(method(userNotificationCenter:didReceiveNotificationResponse:withCompletionHandler:))]
        fn did_receive(
            &self,
            _center: &UNUserNotificationCenter,
            response: &UNNotificationResponse,
            done: &DynBlock<dyn Fn()>,
        ) {
            chosen(chosen_show(&response.notification().request().content()));
            done.call(());
        }
    }
);

impl Delegate {
    fn new() -> Retained<Self> {
        let this = Self::alloc().set_ivars(());
        // SAFETY: `NSObject`'s `init`, on a freshly allocated object.
        unsafe { msg_send![super(this), init] }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn told(count: usize, front: bool) -> Notified {
        Notified {
            root: "/Users/a/Acme".into(),
            items: (0..count)
                .map(|n| {
                    serde_json::json!({
                        "id": format!("n-{n}"),
                        "text": format!("Maya shared “Plan {n}” with you"),
                        "path": (n != 1).then(|| format!("Shared with me/Plan {n}")),
                    })
                })
                .collect(),
            front,
        }
    }

    fn item(banner: &Banner) -> serde_json::Value {
        serde_json::from_str(banner.item.as_deref().expect("a banner of its own carries its notification")).unwrap()
    }

    #[test]
    fn a_build_run_outside_a_bundle_asks_for_no_notification_center() {
        assert!(!bundled(), "a test binary is no app: nothing here may reach for the center");
    }

    /// The class is made when it is first used, and the runtime checks each
    /// method against the protocol's then: a signature the notification
    /// center could not call fails here, not in a running app.
    #[test]
    fn the_delegate_answers_what_the_notification_center_calls() {
        let delegate = Delegate::new();
        assert!(delegate.respondsToSelector(objc2::sel!(userNotificationCenter:willPresentNotification:withCompletionHandler:)));
        assert!(delegate
            .respondsToSelector(objc2::sel!(userNotificationCenter:didReceiveNotificationResponse:withCompletionHandler:)));
        let _: &ProtocolObject<dyn UNUserNotificationCenterDelegate> = ProtocolObject::from_ref(&*delegate);
    }

    #[test]
    fn a_window_in_front_posts_nothing() {
        assert!(banners(told(2, true)).is_empty());
    }

    #[test]
    fn a_few_are_a_banner_each_and_the_newest_ends_on_top() {
        let posted = banners(told(3, false));
        assert_eq!(posted.iter().map(|b| b.id.as_str()).collect::<Vec<_>>(), ["n-2", "n-1", "n-0"]);
        assert_eq!(posted[2].body, "Maya shared “Plan 0” with you");
        assert_eq!(item(&posted[2]), told(3, false).items[0]);
        assert!(posted.iter().all(|b| b.root == "/Users/a/Acme"));
    }

    #[test]
    fn many_at_once_are_one_line() {
        let posted = banners(told(4, false));
        assert_eq!(
            posted,
            [Banner { id: MANY_ID.into(), body: "4 new notifications".into(), root: "/Users/a/Acme".into(), item: None }]
        );
    }

    /// What macOS keeps of a banner is checked by hand, on a bundled build:
    /// this is only that what is posted reads back.
    #[test]
    fn a_banner_chosen_asks_for_what_it_said() {
        for banner in banners(told(3, false)) {
            assert!(content("Acme", &banner).sound().is_some(), "a banner plays the default sound");
            assert_eq!(
                chosen_show(&content("Acme", &banner)),
                Show::notification("/Users/a/Acme".into(), item(&banner))
            );
        }
        let many = &banners(told(4, false))[0];
        assert_eq!(chosen_show(&content("Acme", many)), Show::notifications("/Users/a/Acme".into()));
    }

    #[test]
    fn the_event_is_read_as_the_engine_writes_it() {
        let payload = serde_json::json!({
            "root": "/Users/a/Acme",
            "front": false,
            "items": [{
                "id": "n-1", "kind": "mention", "actor": "m-1", "by": "Maya", "text": "Maya mentioned you in “Launch”",
                "name": "Launch", "path": "Library/Launch.md", "dir": false, "section": "Library", "at": 5, "read": false,
            }],
        });
        let posted = banners(serde_json::from_value(payload.clone()).unwrap());
        assert_eq!(posted.len(), 1);
        assert_eq!(posted[0].body, "Maya mentioned you in “Launch”");
        assert_eq!(item(&posted[0]), payload["items"][0], "the window is handed the notification whole");
    }
}

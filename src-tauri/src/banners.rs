//! macOS-only: the Mac's own banners, for what this person was told while no
//! window of the workspace was in front. The engine says so (`cloud-notified`
//! with `front: false`, handed here by `MacHost::emit`); with a window in
//! front the app says it itself, in a toast (src/App.tsx), and nothing is
//! posted here. A Mac that shows no banners hears neither
//! (`cloud_set_banners`).
//!
//! A notification is one banner, by its row's id, so one told again replaces
//! itself; more than `EACH_MOST` at once are one line. A banner carries its
//! workspace's folder as its thread and, where what it is about is on this
//! Mac, that path as its target. Choosing one marks its row read and opens
//! the target the way every open from outside goes (external_open.rs): the
//! workspace's window forward, a document in its tab, a folder shown in the
//! tree. With no target the window shows its Notifications list.
//!
//! Posted through `UNUserNotificationCenter`, which asks the person once, the
//! first time a banner would show. An app run outside a bundle (`tauri dev`)
//! has no notification center, and posts nothing.

use std::path::Path;
use std::sync::OnceLock;

use block2::{DynBlock, RcBlock};
use objc2::rc::Retained;
use objc2::runtime::{Bool, ProtocolObject};
use objc2::{define_class, msg_send, AnyThread};
use objc2_foundation::{NSBundle, NSError, NSObject, NSObjectProtocol, NSString};
use objc2_user_notifications::{
    UNAuthorizationOptions, UNMutableNotificationContent, UNNotification, UNNotificationPresentationOptions,
    UNNotificationRequest, UNNotificationResponse, UNUserNotificationCenter, UNUserNotificationCenterDelegate,
};
use serde::Deserialize;
use tauri::AppHandle;

use crate::engine::try_core;
use crate::external_open;

/// How many notifications at once are each a banner; past it, one line says
/// how many (`NOTIFIED_EACH`, src/cloud.ts: change both).
const EACH_MOST: usize = 3;

/// What the one line for many is posted as, in place of a row's id.
const MANY_ID: &str = "doklin-new";

/// The app, for a banner chosen: the notification center calls a delegate
/// that was handed nothing else.
static APP: OnceLock<AppHandle> = OnceLock::new();

/// `cloud-notified`, as much of it as a banner needs (`EV_NOTIFIED`,
/// engine/src/cloud/status.rs).
#[derive(Deserialize)]
struct Notified {
    root: String,
    items: Vec<Told>,
    front: bool,
}

#[derive(Deserialize)]
struct Told {
    id: String,
    text: String,
    path: Option<String>,
}

/// One banner to post.
#[derive(Debug, PartialEq)]
struct Banner {
    id: String,
    body: String,
    /// The workspace's folder.
    root: String,
    /// What choosing it opens, as an absolute path; None for the list.
    target: Option<String>,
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
        return vec![Banner { id: MANY_ID.to_string(), body: many(told.items.len()), root, target: None }];
    }
    told.items
        .into_iter()
        .rev()
        .map(|item| Banner {
            id: item.id,
            body: item.text,
            target: item.path.map(|path| Path::new(&root).join(path).to_string_lossy().to_string()),
            root: root.clone(),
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
            let content = UNMutableNotificationContent::new();
            content.setTitle(&NSString::from_str(&title));
            content.setBody(&NSString::from_str(&banner.body));
            content.setThreadIdentifier(&NSString::from_str(&banner.root));
            if let Some(target) = &banner.target {
                content.setTargetContentIdentifier(Some(&NSString::from_str(target)));
            }
            let request = UNNotificationRequest::requestWithIdentifier_content_trigger(
                &NSString::from_str(&banner.id),
                &content,
                None,
            );
            center.addNotificationRequest_withCompletionHandler(&request, None);
        }
    });
    UNUserNotificationCenter::currentNotificationCenter()
        .requestAuthorizationWithOptions_completionHandler(UNAuthorizationOptions::Alert, &allowed);
}

/// A banner was chosen: its row is read, and what it is about opens in its
/// workspace's window.
fn chosen(id: String, root: String, target: Option<String>) {
    let Some(app) = APP.get() else { return };
    if id != MANY_ID {
        if let Some(core) = try_core(app) {
            let root = root.clone();
            tauri::async_runtime::spawn(async move {
                let _ = doklin_engine::cloud::cloud_notifications_read(&core, root, Some(vec![id])).await;
            });
        }
    }
    // Windows are made and brought forward on the main thread.
    let handle = app.clone();
    let _ = app.run_on_main_thread(move || external_open::show_chosen(&handle, root, target));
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
            let request = response.notification().request();
            let content = request.content();
            chosen(
                request.identifier().to_string(),
                content.threadIdentifier().to_string(),
                content.targetContentIdentifier().map(|target| target.to_string()),
            );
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
                .map(|n| Told {
                    id: format!("n-{n}"),
                    text: format!("Maya shared “Plan {n}” with you"),
                    path: (n != 1).then(|| format!("Shared with me/Plan {n}")),
                })
                .collect(),
            front,
        }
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
        assert_eq!(posted[2].target.as_deref(), Some("/Users/a/Acme/Shared with me/Plan 0"));
        assert_eq!(posted[1].target, None, "what is not on this Mac yet opens the list");
        assert!(posted.iter().all(|b| b.root == "/Users/a/Acme"));
    }

    #[test]
    fn many_at_once_are_one_line() {
        let posted = banners(told(4, false));
        assert_eq!(
            posted,
            [Banner { id: MANY_ID.into(), body: "4 new notifications".into(), root: "/Users/a/Acme".into(), target: None }]
        );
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
        let posted = banners(serde_json::from_value(payload).unwrap());
        assert_eq!(posted.len(), 1);
        assert_eq!(posted[0].target.as_deref(), Some("/Users/a/Acme/Library/Launch.md"));
    }
}

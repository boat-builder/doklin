//! A Drive file's link, end to end (docs/drive.md, *Links*): `doklin
//! drive` takes one wherever it names a file, and the version it pins where
//! a version is asked for; a document's command refuses one, and a Drive
//! command a document's, each naming the command that takes it, before
//! anything is asked of the domain. A rename's links are written to the end.

mod common;

use common::{doklin, home, login_answer_with, refusal, Fake};
use serde_json::{json, Value};

fn logged_in(name: &str, script: Vec<(u16, &'static str, String)>) -> (std::path::PathBuf, Fake) {
    let home = home(&format!("drive-links-{}", name));
    let mut all = vec![(201, "", login_answer_with(5000, &["read", "edit"]))];
    all.extend(script);
    let worker = Fake::serve(all);
    let login = doklin(&home, &["login", &worker.endpoint, "dkla-TEST"]);
    assert_eq!(login.status.code(), Some(0), "{}", String::from_utf8_lossy(&login.stderr));
    (home, worker)
}

/// The request line of each request the worker was sent after the login.
fn asked(worker: &Fake) -> Vec<String> {
    worker.heads()[1..].iter().map(|head| head.lines().next().unwrap_or("").trim_end_matches(" http/1.1").to_string()).collect()
}

/// A link to `file` on the fake's domain, pinned to `v` when there is one.
fn link(worker: &Fake, file: &str, v: Option<u64>) -> String {
    let pinned = v.map(|v| format!("&v={}", v)).unwrap_or_default();
    format!("https://doklin.cc/open#d={}&w=w-0a1b2c3d4e5f&s=t-1a2b3c4d&f={}{}", worker.domain().replace(':', "%3A"), file, pinned)
}

#[test]
fn a_link_of_the_other_kind_is_exit_2_naming_the_command_that_takes_it_and_nothing_is_asked() {
    let (home, worker) = logged_in("other-kind", vec![]);
    let drive = link(&worker, "d-0123456789ab", None);
    let doc = link(&worker, "f-0123456789ab", None);

    let read = doklin(&home, &["read", &drive]);
    assert_eq!(read.status.code(), Some(2));
    assert_eq!(
        refusal(&read)["error"],
        "That link is to a file of the Drive, not a document. Say doklin drive get <link> (doklin help drive)."
    );
    let info = doklin(&home, &["info", &drive]);
    assert_eq!(refusal(&info)["error"], "That link is to a file of the Drive, not a document. Say doklin drive info <link> (doklin help drive).");

    let get = doklin(&home, &["drive", "get", &doc]);
    assert_eq!(get.status.code(), Some(2));
    assert_eq!(refusal(&get)["error"], "That link is to a document, not a file of the Drive. Say doklin read <link> (doklin help).");
    let versions = doklin(&home, &["drive", "versions", &doc]);
    assert_eq!(refusal(&versions)["error"], "That link is to a document, not a file of the Drive. Say doklin info <link> (doklin help).");
    assert!(asked(&worker).is_empty(), "{:?}", asked(&worker));
    let _ = std::fs::remove_dir_all(&home);
}

#[test]
fn a_drive_command_takes_a_file_s_link_and_the_version_it_pins() {
    let info = json!({
        "file": { "id": "d-0123456789ab", "path": "Founders/Brand/logo.svg", "version": 5, "size": 3, "type": "svg", "byName": "Maya", "at": 1, "createdAt": 1, "createdByName": "Maya", "thumb": { "state": "self" } },
        "versions": [],
        "usedIn": [{ "path": "Founders/Plan" }],
        "usedInMore": true,
        "links": [],
        "link": "https://doklin.cc/open#d=x&w=w-0a1b2c3d4e5f&s=t-1a2b3c4d&f=d-0123456789ab&v=2"
    });
    let (home, worker) = logged_in(
        "follow",
        vec![
            (200, "", json!({ "path": "Founders/Brand/logo.svg", "drive": true }).to_string()),
            (200, "", info.to_string()),
            (200, "", json!({ "path": "Founders/Brand/logo.svg", "drive": true, "version": 2 }).to_string()),
            (200, "", info.to_string()),
            (404, "", json!({ "error": "there is no page at that link this agent can open — it was deleted, or it is somewhere this agent cannot see" }).to_string()),
        ],
    );
    let out = doklin(&home, &["drive", "info", &link(&worker, "d-0123456789ab", None)]);
    assert_eq!(out.status.code(), Some(0), "{}", String::from_utf8_lossy(&out.stderr));
    let v: Value = serde_json::from_slice(&out.stdout).unwrap();
    assert_eq!(v["usedIn"], json!([{ "path": "Founders/Plan" }]));

    // `drive link` asks for a version: the one the link pins.
    let pinned = doklin(&home, &["drive", "link", &link(&worker, "d-0123456789ab", Some(2))]);
    assert_eq!(pinned.status.code(), Some(0), "{}", String::from_utf8_lossy(&pinned.stderr));
    let pinned: Value = serde_json::from_slice(&pinned.stdout).unwrap();
    assert_eq!((&pinned["link"], &pinned["version"]), (&info["link"], &json!(2)));

    let gone = doklin(&home, &["drive", "info", &link(&worker, "d-0123456789ab", None)]);
    assert_eq!(gone.status.code(), Some(3), "{}", String::from_utf8_lossy(&gone.stderr));
    assert_eq!(
        asked(&worker),
        [
            "get /api/agent/find?workspace=w-0a1b2c3d4e5f&space=t-1a2b3c4d&file=d-0123456789ab",
            "get /api/agent/drive/info?path=founders%2fbrand%2flogo.svg",
            "get /api/agent/find?workspace=w-0a1b2c3d4e5f&space=t-1a2b3c4d&file=d-0123456789ab&v=2",
            "get /api/agent/drive/info?path=founders%2fbrand%2flogo.svg&v=2",
            "get /api/agent/find?workspace=w-0a1b2c3d4e5f&space=t-1a2b3c4d&file=d-0123456789ab",
        ]
    );
    let _ = std::fs::remove_dir_all(&home);
}

#[test]
fn a_rename_s_links_are_written_to_the_end() {
    let (home, worker) = logged_in(
        "rename",
        vec![
            (
                200,
                "",
                json!({ "kind": "file", "from": "Library/Brand/mark.svg", "to": "Library/Brand/logo.svg", "id": "d-0123456789ab", "links": { "rewritten": 7, "left": 3, "next": "/f-0000000007" } })
                    .to_string(),
            ),
            (200, "", json!({ "rewritten": 3, "left": 0, "skipped": 1 }).to_string()),
        ],
    );
    let out = doklin(&home, &["drive", "mv", "Library/Brand/mark.svg", "Library/Brand/logo.svg"]);
    assert_eq!(out.status.code(), Some(0), "{}", String::from_utf8_lossy(&out.stderr));
    let v: Value = serde_json::from_slice(&out.stdout).unwrap();
    assert_eq!(v["links"], json!({ "rewritten": 10, "left": 0, "skipped": 1 }));
    assert_eq!(asked(&worker), ["post /api/agent/drive/move", "post /api/agent/links"]);
    let sent: Value = serde_json::from_str(&worker.bodies()[2]).unwrap();
    assert_eq!(
        sent,
        json!({ "file": "d-0123456789ab", "from": "Library/Brand/mark.svg", "to": "Library/Brand/logo.svg", "after": "/f-0000000007" })
    );
    let _ = std::fs::remove_dir_all(&home);
}

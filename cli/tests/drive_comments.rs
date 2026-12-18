//! A Drive file's comments, end to end (docs/drive-plan.md, *Comments*):
//! `doklin drive comments`, `comment`, `reply` and `resolve` ask the
//! worker's `drive/comments` routes with the file's path, pass its answer on
//! as it came, send `dryRun` for `--dry-run`, and say a refusal as one
//! sentence with doklin's exit code. A command that cannot be asked is
//! refused before anything is sent.

mod common;

use common::{doklin, home, login_answer_with, refusal, Fake};
use serde_json::{json, Value};

fn logged_in(name: &str, script: Vec<(u16, &'static str, String)>) -> (std::path::PathBuf, Fake) {
    let home = home(&format!("drive-comments-{}", name));
    let mut all = vec![(201, "", login_answer_with(5000, &["read", "comment"]))];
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

/// The JSON body of the `n`th request after the login.
fn sent(worker: &Fake, n: usize) -> Value {
    serde_json::from_str(&worker.bodies()[n + 1]).unwrap()
}

fn ok(out: &std::process::Output) -> Value {
    assert_eq!(out.status.code(), Some(0), "{}", String::from_utf8_lossy(&out.stderr));
    serde_json::from_slice(&out.stdout).unwrap()
}

#[test]
fn threads_are_read_and_written_by_the_file_s_path() {
    let threads = json!({
        "path": "Library/Brand/logo.svg",
        "threads": [
            { "id": "c-0a1b2c3d4e5f", "version": 3, "comments": [{ "id": "c-0a1b2c3d4e5f", "by": "p-1", "byName": "Maya", "at": 1, "body": "Final blue?" }] },
            { "id": "c-0a1b2c3d4e60", "version": 4, "resolved": { "by": "p-2", "byName": "Sherin", "at": 2 }, "comments": [] }
        ]
    });
    let started = json!({ "path": "Library/Brand/logo.svg", "thread": "c-0a1b2c3d4e61", "comment": "c-0a1b2c3d4e61", "version": 5, "mentions": ["Maya"], "newMentions": ["Maya"], "notMentions": [{ "name": "Sam", "why": "nobody in this workspace has that name" }] });
    let would = json!({ "dryRun": true, "path": "Library/Brand/logo.svg", "version": 5 });
    let answered = json!({ "path": "Library/Brand/logo.svg", "thread": "c-0a1b2c3d4e5f", "comment": "c-0a1b2c3d4e62", "version": 5 });
    let resolved = json!({ "path": "Library/Brand/logo.svg", "thread": "c-0a1b2c3d4e5f" });
    let (home, worker) = logged_in(
        "routes",
        vec![
            (200, "", threads.to_string()),
            (201, "", started.to_string()),
            (200, "", would.to_string()),
            (201, "", answered.to_string()),
            (200, "", resolved.to_string()),
            (200, "", resolved.to_string()),
        ],
    );
    let p = "Library/Brand/logo.svg";
    assert_eq!(ok(&doklin(&home, &["drive", "comments", p])), threads);
    assert_eq!(ok(&doklin(&home, &["drive", "comment", p, "-m", "Is this @Maya's? @Sam"])), started);
    assert_eq!(ok(&doklin(&home, &["drive", "comment", p, "-m", "Draft?", "--dry-run"])), would);
    assert_eq!(ok(&doklin(&home, &["drive", "reply", p, "c-0a1b2c3d4e5f", "-m", "Yes."])), answered);
    assert_eq!(ok(&doklin(&home, &["drive", "resolve", p, "c-0a1b2c3d4e5f"])), resolved);
    assert_eq!(ok(&doklin(&home, &["drive", "resolve", p, "c-0a1b2c3d4e5f", "--reopen", "--dry-run"])), resolved);
    assert_eq!(
        asked(&worker),
        [
            "get /api/agent/drive/comments?path=library%2fbrand%2flogo.svg",
            "post /api/agent/drive/comments",
            "post /api/agent/drive/comments",
            "post /api/agent/drive/comments",
            "post /api/agent/drive/comments/resolve",
            "post /api/agent/drive/comments/resolve",
        ]
    );
    assert_eq!(sent(&worker, 1), json!({ "path": p, "body": "Is this @Maya's? @Sam" }));
    assert_eq!(sent(&worker, 2), json!({ "path": p, "body": "Draft?", "dryRun": true }));
    assert_eq!(sent(&worker, 3), json!({ "path": p, "thread": "c-0a1b2c3d4e5f", "body": "Yes." }));
    assert_eq!(sent(&worker, 4), json!({ "path": p, "thread": "c-0a1b2c3d4e5f", "resolved": true }));
    assert_eq!(sent(&worker, 5), json!({ "path": p, "thread": "c-0a1b2c3d4e5f", "resolved": false, "dryRun": true }));
    let _ = std::fs::remove_dir_all(&home);
}

#[test]
fn a_refusal_is_one_sentence_with_doklin_s_exit() {
    let (home, worker) = logged_in(
        "refusals",
        vec![
            (404, "", json!({ "error": "There is no thread c-0a1b2c3d4e5f on Library/a.pdf." }).to_string()),
            (403, "", json!({ "error": "This agent may not comment. Its person can let it in the Doklin app.", "need": "comment", "scopes": ["read"] }).to_string()),
            (400, "", json!({ "error": "A comment is at most 10,000 characters." }).to_string()),
        ],
    );
    let gone = doklin(&home, &["drive", "resolve", "Library/a.pdf", "c-0a1b2c3d4e5f"]);
    assert_eq!(gone.status.code(), Some(3));
    assert_eq!(refusal(&gone)["error"], "There is no thread c-0a1b2c3d4e5f on Library/a.pdf.");
    let barred = doklin(&home, &["drive", "comment", "Library/a.pdf", "-m", "Hi"]);
    assert_eq!(barred.status.code(), Some(4));
    assert_eq!(refusal(&barred)["error"], "This agent may not comment. Its person can let it in the Doklin app.");
    let long = doklin(&home, &["drive", "reply", "Library/a.pdf", "c-0a1b2c3d4e5f", "-m", "x"]);
    assert_eq!(long.status.code(), Some(2));
    assert_eq!(refusal(&long)["error"], "A comment is at most 10,000 characters.");
    assert_eq!(asked(&worker).len(), 3);
    let _ = std::fs::remove_dir_all(&home);
}

#[test]
fn what_cannot_be_asked_is_exit_2_and_nothing_is_sent() {
    let (home, worker) = logged_in("usage", vec![]);
    let no_body = doklin(&home, &["drive", "comment", "Library/a.pdf"]);
    assert_eq!(no_body.status.code(), Some(2));
    assert_eq!(refusal(&no_body)["error"], "say the comment with -m \"…\"");
    let no_thread = doklin(&home, &["drive", "reply", "Library/a.pdf", "-m", "Yes."]);
    assert_eq!(no_thread.status.code(), Some(2));
    assert_eq!(refusal(&no_thread)["error"], "say which thread — doklin drive reply <file> <thread> -m \"…\"");
    let extra = doklin(&home, &["drive", "resolve", "Library/a.pdf", "c-0a1b2c3d4e5f", "now"]);
    assert_eq!(extra.status.code(), Some(2));
    let doc = format!("https://doklin.cc/open#d={}&w=w-0a1b2c3d4e5f&s=t-1a2b3c4d&f=f-0123456789ab", worker.domain().replace(':', "%3A"));
    let other = doklin(&home, &["drive", "comments", &doc]);
    assert_eq!(other.status.code(), Some(2));
    assert_eq!(refusal(&other)["error"], "That link is to a document, not a file of the Drive. Say doklin comments <link> (doklin help).");
    assert!(asked(&worker).is_empty(), "{:?}", asked(&worker));
    let _ = std::fs::remove_dir_all(&home);
}

#[test]
fn a_file_s_link_names_the_file() {
    let (home, worker) = logged_in(
        "link",
        vec![
            (200, "", json!({ "path": "Founders/Deck/cover.png", "drive": true }).to_string()),
            (200, "", json!({ "path": "Founders/Deck/cover.png", "threads": [] }).to_string()),
        ],
    );
    let link = format!("https://doklin.cc/open#d={}&w=w-0a1b2c3d4e5f&s=t-1a2b3c4d&f=d-0123456789ab", worker.domain().replace(':', "%3A"));
    ok(&doklin(&home, &["drive", "comments", &link]));
    assert_eq!(
        asked(&worker),
        [
            "get /api/agent/find?workspace=w-0a1b2c3d4e5f&space=t-1a2b3c4d&file=d-0123456789ab",
            "get /api/agent/drive/comments?path=founders%2fdeck%2fcover.png",
        ]
    );
    let _ = std::fs::remove_dir_all(&home);
}

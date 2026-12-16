//! Tags, end to end: what `doklin tags`, `doklin tag` and `--where` send, and
//! what a worker from before tags is told — exit 7, never a listing that
//! quietly ignored the filter.

mod common;

use common::{doklin, doklin_with, home, login_answer_with, refusal, Fake};
use serde_json::{json, Value};

fn logged_in(name: &str, script: Vec<(u16, &'static str, String)>) -> (std::path::PathBuf, Fake) {
    let home = home(&format!("tags-{}", name));
    let mut all = vec![(201, "", login_answer_with(5000, &["read", "edit"]))];
    all.extend(script);
    let worker = Fake::serve(all);
    let login = doklin(&home, &["login", &worker.endpoint, "dkla-TEST"]);
    assert_eq!(login.status.code(), Some(0), "{}", String::from_utf8_lossy(&login.stderr));
    (home, worker)
}

/// A body with the day it was sent on taken out: this machine's day, 2026-12-20's shape.
fn sent_on_a_day(mut body: Value) -> Value {
    let today = body.as_object_mut().and_then(|b| b.remove("today")).unwrap_or_else(|| panic!("no today in {}", body));
    let today = today.as_str().unwrap_or_default();
    assert!(today.len() == 10 && today.as_bytes()[4] == b'-' && today.as_bytes()[7] == b'-', "{}", today);
    body
}

fn answer(out: &std::process::Output) -> Value {
    serde_json::from_slice(&out.stdout).unwrap_or_else(|_| panic!("not JSON: {}", String::from_utf8_lossy(&out.stdout)))
}

#[test]
fn where_narrows_ls_and_search_and_a_worker_from_before_tags_is_exit_7() {
    let narrowed = json!({
        "dir": "Library",
        "folders": [],
        "where": [{ "name": "status", "value": "Doing" }],
        "documents": [{ "path": "Library/a", "md": { "rev": 1 }, "tags": [{ "name": "status", "value": "Doing", "known": true }] }]
    });
    let (home, worker) = logged_in(
        "where",
        vec![
            (200, "", narrowed.to_string()),
            (200, "", json!({ "dir": "Library", "folders": [], "documents": [] }).to_string()),
            (200, "", json!({ "query": "", "dir": "", "where": [{ "name": "status", "value": null }], "results": [], "total": 0 }).to_string()),
            (200, "", json!({ "query": "", "dir": "", "results": [], "total": 0 }).to_string()),
            (200, "", json!({ "query": "", "dir": "", "where": [{ "name": "edited", "value": "2026-12-16" }], "results": [], "total": 0 }).to_string()),
            (200, "", json!({ "query": "", "dir": "", "where": [{ "name": "edited", "value": "2026-12-16" }], "results": [], "total": 0 }).to_string()),
        ],
    );

    let out = doklin(&home, &["ls", "Library", "--where", "status=Doing", "--where", "priority"]);
    assert_eq!(out.status.code(), Some(0), "{}", String::from_utf8_lossy(&out.stderr));
    assert_eq!(answer(&out), narrowed, "the worker's answer, as it came");
    let sent = &worker.heads()[1];
    assert!(sent.starts_with("get /api/agent/tree?dir=library&where=status%3adoing&where=priority&today=2"), "{}", sent);

    let old = doklin(&home, &["ls", "Library", "--where", "status=Doing"]);
    assert_eq!(old.status.code(), Some(7), "a listing that says nothing of the filter is from before tags");
    assert!(refusal(&old)["error"].as_str().unwrap().contains("is too old for this command"));

    let only = doklin(&home, &["search", "--where", "status"]);
    assert_eq!(only.status.code(), Some(0), "{}", String::from_utf8_lossy(&only.stderr));
    assert!(worker.heads()[3].starts_with("get /api/agent/search?q=&where=status&today=2"), "{}", worker.heads()[3]);
    assert_eq!(doklin(&home, &["search", "--where", "status"]).status.code(), Some(7));

    // Refused before anything is sent.
    for bad in [&["ls", "--where", "status="][..], &["ls", "--where", "=Doing"], &["search"]] {
        assert_eq!(doklin(&home, bad).status.code(), Some(2), "{:?}", bad);
    }
    assert_eq!(worker.heads().len(), 5);

    // A day against Created or Edited is the whole day where this machine
    // is: its zone goes with the day, when the zone has a name.
    let zoned = doklin_with(&home, &["search", "--where", "edited=today"], &[("TZ", "Asia/Kolkata")]);
    assert_eq!(zoned.status.code(), Some(0), "{}", String::from_utf8_lossy(&zoned.stderr));
    assert!(worker.heads()[5].contains("&zone=asia%2fkolkata "), "{}", worker.heads()[5]);
    let ruled = doklin_with(&home, &["search", "--where", "edited=today"], &[("TZ", "IST-5:30")]);
    assert_eq!(ruled.status.code(), Some(0), "{}", String::from_utf8_lossy(&ruled.stderr));
    assert!(!worker.heads()[6].contains("zone="), "a zone with no name is not sent: {}", worker.heads()[6]);
    let _ = std::fs::remove_dir_all(&home);
}

#[test]
fn tag_sends_each_value_or_a_removal_and_tags_asks_for_the_list() {
    let list = json!({ "tags": [{ "name": "status", "values": ["Todo", "Done"], "desc": "Where it stands." }] });
    let set = json!({ "path": "Library/a", "version": "md", "rev": 3, "tags": [{ "name": "status", "value": "Done", "known": true }] });
    let (home, worker) = logged_in(
        "set",
        vec![
            (200, "", list.to_string()),
            (200, "", set.to_string()),
            (200, "", json!({ "path": "Library/a", "version": "md", "rev": 4, "tags": [], "written": false }).to_string()),
            (404, "", json!({ "error": "not found" }).to_string()),
        ],
    );

    let out = doklin(&home, &["tags"]);
    assert_eq!(out.status.code(), Some(0));
    assert_eq!(answer(&out), list);
    assert!(worker.heads()[1].starts_with("get /api/agent/tags "));

    let out = doklin(&home, &["tag", "Library/a", "status=Done", "Due date = Monday", "priority="]);
    assert_eq!(out.status.code(), Some(0), "{}", String::from_utf8_lossy(&out.stderr));
    assert_eq!(answer(&out), set);
    assert!(worker.heads()[2].starts_with("post /api/agent/tag "));
    let body: Value = serde_json::from_str(&worker.bodies()[2]).unwrap();
    assert_eq!(
        sent_on_a_day(body),
        json!({ "path": "Library/a", "set": { "status": "Done", "Due date": "Monday", "priority": null }, "dryRun": false })
    );

    assert_eq!(doklin(&home, &["tag", "Library/a", "status=", "--dry-run"]).status.code(), Some(0));
    let body: Value = serde_json::from_str(&worker.bodies()[3]).unwrap();
    assert_eq!(sent_on_a_day(body), json!({ "path": "Library/a", "set": { "status": null }, "dryRun": true }));

    // Refused before anything is sent: no tags, or a word that is no tag and value.
    for bad in [&["tag", "Library/a"][..], &["tag", "Library/a", "status"], &["tag", "Library/a", "=Done"], &["tag"]] {
        let out = doklin(&home, bad);
        assert_eq!(out.status.code(), Some(2), "{:?}", bad);
    }
    assert_eq!(worker.heads().len(), 4);

    // A worker from before tags has no such route.
    let old = doklin(&home, &["tags"]);
    assert_eq!(old.status.code(), Some(7));
    let _ = std::fs::remove_dir_all(&home);
}

#[test]
fn tags_add_sends_the_tag_and_its_values_and_a_worker_from_before_it_is_exit_7() {
    let added = json!({ "tag": { "name": "status", "values": ["Todo", "Done", "Blocked"] }, "added": ["Blocked"] });
    let made = json!({ "tag": { "name": "Due date", "values": ["This week"] }, "added": ["This week"], "created": true, "written": false });
    let (home, worker) = logged_in(
        "add",
        vec![
            (200, "", added.to_string()),
            (200, "", made.to_string()),
            (405, "", json!({ "error": "method not allowed" }).to_string()),
        ],
    );

    let out = doklin(&home, &["tags", "add", "status", "Blocked"]);
    assert_eq!(out.status.code(), Some(0), "{}", String::from_utf8_lossy(&out.stderr));
    assert_eq!(answer(&out), added);
    assert!(worker.heads()[1].starts_with("post /api/agent/tags "), "{}", worker.heads()[1]);
    let body: Value = serde_json::from_str(&worker.bodies()[1]).unwrap();
    assert_eq!(body, json!({ "name": "status", "values": ["Blocked"], "dryRun": false }));

    assert_eq!(doklin(&home, &["tags", "add", "Due date", "This week", "--dry-run"]).status.code(), Some(0));
    let body: Value = serde_json::from_str(&worker.bodies()[2]).unwrap();
    assert_eq!(body, json!({ "name": "Due date", "values": ["This week"], "dryRun": true }));

    // Refused before anything is sent: no tag, no value, or no such thing to do.
    for bad in [&["tags", "add"][..], &["tags", "add", "status"], &["tags", "rename", "status"]] {
        assert_eq!(doklin(&home, bad).status.code(), Some(2), "{:?}", bad);
    }
    assert_eq!(worker.heads().len(), 3);

    let old = doklin(&home, &["tags", "add", "status", "Blocked"]);
    assert_eq!(old.status.code(), Some(7), "a worker whose list was a document");
    let _ = std::fs::remove_dir_all(&home);
}

#[test]
fn where_compares_days_and_values_and_sort_orders_by_a_tag() {
    let list = json!({ "tags": [
        { "name": "status", "values": ["Todo", "Doing", "Done"] },
        { "name": "due", "kind": "date" }
    ] });
    let row = |path: &str, tags: Value, created: Value, edited: u64| {
        json!({ "path": path, "md": { "rev": 1, "changed": edited }, "tags": tags, "created": created, "edited": edited })
    };
    let listed = json!({
        "dir": "Library",
        "folders": [],
        "where": [{ "name": "due", "value": "2026-12-18", "op": "<=" }, { "name": "status", "value": "Done", "op": "!=" }],
        "documents": [
            row("Library/a", json!([{ "name": "status", "value": "Doing", "known": true }, { "name": "due", "value": "2026-12-18", "known": true }]), json!(200), 1000),
            row("Library/b", json!([{ "name": "status", "value": "Todo", "known": true }, { "name": "due", "value": "2026-12-17", "known": true }]), json!(100), 2000),
            row("Library/c", json!([{ "name": "status", "value": "Todo", "known": true }]), Value::Null, 3000)
        ]
    });
    let (home, worker) = logged_in(
        "compare",
        vec![
            (200, "", listed.to_string()),
            (200, "", list.to_string()),
            (200, "", listed.to_string()),
            (200, "", list.to_string()),
            (200, "", listed.to_string()),
            (200, "", list.to_string()),
            (200, "", listed.to_string()),
            (200, "", list.to_string()),
            (200, "", json!({ "tag": { "name": "due", "kind": "date", "values": [] }, "added": [], "created": true }).to_string()),
        ],
    );

    let out = doklin(&home, &["ls", "Library", "--where", "due<=friday", "--where", "status != Done", "--sort", "due"]);
    assert_eq!(out.status.code(), Some(0), "{}", String::from_utf8_lossy(&out.stderr));
    let sent = &worker.heads()[1];
    assert!(sent.starts_with("get /api/agent/tree?dir=library&where=due%3a%3c%3dfriday&where=status%3a%21%3ddone&today=2"), "{}", sent);
    assert!(worker.heads()[2].starts_with("get /api/agent/tags "), "the list, for the order of a tag's values");
    let paths = |out: &std::process::Output| -> Vec<String> {
        answer(out)["documents"].as_array().unwrap().iter().map(|d| d["path"].as_str().unwrap().to_string()).collect()
    };
    assert_eq!(paths(&out), ["Library/b", "Library/a", "Library/c"], "days in order, none last");

    let out = doklin(&home, &["ls", "Library", "--where", "due<=friday", "--sort", "-STATUS"]);
    assert_eq!(out.status.code(), Some(0), "{}", String::from_utf8_lossy(&out.stderr));
    assert_eq!(paths(&out), ["Library/a", "Library/b", "Library/c"], "the list's order of values, the other way");

    let out = doklin(&home, &["ls", "Library", "--where", "edited>=monday", "--sort", "-Edited"]);
    assert_eq!(out.status.code(), Some(0), "{}", String::from_utf8_lossy(&out.stderr));
    assert_eq!(paths(&out), ["Library/c", "Library/b", "Library/a"], "by when each last changed, newest first");
    let out = doklin(&home, &["ls", "Library", "--where", "edited>=monday", "--sort", "created"]);
    assert_eq!(paths(&out), ["Library/b", "Library/a", "Library/c"], "by when each was made, one with no making last");

    assert_eq!(doklin(&home, &["tags", "add", "due", "--date"]).status.code(), Some(0));
    let body: Value = serde_json::from_str(&worker.bodies()[9]).unwrap();
    assert_eq!(body, json!({ "name": "due", "kind": "date", "dryRun": false }));

    // Refused before anything is sent.
    for bad in [
        &["ls", "--where", "due<="][..],
        &["ls", "--where", "<=friday"],
        &["tags", "add", "due", "--date", "--person"],
        &["tags", "add", "due", "soon", "--date"],
    ] {
        assert_eq!(doklin(&home, bad).status.code(), Some(2), "{:?}", bad);
    }
    assert_eq!(worker.heads().len(), 10);
    let _ = std::fs::remove_dir_all(&home);
}

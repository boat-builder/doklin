//! `doklin calls`, and a login handed over in `DOKLIN_LOGIN`, against a
//! stand-in for a worker.

mod common;

use common::{doklin, doklin_with, home, login_answer_with, refusal, Fake};
use serde_json::{json, Value};

fn called(folders: Value) -> String {
    json!({
        "webhook": { "service": "grok", "name": "Grok Bot", "most": 30, "today": 4, "paused": null },
        "folders": folders
    })
    .to_string()
}

#[test]
fn an_agent_chooses_the_folders_it_is_called_about() {
    let home = home("calls");
    let one = json!([{ "path": "Library/Meetings", "added": true, "changed": false, "removed": true }]);
    let worker = Fake::serve(vec![
        (201, "", login_answer_with(100, &["read"])),
        (200, "", called(json!([]))),
        (200, "", called(one.clone())),
        (200, "", called(one.clone())),
        (200, "", called(json!([]))),
        (404, "", json!({ "error": "not found" }).to_string()),
    ]);
    assert_eq!(doklin(&home, &["login", &worker.endpoint, "dkla-TEST"]).status.code(), Some(0));

    let listed = doklin(&home, &["calls"]);
    assert_eq!(listed.status.code(), Some(0), "{}", String::from_utf8_lossy(&listed.stderr));
    let said: Value = serde_json::from_slice(&listed.stdout).unwrap();
    assert_eq!(said["webhook"]["name"], "Grok Bot");

    // Nothing said is added alone; what is said is all of it.
    assert_eq!(doklin(&home, &["calls", "add", "Library/Meetings"]).status.code(), Some(0));
    assert_eq!(doklin(&home, &["calls", "add", "Library/Meetings", "--changed", "--removed", "--dry-run"]).status.code(), Some(0));
    assert_eq!(doklin(&home, &["calls", "remove", "My files/Team notes"]).status.code(), Some(0));
    let (heads, bodies) = (worker.heads(), worker.bodies());
    let sent = |i: usize| serde_json::from_str::<Value>(&bodies[i]).unwrap();
    assert!(heads[2].starts_with("put /api/agent/calls"), "{}", heads[2]);
    assert_eq!(sent(2), json!({ "path": "Library/Meetings", "added": true }));
    assert!(heads[3].lines().next().unwrap().contains("dry=1"), "{}", heads[3]);
    assert_eq!(sent(3), json!({ "path": "Library/Meetings", "changed": true, "removed": true }));
    assert!(heads[4].starts_with("delete /api/agent/calls?path=my%20files") || heads[4].starts_with("delete /api/agent/calls?path=my+files"), "{}", heads[4]);

    // Refused before anything is asked.
    for wrong in [&["calls", "add"][..], &["calls", "all"], &["calls", "--added"], &["calls", "remove", "Library", "--added"]] {
        assert_eq!(doklin(&home, wrong).status.code(), Some(2), "{:?}", wrong);
    }
    assert_eq!(worker.heads().len(), 5);
    // A worker from before there were calls.
    assert_eq!(doklin(&home, &["calls"]).status.code(), Some(7));
    let _ = std::fs::remove_dir_all(&home);
}

#[test]
fn a_login_handed_over_is_the_whole_of_what_this_is_logged_in_to() {
    let home = home("handed");
    let worker = Fake::serve(vec![
        (200, "", called(json!([]))),
        (401, "", json!({ "error": "unauthorized" }).to_string()),
    ]);
    let login = format!("dka_handed@{}", worker.endpoint);
    let with = |args: &[&str], login: &str| doklin_with(&home, args, &[("DOKLIN_LOGIN", login)]);

    let ok = with(&["calls"], &login);
    assert_eq!(ok.status.code(), Some(0), "{}", String::from_utf8_lossy(&ok.stderr));
    assert!(worker.heads()[0].contains("authorization: bearer dka_handed"));
    assert!(!home.join(".config/doklin/credentials.json").exists(), "and it is written nowhere");

    let gone = with(&["calls"], &login);
    assert_eq!(gone.status.code(), Some(6));
    let words = refusal(&gone)["error"].as_str().unwrap().to_string();
    assert!(words.contains("DOKLIN_LOGIN holds no longer works") && !words.contains("dka_handed"), "{}", words);

    // Neither a code nor a logout has anything to do with it.
    assert_eq!(with(&["login", &worker.endpoint, "dkla-TEST"], &login).status.code(), Some(2));
    assert_eq!(with(&["logout"], &login).status.code(), Some(2));
    let other = with(&["calls", "-w", "elsewhere.example.com"], &login);
    assert_eq!((other.status.code(), refusal(&other)["error"].as_str().unwrap()), (Some(6), "DOKLIN_LOGIN holds no login to elsewhere.example.com"));
    let wrong = with(&["calls"], "dka_handed");
    assert_eq!(wrong.status.code(), Some(2));
    assert!(!String::from_utf8_lossy(&wrong.stderr).contains("dka_handed"), "a login is never repeated");
    // Set to nothing, it is not set.
    assert!(refusal(&with(&["calls"], ""))["error"].as_str().unwrap().starts_with("this machine is not logged in"));
    assert_eq!(worker.heads().len(), 2);
    let _ = std::fs::remove_dir_all(&home);
}

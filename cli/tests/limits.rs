//! The request path's guards, end to end: the built `doklin` against a
//! loopback stand-in for a worker that answers from a script, with its own
//! HOME, so the credentials and the count are scratch ones.

mod common;

use std::path::Path;

use common::{doklin, home, login_answer_with, refusal, Fake};
use serde_json::{json, Value};

fn usage_of(home: &Path) -> Value {
    serde_json::from_slice(&std::fs::read(home.join(".config/doklin/usage.json")).unwrap()).unwrap()
}

fn used(head: &str) -> Option<&str> {
    head.lines().find_map(|l| l.strip_prefix("x-doklin-used:")).map(str::trim)
}

const SLOW_DOWN: &str = "{\"error\":\"This device is sending too many requests — it will slow down by itself.\"}";

fn login_answer(cli_daily: u64) -> String {
    login_answer_with(cli_daily, &["read"])
}

fn tree() -> String {
    json!({ "dir": "", "folders": [], "documents": [] }).to_string()
}

#[test]
fn a_429_is_asked_once_more_every_request_counts_and_the_allowance_holds() {
    let home = home("allowance");
    let worker = Fake::serve(vec![
        (429, "retry-after: 0\r\n", SLOW_DOWN.to_string()),
        (201, "", login_answer(4)),
        (200, "", tree()),
        (200, "", tree()),
        // Only reached after the day turns over.
        (200, "", tree()),
    ]);

    let login = doklin(&home, &["login", &worker.endpoint, "dkla-TEST"]);
    assert_eq!(login.status.code(), Some(0), "{}", String::from_utf8_lossy(&login.stderr));
    let heads = worker.heads();
    assert_eq!(heads.len(), 2, "the 429 was asked once more");
    assert!(heads.iter().all(|h| h.starts_with("post /api/agent/login") && used(h).is_none()), "a login reports nothing");
    let count = &usage_of(&home)[worker.domain()];
    assert_eq!(count["requests"], 2);
    assert_eq!(count["limits"]["cliDaily"], 4);

    assert_eq!(doklin(&home, &["ls"]).status.code(), Some(0));
    assert_eq!(used(&worker.heads()[2]), Some("3"), "the first signed-in request reports every request today");
    assert_eq!(doklin(&home, &["ls"]).status.code(), Some(0));
    assert_eq!(used(&worker.heads()[3]), None, "and the next one, within 15 minutes, does not");

    let spent = doklin(&home, &["ls"]);
    assert_eq!(spent.status.code(), Some(8));
    let said = refusal(&spent);
    assert_eq!(said["exit"], 8);
    assert!(said["error"].as_str().unwrap().starts_with(&format!("this machine has sent its 4 requests to {} for today", worker.domain())));
    assert_eq!(worker.heads().len(), 4, "past the allowance nothing is sent");
    assert_eq!(usage_of(&home)[worker.domain()]["requests"], 4);

    // Yesterday's count: a new UTC day starts afresh, and reports at once.
    let mut file = usage_of(&home);
    let day = file[worker.domain()]["day"].as_u64().unwrap();
    file[worker.domain()]["day"] = json!(day - 1);
    std::fs::write(home.join(".config/doklin/usage.json"), file.to_string()).unwrap();
    assert_eq!(doklin(&home, &["ls"]).status.code(), Some(0));
    assert_eq!(used(&worker.heads()[4]), Some("1"));
    assert_eq!(usage_of(&home)[worker.domain()]["day"].as_u64().unwrap(), day);
    let _ = std::fs::remove_dir_all(&home);
}

#[test]
fn a_second_429_is_exit_8() {
    let home = home("twice");
    let worker = Fake::serve(vec![
        (429, "retry-after: 0\r\n", SLOW_DOWN.to_string()),
        (429, "retry-after: 0\r\n", SLOW_DOWN.to_string()),
        (201, "", login_answer(4)),
    ]);
    let out = doklin(&home, &["login", &worker.endpoint, "dkla-TEST"]);
    assert_eq!(out.status.code(), Some(8));
    assert_eq!(worker.heads().len(), 2, "asked once more, and no more");
    let said = refusal(&out);
    assert!(said["error"].as_str().unwrap().contains("is sending too many requests — wait a minute"), "{}", said);
    assert!(!home.join(".config/doklin/credentials.json").exists());
    let _ = std::fs::remove_dir_all(&home);
}

#[test]
fn cloudflare_s_daily_limit_is_exit_8_at_once() {
    let home = home("daily");
    let worker = Fake::serve(vec![
        (429, "retry-after: 0\r\n", "error code: 1027".to_string()),
        (201, "", login_answer(4)),
    ]);
    let out = doklin(&home, &["login", &worker.endpoint, "dkla-TEST"]);
    assert_eq!(out.status.code(), Some(8));
    assert_eq!(worker.heads().len(), 1, "never asked again");
    let said = refusal(&out);
    assert!(said["error"].as_str().unwrap().starts_with(&format!("today's Cloudflare requests for {} are used up", worker.domain())), "{}", said);
    let _ = std::fs::remove_dir_all(&home);
}

const CUT_OFF: &str = "error code: 1102";

fn cut(head: &str) -> Option<&str> {
    head.lines().find_map(|l| l.strip_prefix("x-doklin-cut:")).map(str::trim)
}

#[test]
fn a_request_cloudflare_cut_off_is_asked_again_after_a_pause_counted_and_said() {
    let home = home("cut-off");
    let worker = Fake::serve(vec![
        (201, "", login_answer_with(100, &["read", "edit"])),
        (503, "", CUT_OFF.to_string()),
        (503, "", CUT_OFF.to_string()),
        (200, "", tree()),
        (200, "", tree()),
    ]);
    assert_eq!(doklin(&home, &["login", &worker.endpoint, "dkla-TEST"]).status.code(), Some(0));
    let ls = doklin(&home, &["ls"]);
    assert_eq!(ls.status.code(), Some(0), "{}", String::from_utf8_lossy(&ls.stderr));
    let heads = worker.heads();
    assert_eq!(heads.len(), 4, "cut off twice, and answered the third time");
    assert!(heads[1..].iter().all(|h| h.starts_with("get /api/agent/tree")));
    let day = usage_of(&home)[worker.domain()]["day"].as_u64().unwrap();
    assert_eq!(usage_of(&home)[worker.domain()]["cutOffs"][day.to_string()], 2);
    assert_eq!(usage_of(&home)[worker.domain()]["requests"], 4, "each try is a request");
    assert_eq!(cut(&heads[1]), None, "nothing cut off yet");
    assert_eq!(cut(&heads[2]), Some(format!("{}:1", day).as_str()), "said with the next request");
    assert_eq!(cut(&heads[3]), Some(format!("{}:2", day).as_str()));
    assert_eq!(used(&heads[3]), Some("4"));
    let again = |head: &str| head.lines().any(|l| l.trim() == "x-doklin-again: 1");
    assert!(!again(&heads[1]) && again(&heads[2]) && again(&heads[3]), "a request sent again says so");
    // Said again with the counts, every 15 minutes, for the rest of the week.
    assert_eq!(doklin(&home, &["ls"]).status.code(), Some(0));
    assert_eq!(cut(&worker.heads()[4]), None, "within 15 minutes, nothing is reported");
    let _ = std::fs::remove_dir_all(&home);
}

#[test]
fn cut_off_four_times_is_said_in_a_sentence_and_a_login_is_never_asked_again() {
    let home = home("cut-off-four");
    let worker = Fake::serve(vec![
        (503, "", CUT_OFF.to_string()),
        (201, "", login_answer_with(100, &["read", "edit"])),
        (503, "", CUT_OFF.to_string()),
        (503, "", CUT_OFF.to_string()),
        (503, "", CUT_OFF.to_string()),
        (503, "", CUT_OFF.to_string()),
    ]);
    let login = doklin(&home, &["login", &worker.endpoint, "dkla-TEST"]);
    assert_eq!(login.status.code(), Some(1));
    assert_eq!(worker.heads().len(), 1, "a login's code is spent once: never sent twice");
    assert!(refusal(&login)["error"].as_str().unwrap().starts_with(&format!("Cloudflare cut the login to {} off", worker.domain())));
    assert_eq!(doklin(&home, &["login", &worker.endpoint, "dkla-TEST"]).status.code(), Some(0));

    let ls = doklin(&home, &["ls"]);
    assert_eq!(ls.status.code(), Some(1));
    assert_eq!(worker.heads().len(), 6, "asked three times more, and no more");
    let said = refusal(&ls);
    assert!(
        said["error"].as_str().unwrap().starts_with(&format!(
            "Cloudflare cut this request to {} off 4 times — on Workers Free a request may use 10 ms of CPU. A change may have gone through before it was cut off: look before running the command again.",
            worker.domain()
        )),
        "{}",
        said
    );
    let _ = std::fs::remove_dir_all(&home);
}

#[test]
fn a_removal_sent_again_that_finds_nothing_says_the_cut_off_try_most_likely_removed_it() {
    let home = home("cut-off-rm");
    let worker = Fake::serve(vec![
        (201, "", login_answer_with(100, &["read", "edit"])),
        (503, "", CUT_OFF.to_string()),
        (404, "", json!({ "error": "Library/Plan has no thread #abc123" }).to_string()),
    ]);
    assert_eq!(doklin(&home, &["login", &worker.endpoint, "dkla-TEST"]).status.code(), Some(0));
    let rm = doklin(&home, &["comment", "rm", "Library/Plan", "abc123"]);
    assert_eq!(rm.status.code(), Some(3));
    assert_eq!(
        refusal(&rm)["error"],
        "Library/Plan has no thread #abc123 — the try before, which Cloudflare cut off before it could answer, most likely removed it"
    );
    let _ = std::fs::remove_dir_all(&home);
}

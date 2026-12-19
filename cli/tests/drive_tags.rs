//! A Drive file's tags and description, and search over both kinds
//! (docs/drive-plan.md, *Tags, descriptions and search*): `doklin drive tag`
//! and `describe` ask the worker's `drive/tag` and `drive/describe` with the
//! file's path; `drive ls` passes `where`, `kind`, `type` and `sort` on;
//! `doklin search` asks the documents' `search`, `only` for `--docs` or
//! `--drive`. Each answer is passed on as it came; what cannot be asked is
//! refused before anything is sent.

mod common;

use common::{doklin, home, login_answer_with, refusal, Fake};
use serde_json::{json, Value};

fn logged_in(name: &str, script: Vec<(u16, &'static str, String)>) -> (std::path::PathBuf, Fake) {
    let home = home(&format!("drive-tags-{}", name));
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

/// The JSON body of the `n`th request after the login.
fn sent(worker: &Fake, n: usize) -> Value {
    serde_json::from_str(&worker.bodies()[n + 1]).unwrap()
}

fn ok(out: &std::process::Output) -> Value {
    assert_eq!(out.status.code(), Some(0), "{}", String::from_utf8_lossy(&out.stderr));
    serde_json::from_slice(&out.stdout).unwrap()
}

#[test]
fn a_file_is_tagged_and_described_by_its_path() {
    let tagged = json!({ "path": "Library/Brand/logo.svg", "tags": [{ "name": "status", "value": "Final", "known": true }], "set": ["status"], "removed": ["channel"], "told": ["Sherin"] });
    let described = json!({ "path": "Library/Brand/logo.svg", "description": "The primary mark." });
    let cleared = json!({ "path": "Library/Brand/logo.svg", "description": "", "dryRun": true });
    let (home, worker) = logged_in(
        "routes",
        vec![(200, "", tagged.to_string()), (200, "", described.to_string()), (200, "", cleared.to_string())],
    );
    let p = "Library/Brand/logo.svg";
    assert_eq!(ok(&doklin(&home, &["drive", "tag", p, "status=Final", "owner=me", "channel="])), tagged);
    assert_eq!(ok(&doklin(&home, &["drive", "describe", p, "-m", "The primary mark."])), described);
    assert_eq!(ok(&doklin(&home, &["drive", "describe", p, "-m", "", "--dry-run"])), cleared);
    assert_eq!(asked(&worker), ["post /api/agent/drive/tag", "post /api/agent/drive/describe", "post /api/agent/drive/describe"]);
    let set = sent(&worker, 0);
    assert_eq!(set["path"], p);
    assert_eq!(set["set"], json!({ "status": "Final", "owner": "me", "channel": null }));
    assert!(set["today"].as_str().is_some_and(|d| d.len() == 10), "the machine's day, for words of a day: {}", set);
    assert_eq!(sent(&worker, 1), json!({ "path": p, "description": "The primary mark.", "dryRun": false }));
    assert_eq!(sent(&worker, 2), json!({ "path": p, "description": "", "dryRun": true }));
    let _ = std::fs::remove_dir_all(&home);
}

#[test]
fn ls_passes_its_filters_on_and_reads_every_page() {
    let first = json!({ "dir": "Library/Brand", "where": [{ "name": "status", "value": "Final" }], "files": [{ "path": "Library/Brand/a.svg" }], "next": 1 });
    let second = json!({ "dir": "Library/Brand", "where": [{ "name": "status", "value": "Final" }], "files": [{ "path": "Library/Brand/b.svg" }] });
    let whole = json!({ "dir": "", "where": [], "files": [] });
    let (home, worker) = logged_in("ls", vec![(200, "", first.to_string()), (200, "", second.to_string()), (200, "", whole.to_string())]);
    let v = ok(&doklin(&home, &["drive", "ls", "Library/Brand", "--deep", "--where", "status=Final", "--kind", "vector", "--type", ".SVG", "--sort", "-edited"]));
    assert_eq!(v["files"].as_array().map(Vec::len), Some(2), "{}", v);
    ok(&doklin(&home, &["drive", "ls", "--deep", "--kind", "image"]));
    let lines = asked(&worker);
    assert!(lines[0].starts_with("get /api/agent/drive/ls?dir=library%2fbrand&deep=1&where=status%3afinal&kind=vector&type=svg&sort=-edited&today="), "{}", lines[0]);
    assert!(lines[1].contains("&after=1"), "{}", lines[1]);
    assert_eq!(lines[2], "get /api/agent/drive/ls?dir=&deep=1&kind=image");
    let _ = std::fs::remove_dir_all(&home);
}

#[test]
fn search_asks_for_both_or_one() {
    let both = json!({ "query": "logo", "dir": "", "results": [], "total": 0, "drive": [{ "path": "Library/Brand/logo.svg", "version": 5 }], "driveMore": 0 });
    let (home, worker) = logged_in("search", vec![(200, "", both.to_string()), (200, "", both.to_string()), (200, "", both.to_string())]);
    assert_eq!(ok(&doklin(&home, &["search", "logo"])), both);
    ok(&doklin(&home, &["search", "logo", "--docs"]));
    ok(&doklin(&home, &["search", "--kind", "image", "--type", "png"]));
    assert_eq!(
        asked(&worker),
        [
            "get /api/agent/search?q=logo",
            "get /api/agent/search?q=logo&only=docs",
            "get /api/agent/search?q=&only=drive&kind=image&type=png",
        ]
    );
    let _ = std::fs::remove_dir_all(&home);
}

#[test]
fn a_worker_from_before_the_drive_s_search_is_said_to_be_old() {
    let old = json!({ "query": "logo", "dir": "", "results": [], "total": 0 });
    let (home, _worker) = logged_in("old", vec![(200, "", old.to_string()), (200, "", old.to_string())]);
    assert_eq!(ok(&doklin(&home, &["search", "logo"])), old, "both: the documents, as it answers them");
    let drive = doklin(&home, &["search", "logo", "--drive"]);
    assert_ne!(drive.status.code(), Some(0));
    let _ = std::fs::remove_dir_all(&home);
}

#[test]
fn what_cannot_be_asked_is_exit_2_and_nothing_is_sent() {
    let (home, worker) = logged_in("usage", vec![]);
    for (args, said) in [
        (&["drive", "tag", "Library/a.svg"][..], "say which file and which tags — doklin drive tag <file> status=Final"),
        (&["drive", "tag", "Library/a.svg", "Final"][..], "\"Final\" is not a tag and its value — write status=Final, or status= to remove it"),
        (&["drive", "describe", "Library/a.svg"][..], "say what the file is with -m \"…\", or -m \"\" to clear it"),
        (&["drive", "ls", "--where", "status=Final"][..], "say which folder, or --deep for the whole Drive: doklin drive ls Library --where status=Final"),
        (&["drive", "ls", "Library", "--deleted", "--kind", "image"][..], "--deleted lists Recently deleted as it is: it takes no --where, --kind, --type or --sort"),
        (&["search", "logo", "--docs", "--drive"][..], "--docs and --drive each keep to one; say neither for both"),
        (&["search", "logo", "--docs", "--kind", "image"][..], "--kind and --type are a Drive file's: they take no --docs"),
        (&["drive", "search", "logo"][..], "There is no doklin drive search. Did you mean doklin search … --drive? (doklin help drive)"),
        (&["drive", "find", "logo"][..], "There is no doklin drive find. Did you mean doklin search … --drive? (doklin help drive)"),
        (&["drive", "label", "Library/a.svg"][..], "There is no doklin drive label. Did you mean doklin drive tag? (doklin help drive)"),
        (&["drive", "note", "Library/a.svg"][..], "There is no doklin drive note. Did you mean doklin drive describe? (doklin help drive)"),
    ] {
        let out = doklin(&home, args);
        assert_eq!(out.status.code(), Some(2), "{:?}", args);
        assert_eq!(refusal(&out)["error"], said, "{:?}", args);
    }
    assert!(asked(&worker).is_empty(), "{:?}", asked(&worker));
    let _ = std::fs::remove_dir_all(&home);
}

#[test]
fn help_drive_is_the_design_s_word_for_word() {
    let home = home("drive-tags-help");
    let out = doklin(&home, &["help", "drive"]);
    let said = String::from_utf8_lossy(&out.stdout);
    let plan = std::fs::read_to_string(concat!(env!("CARGO_MANIFEST_DIR"), "/../docs/drive-plan.md")).unwrap();
    let start = plan.find("`doklin help drive`, word for word:").unwrap();
    let body = &plan[start..];
    let open = body.find("```\n").unwrap() + 4;
    let text = &body[open..open + body[open..].find("\n```").unwrap()];
    assert_eq!(said.trim_end(), text.trim_end());
    let tags = String::from_utf8_lossy(&doklin(&home, &["help", "tags"]).stdout).to_string();
    assert!(tags.contains("A Drive file takes the same tags: doklin help drive."));
    let _ = std::fs::remove_dir_all(&home);
}

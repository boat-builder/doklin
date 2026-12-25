//! Who reads an answer changes nothing of it: an agent, whose output is never
//! a terminal, reads the words a person does, a refusal too. `--json` alone
//! answers in JSON, for a script.

mod common;

use common::{doklin, home, in_words, login_answer_with, refusal, Fake};
use serde_json::{json, Value};

/// A listing's row, as the worker answers it: who and when three times over.
fn row(path: &str, status: Option<&str>) -> Value {
    let mut row = json!({
        "path": path,
        "md": { "file": "note.md", "rev": 4, "size": 1200, "changed": 1_798_165_785_818u64, "by": "a-75cc179e", "made": 1_798_165_785_818u64, "madeBy": "a-75cc179e" },
        "created": 1_798_165_785_818u64, "createdBy": "a-75cc179e", "createdByName": "Editor bot",
        "edited": 1_798_165_785_818u64, "editedBy": "a-75cc179e", "editedByName": "Editor bot"
    });
    if let Some(status) = status {
        row["tags"] = json!([{ "name": "status", "value": status, "known": true }]);
    }
    row
}

fn out(output: &std::process::Output) -> String {
    String::from_utf8_lossy(&output.stdout).to_string()
}

#[test]
fn a_listing_no_terminal_reads_is_a_line_a_note_and_json_is_what_asks_for_it() {
    let home = home("words-ls");
    let listed = json!({ "dir": "Library", "folders": ["Library/Projects"], "documents": [row("Library/Launch plan", Some("Doing")), row("Library/Notes", None)] });
    let worker = Fake::serve(vec![
        (201, "", login_answer_with(100, &["read"])),
        (200, "", listed.to_string()),
        (200, "", listed.to_string()),
        (404, "", json!({ "error": "there is no folder \"Library/Nope\"" }).to_string()),
        (404, "", json!({ "error": "there is no folder \"Library/Nope\"" }).to_string()),
    ]);

    let login = in_words(&home, &["login", &worker.endpoint, "dkla-TEST"]);
    assert!(out(&login).contains("Run `doklin help agent` for what to do next."), "an agent is told where to begin: {}", out(&login));

    let words = in_words(&home, &["ls", "Library"]);
    assert_eq!(words.status.code(), Some(0));
    let lines: Vec<String> = out(&words).lines().map(String::from).collect();
    assert_eq!(lines.len(), 3, "a line each: {:?}", lines);
    assert_eq!(lines[0], "Library/Projects/");
    assert!(lines[1].starts_with("Library/Launch plan  [md]  status: Doing  · edited ") && lines[1].ends_with(" by Editor bot"), "{}", lines[1]);
    assert!(lines[2].starts_with("Library/Notes  [md]  · edited "), "{}", lines[2]);
    assert!(words.stderr.is_empty());

    let script = doklin(&home, &["ls", "Library"]);
    assert_eq!(serde_json::from_slice::<Value>(&script.stdout).unwrap(), listed, "the worker's answer, as it came");

    // A refusal is a sentence, and JSON for a script.
    let refused = in_words(&home, &["ls", "Library/Nope"]);
    assert_eq!((refused.status.code(), String::from_utf8_lossy(&refused.stderr).as_ref()), (Some(3), "doklin: there is no folder \"Library/Nope\"\n"));
    assert!(refused.stdout.is_empty());
    let refused = doklin(&home, &["ls", "Library/Nope"]);
    assert_eq!(refusal(&refused), json!({ "error": "there is no folder \"Library/Nope\"", "exit": 3 }));
    let _ = std::fs::remove_dir_all(&home);
}

#[test]
fn a_drive_link_is_the_address_alone_on_stdout_or_the_whole_answer_in_json() {
    let home = home("words-link");
    let info = json!({ "file": { "path": "Library/a.pdf", "version": 3 }, "versions": [], "links": [], "link": "https://doklin.cc/open#d=x&f=d-0123456789ab" });
    let made = json!({ "link": { "id": "k-1a2b3c4d", "path": "Library/a.pdf", "version": 3, "url": "http://x/api/drive/open/t/a.pdf", "until": 1_798_165_785_818u64 } });
    let worker = Fake::serve(vec![
        (201, "", login_answer_with(100, &["read"])),
        (200, "", info.to_string()),
        (200, "", info.to_string()),
        (201, "", made.to_string()),
        (201, "", made.to_string()),
    ]);
    assert_eq!(doklin(&home, &["login", &worker.endpoint, "dkla-TEST"]).status.code(), Some(0));

    let said = in_words(&home, &["drive", "link", "Library/a.pdf"]);
    assert_eq!(out(&said), "https://doklin.cc/open#d=x&f=d-0123456789ab\n");
    assert!(String::from_utf8_lossy(&said.stderr).starts_with("Opens Library/a.pdf in Doklin"));
    let script = doklin(&home, &["drive", "link", "Library/a.pdf"]);
    assert_eq!(serde_json::from_slice::<Value>(&script.stdout).unwrap(), json!({ "path": "Library/a.pdf", "link": info["link"] }));
    assert!(script.stderr.is_empty());

    let said = in_words(&home, &["drive", "link", "Library/a.pdf", "--download"]);
    assert_eq!(out(&said), "http://x/api/drive/open/t/a.pdf\n");
    assert!(String::from_utf8_lossy(&said.stderr).contains("Switch it off with doklin drive link rm Library/a.pdf k-1a2b3c4d."));
    let script = doklin(&home, &["drive", "link", "Library/a.pdf", "--download"]);
    assert_eq!(serde_json::from_slice::<Value>(&script.stdout).unwrap(), made);
    let _ = std::fs::remove_dir_all(&home);
}

#[test]
fn a_write_with_no_text_is_refused_unless_an_empty_note_is_what_is_meant() {
    let home = home("words-empty");
    let blank = home.join("blank.md");
    std::fs::write(&blank, "\n").unwrap();
    let worker = Fake::serve(vec![
        (201, "", login_answer_with(100, &["read", "edit"])),
        (200, "", json!({ "path": "Library/Plan", "version": "md", "rev": 5, "created": false }).to_string()),
    ]);
    in_words(&home, &["login", &worker.endpoint, "dkla-TEST"]);

    // Nothing piped in: what a script that failed leaves.
    let refused = in_words(&home, &["write", "Library/Plan", "--force"]);
    assert_eq!(
        (refused.status.code(), String::from_utf8_lossy(&refused.stderr).as_ref()),
        (Some(2), "doklin: no text was piped in, so nothing was written — for an empty note, say --empty\n")
    );
    let refused = in_words(&home, &["write", "Library/Plan", "--if-rev", "4", "--from", blank.to_str().unwrap()]);
    assert_eq!(refused.status.code(), Some(2));
    assert!(String::from_utf8_lossy(&refused.stderr).contains("blank.md, so nothing was written"), "{:?}", refused);
    assert_eq!(in_words(&home, &["write", "Library/Plan", "--empty", "--view"]).status.code(), Some(2));
    assert_eq!(worker.heads().len(), 1, "the domain was asked for the login alone");

    let emptied = in_words(&home, &["write", "Library/Plan", "--force", "--empty"]);
    assert_eq!(out(&emptied), "Wrote the markdown version of Library/Plan — revision 5.\n");
    let _ = std::fs::remove_dir_all(&home);
}

#[test]
fn the_flags_every_command_takes_may_come_before_its_name() {
    let home = home("words-flags");
    let listed = json!({ "dir": "Library", "folders": ["Library/Projects"], "documents": [] });
    let worker = Fake::serve(vec![
        (201, "", login_answer_with(100, &["read"])),
        (200, "", listed.to_string()),
        (200, "", json!({ "dir": "Library", "folders": [], "files": [] }).to_string()),
    ]);
    in_words(&home, &["login", &worker.endpoint, "dkla-TEST"]);

    let ls = in_words(&home, &["--json", "-w", worker.domain(), "ls", "Library"]);
    assert_eq!(serde_json::from_slice::<Value>(&ls.stdout).unwrap(), listed, "{:?}", ls);
    let drive = in_words(&home, &["--json", "drive", "--workspace", worker.domain(), "ls", "Library"]);
    assert_eq!(serde_json::from_slice::<Value>(&drive.stdout).unwrap()["files"], json!([]), "{:?}", drive);

    // The flag of one command stays behind it, and a flag alone is no command.
    let refused = in_words(&home, &["--force", "write", "Library/Plan"]);
    assert!(String::from_utf8_lossy(&refused.stderr).contains("there is no --force option"), "{:?}", refused);
    let refused = in_words(&home, &["-w", "nowhere.dev"]);
    assert!(String::from_utf8_lossy(&refused.stderr).contains("say which command -w is for"), "{:?}", refused);
    let _ = std::fs::remove_dir_all(&home);
}

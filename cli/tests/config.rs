//! The config folder, end to end: `DOKLIN_CONFIG_DIR` keeps a bot's login,
//! and its count, apart from the one this user's own terminal has.

mod common;

use std::os::unix::fs::PermissionsExt;
use std::path::Path;
use std::process::{Command, Output};

use common::{doklin, home, refusal, Fake};
use serde_json::{json, Value};

/// `doklin <args> --json` as `common::doklin` runs it, with `DOKLIN_CONFIG_DIR` set to `dir`.
fn doklin_in(home: &Path, dir: &Path, args: &[&str]) -> Output {
    Command::new(env!("CARGO_BIN_EXE_doklin"))
        .args(args)
        .arg("--json")
        .env("HOME", home)
        .env("XDG_CONFIG_HOME", home.join(".config"))
        .env("DOKLIN_CONFIG_DIR", dir)
        .stdin(std::process::Stdio::null())
        .output()
        .unwrap()
}

fn mode(path: &Path) -> u32 {
    std::fs::metadata(path).unwrap().permissions().mode() & 0o777
}

#[test]
fn doklin_config_dir_keeps_a_bots_login_apart_from_the_users_own() {
    let home = home("config-dir");
    let bot = home.join("bots/slack");
    let answer = json!({
        "token": "dka_bot",
        "agent": { "id": "a-00000002", "name": "Ops bot", "kind": "workspace" },
        "scopes": ["read"],
        "workspace": { "name": "Notes" },
        "limits": { "plan": "free", "cliDaily": 100, "fleetToday": null }
    });
    let me = json!({
        "agent": { "id": "a-00000002", "name": "Ops bot", "kind": "workspace" },
        "person": null,
        "scopes": ["read"],
        "sections": ["Library", "Finance"],
        "workspace": { "name": "Notes" },
        "version": 41,
        "limits": { "plan": "free", "cliDaily": 100, "fleetToday": null }
    });
    let worker = Fake::serve(vec![(201, "", answer.to_string()), (200, "", me.to_string())]);

    let login = doklin_in(&home, &bot, &["login", &worker.endpoint, "dkla-TEST"]);
    assert_eq!(login.status.code(), Some(0), "{}", String::from_utf8_lossy(&login.stderr));
    let said: Value = serde_json::from_slice(&login.stdout).unwrap();
    assert_eq!(said["agent"]["kind"], "workspace");
    assert!(!String::from_utf8_lossy(&login.stdout).contains("dka_"), "never the token");

    // The folder itself holds the login and the count, kept as the usual one is.
    let creds: Value = serde_json::from_slice(&std::fs::read(bot.join("credentials.json")).unwrap()).unwrap();
    assert_eq!(creds["workspaces"][0]["token"], "dka_bot");
    assert_eq!(creds["workspaces"][0]["agent"], "Ops bot");
    assert!(bot.join("usage.json").exists());
    assert_eq!((mode(&bot), mode(&bot.join("credentials.json"))), (0o700, 0o600));
    assert!(!home.join(".config").exists(), "nothing was written where the user's own login lives");

    // With it set, the bot works as the bot.
    let whoami = doklin_in(&home, &bot, &["whoami"]);
    assert_eq!(whoami.status.code(), Some(0), "{}", String::from_utf8_lossy(&whoami.stderr));
    assert!(worker.heads()[1].contains("authorization: bearer dka_bot"));

    // Without it, this user's own login, which has none here: nothing is sent.
    let own = doklin(&home, &["whoami"]);
    assert_eq!(own.status.code(), Some(6));
    assert!(refusal(&own)["error"].as_str().unwrap().starts_with("this machine is not logged in"));
    assert_eq!(worker.heads().len(), 2);
    let _ = std::fs::remove_dir_all(&home);
}

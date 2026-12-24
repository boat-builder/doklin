//! The credentials file — the one secret this program keeps.
//!
//! `credentials.json` in the config folder (`config_dir`), mode 0600 in a
//! 0700 directory: one entry per domain, each holding the token a `doklin
//! login` left on this machine. Beside it, kept the same way, is the count of
//! requests (usage.rs).
//!
//! An agent whose every run starts on a new computer has no such file. For
//! it, a login can be kept where the agent runs, as a secret, and handed over
//! in `DOKLIN_LOGIN` (`LOGIN_VARIABLE`): its person makes one in Doklin, and
//! is shown it once. While it is set it is the whole of what this program is
//! logged in to, and the file is neither read nor written. There is no other
//! place a credential can come from: no flag, since a process list shows
//! those, and no keychain.

use std::ffi::OsString;
use std::fs;
use std::io::Write;
use std::os::unix::fs::{OpenOptionsExt, PermissionsExt};
use std::path::{Path, PathBuf};

use serde::{Deserialize, Serialize};

use crate::Failure;

/// Where a login that is not on this machine is handed over. The worker says
/// it to whoever sets an agent up (cloud-worker/src/webhookSend.ts): change
/// both.
pub const LOGIN_VARIABLE: &str = "DOKLIN_LOGIN";

const FILE_VERSION: u32 = 1;

#[derive(Clone, Debug, Serialize, Deserialize)]
pub struct Workspace {
    /// `https://notes.example.com` — no trailing slash.
    pub endpoint: String,
    /// The workspace's name, as the domain gave it at login.
    #[serde(default)]
    pub name: String,
    /// The agent this machine is logged in as.
    #[serde(default)]
    pub agent: String,
    pub token: String,
}

impl Workspace {
    /// The domain alone: what `-w` is compared against, and what messages say.
    pub fn domain(&self) -> &str {
        domain_of(&self.endpoint)
    }
}

pub fn domain_of(endpoint: &str) -> &str {
    let rest = endpoint.split_once("://").map(|(_, r)| r).unwrap_or(endpoint);
    rest.split('/').next().unwrap_or(rest)
}

/// The endpoint a domain is typed as: `notes.example.com`, or with a scheme.
pub fn endpoint_of(raw: &str) -> Result<String, Failure> {
    let raw = raw.trim().trim_end_matches('/');
    // A scheme is the same word in any case, and so is a host; no scheme means https.
    let (scheme, rest) = match raw.split_once("://") {
        Some((scheme, rest)) => (scheme.to_ascii_lowercase(), rest),
        None => ("https".to_string(), raw),
    };
    let host = rest.split('/').next().unwrap_or(rest);
    if host.is_empty() || host.contains(char::is_whitespace) || !(scheme == "https" || scheme == "http") {
        return Err(Failure::usage(format!(
            "\"{}\" is not a workspace's address — it looks like notes.example.com",
            raw
        )));
    }
    Ok(format!("{}://{}", scheme, host.to_ascii_lowercase()))
}

#[derive(Debug, Serialize, Deserialize)]
pub struct Credentials {
    pub version: u32,
    #[serde(default)]
    pub workspaces: Vec<Workspace>,
}

impl Default for Credentials {
    fn default() -> Self {
        Credentials { version: FILE_VERSION, workspaces: Vec::new() }
    }
}

/// The folder this machine's login is kept in, and everything kept beside it.
pub fn config_dir() -> Result<PathBuf, Failure> {
    let var = |name: &str| std::env::var_os(name);
    config_dir_of(var("DOKLIN_CONFIG_DIR"), var("XDG_CONFIG_HOME"), var("HOME"))
}

/// `$DOKLIN_CONFIG_DIR` itself, so a bot on somebody's Mac keeps a login
/// apart from the one their own terminal has (as gh's `GH_CONFIG_DIR`);
/// else `$XDG_CONFIG_HOME/doklin`; else `~/.config/doklin`. An empty value is
/// no value.
fn config_dir_of(doklin: Option<OsString>, xdg: Option<OsString>, home: Option<OsString>) -> Result<PathBuf, Failure> {
    let set = |v: Option<OsString>| v.filter(|v| !v.is_empty()).map(PathBuf::from);
    if let Some(dir) = set(doklin) {
        return Ok(dir);
    }
    if let Some(xdg) = set(xdg) {
        return Ok(xdg.join("doklin"));
    }
    let home = set(home).ok_or_else(|| Failure::other("there is no home directory to keep the login in — set HOME, or DOKLIN_CONFIG_DIR"))?;
    Ok(home.join(".config").join("doklin"))
}

pub fn path() -> Result<PathBuf, Failure> {
    Ok(config_dir()?.join("credentials.json"))
}

/// What is on disk, or nothing. A file that does not parse is an error
/// rather than an empty login: overwriting it would throw tokens away.
pub fn load() -> Result<Credentials, Failure> {
    let file = path()?;
    let text = match fs::read_to_string(&file) {
        Ok(text) => text,
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => return Ok(Credentials::default()),
        Err(e) => return Err(Failure::other(format!("could not read {}: {}", file.display(), e))),
    };
    serde_json::from_str(&text)
        .map_err(|e| Failure::other(format!("{} is not a credentials file ({}) — remove it and log in again", file.display(), e)))
}

fn given() -> Option<String> {
    std::env::var(LOGIN_VARIABLE).ok().filter(|v| !v.trim().is_empty())
}

/// Whether the login here is one that was handed over (`LOGIN_VARIABLE`).
pub fn is_given() -> bool {
    given().is_some()
}

/// What this program is logged in to: what was handed over, or what is on
/// disk.
pub fn in_use() -> Result<Credentials, Failure> {
    match given() {
        Some(logins) => given_in(&logins),
        None => load(),
    }
}

/// The logins a variable holds, `<token>@<domain>`, a comma between two. The
/// refusal never repeats one: what it says may be logged.
fn given_in(logins: &str) -> Result<Credentials, Failure> {
    let wrong = || {
        Failure::usage(format!(
            "{} does not hold a login: it is one line, dka_…@notes.example.com, as Doklin showed it when it was made. Ask the person you work for to make a new one, under Agents",
            LOGIN_VARIABLE
        ))
    };
    let mut creds = Credentials::default();
    for login in logins.split(',').map(str::trim).filter(|l| !l.is_empty()) {
        let (token, domain) = login.split_once('@').ok_or_else(wrong)?;
        if !token.starts_with("dka_") || token.contains(char::is_whitespace) {
            return Err(wrong());
        }
        let endpoint = endpoint_of(domain).map_err(|_| wrong())?;
        creds.workspaces.push(Workspace { endpoint, name: String::new(), agent: String::new(), token: token.to_string() });
    }
    if creds.workspaces.is_empty() {
        return Err(wrong());
    }
    Ok(creds)
}

/// Write the whole file, so a crash never leaves half a login.
pub fn save(creds: &Credentials) -> Result<(), Failure> {
    write_private(&config_dir()?, "credentials.json", &serde_json::to_vec_pretty(creds).unwrap_or_default())
}

/// Write the whole of `dir/name`, readable by this user alone (0600 in a
/// 0700 directory), through a temp file of this process's own, so neither a
/// crash nor a second `doklin` writing at the same moment leaves half a file.
pub fn write_private(dir: &Path, name: &str, body: &[u8]) -> Result<(), Failure> {
    let fail = |what: &str, e: std::io::Error| Failure::other(format!("could not {} {}: {}", what, dir.display(), e));
    fs::create_dir_all(dir).map_err(|e| fail("create", e))?;
    fs::set_permissions(dir, fs::Permissions::from_mode(0o700)).map_err(|e| fail("protect", e))?;
    let tmp = dir.join(format!("{}.{}.tmp", name, std::process::id()));
    let mut out = fs::OpenOptions::new()
        .write(true)
        .create(true)
        .truncate(true)
        .mode(0o600)
        .open(&tmp)
        .map_err(|e| fail("write in", e))?;
    out.write_all(body).and_then(|_| out.write_all(b"\n")).map_err(|e| fail("write in", e))?;
    drop(out);
    fs::rename(&tmp, dir.join(name)).map_err(|e| fail("write in", e))
}

/// The other way in, on a Mac: the Doklin app logs its own `doklin` in to
/// every workspace connected there. Ends a not-logged-in sentence.
pub fn from_the_app(workspace: &str) -> String {
    if cfg!(target_os = "macos") {
        format!(", or, if Doklin on this Mac is connected to {}, choose Doklin → Install Command Line Tool", workspace)
    } else {
        String::new()
    }
}

/// The workspace a command means: the only one, or the one `-w` names.
pub fn pick<'a>(creds: &'a Credentials, wanted: Option<&str>) -> Result<&'a Workspace, Failure> {
    let all = &creds.workspaces;
    if let Some(wanted) = wanted {
        let wanted = domain_of(wanted.trim_end_matches('/'));
        return all.iter().find(|w| w.domain().eq_ignore_ascii_case(wanted)).ok_or_else(|| {
            if is_given() {
                return Failure::not_logged_in(format!("{} holds no login to {}", LOGIN_VARIABLE, wanted));
            }
            Failure::not_logged_in(format!(
                "this machine is not logged in to {} — run: doklin login {} <code>{}",
                wanted,
                wanted,
                from_the_app(wanted)
            ))
        });
    }
    match all.as_slice() {
        [] => Err(Failure::not_logged_in(format!(
            "this machine is not logged in — in Doklin (the workspace menu → Agents…), the person you work for adds a personal agent, or an owner of the workspace a workspace agent; then run the login line it gives{}",
            from_the_app("the workspace")
        ))),
        [one] => Ok(one),
        many => Err(Failure::usage(format!(
            "this machine is logged in to {} — say which with -w <domain>",
            many.iter().map(|w| w.domain().to_string()).collect::<Vec<_>>().join(", ")
        ))),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn dir(doklin: Option<&str>, xdg: Option<&str>, home: Option<&str>) -> Result<PathBuf, Failure> {
        config_dir_of(doklin.map(OsString::from), xdg.map(OsString::from), home.map(OsString::from))
    }

    #[test]
    fn a_login_handed_over_is_a_token_at_a_domain_and_a_wrong_one_is_never_repeated() {
        let creds = given_in(" dka_one@Docs.Acme.com , dka_two@http://127.0.0.1:4000/ ").unwrap();
        let said: Vec<_> = creds.workspaces.iter().map(|w| (w.token.as_str(), w.endpoint.as_str())).collect();
        assert_eq!(said, [("dka_one", "https://docs.acme.com"), ("dka_two", "http://127.0.0.1:4000")]);
        for wrong in ["dka_secret", "secret@docs.acme.com", "dka_se cret@docs.acme.com", "dka_secret@", ","] {
            let no = given_in(wrong).unwrap_err();
            assert_eq!(no.exit, 2, "{}", wrong);
            assert!(!no.message.contains("cret"), "{}", no.message);
        }
    }

    #[test]
    fn the_login_is_kept_in_doklin_config_dir_then_xdg_then_home() {
        let all = dir(Some("/bots/slack"), Some("/x"), Some("/home/ada")).unwrap();
        assert_eq!(all, PathBuf::from("/bots/slack"), "DOKLIN_CONFIG_DIR is the folder itself, before anything else");
        assert_eq!(dir(None, Some("/x"), Some("/home/ada")).unwrap(), PathBuf::from("/x/doklin"));
        assert_eq!(dir(None, None, Some("/home/ada")).unwrap(), PathBuf::from("/home/ada/.config/doklin"));
        // Set but empty is not set: everyone's login stays where it was.
        assert_eq!(dir(Some(""), Some(""), Some("/home/ada")).unwrap(), PathBuf::from("/home/ada/.config/doklin"));
        assert_eq!(dir(Some(""), Some("/x"), None).unwrap(), PathBuf::from("/x/doklin"));
        assert_eq!(dir(Some("/bots/slack"), None, None).unwrap(), PathBuf::from("/bots/slack"), "no HOME is needed then");
        let none = dir(None, None, Some("")).unwrap_err();
        assert_eq!(none.message, "there is no home directory to keep the login in — set HOME, or DOKLIN_CONFIG_DIR");
    }
}

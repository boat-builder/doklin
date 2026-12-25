//! `doklin drive …`: the Drive, the workspace's files that are not
//! documents (docs/drive.md, *The CLI*). Every command is a request or
//! a few to `/api/agent/drive/` (cloud-worker/src/agentDrive.ts), as the
//! documents' are to the document API; the rules (what replaces what, where
//! a name is taken, who sees a section) are the worker's.
//!
//! What runs here and nowhere else is the moving of bytes: a file is hashed
//! before it is put (the worker never hashes: it stores the SHA-256 it is
//! told), sent in the parts the worker asks for, a few at a time, and a put
//! that was cut off goes on where it stopped (`Held`); a download is checked
//! against its SHA-256 before it is kept, and never writes over a local file
//! that differs. The shapes of the answers are `wire.ts`'s `DriveFile`,
//! `DriveVersion`, `DriveUpload` (change all, as the contract says); this
//! file reads only the fields it says something of, and passes the rest on
//! as JSON as they came.

use std::collections::{BTreeMap, HashSet, VecDeque};
use std::fs::{self, File};
use std::io::{IsTerminal, Read, Seek, SeekFrom, Write};
use std::path::{Path, PathBuf};
use std::sync::Mutex;
use std::time::{Instant, UNIX_EPOCH};

use ring::digest;
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};

use crate::args::{self, Accepts, Args};
use crate::commands::{
    day_query, follow_drive_links, mention_words, message, relink_drive, section_words, session, strings, text, today_query, where_words, wheres, Ctx, Session,
};
use crate::creds::{config_dir, write_private};
use crate::http::{not_a_worker, too_old, Body, Client};
use crate::text::{ago, at_when, list, local_zone, plural, size, when};
use crate::{help, Command, Failure};

/// How many parts of one file are sent at once (docs/drive.md,
/// *Uploading*, 2). It is each uploader's own, as the engine's is.
const DRIVE_PARALLEL: usize = 3;

/// The resumable uploads this machine has under way, in the login's folder.
const HELD_FILE: &str = "drive-uploads.json";

pub const COMMANDS: &[Command] = &[
    Command {
        name: "drive ls",
        usage: "doklin drive ls [folder] [--deep] [--deleted] [--where <tag>=<value>]… [--kind k] [--type ext] [--sort tag]",
        about: "What a folder of the Drive holds: its folders, and its files with their versions, tags and descriptions. With no folder, the sections that have a Drive. --deep lists everything beneath the folder, and with no folder the whole Drive; --deleted a section's Recently deleted, each with its id. --where, --kind and --type list only the files that have them; --sort orders by a tag, -<tag> the other way.",
        accepts: Accepts { values: &["where", "kind", "type", "sort"], switches: &["deep", "deleted"] },
        run: ls,
    },
    Command {
        name: "drive info",
        usage: "doklin drive info <file>",
        about: "A file's size, type, who uploaded it and when, its versions, tags and description, the documents that use it and its download addresses.",
        accepts: Accepts { values: &[], switches: &[] },
        run: info,
    },
    Command {
        name: "drive versions",
        usage: "doklin drive versions <file>",
        about: "Every version of a file, newest first: its number, who uploaded it, when, and its size.",
        accepts: Accepts { values: &[], switches: &[] },
        run: versions,
    },
    Command {
        name: "drive get",
        usage: "doklin drive get <file|folder> [-o <file|folder/|->] [--version n] [--force]",
        about: "Download a file, or a folder as itself, into the folder you are in. -o names where: a file, a folder (ending in a slash), or - for stdout, with the file's facts on stderr. A local file that differs is never written over without --force. What arrives is checked against its SHA-256, and a damaged download is not kept.",
        accepts: Accepts { values: &["output", "version"], switches: &["force"] },
        run: get,
    },
    Command {
        name: "drive put",
        usage: "doklin drive put <local>… <to> [--if-rev n | --force]",
        about: "Upload files or folders. A destination ending in a slash, or a section's own name, is a folder to put into; anything else is the file's whole path. Folders of the destination that are missing are made. Replacing a file needs --if-rev, the version yours replaces, or --force. A put that was cut off goes on where it stopped when the same command runs again.",
        accepts: Accepts { values: &["if-rev"], switches: &["force"] },
        run: put,
    },
    Command {
        name: "drive mkdir",
        usage: "doklin drive mkdir <folder>",
        about: "Make a folder, and any above it that are missing. One that is there already is no error.",
        accepts: Accepts { values: &[], switches: &[] },
        run: mkdir,
    },
    Command {
        name: "drive mv",
        usage: "doklin drive mv <from> <to>",
        about: "Rename or move a file or a folder. A destination ending in a slash, or a section's own name, is a folder to move into; folders of it that are missing are made. Moving to another section changes who sees it: the answer says who does now.",
        accepts: Accepts { values: &[], switches: &[] },
        run: mv,
    },
    Command {
        name: "drive rm",
        usage: "doklin drive rm <path>… [-r]",
        about: "Move files, or with -r a folder and everything in it, to Recently deleted. doklin drive restore brings them back for 30 days.",
        accepts: Accepts { values: &[], switches: &["recursive"] },
        run: rm,
    },
    Command {
        name: "drive restore",
        usage: "doklin drive restore <path|id>",
        about: "Bring back what rm removed, as it was, every version. A path names the newest deleted thing that had it; doklin drive ls --deleted <section> gives the ids.",
        accepts: Accepts { values: &[], switches: &[] },
        run: restore,
    },
    Command {
        name: "drive revert",
        usage: "doklin drive revert <file> --to <n> --if-rev <current>",
        about: "Make an older version the newest again, as a new version. --if-rev is the version that is current as you see it, so nothing newer is put aside without you knowing.",
        accepts: Accepts { values: &["to", "if-rev"], switches: &[] },
        run: revert,
    },
    Command {
        name: "drive link",
        usage: "doklin drive link <file> [--version n]\n       doklin drive link <file> --download [--hours n] [--version n]\n       doklin drive link rm <file> <id>",
        about: "A file's link, for people in the workspace: it opens the file in Doklin. With --download, instead, an address anyone can fetch the file from, for 24 hours or --hours (up to 72), shown this once. rm switches a download address off.",
        accepts: Accepts { values: &["hours", "version"], switches: &["download"] },
        run: link,
    },
    Command {
        name: "drive comments",
        usage: "doklin drive comments <file>",
        about: "A file's comment threads, oldest first: each comment with who wrote it and when, the version of the file it was written on, and whether the thread is resolved. A thread is on the whole file.",
        accepts: Accepts { values: &[], switches: &[] },
        run: comments,
    },
    Command {
        name: "drive comment",
        usage: "doklin drive comment <file> -m \"…\"",
        about: "Start a comment thread on a file. @ and a person's name mentions them: they are told, if they can open the file.",
        accepts: Accepts { values: &["message"], switches: &[] },
        run: comment,
    },
    Command {
        name: "drive reply",
        usage: "doklin drive reply <file> <thread> -m \"…\"",
        about: "Answer a thread on a file (doklin drive comments gives the ids). @ and a person's name mentions them.",
        accepts: Accepts { values: &["message"], switches: &[] },
        run: reply,
    },
    Command {
        name: "drive resolve",
        usage: "doklin drive resolve <file> <thread> [--reopen]",
        about: "Mark a thread on a file done. --reopen makes a resolved thread open again.",
        accepts: Accepts { values: &[], switches: &["reopen"] },
        run: resolve,
    },
    Command {
        name: "drive tag",
        usage: "doklin drive tag <file> <tag>=<value>…",
        about: "Set a file's tags, from the workspace's list as a document's are (doklin help tags); <tag>= removes one. Tagging is no edit: the file's version and who last changed it stay.",
        accepts: Accepts { values: &[], switches: &[] },
        run: tag,
    },
    Command {
        name: "drive describe",
        usage: "doklin drive describe <file> -m \"…\"",
        about: "Say what a file is, in a sentence or two, for people and for search. -m \"\" clears it. Describing is no edit.",
        accepts: Accepts { values: &["message"], switches: &[] },
        run: describe,
    },
];

/// Words people reach for that are another command here.
const SYNONYMS: &[(&str, &str)] = &[
    ("upload", "put"),
    ("cp", "put"),
    ("download", "get"),
    ("cat", "get"),
    ("list", "ls"),
    ("delete", "rm"),
    ("del", "rm"),
    ("move", "mv"),
    ("rename", "mv"),
    ("undelete", "restore"),
    ("rollback", "revert"),
    ("current", "revert"),
    ("history", "versions"),
    ("stat", "info"),
    ("show", "info"),
    ("share", "link"),
    ("label", "tag"),
    ("tags", "tag"),
    ("desc", "describe"),
    ("description", "describe"),
    ("note", "describe"),
];

/// `doklin drive <verb> …`: everything after `drive`.
pub fn run(raw: &[String], json: bool) -> Result<(), Failure> {
    let Some(verb) = raw.first() else {
        return help::print(Some("drive"));
    };
    if matches!(verb.as_str(), "help" | "--help" | "-h") {
        return help::print(Some("drive"));
    }
    let Some(command) = COMMANDS.iter().find(|c| c.name.strip_prefix("drive ") == Some(verb.as_str())) else {
        return Err(unknown(verb));
    };
    let mut args = args::parse(&raw[1..], &command.accepts)?;
    if args.has("help") {
        help::command(command);
        return Ok(());
    }
    let mut ctx = Ctx { json, dry_run: args.has("dry-run"), workspace: args.value("workspace").map(String::from) };
    // A file's link wherever a file is named: the path it leads to.
    follow_drive_links(&mut args, &mut ctx, verb, command.accepts.values.contains(&"version"))?;
    (command.run)(&args, &ctx)
}

fn unknown(verb: &str) -> Failure {
    if matches!(verb, "find" | "search") {
        return Failure::usage(format!("There is no doklin drive {}. Did you mean doklin search … --drive? (doklin help drive)", verb));
    }
    match SYNONYMS.iter().find(|(word, _)| *word == verb) {
        Some((word, meant)) => Failure::usage(format!("There is no doklin drive {}. Did you mean doklin drive {}? (doklin help drive)", word, meant)),
        None if verb.starts_with('-') => Failure::usage(format!("Say a command first: doklin drive <command> {}. (doklin help drive)", verb)),
        None => Failure::usage(format!("\"{}\" is not a doklin drive command. (doklin help drive)", verb)),
    }
}

/* ---------- Words ---------- */

/// A path as a command line takes it: in quotes when it holds a space.
fn quoted(path: &str) -> String {
    if path.contains(' ') {
        format!("\"{}\"", path)
    } else {
        path.to_string()
    }
}

fn num(v: &Value, key: &str) -> u64 {
    v.get(key).and_then(Value::as_u64).unwrap_or(0)
}

/// Who a row names, by name when the domain could say it.
fn who<'a>(v: &'a Value, key: &str) -> &'a str {
    v.get(key).and_then(Value::as_str).unwrap_or("somebody")
}

/// A file's or a version's row: `version 5 · 120.0 KB · Maya, 2 h ago`.
pub(crate) fn version_row(v: &Value, n: u64) -> String {
    format!("version {} · {} · {}, {}", n, size(num(v, "size")), who(v, "byName"), ago(num(v, "at")))
}

/// A file's tags in words, as the list spells them: `status: Final · owner:
/// Maya Chen`. None when it has none.
pub(crate) fn tags_line(file: &Value) -> Option<String> {
    let tags = file["tags"].as_array().filter(|t| !t.is_empty())?;
    Some(tags.iter().map(|t| format!("{}: {}", text(t, "name"), text(t, "value"))).collect::<Vec<_>>().join(" · "))
}

/// The lines beneath a file's row: its tags, then its description.
pub(crate) fn beneath(file: &Value) -> Vec<String> {
    let mut lines: Vec<String> = tags_line(file).into_iter().map(|t| format!("  {}", t)).collect();
    lines.extend(text(file, "description").lines().filter(|l| !l.trim().is_empty()).map(|l| format!("  {}", l)));
    lines
}

/// The last name of a path.
fn name_of(path: &str) -> &str {
    path.trim_end_matches('/').rsplit('/').next().unwrap_or(path)
}

/// The folder a path is in, when it is in one below its section's top.
fn parent_of(path: &str) -> Option<&str> {
    path.trim_end_matches('/').rsplit_once('/').map(|(parent, _)| parent)
}

/// A number a flag was given.
fn count_flag(args: &Args, flag: &str, what: &str) -> Result<Option<u64>, Failure> {
    match args.value(flag) {
        None => Ok(None),
        Some(raw) => raw.trim().parse::<u64>().ok().filter(|n| *n > 0).map(Some).ok_or_else(|| Failure::usage(format!("--{} takes {}, such as 4", flag, what))),
    }
}

/// The `code` a refusal of the worker's carries.
fn code_of(failure: &Failure) -> &str {
    failure.detail.as_ref().and_then(|d| d.get("code")).and_then(Value::as_str).unwrap_or("")
}

/// Refusals that end a command that goes through several things: no
/// login, a worker without the Drive, a limit, an old doklin. Each would
/// refuse every one after it the same way.
fn ends_everything(failure: &Failure) -> bool {
    matches!(failure.exit, 4 | 6 | 7 | 8 | 9)
}

/// One refused thing of several, on stderr: the sentence, or with `--json`
/// the worker's JSON with where it was.
fn say_refused(ctx: &Ctx, failure: &Failure, path: &str) {
    if ctx.json {
        let mut line = json!({ "error": failure.message, "exit": failure.exit, "path": path });
        if let Some(detail) = &failure.detail {
            for key in ["code", "current"] {
                if let Some(v) = detail.get(key) {
                    line[key] = v.clone();
                }
            }
        }
        eprintln!("{}", line);
    } else {
        eprintln!("doklin: {}", failure.message);
    }
}

/// What a command that goes through several things ends with: the first
/// refusal's exit, said already, when there was one.
struct Refused {
    first: Option<i32>,
    count: usize,
}

impl Refused {
    fn new() -> Self {
        Refused { first: None, count: 0 }
    }
    fn note(&mut self, ctx: &Ctx, failure: &Failure, path: &str) {
        say_refused(ctx, failure, path);
        self.first.get_or_insert(failure.exit);
        self.count += 1;
    }
    /// The command's own end: 0, or the first refusal's exit with nothing
    /// more to say (each was said as it came).
    fn end(&self) -> Result<(), Failure> {
        match self.first {
            None => Ok(()),
            Some(exit) => Err(Failure::said(exit)),
        }
    }
}

/* ---------- Answers that come a page at a time ---------- */

/// The whole answer to a `GET`, its pages joined: `next` is asked for again
/// as `after` until an answer has none, and each of `lists` is joined.
fn all_pages(s: &Session, route: &str, query: &[(&str, &str)], lists: &[&str]) -> Result<Value, Failure> {
    let mut whole = s.client.send("GET", route, query, &[], None)?.json()?;
    let mut next = whole.as_object_mut().and_then(|o| o.remove("next"));
    let mut asked: Vec<String> = Vec::new();
    while let Some(cursor) = next {
        let after = match cursor {
            Value::String(s) => s,
            Value::Number(n) => n.to_string(),
            _ => return Err(not_a_worker()),
        };
        // A cursor that does not move on would be asked for ever.
        if asked.contains(&after) {
            return Err(not_a_worker());
        }
        let mut q = query.to_vec();
        q.push(("after", after.as_str()));
        let mut page = s.client.send("GET", route, &q, &[], None)?.json()?;
        next = page.as_object_mut().and_then(|o| o.remove("next"));
        for key in lists {
            if let (Some(Value::Array(more)), Some(Value::Array(rows))) = (page.get_mut(*key).map(Value::take), whole.get_mut(*key)) {
                rows.extend(more);
            } else if let Some(more) = page.get(*key) {
                if whole.get(*key).is_none() {
                    whole[*key] = more.clone();
                }
            }
        }
        asked.push(after);
    }
    Ok(whole)
}

/// One version of a file, by its number: from `info`'s versions, a page at
/// a time until it is there. The file's answer comes with it.
fn version_of(s: &Session, path: &str, n: u64) -> Result<(Value, Value), Failure> {
    let mut query: Vec<(&str, String)> = vec![("path", path.to_string())];
    let mut asked: Vec<String> = Vec::new();
    loop {
        let q: Vec<(&str, &str)> = query.iter().map(|(k, v)| (*k, v.as_str())).collect();
        let page = s.client.send("GET", "drive/info", &q, &[], None)?.json()?;
        if let Some(v) = page["versions"].as_array().into_iter().flatten().find(|v| v["version"].as_u64() == Some(n)) {
            return Ok((page["file"].clone(), v.clone()));
        }
        let next = match &page["next"] {
            Value::String(c) => c.clone(),
            Value::Number(c) => c.to_string(),
            _ => {
                let file = &page["file"];
                return Err(Failure::not_found(format!("{} has no version {}. Its newest is version {}.", text(file, "path"), n, num(file, "version"))));
            }
        };
        if asked.contains(&next) {
            return Err(not_a_worker());
        }
        asked.push(next.clone());
        query.retain(|(k, _)| *k != "after");
        query.push(("after", next));
    }
}

/* ---------- Bytes ---------- */

fn hex(bytes: &[u8]) -> String {
    bytes.iter().map(|b| format!("{:02x}", b)).collect()
}

/// A local file's SHA-256, as the worker keeps a version's.
fn sha256_of(path: &Path) -> Result<String, Failure> {
    let mut file = File::open(path).map_err(|e| local_failure(path, e))?;
    let mut ctx = digest::Context::new(&digest::SHA256);
    let mut buf = vec![0u8; 1024 * 1024];
    loop {
        let n = file.read(&mut buf).map_err(|e| local_failure(path, e))?;
        if n == 0 {
            return Ok(hex(ctx.finish().as_ref()));
        }
        ctx.update(&buf[..n]);
    }
}

fn local_failure(path: &Path, e: std::io::Error) -> Failure {
    Failure::other(format!("{} could not be read on this machine: {}", path.display(), e))
}

/// A transfer's progress, on stderr: one line that updates on a terminal;
/// elsewhere a line at each tenth of a file of more than one part.
struct Progress {
    name: String,
    total: u64,
    done: u64,
    tty: bool,
    tenths: bool,
    said: u64,
    drawn: Option<Instant>,
}

impl Progress {
    fn new(name: &str, total: u64, tenths: bool) -> Self {
        Progress { name: name.to_string(), total, done: 0, tty: std::io::stderr().is_terminal(), tenths, said: 0, drawn: None }
    }

    fn add(&mut self, n: u64) {
        self.done = (self.done + n).min(self.total);
        if self.tty {
            if self.drawn.is_none_or(|at| at.elapsed().as_millis() >= 100) || self.done == self.total {
                eprint!("\r\x1b[2K{}  {} of {}", self.name, size(self.done), size(self.total));
                self.drawn = Some(Instant::now());
            }
        } else if self.tenths && self.total > 0 {
            let tenth = self.done * 10 / self.total;
            if tenth > self.said {
                self.said = tenth;
                eprintln!("{}: {}% ({} of {})", self.name, tenth * 10, size(self.done), size(self.total));
            }
        }
    }

    fn end(&self) {
        if self.tty && self.drawn.is_some() {
            eprint!("\r\x1b[2K");
        }
    }
}

/// The facts of the version a download is: what `get` answers.
struct Facts {
    path: String,
    version: u64,
    size: u64,
    sha256: String,
    by_name: String,
    at: u64,
}

impl Facts {
    fn of(path: &str, v: &Value, n: u64) -> Facts {
        Facts {
            path: path.to_string(),
            version: n,
            size: num(v, "size"),
            sha256: text(v, "sha256").to_string(),
            by_name: who(v, "byName").to_string(),
            at: num(v, "at"),
        }
    }

    fn answer(&self, saved: &str) -> Value {
        json!({
            "path": self.path, "version": self.version, "size": self.size, "sha256": self.sha256,
            "byName": self.by_name, "at": self.at, "saved": saved,
        })
    }
}

/// Where a download goes.
enum Into {
    Stdout,
    File(PathBuf),
}

/// One version's bytes to `into`, checked against its SHA-256 before they
/// are kept, and never over a local file that differs unless `force`.
fn fetch(xfer: &Client, ctx: &Ctx, facts: &Facts, into: &Into, force: bool) -> Result<Value, Failure> {
    let name = name_of(&facts.path).to_string();
    if let Into::File(local) = into {
        if local.is_file() {
            let shown = local.display().to_string();
            if sha256_of(local)? == facts.sha256 {
                let mut answer = facts.answer(&shown);
                answer["unchanged"] = json!(true);
                return Ok(answer);
            }
            if !force {
                return Err(Failure::conflict(format!(
                    "{} is already on this machine and is not version {} of {}. Say -o <another name> to keep both, or --force to replace it.",
                    shown, facts.version, facts.path
                )));
            }
        } else if local.is_dir() {
            return Err(Failure::conflict(format!(
                "{} is a folder on this machine. Say -o <another name> for the file, or -o {}/ to put it in that folder.",
                local.display(),
                local.display()
            )));
        }
    }
    let saved = match into {
        Into::Stdout => "-".to_string(),
        Into::File(local) => local.display().to_string(),
    };
    if ctx.dry_run {
        let mut answer = facts.answer(&saved);
        answer["dryRun"] = json!(true);
        return Ok(answer);
    }

    // Into a file of its own beside where it goes, kept only once it is whole and checked.
    let temp = match into {
        Into::File(local) => {
            let dir = local.parent().filter(|d| !d.as_os_str().is_empty()).unwrap_or(Path::new("."));
            fs::create_dir_all(dir).map_err(|e| Failure::other(format!("could not make {} on this machine: {}", dir.display(), e)))?;
            dir.join(format!(".{}.doklin-{}", name, std::process::id()))
        }
        Into::Stdout => std::env::temp_dir().join(format!("doklin-{}-{}", std::process::id(), facts.version)),
    };
    let result = download_to(xfer, facts, &name, &temp);
    let checked = match result {
        Ok(()) => Ok(()),
        Err(e) => {
            let _ = fs::remove_file(&temp);
            Err(e)
        }
    };
    checked?;
    match into {
        Into::File(local) => {
            fs::rename(&temp, local).map_err(|e| {
                let _ = fs::remove_file(&temp);
                Failure::other(format!("could not write {} on this machine: {}", local.display(), e))
            })?;
        }
        Into::Stdout => {
            let copied = File::open(&temp).and_then(|mut f| std::io::copy(&mut f, &mut std::io::stdout().lock()));
            let _ = fs::remove_file(&temp);
            copied.map_err(|e| Failure::other(format!("could not write {} to stdout: {}", name, e)))?;
        }
    }
    Ok(facts.answer(&saved))
}

/// The version's bytes into `temp`, hashed as they come; an error when what
/// arrived is not what the worker says the version is.
fn download_to(xfer: &Client, facts: &Facts, name: &str, temp: &Path) -> Result<(), Failure> {
    let mut out = File::create(temp).map_err(|e| Failure::other(format!("could not write {} on this machine: {}", temp.display(), e)))?;
    let mut hash = digest::Context::new(&digest::SHA256);
    let mut progress = Progress::new(name, facts.size, false);
    let version = facts.version.to_string();
    let mut sink = |piece: &[u8]| -> Result<(), Failure> {
        hash.update(piece);
        progress.add(piece.len() as u64);
        out.write_all(piece).map_err(|e| Failure::other(format!("could not write {} on this machine: {}", temp.display(), e)))
    };
    let reply = xfer.download("drive/get", &[("path", facts.path.as_str()), ("v", version.as_str())], &mut sink);
    progress.end();
    let reply = reply?;
    out.sync_all().map_err(|e| Failure::other(format!("could not write {} on this machine: {}", temp.display(), e)))?;
    let said = reply.header("x-doklin-sha256").unwrap_or(&facts.sha256).to_string();
    if hex(hash.finish().as_ref()) != said || said != facts.sha256 {
        return Err(Failure::other(format!("{} arrived damaged, so it was not saved. Try again.", name)));
    }
    Ok(())
}

/* ---------- Looking ---------- */

fn ls(args: &Args, ctx: &Ctx) -> Result<(), Failure> {
    args.at_most(1)?;
    let dir = args.positionals.first().map(|d| d.trim_end_matches('/')).unwrap_or("");
    let (deep, deleted) = (args.has("deep"), args.has("deleted"));
    let wheres = wheres(args)?;
    let (kind, kind_of, sort) = (args.value("kind"), args.value("type"), args.value("sort"));
    let narrowed = !wheres.is_empty() || kind.is_some() || kind_of.is_some();
    if (narrowed || sort.is_some()) && deleted {
        return Err(Failure::usage("--deleted lists Recently deleted as it is: it takes no --where, --kind, --type or --sort"));
    }
    if (narrowed || sort.is_some()) && dir.is_empty() && !deep {
        return Err(Failure::usage("say which folder, or --deep for the whole Drive: doklin drive ls Library --where status=Final"));
    }
    if deleted && dir.is_empty() {
        return Err(Failure::usage("say which section's Recently deleted: doklin drive ls --deleted Library"));
    }
    if deleted && deep {
        return Err(Failure::usage("--deleted lists a section's Recently deleted, all of it: it takes no --deep"));
    }
    let s = session(ctx)?;
    let mut query = vec![("dir", dir)];
    if deep {
        query.push(("deep", "1"));
    }
    if deleted {
        query.push(("deleted", "1"));
    }
    query.extend(wheres.iter().map(|w| ("where", w.as_str())));
    if let Some(kind) = kind {
        query.push(("kind", kind));
    }
    if let Some(ext) = kind_of {
        query.push(("type", ext.trim_start_matches('.')));
    }
    if let Some(sort) = sort {
        query.push(("sort", sort));
    }
    let (today, zone) = (today_query(), local_zone());
    if !wheres.is_empty() {
        day_query(&mut query, &today, &zone);
    }
    let v = all_pages(&s, "drive/ls", &query, &["folders", "files", "shares"])?;
    // A worker from before tags lists the folder as it is, and says nothing of them.
    if (narrowed || sort.is_some()) && v.get("where").is_none() {
        return Err(too_old(s.ws.domain()));
    }
    ctx.answer(&v, || {
        let mut lines = Vec::new();
        if let Some(sections) = v["sections"].as_array() {
            lines.extend(sections.iter().map(section_words));
            if lines.is_empty() {
                lines.push("There is no section with a Drive that you can see.".to_string());
            }
            return lines.join("\n");
        }
        let since = |row: &Value| format!("deleted by {}, {}", who(row, "deletedByName"), ago(num(row, "deletedAt")));
        for folder in v["folders"].as_array().into_iter().flatten() {
            if deleted {
                lines.push(format!("{}/  {}  {}", text(folder, "path"), since(folder), text(folder, "id")));
            } else {
                lines.push(format!("{}/", text(folder, "path")));
            }
        }
        // A share sitting here is listed, never opened: `ls` of its path is what is in it.
        for share in v["shares"].as_array().into_iter().flatten() {
            match share.get("file") {
                Some(file) => lines.push(format!("{}  {}  (shared)", text(share, "path"), version_row(file, num(file, "version")))),
                None => lines.push(format!("{}/  (shared)", text(share, "path"))),
            }
        }
        for file in v["files"].as_array().into_iter().flatten() {
            let row = version_row(file, num(file, "version"));
            if deleted {
                lines.push(format!(
                    "{}  version {} · {} · {}  {}",
                    text(file, "path"),
                    num(file, "version"),
                    size(num(file, "size")),
                    since(file),
                    text(file, "id")
                ));
            } else {
                lines.push(format!("{}  {}", text(file, "path"), row));
                lines.extend(beneath(file));
            }
        }
        if narrowed {
            let files = v["files"].as_array().map_or(0, Vec::len);
            let place = match text(&v, "dir") {
                "" => "in the Drive".to_string(),
                d => format!("under {}", d),
            };
            let has = if wheres.is_empty() { String::new() } else { format!(" {} {}", if files == 1 { "has" } else { "have" }, where_words(&v)) };
            let what = match (kind, kind_of) {
                (Some(k), Some(t)) => format!(" of the kind {} and the type {}", k, t),
                (Some(k), None) => format!(" of the kind {}", k),
                (None, Some(t)) => format!(" of the type {}", t),
                (None, None) => String::new(),
            };
            lines.push(match (files, has.is_empty()) {
                (0, false) => format!("No file{} {} has {}.", what, place, where_words(&v)),
                (0, true) => format!("No file{} {}.", what, place),
                (n, _) => format!("{}{} {}{}.", plural(n, "file", "files"), what, place, has),
            });
            return lines.join("\n");
        }
        if lines.is_empty() {
            return if deleted { format!("Nothing is in {}'s Recently deleted.", text(&v, "dir")) } else { "Nothing here yet.".to_string() };
        }
        if deleted {
            lines.push("Bring one back with doklin drive restore <path or id>.".to_string());
        }
        lines.join("\n")
    });
    Ok(())
}

fn info(args: &Args, ctx: &Ctx) -> Result<(), Failure> {
    let path = args.need(0, "which file — doklin drive info <file>")?;
    args.at_most(1)?;
    let s = session(ctx)?;
    let v = s.client.send("GET", "drive/info", &[("path", path)], &[], None)?.json()?;
    ctx.answer(&v, || {
        let file = &v["file"];
        let label = |l: &str| format!("  {:<9} ", l);
        let mut lines = vec![text(file, "path").to_string()];
        lines.push(format!("{}{}", label("current"), version_row(file, num(file, "version"))));
        lines.push(format!("{}{}, {}", label("first"), who(file, "createdByName"), when(num(file, "createdAt"))));
        let kind = match text(file, "type") {
            "" => "no extension".to_string(),
            t => t.to_string(),
        };
        lines.push(format!("{}{}", label("type"), kind));
        if let Some(said) = thumbnail_line(&file["thumb"]) {
            lines.push(format!("{}{}", label("thumbnail"), said));
        }
        if let Some(tags) = tags_line(file) {
            lines.push(format!("{}{}", label("tags"), tags));
        }
        for (i, line) in text(file, "description").lines().enumerate() {
            lines.push(format!("{}{}", label(if i == 0 { "about" } else { "" }), line));
        }
        let n = num(file, "version");
        lines.push(format!("{}{}", label("versions"), if n == 1 { "1".to_string() } else { format!("{} (doklin drive versions)", n) }));
        if let Some(used) = v["usedIn"].as_array() {
            let mut paths: Vec<String> = used.iter().map(|u| text(u, "path").to_string()).collect();
            if v["usedInMore"].as_bool() == Some(true) {
                paths.push("and more".to_string());
            }
            lines.push(format!("{}{}", label("used in"), if paths.is_empty() { "no document".to_string() } else { paths.join(", ") }));
        }
        if let Some(link) = v.get("link").and_then(Value::as_str) {
            lines.push(format!("{}{}", label("link"), link));
        }
        for l in v["links"].as_array().into_iter().flatten() {
            lines.push(format!(
                "{}{} · version {} · made by {} · works until {}",
                label("download"),
                text(l, "id"),
                num(l, "version"),
                who(l, "byName"),
                when(num(l, "until"))
            ));
        }
        lines.join("\n")
    });
    Ok(())
}

/// What `info` says of a file's thumbnail (the worker's `thumb.state`); none
/// for a type that has none. The picture itself is `thumbnail` in `--json`.
fn thumbnail_line(thumb: &Value) -> Option<String> {
    let size = match (thumb.get("w").and_then(Value::as_u64), thumb.get("h").and_then(Value::as_u64)) {
        (Some(w), Some(h)) => format!(", of a {} × {} picture", w, h),
        _ => String::new(),
    };
    match text(thumb, "state") {
        "made" if thumb.get("small").is_some() => Some(format!("made{}; --json carries it as a data: address", size)),
        "made" => Some(format!("made{}", size)),
        "pending" => Some("being made".to_string()),
        "later" => Some("waits for Cloudflare's monthly allowance to come back".to_string()),
        "failed" => Some("none: Cloudflare could not read this file".to_string()),
        "self" => Some("none needed: the apps draw the file itself".to_string()),
        _ => None,
    }
}

fn versions(args: &Args, ctx: &Ctx) -> Result<(), Failure> {
    let path = args.need(0, "which file — doklin drive versions <file>")?;
    args.at_most(1)?;
    let s = session(ctx)?;
    let whole = all_pages(&s, "drive/info", &[("path", path)], &["versions"])?;
    let v = json!({ "file": whole["file"], "versions": whole["versions"] });
    ctx.answer(&v, || {
        let current = num(&v["file"], "version");
        let mut lines = vec![text(&v["file"], "path").to_string()];
        for version in v["versions"].as_array().into_iter().flatten() {
            let n = num(version, "version");
            let made = version.get("madeFrom").and_then(Value::as_u64).map(|m| format!("  (made from version {})", m)).unwrap_or_default();
            let mark = if n == current { "  (current)" } else { "" };
            lines.push(format!("  {}{}{}", version_row(version, n), made, mark));
        }
        lines.join("\n")
    });
    Ok(())
}

/* ---------- Downloading ---------- */

fn get(args: &Args, ctx: &Ctx) -> Result<(), Failure> {
    let path = args.need(0, "which file or folder — doklin drive get <file|folder>")?;
    args.at_most(1)?;
    let version = count_flag(args, "version", "a version's number")?;
    let s = session(ctx)?;
    // `info` first: no byte is asked for that is here already, and a
    // folder is known by `info` refusing it.
    match s.client.send("GET", "drive/info", &[("path", path)], &[], None) {
        Ok(reply) => get_file(&s, ctx, args, reply.json()?, version),
        Err(not_a_file) if not_a_file.status == Some(400) => {
            match all_pages(&s, "drive/ls", &[("dir", path.trim_end_matches('/')), ("deep", "1")], &["folders", "files"]) {
                Ok(listing) => get_folder(&s, ctx, args, listing, version),
                Err(_) => Err(not_a_file),
            }
        }
        Err(e) => Err(e),
    }
}

fn get_file(s: &Session, ctx: &Ctx, args: &Args, info: Value, version: Option<u64>) -> Result<(), Failure> {
    let file = &info["file"];
    let path = text(file, "path").to_string();
    let current = num(file, "version");
    let facts = match version {
        None => Facts::of(&path, file, current),
        Some(n) if n == current => Facts::of(&path, file, n),
        Some(n) => match info["versions"].as_array().into_iter().flatten().find(|v| num(v, "version") == n) {
            Some(v) => Facts::of(&path, v, n),
            None => Facts::of(&path, &version_of(s, &path, n)?.1, n),
        },
    };
    let name = name_of(&path).to_string();
    let into = match args.value("output") {
        Some("-") => Into::Stdout,
        Some(o) if o.ends_with('/') || Path::new(o).is_dir() => Into::File(Path::new(o).join(&name)),
        Some(o) => Into::File(PathBuf::from(o)),
        None => Into::File(PathBuf::from(&name)),
    };
    let xfer = Client::for_transfers(&s.ws.endpoint, Some(&s.ws.token));
    let mut answer = fetch(&xfer, ctx, &facts, &into, args.has("force"))?;
    if facts.version != current {
        answer["current"] = json!(current);
    }
    let words = || {
        let older = if facts.version != current { format!(" The current version is {}.", current) } else { String::new() };
        if answer.get("unchanged").is_some() {
            format!("{} is already version {} of {}. Nothing was downloaded.", text(&answer, "saved"), facts.version, path)
        } else {
            let verb = if ctx.dry_run { "Would save" } else { "Saved" };
            let at = if matches!(into, Into::Stdout) { "it to stdout".to_string() } else { text(&answer, "saved").to_string() };
            format!("{} {}: version {} of {}, {}, {}, {}.{}", verb, at, facts.version, path, size(facts.size), facts.by_name, when(facts.at), older)
        }
    };
    if matches!(into, Into::Stdout) {
        // The bytes are on stdout; what they are goes to stderr.
        eprintln!("{}", if ctx.json { answer.to_string() } else { words() });
    } else {
        ctx.answer(&answer, words);
    }
    Ok(())
}

fn get_folder(s: &Session, ctx: &Ctx, args: &Args, listing: Value, version: Option<u64>) -> Result<(), Failure> {
    let dir = text(&listing, "dir").to_string();
    if version.is_some() {
        return Err(Failure::usage(format!("--version names a version of one file, and {} is a folder", dir)));
    }
    let out = args.value("output");
    if out == Some("-") {
        return Err(Failure::usage("-o - writes one file to stdout. To get a folder, name the folder it goes into: -o kit/"));
    }
    // The folder comes as itself, into the folder named or the one we are in.
    let base = Path::new(out.unwrap_or(".")).join(name_of(&dir));
    let prefix = format!("{}/", dir);
    let under = |path: &str| base.join(path.strip_prefix(&prefix).unwrap_or(path));
    if !ctx.dry_run {
        let mut made = vec![base.clone()];
        made.extend(listing["folders"].as_array().into_iter().flatten().map(|f| under(text(f, "path"))));
        for folder in made {
            if folder.is_file() {
                return Err(Failure::conflict(format!(
                    "{} is a file on this machine, where the folder {} would go.",
                    folder.display(),
                    name_of(&folder.to_string_lossy())
                )));
            }
            fs::create_dir_all(&folder).map_err(|e| Failure::other(format!("could not make {} on this machine: {}", folder.display(), e)))?;
        }
    }
    let xfer = Client::for_transfers(&s.ws.endpoint, Some(&s.ws.token));
    let mut got = Vec::new();
    let mut refused = Refused::new();
    for file in listing["files"].as_array().into_iter().flatten() {
        let path = text(file, "path");
        let facts = Facts::of(path, file, num(file, "version"));
        match fetch(&xfer, ctx, &facts, &Into::File(under(path)), args.has("force")) {
            Ok(answer) => got.push(answer),
            Err(e) if ends_everything(&e) => return Err(e),
            Err(e) => refused.note(ctx, &e, path),
        }
    }
    let mut v = json!({ "got": got });
    if refused.count > 0 {
        v["refused"] = json!(refused.count);
    }
    ctx.answer(&v, || {
        let fresh = got.iter().filter(|g| g.get("unchanged").is_none()).count();
        let verb = if ctx.dry_run { "Would get" } else { "Got" };
        let mut said = format!("{} {} of {} into {}.", verb, plural(fresh, "file", "files"), dir, base.display());
        let same = got.len() - fresh;
        if same > 0 {
            said.push_str(&format!(" {} here already, as {}.", plural(same, "was", "were"), if same == 1 { "it is" } else { "they are" }));
        }
        said
    });
    refused.end()
}

/* ---------- Uploading ---------- */

/// A put under way that can go on where it stopped: the upload's id, kept
/// beside the local file's path, size and modified time, and where it was
/// going (docs/drive.md, *Uploading*, 3). By domain, in
/// `drive-uploads.json` beside the login.
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
struct Held {
    local: String,
    size: u64,
    modified: u64,
    path: String,
    upload: String,
}

type HeldAll = BTreeMap<String, Vec<Held>>;

fn held_load() -> HeldAll {
    config_dir().ok().and_then(|dir| fs::read(dir.join(HELD_FILE)).ok()).and_then(|bytes| serde_json::from_slice(&bytes).ok()).unwrap_or_default()
}

/// Keep what is held, leaving out what can never go on: a local file that
/// is gone or changed.
fn held_save(all: &mut HeldAll) -> Result<(), Failure> {
    for list in all.values_mut() {
        list.retain(|h| local_state(Path::new(&h.local)).is_some_and(|(size, modified)| size == h.size && modified == h.modified));
    }
    all.retain(|_, list| !list.is_empty());
    write_private(&config_dir()?, HELD_FILE, &serde_json::to_vec_pretty(all).unwrap_or_default())
}

/// A local file's size and modified time (epoch ms).
fn local_state(path: &Path) -> Option<(u64, u64)> {
    let meta = fs::metadata(path).ok()?;
    let modified = meta.modified().ok()?.duration_since(UNIX_EPOCH).ok()?.as_millis() as u64;
    Some((meta.len(), modified))
}

/// One file to put: where it is here, and the path it goes to.
struct Item {
    local: PathBuf,
    path: String,
}

/// What a put was told beyond the files.
struct Asked {
    if_rev: Option<u64>,
    force: bool,
}

/// The local files and folders of a put, as files to send and folders to
/// make: a folder goes as itself, its hidden files and folders left out.
fn gather(locals: &[String], to: &str, into: bool) -> Result<(Vec<Item>, Vec<String>), Failure> {
    let dest = to.trim_end_matches('/');
    let mut items = Vec::new();
    let mut folders = Vec::new();
    for local in locals {
        let at = Path::new(local);
        let meta = fs::metadata(at).map_err(|_| Failure::not_found(format!("There is no {} on this machine.", local)))?;
        let name = local_name(at)?;
        if meta.is_dir() {
            walk(at, &format!("{}/{}", dest, name), &mut items, &mut folders)?;
        } else if meta.is_file() {
            let path = if into { format!("{}/{}", dest, name) } else { dest.to_string() };
            items.push(Item { local: at.to_path_buf(), path });
        } else {
            return Err(Failure::usage(format!("{} is neither a file nor a folder", local)));
        }
    }
    Ok((items, folders))
}

/// A local file's or folder's own name, as it goes to the Drive.
fn local_name(at: &Path) -> Result<String, Failure> {
    let named = at.file_name().map(|n| n.to_string_lossy().to_string());
    let named = match named {
        Some(n) => n,
        // `.` or `..`: the folder's own name.
        None => fs::canonicalize(at).ok().and_then(|p| p.file_name().map(|n| n.to_string_lossy().to_string())).unwrap_or_default(),
    };
    if named.is_empty() {
        return Err(Failure::usage(format!("{} has no name to put it under", at.display())));
    }
    Ok(named)
}

/// A local folder's files, and its folders that hold no folder (making
/// those makes every one above them), in name order.
fn walk(dir: &Path, path: &str, items: &mut Vec<Item>, folders: &mut Vec<String>) -> Result<(), Failure> {
    let mut entries: Vec<_> =
        fs::read_dir(dir).map_err(|e| local_failure(dir, e))?.filter_map(Result::ok).filter(|e| !e.file_name().to_string_lossy().starts_with('.')).collect();
    entries.sort_by_key(|e| e.file_name());
    let mut has_folder = false;
    for entry in entries {
        let name = entry.file_name().to_string_lossy().to_string();
        let at = entry.path();
        let meta = fs::metadata(&at).map_err(|e| local_failure(&at, e))?;
        if meta.is_dir() {
            has_folder = true;
            walk(&at, &format!("{}/{}", path, name), items, folders)?;
        } else if meta.is_file() {
            items.push(Item { local: at, path: format!("{}/{}", path, name) });
        }
    }
    if !has_folder {
        folders.push(path.to_string());
    }
    Ok(())
}

/// The sentences of *Replacing a file* an agent is told (A2, A3), with the
/// time as this machine tells it, from the refusal's fields.
fn replace_words(failure: Failure, path: &str, local: &str) -> Failure {
    let current = failure.detail.as_ref().map(|d| d["current"].clone()).unwrap_or(Value::Null);
    let n = num(&current, "version");
    let message = match code_of(&failure) {
        "needs_rev" if n > 0 => format!(
            "{} already exists (version {}, {}, {}). Put it again with --if-rev {} to replace that version, or --force.",
            path,
            n,
            who(&current, "byName"),
            when(num(&current, "at")),
            n
        ),
        "moved_on" if n > 0 => format!(
            "{} moved on: {} uploaded version {} {}. Get theirs beside yours (doklin drive get {} -o <another name>), make your change on it, then put it with --if-rev {}.",
            path,
            who(&current, "byName"),
            n,
            at_when(num(&current, "at")),
            quoted(path),
            n
        ),
        // Row 2 never refuses an agent: a name that is taken is a folder's.
        "exists" => format!("{} is a folder. To put {} into it, end the path with a slash: {}/", path, local, path),
        _ => return failure,
    };
    Failure { message, ..failure }
}

/// The folders a put or a move made, or would.
struct Made {
    paths: Vec<String>,
    /// Paths a dry run would make: what goes in them is new.
    would: Vec<String>,
}

impl Made {
    fn would_hold(&self, path: &str) -> bool {
        self.would.iter().any(|f| path.starts_with(&format!("{}/", f)))
    }
}

/// Make a folder and every one above it that is missing: true when one was
/// made (or a dry run would make one), false when it was all there.
fn make_folder(s: &Session, ctx: &Ctx, path: &str, made: &mut Made) -> Result<bool, Failure> {
    let mut body = json!({ "path": path });
    if ctx.dry_run {
        body["dryRun"] = json!(true);
    }
    match s.client.send("POST", "drive/folder", &[], &[], Some(Body::Json(&body))) {
        Ok(reply) => {
            reply.json()?;
            if ctx.dry_run {
                made.would.push(path.to_string());
            } else {
                made.paths.push(path.to_string());
            }
            Ok(true)
        }
        Err(e) if e.status == Some(409) && code_of(&e) == "exists" => Ok(false),
        Err(e) => Err(e),
    }
}

fn put(args: &Args, ctx: &Ctx) -> Result<(), Failure> {
    if args.positionals.len() < 2 {
        return Err(Failure::usage("say what to put and where — doklin drive put <local>… <to>"));
    }
    let (locals, to) = args.positionals.split_at(args.positionals.len() - 1);
    let to = to[0].as_str();
    let asked = Asked { if_rev: count_flag(args, "if-rev", "the number of the version yours replaces")?, force: args.has("force") };
    if asked.if_rev.is_some() && asked.force {
        return Err(Failure::usage("say --if-rev or --force, not both: --if-rev replaces the version you name, --force whatever is there"));
    }
    // A section's own name is a folder: every path starts with one.
    let into = to.ends_with('/') || !to.contains('/');
    let several = locals.len() > 1 || locals.iter().any(|l| Path::new(l).is_dir());
    if several && asked.if_rev.is_some() {
        return Err(Failure::usage("--if-rev names the version one file replaces. Put that file on its own."));
    }
    if several && !into {
        let what = match locals {
            [one] => format!("the folder {}", local_name(Path::new(one))?),
            _ if locals.iter().all(|l| Path::new(l).is_file()) => format!("{} files", locals.len()),
            _ => format!("these {}", locals.len()),
        };
        return Err(Failure::usage(format!("To put {}, name the folder they go into, ending in a slash: {}/", what, to)));
    }
    let (items, folders) = gather(locals, to, into)?;
    let s = session(ctx)?;
    let xfer = Client::for_transfers(&s.ws.endpoint, Some(&s.ws.token));
    let mut held = held_load();
    let mut made = Made { paths: Vec::new(), would: Vec::new() };
    // A folder's folders, the empty ones too, before its files.
    for folder in &folders {
        make_folder(&s, ctx, folder, &mut made)?;
    }
    let mut put = Vec::new();
    let mut refused = Refused::new();
    let mut ended = None;
    for item in &items {
        match put_one(&s, &xfer, ctx, item, &asked, &mut held, &mut made) {
            Ok(entry) => put.push(entry),
            Err(e) if ends_everything(&e) => {
                ended = Some(e);
                break;
            }
            Err(e) => refused.note(ctx, &e, &item.path),
        }
    }
    let mut v = json!({ "put": put, "refused": refused.count });
    if !made.paths.is_empty() || !made.would.is_empty() {
        v["madeFolders"] = json!(if ctx.dry_run { &made.would } else { &made.paths });
    }
    if !put.is_empty() || ended.is_none() {
        ctx.answer(&v, || put_words(&v, ctx.dry_run));
    }
    if let Some(e) = ended {
        return Err(e);
    }
    refused.end()
}

fn put_words(v: &Value, dry: bool) -> String {
    let mut lines = Vec::new();
    if let Some(folders) = v["madeFolders"].as_array() {
        let folders: Vec<String> = folders.iter().filter_map(Value::as_str).map(String::from).collect();
        lines.push(format!("{} {}.", if dry { "Would make" } else { "Made" }, list(&folders)));
    }
    for e in v["put"].as_array().into_iter().flatten() {
        let (from, path, n) = (text(e, "from"), text(e, "path"), num(e, "version"));
        if e.get("unchanged").is_some() {
            lines.push(
                e.get("message")
                    .and_then(Value::as_str)
                    .map(String::from)
                    .unwrap_or_else(|| format!("{} is already this version (version {}). Nothing was uploaded.", path, n)),
            );
        } else if dry {
            let what = if e["created"] == json!(true) { "a new file".to_string() } else { format!("version {}", n) };
            lines.push(format!("Would put {} as {}, {}.", from, path, what));
        } else if let Some(r) = e.get("replaced") {
            lines.push(format!(
                "{} → {}, version {}. It replaced version {} ({}, {}), which stays in its history.",
                from,
                path,
                n,
                num(r, "version"),
                who(r, "byName"),
                when(num(r, "at"))
            ));
        } else {
            lines.push(format!("{} → {}, version {}.", from, path, n));
        }
        if let Some(used) = e["usedIn"].as_array().filter(|u| !u.is_empty()) {
            let paths: Vec<String> = used.iter().map(|u| text(u, "path").to_string()).collect();
            lines.push(format!("  Shown now in {}.", list(&paths)));
        }
    }
    if lines.is_empty() {
        lines.push("Nothing was put.".to_string());
    }
    lines.join("\n")
}

/// One file's put: hashed, started (or gone on with, when it was cut off
/// before), its parts sent, committed.
fn put_one(s: &Session, xfer: &Client, ctx: &Ctx, item: &Item, asked: &Asked, held: &mut HeldAll, made: &mut Made) -> Result<Value, Failure> {
    let local = fs::canonicalize(&item.local).map_err(|e| local_failure(&item.local, e))?;
    let (size, modified) = local_state(&local).ok_or_else(|| Failure::other(format!("{} could not be read on this machine", item.local.display())))?;
    let sha256 = sha256_of(&local)?;
    let from = item.local.display().to_string();
    let entry = |path: &str, n: u64, created: bool| json!({ "from": from, "path": path, "version": n, "size": size, "sha256": sha256, "created": created });
    let domain = s.ws.domain().to_string();
    let local_key = local.to_string_lossy().to_string();
    let mine = |h: &Held| h.local == local_key && h.size == size && h.modified == modified && h.path == item.path;

    // Cut off before: the same upload, from the parts that did not land.
    if !ctx.dry_run {
        if let Some(id) = held.get(&domain).and_then(|l| l.iter().find(|h| mine(h))).map(|h| h.upload.clone()) {
            match s.client.send("GET", &format!("drive/uploads/{}", id), &[], &[], None) {
                Ok(reply) => {
                    let upload = reply.json()?["upload"].clone();
                    return send_and_commit(s, xfer, item, asked, held, &domain, &upload, &sha256, size, modified, &from, true);
                }
                Err(e) if e.status == Some(404) => forget(held, &domain, &id),
                Err(e) => return Err(e),
            }
        }
    }

    let mut body = json!({ "path": item.path, "size": size, "sha256": sha256 });
    if let Some(n) = asked.if_rev {
        body["ifRev"] = json!(n);
    }
    if asked.force {
        body["force"] = json!(true);
    }
    if ctx.dry_run {
        body["dryRun"] = json!(true);
        // Its folder is one this dry run would make: what goes in it is new.
        if made.would_hold(&item.path) {
            let mut e = entry(&item.path, 1, true);
            e["dryRun"] = json!(true);
            return Ok(e);
        }
    }
    let start = |body: &Value| s.client.send("POST", "drive/uploads", &[], &[], Some(Body::Json(body)));
    let started = match start(&body) {
        // No folder there: make it, as `put` does, and start again.
        Err(e) if e.status == Some(404) && asked.if_rev.is_none() => match parent_of(&item.path) {
            Some(parent) if parent.contains('/') && make_folder(s, ctx, parent, made)? => {
                if ctx.dry_run {
                    let mut e = entry(&item.path, 1, true);
                    e["dryRun"] = json!(true);
                    return Ok(e);
                }
                start(&body)
            }
            _ => Err(e),
        },
        other => other,
    };
    let started = started.map_err(|e| replace_words(e, &item.path, &local_name(&item.local).unwrap_or_default()))?;
    let v = started.json()?;
    if v.get("dryRun").is_some() {
        let mut e = entry(text(&v, "path"), num(&v, "version"), v["created"] == json!(true));
        e["dryRun"] = json!(true);
        return Ok(e);
    }
    if v.get("unchanged").is_some() {
        let file = &v["file"];
        let mut e = entry(text(file, "path"), num(file, "version"), false);
        e["unchanged"] = json!(true);
        e["message"] = v["message"].clone();
        return Ok(e);
    }
    let upload = v["upload"].clone();
    let id = text(&upload, "id").to_string();
    if id.is_empty() {
        return Err(not_a_worker());
    }
    held.entry(domain.clone()).or_default().push(Held { local: local_key, size, modified, path: item.path.clone(), upload: id });
    held_save(held)?;
    send_and_commit(s, xfer, item, asked, held, &domain, &upload, &sha256, size, modified, &from, false)
}

fn forget(held: &mut HeldAll, domain: &str, id: &str) {
    if let Some(list) = held.get_mut(domain) {
        list.retain(|h| h.upload != id);
    }
    let _ = held_save(held);
}

#[allow(clippy::too_many_arguments)]
fn send_and_commit(
    s: &Session,
    xfer: &Client,
    item: &Item,
    asked: &Asked,
    held: &mut HeldAll,
    domain: &str,
    upload: &Value,
    sha256: &str,
    size: u64,
    modified: u64,
    from: &str,
    resumed: bool,
) -> Result<Value, Failure> {
    let id = text(upload, "id").to_string();
    let part_bytes = num(upload, "partBytes");
    let parts = num(upload, "parts");
    if part_bytes == 0 || parts == 0 || num(upload, "size") != size {
        return Err(not_a_worker());
    }
    let received: HashSet<u64> = upload["received"].as_array().into_iter().flatten().filter_map(Value::as_u64).collect();
    let name = name_of(&item.path).to_string();
    let progress = Mutex::new(Progress::new(&name, size, parts > 1));
    if text(upload, "state") == "open" {
        let missing: Vec<u64> = (1..=parts).filter(|n| !received.contains(n)).collect();
        let landed: u64 = received.iter().map(|n| part_len(*n, parts, part_bytes, size)).sum();
        if resumed && landed > 0 {
            eprintln!("{}: going on from {} of {}.", name, crate::text::size(landed), crate::text::size(size));
        }
        progress.lock().unwrap_or_else(|e| e.into_inner()).done = landed;
        send_parts(xfer, &id, &item.local, size, part_bytes, parts, missing, &progress)?;
    }
    let commit = |body: &Value| xfer.send("POST", &format!("drive/uploads/{}/commit", id), &[], &[], Some(Body::Json(body)));
    // What is sent is what was hashed: a file changed meanwhile is not put.
    if local_state(&item.local) != Some((size, modified)) {
        progress.lock().unwrap_or_else(|e| e.into_inner()).end();
        let _ = s.client.send("DELETE", &format!("drive/uploads/{}", id), &[], &[], None);
        forget(held, domain, &id);
        return Err(Failure::conflict(format!("{} changed while it was uploading, so it was not put. Put it again.", from)));
    }
    let mut body = json!({ "sha256": sha256 });
    if let Some(n) = asked.if_rev {
        body["ifRev"] = json!(n);
    }
    if asked.force {
        body["force"] = json!(true);
    }
    let mut answer = commit(&body);
    // Parts the worker says did not land: those, once more, then the commit again.
    if let Err(e) = &answer {
        if code_of(e) == "parts" {
            let missing: Vec<u64> =
                e.detail.as_ref().map(|d| d["missing"].as_array().into_iter().flatten().filter_map(Value::as_u64).collect()).unwrap_or_default();
            send_parts(xfer, &id, &item.local, size, part_bytes, parts, missing, &progress)?;
            answer = commit(&body);
        }
    }
    progress.lock().unwrap_or_else(|e| e.into_inner()).end();
    let v = match answer {
        Ok(reply) => reply.json()?,
        Err(e) => {
            // A question keeps the upload: the same put with its answer
            // (--if-rev, --force) settles it with no byte sent again.
            if e.status != Some(409) && e.status.is_some() {
                forget(held, domain, &id);
            }
            return Err(replace_words(e, &item.path, &local_name(&item.local).unwrap_or_default()));
        }
    };
    forget(held, domain, &id);
    let file = &v["file"];
    let path = text(file, "path").to_string();
    let n = num(file, "version");
    let created = v["created"] == json!(true);
    let mut e = json!({ "from": from, "path": path, "version": n, "size": size, "sha256": sha256, "created": created });
    if v.get("unchanged").is_some() {
        e["unchanged"] = json!(true);
        if let Some(m) = v.get("message") {
            e["message"] = m.clone();
        }
    } else if !created && n > 1 {
        // The version this one buried: who, and when, from its history.
        if let Ok((_, before)) = version_of(s, &path, n - 1) {
            e["replaced"] = json!({ "version": n - 1, "byName": who(&before, "byName"), "at": num(&before, "at") });
        }
    }
    if let Some(used) = v["usedIn"].as_array().filter(|u| !u.is_empty()) {
        e["usedIn"] = json!(used);
    }
    Ok(e)
}

/// How long part `n` of a file is: `partBytes`, the last what is left.
fn part_len(n: u64, parts: u64, part_bytes: u64, size: u64) -> u64 {
    if n < parts {
        part_bytes
    } else {
        size - part_bytes * (parts - 1)
    }
}

/// The parts `missing`, up to DRIVE_PARALLEL at once, each read from the
/// file as it goes.
#[allow(clippy::too_many_arguments)]
fn send_parts(
    xfer: &Client,
    id: &str,
    local: &Path,
    size: u64,
    part_bytes: u64,
    parts: u64,
    missing: Vec<u64>,
    progress: &Mutex<Progress>,
) -> Result<(), Failure> {
    let queue = Mutex::new(VecDeque::from(missing));
    let failed: Mutex<Option<Failure>> = Mutex::new(None);
    std::thread::scope(|scope| {
        for _ in 0..DRIVE_PARALLEL {
            scope.spawn(|| loop {
                if failed.lock().unwrap_or_else(|e| e.into_inner()).is_some() {
                    return;
                }
                let Some(n) = queue.lock().unwrap_or_else(|e| e.into_inner()).pop_front() else {
                    return;
                };
                let sent = (|| -> Result<u64, Failure> {
                    let len = part_len(n, parts, part_bytes, size);
                    let mut bytes = vec![0u8; len as usize];
                    let mut file = File::open(local).map_err(|e| local_failure(local, e))?;
                    file.seek(SeekFrom::Start((n - 1) * part_bytes)).map_err(|e| local_failure(local, e))?;
                    file.read_exact(&mut bytes).map_err(|e| local_failure(local, e))?;
                    xfer.send("PUT", &format!("drive/uploads/{}/parts/{}", id, n), &[], &[], Some(Body::Bytes(&bytes)))?;
                    Ok(len)
                })();
                match sent {
                    Ok(len) => progress.lock().unwrap_or_else(|e| e.into_inner()).add(len),
                    Err(e) => {
                        failed.lock().unwrap_or_else(|e| e.into_inner()).get_or_insert(e);
                        return;
                    }
                }
            });
        }
    });
    match failed.into_inner().unwrap_or_else(|e| e.into_inner()) {
        Some(e) => {
            progress.lock().unwrap_or_else(|e| e.into_inner()).end();
            Err(e)
        }
        None => Ok(()),
    }
}

/* ---------- Changing ---------- */

fn mkdir(args: &Args, ctx: &Ctx) -> Result<(), Failure> {
    let path = args.need(0, "which folder — doklin drive mkdir <folder>")?.trim_end_matches('/');
    args.at_most(1)?;
    let s = session(ctx)?;
    let mut body = json!({ "path": path });
    if ctx.dry_run {
        body["dryRun"] = json!(true);
    }
    let v = match s.client.send("POST", "drive/folder", &[], &[], Some(Body::Json(&body))) {
        Ok(reply) => reply.json()?,
        // All of it there already, as a folder: done. A file of that name is a conflict.
        Err(e) if code_of(&e) == "exists" => match s.client.send("GET", "drive/ls", &[("dir", path)], &[], None) {
            Ok(_) => json!({ "path": path, "exists": true }),
            Err(_) => return Err(e),
        },
        Err(e) => return Err(e),
    };
    ctx.answer(&v, || {
        if v.get("exists").is_some() {
            format!("{} is there already.", path)
        } else if v.get("dryRun").is_some() {
            format!("Would make {}.", text(&v, "path"))
        } else {
            format!("Made {}.", text(&v["folder"], "path"))
        }
    });
    Ok(())
}

/// Who sees a thing now that it moved to another section.
fn seen_by_words(seen: &Value) -> Option<String> {
    match seen {
        Value::String(s) if s == "everyone" => Some("It is now seen by everyone in the workspace.".to_string()),
        Value::Array(_) => {
            let names = strings(seen);
            Some(if names.is_empty() { "It is now seen by no one else.".to_string() } else { format!("It is now seen by {}.", list(&names)) })
        }
        _ => None,
    }
}

fn mv(args: &Args, ctx: &Ctx) -> Result<(), Failure> {
    let from = args.need(0, "what to move and where — doklin drive mv <from> <to>")?;
    let to = args.need(1, "where to move it — doklin drive mv <from> <to>")?;
    args.at_most(2)?;
    let s = session(ctx)?;
    let mut body = json!({ "from": from, "to": to });
    if ctx.dry_run {
        body["dryRun"] = json!(true);
    }
    let send = || s.client.send("POST", "drive/move", &[], &[], Some(Body::Json(&body)));
    let into = to.ends_with('/') || !to.contains('/');
    let folder = if into { Some(to.trim_end_matches('/')) } else { parent_of(to) };
    let mut made = Made { paths: Vec::new(), would: Vec::new() };
    let v = match send() {
        Ok(reply) => reply.json()?,
        // The destination's folders that are missing are made, as put makes them.
        Err(e) if e.status == Some(404) => match folder.filter(|f| f.contains('/')) {
            Some(f) if make_folder(&s, ctx, f, &mut made)? => {
                if ctx.dry_run {
                    json!({ "from": from, "to": to, "dryRun": true, "madeFolders": made.would })
                } else {
                    let mut v = send()?.json()?;
                    v["madeFolders"] = json!(made.paths);
                    v
                }
            }
            _ => return Err(e),
        },
        Err(e) => return Err(e),
    };
    // A rename: the words of the links that showed the old name, to the end.
    let mut v = v;
    if !ctx.dry_run && v.get("id").is_some() {
        relink_drive(&s, &mut v);
    }
    ctx.answer(&v, || {
        let mut said = String::new();
        if let Some(folders) = v["madeFolders"].as_array().filter(|f| !f.is_empty()) {
            said.push_str(&format!("{} {}. ", if ctx.dry_run { "Would make" } else { "Made" }, list(&strings(&json!(folders)))));
        }
        said.push_str(&format!("{} {} to {}.", if ctx.dry_run { "Would move" } else { "Moved" }, text(&v, "from"), text(&v, "to")));
        if let Some(seen) = v.get("nowSeenBy").and_then(seen_by_words) {
            said.push(' ');
            said.push_str(&seen);
        }
        said.push_str(&renamed_links_words(&v["links"], ctx.dry_run));
        said
    });
    Ok(())
}

/// What a rename did to the links around it: the notes whose links showed
/// the old name, and now show the new one. Nothing when none did.
fn renamed_links_words(links: &Value, dry: bool) -> String {
    let Some(rewritten) = links.get("rewritten").and_then(Value::as_u64) else { return String::new() };
    let left = links.get("left").and_then(Value::as_u64);
    let skipped = num(links, "skipped");
    let notes = |n: u64| plural(n as usize, "note", "notes");
    let mut out = String::new();
    if dry {
        if let Some(n) = left.filter(|n| *n > 0) {
            out.push_str(&format!(" {} link to it: the words of each link that shows its old name would show the new one.", notes(n)));
        }
        return out;
    }
    if rewritten > 0 {
        out.push_str(&format!(" The links that showed its old name now show the new one, in {}.", notes(rewritten)));
    }
    if skipped > 0 {
        out.push_str(&format!(" {} open on somebody's device kept the old name: the links still open the file.", notes(skipped)));
    }
    if left != Some(0) {
        out.push_str(" Some links could not be checked just now: they still open the file, under the name they show.");
    }
    out
}

fn rm(args: &Args, ctx: &Ctx) -> Result<(), Failure> {
    args.need(0, "what to remove — doklin drive rm <path>…")?;
    let s = session(ctx)?;
    let mut removed = Vec::new();
    let mut refused = Refused::new();
    for path in &args.positionals {
        match rm_one(&s, ctx, path, args.has("recursive")) {
            Ok(v) => removed.push(v),
            Err(e) if ends_everything(&e) => return Err(e),
            Err(e) => refused.note(ctx, &e, path),
        }
    }
    let v = json!({ "removed": removed, "refused": refused.count });
    if !removed.is_empty() {
        ctx.answer(&v, || {
            let dry = ctx.dry_run;
            let mut lines = Vec::new();
            for r in &removed {
                let path = text(r, "path");
                let what = match r.get("files").and_then(Value::as_u64) {
                    Some(n) if text(r, "kind") == "folder" && n > 0 => format!("{} and the {} in it", path, plural(n as usize, "file", "files")),
                    _ => path.to_string(),
                };
                lines.push(format!(
                    "{} {} to Recently deleted. {} within 30 days with doklin drive restore {}.",
                    if dry { "Would move" } else { "Moved" },
                    what,
                    if dry { "It could be brought back" } else { "Bring it back" },
                    quoted(path)
                ));
                if let Some(used) = r["usedIn"].as_array().filter(|u| !u.is_empty()) {
                    let paths: Vec<String> = used.iter().map(|u| text(u, "path").to_string()).collect();
                    lines.push(format!("  Its links in {} now say it was deleted.", list(&paths)));
                }
            }
            lines.join("\n")
        });
    }
    refused.end()
}

fn rm_one(s: &Session, ctx: &Ctx, path: &str, recursive: bool) -> Result<Value, Failure> {
    let path = path.trim_end_matches('/');
    // Looked at first: a folder that holds anything goes only with -r.
    let looked = s.client.send("DELETE", "drive/item", &[("path", path), ("dry", "1")], &[], None)?.json()?;
    let files = num(&looked, "files");
    if text(&looked, "kind") == "folder" && files > 0 && !recursive {
        return Err(Failure::usage(format!(
            "{} is a folder that holds {}. To remove it with everything in it, say doklin drive rm -r {}. It can be restored for 30 days.",
            text(&looked, "path"),
            plural(files as usize, "file", "files"),
            quoted(text(&looked, "path"))
        )));
    }
    if ctx.dry_run {
        return Ok(looked);
    }
    s.client.send("DELETE", "drive/item", &[("path", path)], &[], None)?.json()
}

/// An id `ls --deleted` lists: a file's (`d-`) or a folder's (`g-`).
fn is_id(word: &str) -> bool {
    let b = word.as_bytes();
    b.len() == 14 && (b[0] == b'd' || b[0] == b'g') && b[1] == b'-' && b[2..].iter().all(|c| c.is_ascii_digit() || (b'a'..=b'f').contains(c))
}

fn restore(args: &Args, ctx: &Ctx) -> Result<(), Failure> {
    let what = args.need(0, "what to restore — doklin drive restore <path|id>")?;
    args.at_most(1)?;
    let s = session(ctx)?;
    let mut body = if is_id(what) { json!({ "id": what }) } else { json!({ "path": what.trim_end_matches('/') }) };
    if ctx.dry_run {
        body["dryRun"] = json!(true);
    }
    let v = s.client.send("POST", "drive/restore", &[], &[], Some(Body::Json(&body)))?.json()?;
    ctx.answer(&v, || {
        let path = text(&v, "path");
        let verb = if ctx.dry_run { "Would restore" } else { "Restored" };
        let mut said = match v.get("renamedFrom").and_then(Value::as_str) {
            Some(was) => format!("{} {} as {}: the name {} was taken.", verb, was, path, was),
            None => format!("{} {}.", verb, path),
        };
        if let Some(rest) = v.get("rest").filter(|r| num(r, "files") > 0) {
            said.push_str(&format!(
                " The other {} of its folder stay in Recently deleted: doklin drive restore {} brings them back.",
                plural(num(rest, "files") as usize, "file", "files"),
                text(rest, "folder")
            ));
        }
        said
    });
    Ok(())
}

fn revert(args: &Args, ctx: &Ctx) -> Result<(), Failure> {
    let path = args.need(0, "which file — doklin drive revert <file> --to <n> --if-rev <current>")?;
    args.at_most(1)?;
    let to = count_flag(args, "to", "a version's number")?.ok_or_else(|| Failure::usage("say which version to make the newest again: --to <n>"))?;
    let if_rev = count_flag(args, "if-rev", "the number of the version that is current")?;
    let s = session(ctx)?;
    let Some(if_rev) = if_rev else {
        let file = s.client.send("GET", "drive/info", &[("path", path)], &[], None)?.json()?["file"].clone();
        return Err(Failure::usage(format!(
            "Say which version is current as you see it: --if-rev {} ({}, {}). Then nothing newer is put aside without you knowing.",
            num(&file, "version"),
            who(&file, "byName"),
            when(num(&file, "at"))
        )));
    };
    let mut body = json!({ "path": path, "version": to, "ifRev": if_rev });
    if ctx.dry_run {
        body["dryRun"] = json!(true);
    }
    let mut v = match s.client.send("POST", "drive/current", &[], &[], Some(Body::Json(&body))) {
        Ok(reply) => reply.json()?,
        Err(e) if code_of(&e) == "moved_on" => {
            let current = e.detail.as_ref().map(|d| d["current"].clone()).unwrap_or(Value::Null);
            let n = num(&current, "version");
            return Err(Failure {
                message: format!(
                    "{} moved on: {} uploaded version {} {}. Look at it (doklin drive versions), then revert with --if-rev {}.",
                    path,
                    who(&current, "byName"),
                    n,
                    at_when(num(&current, "at")),
                    n
                ),
                ..e
            });
        }
        Err(e) => return Err(e),
    };
    // The versions after the one made current, which people stop seeing.
    let mut hidden = Vec::new();
    if if_rev > to {
        let whole = all_pages(&s, "drive/info", &[("path", path)], &["versions"])?;
        let mut rows: Vec<&Value> = whole["versions"].as_array().into_iter().flatten().filter(|r| (to + 1..=if_rev).contains(&num(r, "version"))).collect();
        rows.sort_by_key(|r| num(r, "version"));
        hidden = rows.iter().map(|r| json!({ "version": num(r, "version"), "byName": who(r, "byName") })).collect();
    }
    v["noLongerShown"] = json!(hidden);
    ctx.answer(&v, || {
        let file = &v["file"];
        let mut said = if ctx.dry_run {
            format!("Would make version {} of {} its newest again.", to, text(file, "path"))
        } else {
            format!("{} is now version {}, made from version {}.", text(file, "path"), num(file, "version"), to)
        };
        if !hidden.is_empty() {
            let numbers: Vec<String> = hidden.iter().map(|h| num(h, "version").to_string()).collect();
            let mut names: Vec<String> = hidden.iter().map(|h| text(h, "byName").to_string()).collect();
            names.dedup();
            said.push_str(&format!(
                " {} {} ({}) {} in its history, no longer shown.",
                if hidden.len() == 1 { "Version" } else { "Versions" },
                list(&numbers),
                list(&names),
                if hidden.len() == 1 { "stays" } else { "stay" }
            ));
        }
        said
    });
    Ok(())
}

/* ---------- Links ---------- */

fn link(args: &Args, ctx: &Ctx) -> Result<(), Failure> {
    if args.positionals.first().map(String::as_str) == Some("rm") {
        return link_rm(args, ctx);
    }
    let path = args.need(0, "which file — doklin drive link <file>")?;
    args.at_most(1)?;
    let version = count_flag(args, "version", "a version's number")?;
    let download = args.has("download");
    if args.value("hours").is_some() && !download {
        return Err(Failure::usage("--hours goes with --download: a link for people in the workspace never runs out"));
    }
    let s = session(ctx)?;
    if !download {
        let v_text = version.map(|n| n.to_string());
        let mut query = vec![("path", path)];
        if let Some(v) = v_text.as_deref() {
            query.push(("v", v));
        }
        let v = s.client.send("GET", "drive/info", &query, &[], None)?.json()?;
        // A worker without the links of documents to Drive files has none to give.
        let link = v.get("link").and_then(Value::as_str).ok_or_else(|| too_old(s.ws.domain()))?;
        let of = text(&v["file"], "path");
        let mut answer = json!({ "path": of, "link": link });
        if let Some(n) = version {
            answer["version"] = json!(n);
        }
        hand_over(ctx, &answer, link, || format!("Opens {} in Doklin, for whoever may see it. Not for anyone outside the workspace: that is --download.", of));
        return Ok(());
    }
    let mut body = json!({ "path": path });
    if let Some(n) = version {
        body["version"] = json!(n);
    }
    if let Some(h) = count_flag(args, "hours", "a number of hours")? {
        body["hours"] = json!(h);
    }
    if ctx.dry_run {
        body["dryRun"] = json!(true);
    }
    let v = s.client.send("POST", "drive/link", &[], &[], Some(Body::Json(&body)))?.json()?;
    let l = &v["link"];
    let path = text(l, "path");
    if ctx.dry_run || v.get("dryRun").is_some() {
        // No address is made, so there is none to print: what it would be is the answer.
        ctx.answer(&v, || format!("Would make an address that downloads version {} of {} until {}.", num(l, "version"), path, when(num(l, "until"))));
        return Ok(());
    }
    let url = text(l, "url");
    if url.is_empty() {
        return Err(not_a_worker());
    }
    hand_over(ctx, &v, url, || {
        format!(
            "Anyone with this address can download version {} of {} until {}. It is shown this once. Switch it off with doklin drive link rm {} {}.",
            num(l, "version"),
            path,
            when(num(l, "until")),
            quoted(path),
            text(l, "id")
        )
    });
    Ok(())
}

/// An address is what was asked for: alone on stdout, to be handed on as it
/// is, with what it does on stderr — or the whole answer, with `--json`.
fn hand_over(ctx: &Ctx, answer: &Value, address: &str, words: impl FnOnce() -> String) {
    if ctx.json {
        println!("{}", answer);
    } else {
        println!("{}", address);
        eprintln!("{}", words());
    }
}

fn link_rm(args: &Args, ctx: &Ctx) -> Result<(), Failure> {
    let usage = "which file and which address — doklin drive link rm <file> <id>";
    let path = args.need(1, usage)?;
    let id = args.need(2, usage)?;
    args.at_most(3)?;
    let s = session(ctx)?;
    let mut query = vec![("path", path), ("id", id)];
    if ctx.dry_run {
        query.push(("dry", "1"));
    }
    let v = s.client.send("DELETE", "drive/link", &query, &[], None)?.json()?;
    ctx.answer(&v, || format!("{} {} of {}.", if ctx.dry_run { "Would switch off" } else { "Switched off" }, text(&v, "removed"), text(&v, "path")));
    Ok(())
}

/* ---------- Comments ---------- */

fn comments(args: &Args, ctx: &Ctx) -> Result<(), Failure> {
    let path = args.need(0, "which file — doklin drive comments <file>")?;
    args.at_most(1)?;
    let s = session(ctx)?;
    let v = s.client.send("GET", "drive/comments", &[("path", path)], &[], None)?.json()?;
    ctx.answer(&v, || threads_words(&v, path));
    Ok(())
}

/// A file's threads in words: each thread's id and the version it was
/// written on, marked when resolved, and its comments beneath it.
fn threads_words(v: &Value, asked: &str) -> String {
    let path = match text(v, "path") {
        "" => asked,
        p => p,
    };
    let threads = v["threads"].as_array().cloned().unwrap_or_default();
    if threads.is_empty() {
        return format!("{} has no comments.", path);
    }
    let mut lines = vec![path.to_string()];
    for t in &threads {
        let resolved = match t.get("resolved").filter(|r| r.is_object()) {
            Some(r) => format!("   (resolved by {}, {})", who(r, "byName"), when(num(r, "at"))),
            None => String::new(),
        };
        lines.push(format!("{}  on version {}{}", text(t, "id"), num(t, "version"), resolved));
        for c in t["comments"].as_array().into_iter().flatten() {
            lines.push(format!("    {} · {}: {}", who(c, "byName"), when(num(c, "at")), text(c, "body")));
        }
    }
    lines.join("\n")
}

fn comment(args: &Args, ctx: &Ctx) -> Result<(), Failure> {
    let path = args.need(0, "which file — doklin drive comment <file> -m \"…\"")?;
    args.at_most(1)?;
    let said = message(args)?;
    let s = session(ctx)?;
    let v = write_comment(&s, ctx, json!({ "path": path, "body": said }))?;
    ctx.answer(&v, || comment_words(&v, path, false, ctx.dry_run));
    Ok(())
}

fn reply(args: &Args, ctx: &Ctx) -> Result<(), Failure> {
    let usage = "which thread — doklin drive reply <file> <thread> -m \"…\"";
    let path = args.need(0, usage)?;
    let thread = args.need(1, usage)?;
    args.at_most(2)?;
    let said = message(args)?;
    let s = session(ctx)?;
    let v = write_comment(&s, ctx, json!({ "path": path, "thread": thread, "body": said }))?;
    ctx.answer(&v, || comment_words(&v, path, true, ctx.dry_run));
    Ok(())
}

/// `POST drive/comments`: a new thread, or a reply when `body` names one.
fn write_comment(s: &Session, ctx: &Ctx, mut body: Value) -> Result<Value, Failure> {
    if ctx.dry_run {
        body["dryRun"] = json!(true);
    }
    s.client.send("POST", "drive/comments", &[], &[], Some(Body::Json(&body)))?.json()
}

/// What a comment's answer says: the thread it started or answered, and
/// whom it mentions, as `doklin comment` says it of a document.
fn comment_words(v: &Value, asked: &str, reply: bool, dry: bool) -> String {
    let path = match text(v, "path") {
        "" => asked,
        p => p,
    };
    let thread = text(v, "thread");
    let did = match (reply, dry) {
        (false, false) => format!("Started thread {} on {}", thread, path),
        (false, true) => format!("Would start a thread on {}", path),
        (true, false) => format!("Answered thread {} on {}", thread, path),
        (true, true) => format!("Would answer thread {} on {}", thread, path),
    };
    let version = match v.get("version").and_then(Value::as_u64) {
        Some(n) => format!(", version {}", n),
        None => String::new(),
    };
    format!("{}{}.{}", did, version, mention_words(v, dry))
}

fn resolve(args: &Args, ctx: &Ctx) -> Result<(), Failure> {
    let usage = "which thread — doklin drive resolve <file> <thread> [--reopen]";
    let path = args.need(0, usage)?;
    let thread = args.need(1, usage)?;
    args.at_most(2)?;
    let reopen = args.has("reopen");
    let s = session(ctx)?;
    let mut body = json!({ "path": path, "thread": thread, "resolved": !reopen });
    if ctx.dry_run {
        body["dryRun"] = json!(true);
    }
    let v = s.client.send("POST", "drive/comments/resolve", &[], &[], Some(Body::Json(&body)))?.json()?;
    ctx.answer(&v, || resolve_words(&v, path, thread, reopen, ctx.dry_run));
    Ok(())
}

fn resolve_words(v: &Value, path: &str, thread: &str, reopen: bool, dry: bool) -> String {
    let path = match text(v, "path") {
        "" => path,
        p => p,
    };
    let thread = match text(v, "thread") {
        "" => thread,
        t => t,
    };
    let verb = match (reopen, dry) {
        (false, false) => "Resolved",
        (false, true) => "Would resolve",
        (true, false) => "Reopened",
        (true, true) => "Would reopen",
    };
    format!("{} thread {} on {}.", verb, thread, path)
}

/* ---------- Tags and a description ---------- */

fn tag(args: &Args, ctx: &Ctx) -> Result<(), Failure> {
    let usage = "which file and which tags — doklin drive tag <file> status=Final";
    let path = args.need(0, usage)?;
    if args.positionals.len() < 2 {
        return Err(Failure::usage(format!("say {}", usage)));
    }
    let mut set = serde_json::Map::new();
    for word in &args.positionals[1..] {
        let parsed = word.split_once('=').map(|(name, value)| (name.trim(), value.trim())).filter(|(name, _)| !name.is_empty());
        let Some((name, value)) = parsed else {
            return Err(Failure::usage(format!("\"{}\" is not a tag and its value — write status=Final, or status= to remove it", word)));
        };
        set.insert(name.to_string(), if value.is_empty() { Value::Null } else { json!(value) });
    }
    let s = session(ctx)?;
    let body = json!({ "path": path, "set": set, "today": today_query(), "dryRun": ctx.dry_run });
    let v = s.client.send("POST", "drive/tag", &[], &[], Some(Body::Json(&body)))?.json()?;
    ctx.answer(&v, || tag_words(&v, ctx.dry_run));
    Ok(())
}

/// What `drive tag` says: "Library/Brand/logo.svg: status Final, owner
/// Sherin, channel removed. Sherin is told."
fn tag_words(v: &Value, dry: bool) -> String {
    let tags = v["tags"].as_array().cloned().unwrap_or_default();
    let mut said: Vec<String> = strings(&v["set"])
        .iter()
        .map(|name| match tags.iter().find(|t| text(t, "name").eq_ignore_ascii_case(name)) {
            Some(t) => format!("{} {}", text(t, "name"), text(t, "value")),
            None => name.clone(),
        })
        .collect();
    said.extend(strings(&v["removed"]).iter().map(|name| format!("{} removed", name)));
    let what = if said.is_empty() { "nothing changed".to_string() } else { said.join(", ") };
    let mut out = format!("{}{}: {}.", if dry { "Would set " } else { "" }, text(v, "path"), what);
    let told = strings(&v["told"]);
    if !told.is_empty() {
        let verb = match (dry, told.len()) {
            (true, _) => "would be told",
            (false, 1) => "is told",
            (false, _) => "are told",
        };
        out.push_str(&format!(" {} {}.", list(&told), verb));
    }
    out
}

fn describe(args: &Args, ctx: &Ctx) -> Result<(), Failure> {
    let path = args.need(0, "which file — doklin drive describe <file> -m \"…\"")?;
    args.at_most(1)?;
    let Some(said) = args.value("message") else {
        return Err(Failure::usage("say what the file is with -m \"…\", or -m \"\" to clear it"));
    };
    let s = session(ctx)?;
    let body = json!({ "path": path, "description": said, "dryRun": ctx.dry_run });
    let v = s.client.send("POST", "drive/describe", &[], &[], Some(Body::Json(&body)))?.json()?;
    ctx.answer(&v, || describe_words(&v, ctx.dry_run));
    Ok(())
}

/// What `drive describe` says.
fn describe_words(v: &Value, dry: bool) -> String {
    match (text(v, "description").is_empty(), dry) {
        (false, false) => format!("{} is described.", text(v, "path")),
        (true, false) => format!("{} has no description now.", text(v, "path")),
        (false, true) => format!("{} would be described.", text(v, "path")),
        (true, true) => format!("{} would have no description.", text(v, "path")),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_word_that_is_another_command_says_which() {
        assert_eq!(unknown("upload").message, "There is no doklin drive upload. Did you mean doklin drive put? (doklin help drive)");
        assert_eq!(unknown("cat").message, "There is no doklin drive cat. Did you mean doklin drive get? (doklin help drive)");
        assert_eq!(unknown("upload").exit, 2);
        assert_eq!(unknown("frobnicate").exit, 2);
        for (_, meant) in SYNONYMS {
            assert!(COMMANDS.iter().any(|c| c.name == format!("drive {}", meant)), "{}", meant);
        }
    }

    #[test]
    fn ids_are_known_from_paths() {
        assert!(is_id("d-0a1b2c3d4e5f"));
        assert!(is_id("g-0a1b2c3d4e5f"));
        assert!(!is_id("f-0a1b2c3d4e5f"));
        assert!(!is_id("Library/d-0a1b2c3d4e5f"));
        assert!(!is_id("d-0A1B2C3D4E5F"));
    }

    #[test]
    fn a_part_is_part_bytes_long_but_the_last() {
        assert_eq!(part_len(1, 3, 50, 120), 50);
        assert_eq!(part_len(2, 3, 50, 120), 50);
        assert_eq!(part_len(3, 3, 50, 120), 20);
        assert_eq!(part_len(1, 1, 50, 7), 7);
    }

    #[test]
    fn the_sentences_of_replacing_a_file_are_said_from_the_refusal_s_fields() {
        let refusal = |code: &str| Failure {
            exit: 5,
            message: "the worker's own".to_string(),
            status: Some(409),
            detail: Some(json!({ "code": code, "current": { "version": 5, "byName": "Maya", "at": crate::text::now_ms() } })),
        };
        let a2 = replace_words(refusal("needs_rev"), "Library/Brand/logo.svg", "logo.svg").message;
        assert!(a2.starts_with("Library/Brand/logo.svg already exists (version 5, Maya, today "), "{}", a2);
        assert!(a2.ends_with("). Put it again with --if-rev 5 to replace that version, or --force."), "{}", a2);
        let a3 = replace_words(refusal("moved_on"), "My files/q3 report.pdf", "q3 report.pdf").message;
        assert!(a3.starts_with("My files/q3 report.pdf moved on: Maya uploaded version 5 at "), "{}", a3);
        assert!(
            a3.ends_with(
                "Get theirs beside yours (doklin drive get \"My files/q3 report.pdf\" -o <another name>), make your change on it, then put it with --if-rev 5."
            ),
            "{}",
            a3
        );
        assert_eq!(replace_words(refusal("full"), "Library/a.svg", "a.svg").message, "the worker's own");
    }

    #[test]
    fn a_folder_goes_as_itself_its_hidden_things_left_out() {
        let root = std::env::temp_dir().join(format!("doklin-gather-{}", std::process::id()));
        let _ = fs::remove_dir_all(&root);
        let out = root.join("out");
        fs::create_dir_all(out.join("big/empty")).unwrap();
        fs::create_dir_all(out.join(".git")).unwrap();
        fs::write(out.join("a.png"), b"a").unwrap();
        fs::write(out.join(".DS_Store"), b"x").unwrap();
        fs::write(out.join("big/b.png"), b"b").unwrap();
        fs::write(out.join(".git/HEAD"), b"x").unwrap();
        let (items, folders) = gather(&[out.to_string_lossy().to_string()], "Library/Campaigns/", true).unwrap();
        let paths: Vec<&str> = items.iter().map(|i| i.path.as_str()).collect();
        assert_eq!(paths, ["Library/Campaigns/out/a.png", "Library/Campaigns/out/big/b.png"]);
        assert_eq!(folders, ["Library/Campaigns/out/big/empty"]);
        let (one, _) = gather(&[out.join("a.png").to_string_lossy().to_string()], "Library/Brand/new.png", false).unwrap();
        assert_eq!(one[0].path, "Library/Brand/new.png");
        assert_eq!(gather(&["/no/such/file".to_string()], "Library/", true).err().unwrap().exit, 3);
        fs::remove_dir_all(&root).unwrap();
    }

    #[test]
    fn a_file_s_threads_read_oldest_first_resolved_ones_marked() {
        let at = crate::text::now_ms();
        let v = json!({
            "path": "Library/Brand/logo.svg",
            "threads": [
                { "id": "c-0a1b2c3d4e5f", "version": 3, "comments": [
                    { "id": "c-111111111111", "by": "p-1", "byName": "Maya", "at": at, "body": "Is this the final blue?" },
                    { "id": "c-222222222222", "by": "p-2", "byName": "Sherin", "at": at, "body": "Yes." }
                ] },
                { "id": "c-0a1b2c3d4e60", "version": 4, "resolved": { "by": "p-2", "byName": "Sherin", "at": at }, "comments": [
                    { "id": "c-333333333333", "by": "p-1", "at": at, "body": "Too dark." }
                ] }
            ]
        });
        let clock = when(at);
        assert_eq!(
            threads_words(&v, "Library/Brand/logo.svg"),
            format!(
                "Library/Brand/logo.svg\nc-0a1b2c3d4e5f  on version 3\n    Maya · {c}: Is this the final blue?\n    Sherin · {c}: Yes.\nc-0a1b2c3d4e60  on version 4   (resolved by Sherin, {c})\n    somebody · {c}: Too dark.",
                c = clock
            )
        );
        assert_eq!(threads_words(&json!({ "path": "Library/a.pdf", "threads": [] }), "Library/a.pdf"), "Library/a.pdf has no comments.");
    }

    #[test]
    fn a_comment_says_its_thread_and_whom_it_mentions() {
        let v = json!({ "path": "Library/a.pdf", "thread": "c-0a1b2c3d4e5f", "comment": "c-0a1b2c3d4e5f", "version": 2, "newMentions": ["Maya"], "notMentions": [{ "name": "Sam", "why": "nobody in this workspace has that name" }] });
        assert_eq!(
            comment_words(&v, "Library/a.pdf", false, false),
            "Started thread c-0a1b2c3d4e5f on Library/a.pdf, version 2.\nMentions Maya, who is told if they can open it.\n@Sam is not a mention: nobody in this workspace has that name"
        );
        let dry = json!({ "dryRun": true, "path": "Library/a.pdf", "version": 2, "newMentions": ["Maya", "Sherin"] });
        assert_eq!(comment_words(&dry, "Library/a.pdf", false, true), "Would start a thread on Library/a.pdf, version 2.\nMentions Maya and Sherin, who would be told if they can open it.");
        let answered = json!({ "path": "Library/a.pdf", "thread": "c-0a1b2c3d4e5f", "comment": "c-999999999999", "version": 3 });
        assert_eq!(comment_words(&answered, "Library/a.pdf", true, false), "Answered thread c-0a1b2c3d4e5f on Library/a.pdf, version 3.");
        let resolved = json!({ "path": "Library/a.pdf", "thread": "c-0a1b2c3d4e5f" });
        assert_eq!(resolve_words(&resolved, "x", "y", false, false), "Resolved thread c-0a1b2c3d4e5f on Library/a.pdf.");
        assert_eq!(resolve_words(&json!({}), "Library/a.pdf", "c-0a1b2c3d4e5f", true, true), "Would reopen thread c-0a1b2c3d4e5f on Library/a.pdf.");
    }

    #[test]
    fn a_path_with_a_space_is_quoted_on_a_command_line() {
        assert_eq!(quoted("Library/Brand/logo.svg"), "Library/Brand/logo.svg");
        assert_eq!(quoted("My files/Exports"), "\"My files/Exports\"");
        assert_eq!(parent_of("Library/Brand/logo.svg"), Some("Library/Brand"));
        assert_eq!(name_of("Library/Brand/"), "Brand");
    }

    #[test]
    fn a_file_s_tags_and_description_are_said_beneath_its_row() {
        let file = json!({ "tags": [{ "name": "status", "value": "Final", "known": true }, { "name": "owner", "value": "Maya Chen", "known": true }], "description": "The primary mark.\n\nBlue on light." });
        assert_eq!(beneath(&file), ["  status: Final · owner: Maya Chen", "  The primary mark.", "  Blue on light."]);
        assert!(beneath(&json!({ "tags": [], "description": "" })).is_empty());
    }

    #[test]
    fn drive_tag_says_what_it_set_removed_and_whom_it_told() {
        let v = json!({ "path": "Library/Brand/logo.svg", "tags": [{ "name": "status", "value": "Final" }, { "name": "owner", "value": "Sherin" }], "set": ["status", "OWNER"], "removed": ["channel"], "told": ["Sherin"] });
        assert_eq!(tag_words(&v, false), "Library/Brand/logo.svg: status Final, owner Sherin, channel removed. Sherin is told.");
        let two = json!({ "path": "a.png", "tags": [], "set": [], "removed": ["status"], "told": ["Maya", "Bo"] });
        assert_eq!(tag_words(&two, false), "a.png: status removed. Maya and Bo are told.");
        assert_eq!(describe_words(&json!({ "path": "Library/Brand/hero-loop.mp4", "description": "A loop." }), false), "Library/Brand/hero-loop.mp4 is described.");
        assert_eq!(describe_words(&json!({ "path": "Library/Brand/hero-loop.mp4", "description": "" }), false), "Library/Brand/hero-loop.mp4 has no description now.");
    }
}

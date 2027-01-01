//! `doklin` — work with a Doklin workspace from anywhere.
//!
//! A workspace is a folder of documents on somebody's Mac, synced through a
//! domain of their own. An agent on another computer has no such folder, and
//! this program does not give it one: every command is a request or two to
//! that domain's document API, and the only thing kept here is the token a
//! `doklin login` left behind.
//!
//! The one exception is `doklin open`, which hands files on this Mac to the
//! app. Every other word after `doklin` names a command, on every system.

mod args;
mod commands;
mod creds;
mod drive;
mod help;
mod http;
mod link;
mod open;
mod text;
mod usage;

use args::{Accepts, Args};
use commands::Ctx;
use serde_json::Value;

/// Why a command did not do what was asked, and the exit code that says so:
/// `2` bad usage · `3` not found · `4` not permitted · `5` conflict ·
/// `6` not logged in, or the login was revoked · `7` the workspace's worker
/// is too old for this command · `8` the domain asked to slow down, or
/// today's Cloudflare requests are used up · `9` this doklin is too old for
/// the domain: update it · `1` anything else. The Doklin
/// app reads `6` off the bundled copy (engine/src/cloud/terminal.rs) —
/// change both.
#[derive(Debug)]
pub struct Failure {
    pub exit: i32,
    pub message: String,
    /// The HTTP status behind it, when the domain is what refused.
    pub status: Option<u16>,
    /// The domain's whole answer: where the words occur, what the revision is now.
    pub detail: Option<Value>,
}

impl Failure {
    fn with(exit: i32, message: impl Into<String>) -> Self {
        Failure { exit, message: message.into(), status: None, detail: None }
    }
    pub fn other(message: impl Into<String>) -> Self {
        Self::with(1, message)
    }
    pub fn usage(message: impl Into<String>) -> Self {
        Self::with(2, message)
    }
    pub fn not_found(message: impl Into<String>) -> Self {
        Self::with(3, message)
    }
    pub fn conflict(message: impl Into<String>) -> Self {
        Self::with(5, message)
    }
    pub fn not_logged_in(message: impl Into<String>) -> Self {
        Self::with(6, message)
    }
    /// A refusal said already, as it came (each of several things a
    /// command went through): its exit, and nothing more to print.
    pub fn said(exit: i32) -> Self {
        Self::with(exit, "")
    }
    /// Past this machine's allowance, a `429` twice, or Cloudflare's daily limit.
    pub fn limited(message: impl Into<String>) -> Self {
        Self::with(8, message)
    }
}

pub struct Command {
    pub name: &'static str,
    /// How it is typed, for its own help.
    pub usage: &'static str,
    /// What it does, in a line.
    pub about: &'static str,
    pub accepts: Accepts,
    run: fn(&Args, &Ctx) -> Result<(), Failure>,
}

const VERSION_FLAGS: &[&str] = &["md", "html"];

/// The commands whose words name documents. Each also takes a link to a page
/// there, and runs in the workspace the link is to (`commands::follow_links`).
const TAKE_LINKS: &[&str] = &["info", "read", "view", "versions", "revert", "links", "comments", "comment", "reply", "write", "edit", "tag", "mv", "rm", "publish", "unpublish"];

pub const COMMANDS: &[Command] = &[
    Command {
        name: "login",
        usage: "doklin login <domain> <code>",
        about: "Log this machine in, with the line you were given. The code works once. A `-` in its place reads the code from what is piped in.",
        accepts: Accepts { values: &[], switches: &[] },
        run: commands::login,
    },
    Command {
        name: "logout",
        usage: "doklin logout",
        about: "Log this machine out: its token is revoked on the domain and forgotten here.",
        accepts: Accepts { values: &[], switches: &[] },
        run: commands::logout,
    },
    Command {
        name: "whoami",
        usage: "doklin whoami",
        about: "Which workspace and agent this is, whose it is, what it may do and where it can work.",
        accepts: Accepts { values: &[], switches: &[] },
        run: commands::whoami,
    },
    Command {
        name: "ls",
        usage: "doklin ls [folder] [--deep] [--where <tag>=<value>]… [--sort [-]<tag>]",
        about: "What a folder holds: its folders and its documents, with their versions and tags. A document that is shared with people right there says only that it is: --deep, or `doklin info`, shows its versions. --deep lists everything beneath the folder; --where only the documents with that tag — or with another value (status!=Done), or a day before or after one (due<=friday, edited>=2026-12-01). --sort lists them in the order of a tag's value, -<tag> the other way. With no folder, the sections this agent can see.",
        accepts: Accepts { values: &["where", "sort"], switches: &["deep"] },
        run: commands::ls,
    },
    Command {
        name: "info",
        usage: "doklin info <doc>",
        about: "A document's versions — revision, size, who changed it and when — its custom view and whether it still fits, its comment threads, its link and its public addresses.",
        accepts: Accepts { values: &[], switches: &[] },
        run: commands::info,
    },
    Command {
        name: "view",
        usage: "doklin view inspect|scaffold|validate <doc> [--from <file> | --stdin]",
        about: "Only for requested design, appearance, HTML or Views. Inspect Markdown structure and bindings, print a starter view to stdout, or validate the installed view or a proposal supplied with --from or --stdin. All three are read-only. See doklin help views.",
        accepts: Accepts { values: &["from"], switches: &["stdin"] },
        run: commands::view,
    },
    Command {
        name: "read",
        usage: "doklin read <doc> [--version <n>] [--view] [--clean] [-o <file>]",
        about: "Print a document's text. Its revision goes to stderr, for `write --if-rev`, and whether the note has a custom view. --version prints what it said at an earlier version, one that `doklin versions` lists. --clean leaves out comment markers. --view prints the note's custom view instead (doklin help views).",
        accepts: Accepts { values: &["output", "version"], switches: &["md", "html", "view", "clean"] },
        run: commands::read,
    },
    Command {
        name: "versions",
        usage: "doklin versions <doc>",
        about: "What a document said before: each version kept, newest first, with who wrote it and when, and its name where somebody gave it one. A version goes by the revision the document was at while it said that. `doklin read <doc> --version <n>` prints one, and `doklin revert` puts one back.",
        accepts: Accepts { values: &[], switches: &[] },
        run: commands::versions,
    },
    Command {
        name: "search",
        usage: "doklin search <text> [--in <folder>] [--limit <n>] [--where <tag>=<value>]… [--docs | --drive] [--kind k] [--type ext]",
        about: "Documents whose name or text holds the text, whatever its case — named ones first, with the matching lines — then Drive files whose name or description holds it. --where only those with that tag, as in ls (status!=Done, due<today); with no text, every one that has it. --docs or --drive keeps to one; --kind and --type are the Drive's. With no --in, everywhere this agent can see.",
        accepts: Accepts { values: &["in", "limit", "where", "kind", "type"], switches: &["docs", "drive"] },
        run: commands::search,
    },
    Command {
        name: "tags",
        usage: "doklin tags [add <tag> <value>… | add <tag> --date | add <tag> --person]",
        about: "The workspace's tags, what each takes and what it means. `add` adds a tag, or values at the end of one; --date makes one that takes a day, --person one that takes a person. Renaming and removing are for people, in the app.",
        accepts: Accepts { values: &[], switches: &["date", "person"] },
        run: commands::tags,
    },
    Command {
        name: "links",
        usage: "doklin links <doc> [--from | --to]",
        about: "What a document links to (--from) and the documents that link to it (--to); with neither, both. A link to something this agent can't open says so, and a document it can't read is not listed.",
        accepts: Accepts { values: &[], switches: &["from", "to"] },
        run: commands::links,
    },
    Command {
        name: "comments",
        usage: "doklin comments <doc>",
        about: "Every comment thread on a document: its id, the text it is on, and who said what.",
        accepts: Accepts { values: &[], switches: &[] },
        run: commands::comments,
    },
    Command {
        name: "comment",
        usage: "doklin comment <doc> --on \"<text>\" -m \"<comment>\"\n       doklin comment rm <doc> <thread>",
        about: "Start a comment thread on some text of a document — or, with rm, remove a thread.",
        accepts: Accepts { values: &["on", "message"], switches: VERSION_FLAGS },
        run: commands::comment,
    },
    Command {
        name: "reply",
        usage: "doklin reply <doc> <thread> -m \"<comment>\"",
        about: "Answer a comment thread. `doklin comments` shows the thread ids.",
        accepts: Accepts { values: &["message"], switches: &[] },
        run: commands::reply,
    },
    Command {
        name: "write",
        usage: "doklin write <doc> [--view] [--if-rev <n> | --force] [--from <file> | --empty]",
        about: "Create a document, or replace its text, with what is piped in (or --from a file). Replacing needs --if-rev with the revision you read, or --force. Use Markdown by default. Create a View only for a requested design, appearance, HTML presentation or View. With no text to write it is refused, so that a script that failed never empties a note; --empty is for one that is meant to be. When the note has a custom view, the answer says whether it still fits. --view creates or replaces the note's custom view instead: refused if Doklin cannot read it, and answered with whether it fits the note (doklin help views).",
        accepts: Accepts { values: &["if-rev", "from"], switches: &["md", "html", "view", "force", "empty"] },
        run: commands::write,
    },
    Command {
        name: "edit",
        usage: "doklin edit <doc> --find \"<old>\" --replace \"<new>\" [--all] [--view]",
        about: "Change part of a document, or of a note's custom view with --view. --find must occur exactly once, unless --all. Refused if the document changed while this ran.",
        accepts: Accepts { values: &["find", "replace"], switches: &["md", "html", "view", "all"] },
        run: commands::edit,
    },
    Command {
        name: "revert",
        usage: "doklin revert <doc> --to <n> --if-rev <current>",
        about: "Make a document say what an earlier version said, with the comments, the links and the custom view it had then beside what it has now. It is a change like any other: what the document says now stays in its history, and reverting to that undoes this. --if-rev is the version that is there now, so nothing newer is replaced without you knowing. `doklin versions` lists them.",
        accepts: Accepts { values: &["to", "if-rev"], switches: &[] },
        run: commands::revert,
    },
    Command {
        name: "tag",
        usage: "doklin tag <doc> <tag>=<value> [<tag>=<value> …]",
        about: "Set a document's tags to values the tag list has, whatever their case; a date tag to a day (2026-12-20, today, friday, \"dec 20\"), written as 2026-12-20; <tag>= removes one. `doklin tags` lists them.",
        accepts: Accepts { values: &[], switches: &[] },
        run: commands::tag,
    },
    Command {
        name: "mv",
        usage: "doklin mv <from> <to>",
        about: "Move or rename a document (with its comments and its custom view) or a folder. A destination that is a folder or a section means into it. The links to it, and the links in it, are rewritten in the notes that hold them: the answer says in how many, and --dry-run in how many it would be. Moving between Library/ and My files/, or into or out of a shared folder, changes who can see it. A folder or a document that is itself shared is renamed, or moved within the section it sits in, and nothing else: where it goes beyond that is its person's to say, in Doklin.",
        accepts: Accepts { values: &[], switches: &[] },
        run: commands::mv,
    },
    Command {
        name: "rm",
        usage: "doklin rm <doc> [--view]",
        about: "Remove a document, with its comments, its custom view and its public pages — or, with --view, only its view. doklin cannot bring back what it removed, and there is no undo here: only a person can restore it, in the Doklin app. Its Recently deleted lists the document for 30 days when the app had saved a version of it, and a Mac that had synced it keeps a copy in its Trash. So ask the person you work for before removing what you did not make, and look first with --dry-run. A document that is itself shared is not removed here: its person deletes it, or leaves it, in Doklin. --view removes only the note's custom view; the note stays as it is.",
        accepts: Accepts { values: &[], switches: &["md", "html", "view"] },
        run: commands::rm,
    },
    Command {
        name: "publish",
        usage: "doklin publish <doc> [--slug <address>] [--title <t>] [--desc <d>]",
        about: "Make a document public. Prints the address. The page lives as long as the document: removing it stops the page.",
        accepts: Accepts { values: &["slug", "title", "desc"], switches: &[] },
        run: commands::publish,
    },
    Command {
        name: "unpublish",
        usage: "doklin unpublish <doc or address> [--slug]",
        about: "Stop publishing. Name the document, or the last part of its address; --slug says it is the address.",
        accepts: Accepts { values: &[], switches: &["slug"] },
        run: commands::unpublish,
    },
    Command {
        name: "published",
        usage: "doklin published",
        about: "Everything that is public: its address, what it shows, who published it.",
        accepts: Accepts { values: &[], switches: &[] },
        run: commands::published,
    },
    Command {
        name: "calls",
        usage: "doklin calls\n       doklin calls add <folder> [--added] [--changed] [--removed]\n       doklin calls remove <folder>",
        about: "What Doklin calls this agent about, once its person has set up its webhook: a comment they tag it in, and notes in the folders listed. `add` has it called about a folder, or a whole section, when notes are added, changed or removed there: say which, or none for added alone; said again, it replaces what was said. The address, the key, the limit and a pause are its person's, in Doklin (doklin help calls).",
        accepts: Accepts { values: &[], switches: &["added", "changed", "removed"] },
        run: commands::calls,
    },
    Command {
        name: "open",
        usage: "doklin open [<path or link>…]",
        about: "Open files or folders from this Mac, or links to pages, in the Doklin app; with neither, open the app. A path inside a workspace, or a link, opens in that workspace's window. Needs no login.",
        accepts: Accepts { values: &[], switches: &[] },
        run: open::open,
    },
];

fn main() {
    let raw: Vec<String> = std::env::args().skip(1).collect();
    // Decided before anything runs, so a refusal is reported the same way
    // the answer would have been. Only when it is asked for: who reads the
    // answer, a person or an agent, reads the same words.
    let json = raw.iter().any(|a| a == "--json");
    let code = match run(&args::command_first(&raw), json) {
        Ok(()) => 0,
        Err(failure) => {
            report(&failure, json);
            failure.exit
        }
    };
    std::process::exit(code);
}

fn run(raw: &[String], json: bool) -> Result<(), Failure> {
    let Some(first) = raw.first() else {
        return help::print(None);
    };
    match first.as_str() {
        // The topic is the first word: help is words, whatever options come with it.
        "help" | "--help" | "-h" => return help::print(raw[1..].iter().map(String::as_str).find(|a| !a.starts_with('-'))),
        "drive" => return drive::run(&args::command_first(&raw[1..]), json),
        "version" | "--version" | "-V" => {
            println!("doklin {}", env!("CARGO_PKG_VERSION"));
            return Ok(());
        }
        _ => {}
    }
    let Some(command) = COMMANDS.iter().find(|c| c.name == first) else {
        return Err(Failure::usage(if args::is_global(first) {
            format!("say which command {} is for — run `doklin help`", first)
        } else if first.starts_with('-') {
            format!("there is no {} option — run `doklin help`", first)
        } else {
            format!("\"{}\" is not a doklin command — run `doklin help`", first)
        }));
    };
    let mut args = args::parse(&raw[1..], &command.accepts)?;
    if args.has("help") {
        help::command(command);
        return Ok(());
    }
    let mut ctx = Ctx { json, dry_run: args.has("dry-run"), workspace: args.value("workspace").map(String::from) };
    if TAKE_LINKS.contains(&command.name) {
        commands::follow_links(&mut args, &mut ctx, command.name)?;
    }
    (command.run)(&args, &ctx)
}

/// A refusal, on stderr: a sentence, or with `--json` the domain's own
/// JSON — either way with what is needed to act on it. The Doklin app asks
/// for the JSON and reads its `error` (engine/src/cloud/terminal.rs) —
/// change both.
fn report(failure: &Failure, json: bool) {
    if failure.message.is_empty() {
        return;
    }
    if json {
        let mut body = match &failure.detail {
            Some(Value::Object(map)) => Value::Object(map.clone()),
            _ => serde_json::json!({}),
        };
        body["error"] = Value::String(failure.message.clone());
        body["exit"] = failure.exit.into();
        eprintln!("{}", body);
        return;
    }
    eprintln!("doklin: {}", failure.message);
    let Some(detail) = &failure.detail else { return };
    // Where the words of a refused comment occur, so more of them can be quoted.
    for at in detail["occurrences"].as_array().into_iter().flatten() {
        let inside = at.get("inside").and_then(Value::as_str).map(|w| format!("   (inside {})", w)).unwrap_or_default();
        eprintln!("  line {}: {}{}", at["line"], at["text"].as_str().unwrap_or(""), inside);
    }
    for el in detail["candidates"].as_array().into_iter().flatten() {
        eprintln!("  <{}> {}", el["tag"].as_str().unwrap_or(""), el["text"].as_str().unwrap_or(""));
    }
}

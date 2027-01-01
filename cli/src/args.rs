//! The command line, read by hand: a few flags, some of which take a value,
//! and whatever is left. Small enough that a parser crate would be most of
//! the binary, and written here so every refusal is a sentence of our own.

use std::collections::HashMap;

use crate::Failure;

/// What one command accepts beyond the flags every command has.
pub struct Accepts {
    /// Flags that take a value: `--on "…"`, `-m "…"`.
    pub values: &'static [&'static str],
    /// Flags that are simply there or not: `--deep`, `--force`.
    pub switches: &'static [&'static str],
}

/// Flags every command accepts, wherever they appear on the line.
const GLOBAL_VALUES: &[&str] = &["workspace"];
const GLOBAL_SWITCHES: &[&str] = &["json", "dry-run", "help"];

/// The short spellings, and what each one means.
const SHORT: &[(&str, &str)] = &[("w", "workspace"), ("m", "message"), ("o", "output"), ("h", "help"), ("r", "recursive")];

#[derive(Debug, Default)]
pub struct Args {
    pub positionals: Vec<String>,
    /// Each flag's values, in the order given: a flag may be repeated.
    values: HashMap<String, Vec<String>>,
    switches: Vec<String>,
}

impl Args {
    /// A flag's value — its last, when it was given more than once.
    pub fn value(&self, name: &str) -> Option<&str> {
        self.values.get(name).and_then(|v| v.last()).map(String::as_str)
    }

    /// A flag's value as a number, a version's or a revision's: `what` names
    /// it for the refusal when it is none.
    pub fn count(&self, name: &str, what: &str) -> Result<Option<u64>, Failure> {
        match self.value(name) {
            None => Ok(None),
            Some(raw) => raw.trim().parse::<u64>().ok().filter(|n| *n > 0).map(Some).ok_or_else(|| Failure::usage(format!("--{} takes {}, such as 4", name, what))),
        }
    }

    /// Every value a repeatable flag was given: `--where a --where b`.
    pub fn values(&self, name: &str) -> &[String] {
        self.values.get(name).map(Vec::as_slice).unwrap_or(&[])
    }

    /// Give a flag a value, as if it had been typed: what a link says.
    pub fn set_value(&mut self, name: &str, value: &str) {
        self.values.entry(name.to_string()).or_default().push(value.to_string());
    }

    pub fn has(&self, name: &str) -> bool {
        self.switches.iter().any(|s| s == name)
    }

    /// The positional at `i`, or a usage failure that names what is missing.
    pub fn need(&self, i: usize, what: &str) -> Result<&str, Failure> {
        self.positionals.get(i).map(String::as_str).ok_or_else(|| Failure::usage(format!("say {}", what)))
    }

    /// At most `n` positionals — one too many is a typo worth stopping for.
    pub fn at_most(&self, n: usize) -> Result<(), Failure> {
        match self.positionals.get(n) {
            Some(extra) => Err(Failure::usage(format!(
                "\"{}\" is one argument too many — put a name with spaces in quotes",
                extra
            ))),
            None => Ok(()),
        }
    }
}

/// Whether a word is a flag every command accepts. `--help` is not one of
/// them here: before a command it is a command itself.
pub fn is_global(word: &str) -> bool {
    global(word).is_some()
}

/// How many words a flag every command accepts takes on the line, its value
/// among them. None for any other word.
fn global(word: &str) -> Option<usize> {
    let (name, inline) = match word.strip_prefix("--") {
        Some(long) => long.split_once('=').map_or((long, false), |(name, _)| (name, true)),
        None => (SHORT.iter().find(|(short, _)| word.strip_prefix('-') == Some(*short))?.1, false),
    };
    if GLOBAL_VALUES.contains(&name) {
        Some(if inline { 1 } else { 2 })
    } else {
        (name != "help" && GLOBAL_SWITCHES.contains(&name)).then_some(1)
    }
}

/// The line with its command first: the flags every command accepts may come
/// before its name too (`doklin -w <domain> ls`), and are read after it.
pub fn command_first(raw: &[String]) -> Vec<String> {
    let mut at = 0;
    while let Some(words) = raw.get(at).and_then(|word| global(word)) {
        at += words;
    }
    match raw.get(at) {
        Some(command) => [std::slice::from_ref(command), &raw[..at], &raw[at + 1..]].concat(),
        None => raw.to_vec(),
    }
}

/// Read `raw` (everything after the command word) against what the command
/// accepts. `--name value`, `--name=value` and the short forms all work, and
/// `--` ends the flags, for a document whose name begins with a dash.
pub fn parse(raw: &[String], accepts: &Accepts) -> Result<Args, Failure> {
    let mut args = Args::default();
    let mut i = 0;
    let mut flags_over = false;
    while i < raw.len() {
        let word = &raw[i];
        i += 1;
        if flags_over || !word.starts_with('-') || word == "-" {
            args.positionals.push(word.clone());
            continue;
        }
        if word == "--" {
            flags_over = true;
            continue;
        }
        let (name, inline) = match word.strip_prefix("--") {
            Some(long) => match long.split_once('=') {
                Some((n, v)) => (n.to_string(), Some(v.to_string())),
                None => (long.to_string(), None),
            },
            None => {
                let short = &word[1..];
                match SHORT.iter().find(|(s, _)| *s == short) {
                    Some((_, long)) => (long.to_string(), None),
                    None => return Err(Failure::usage(format!("there is no {} option", word))),
                }
            }
        };
        let takes_value = GLOBAL_VALUES.contains(&name.as_str()) || accepts.values.contains(&name.as_str());
        let is_switch = GLOBAL_SWITCHES.contains(&name.as_str()) || accepts.switches.contains(&name.as_str());
        if takes_value {
            let value = match inline {
                Some(v) => v,
                None => {
                    let v = raw.get(i).cloned().ok_or_else(|| Failure::usage(format!("--{} needs a value", name)))?;
                    i += 1;
                    v
                }
            };
            args.values.entry(name).or_default().push(value);
        } else if is_switch {
            if inline.is_some() {
                return Err(Failure::usage(format!("--{} takes no value", name)));
            }
            args.switches.push(name);
        } else {
            return Err(Failure::usage(format!("this command has no --{} option", name)));
        }
    }
    Ok(args)
}

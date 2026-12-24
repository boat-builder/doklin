//! An agent's webhook, set up by its person: where Doklin calls the agent,
//! and what about. The domain keeps it and makes the calls
//! (cloud-worker/src/webhooks.ts); this is what the agent's page under
//! Agents asks of it, with this person's sign-in.
//!
//! The address and the key go up once and are never answered: nothing of a
//! webhook is kept on this device. What the domain answers is handed to the
//! app as it came (`WebhookAnswer`, cloud-worker/src/wire.ts, and
//! ios/DoklinKit's Payloads.swift).
//!
//! A tag of an agent in a comment is agent_tags.rs, whose commands are here
//! too.

use std::sync::Arc;

use serde::Deserialize;
use serde_json::{json, Value};

use super::remote::{AgentTag, HttpRemote, RemoteError};
use super::{agent_tags, flows, probe_soon, with_inner, workspace_call};
use crate::Core;

/// A folder an agent is called about: a section (`""` Library) and a folder
/// of it (`""` the whole of it).
#[derive(Clone, Debug, PartialEq, Deserialize)]
pub struct AgentFolder {
    pub space: String,
    pub dir: String,
}

/// What a person does with one agent's webhook. Each is answered with the
/// webhook as it is then. Mirrors `WebhookAsk` (src/cloud.ts ⇄
/// Payloads.swift): change all three.
#[derive(Clone, Debug, PartialEq, Deserialize)]
#[serde(tag = "do", rename_all = "lowercase")]
pub enum WebhookAsk {
    Show,
    /// Set it up, or change it: the service is called once to test it, and
    /// nothing is kept when it does not answer. Without a `url`, a new key
    /// for the address it has.
    Set {
        service: String,
        #[serde(default)]
        url: Option<String>,
        key: String,
    },
    /// How many calls about files a day, at which they pause.
    Most { most: u32 },
    Test,
    /// Go on after a pause: what waited goes in one call.
    Resume,
    /// Call it about a folder, for what is said of the three.
    Follow {
        #[serde(flatten)]
        folder: AgentFolder,
        #[serde(default)]
        added: bool,
        #[serde(default)]
        changed: bool,
        #[serde(default)]
        removed: bool,
    },
    Unfollow {
        #[serde(flatten)]
        folder: AgentFolder,
    },
    Remove,
}

/// One agent's webhook: shown, or changed. Set up or removed, the agent is
/// one more or one fewer that this person can tag, which the directory says.
pub async fn cloud_webhook(core: &Arc<Core>, root: String, agent: String, ask: WebhookAsk) -> Result<Value, String> {
    let call = workspace_call(core, &root)?;
    let answer = call.remote.webhook(&agent, &ask).await.map_err(|e| describe(&call.domain, e))?;
    if matches!(ask, WebhookAsk::Set { .. } | WebhookAsk::Remove) {
        probe_soon(core, &root);
    }
    Ok(answer)
}

/// How many files were added to a folder in the last thirty days: what
/// calling an agent about it would come to.
pub async fn cloud_webhook_added(core: &Arc<Core>, root: String, agent: String, folder: AgentFolder) -> Result<u32, String> {
    let call = workspace_call(core, &root)?;
    let at = [("space", folder.space.as_str()), ("dir", folder.dir.as_str())];
    let answer = call.remote.agent_call(reqwest::Method::GET, &agent, "webhook/folder", &at, None).await;
    let answer = answer.map_err(|e| describe(&call.domain, e))?;
    Ok(answer.get("added").and_then(Value::as_u64).unwrap_or(0) as u32)
}

/// A login for an agent that starts on a new computer each time, to be kept
/// as a secret where it runs: told once.
pub async fn cloud_agent_login(core: &Arc<Core>, root: String, agent: String) -> Result<String, String> {
    let call = workspace_call(core, &root)?;
    let answer = call.remote.agent_call(reqwest::Method::POST, &agent, "logins", &[], Some(json!({}))).await;
    let answer = answer.map_err(|e| describe(&call.domain, e))?;
    let login = answer.get("login").and_then(Value::as_str).map(str::to_string);
    login.ok_or_else(|| format!("{} didn't answer with a login. Try again.", call.domain))
}

/// This person tagged `agent`, one of their own, in a comment of the note at
/// `path` (absolute), in the thread `thread`, written at `comment`
/// (milliseconds) — or wants one that was not delivered tried again. It is
/// called once the domain has the comment. Answers the note's tags.
pub fn cloud_agent_tag(core: &Arc<Core>, path: String, agent: String, thread: String, comment: u64) -> Result<Vec<AgentTag>, String> {
    let (desk, rel) = desk_of(core, &path)?;
    Ok(desk.tag(&rel, &agent, &thread, comment))
}

/// This person's tags on the note at `path` (absolute), asked of the domain;
/// what this device knows when it can't be asked.
pub async fn cloud_agent_tags(core: &Arc<Core>, path: String) -> Result<Vec<AgentTag>, String> {
    let (desk, rel) = desk_of(core, &path)?;
    Ok(desk.on(&rel).await)
}

/// The tag desk of the workspace `path` is in, and the path as it spells it.
fn desk_of(core: &Arc<Core>, path: &str) -> Result<(Arc<agent_tags::Desk<HttpRemote>>, String), String> {
    with_inner(core, |inner| {
        let (root, _, rel) = super::route_from(inner, path).ok_or("that note isn't in a connected workspace")?;
        let handle = inner.engines.get(&root).ok_or("that workspace isn't connected")?;
        Ok((handle.tags.clone(), rel))
    })
}

/// A failed call in words. `NotFound` is the agent being gone, or not this
/// person's.
fn describe(domain: &str, e: RemoteError) -> String {
    match e {
        RemoteError::NotFound => "That agent isn't here any more. It may have been removed on another device.".to_string(),
        other => flows::describe(domain, other.into()),
    }
}

/// Inherent for the reason the agent routes are: the engine calls no agent,
/// the domain does.
impl HttpRemote {
    async fn webhook(&self, agent: &str, ask: &WebhookAsk) -> Result<Value, RemoteError> {
        use reqwest::Method;
        let at = |folder: &AgentFolder| [("space", folder.space.clone()), ("dir", folder.dir.clone())];
        let (method, tail, query, body) = match ask {
            WebhookAsk::Show => (Method::GET, "webhook", None, None),
            WebhookAsk::Set { service, url, key } => {
                let mut body = json!({ "service": service, "key": key.trim() });
                if let Some(url) = url {
                    body["url"] = json!(url.trim());
                }
                (Method::PUT, "webhook", None, Some(body))
            }
            WebhookAsk::Most { most } => (Method::POST, "webhook", None, Some(json!({ "most": most }))),
            WebhookAsk::Test => (Method::POST, "webhook/test", None, Some(json!({}))),
            WebhookAsk::Resume => (Method::POST, "webhook/resume", None, Some(json!({}))),
            WebhookAsk::Follow { folder, added, changed, removed } => {
                let body = json!({ "space": folder.space, "dir": folder.dir, "added": added, "changed": changed, "removed": removed });
                (Method::PUT, "webhook/folders", None, Some(body))
            }
            WebhookAsk::Unfollow { folder } => (Method::DELETE, "webhook/folders", Some(at(folder)), None),
            WebhookAsk::Remove => (Method::DELETE, "webhook", None, None),
        };
        let query: Vec<(&str, &str)> = query.iter().flatten().map(|(k, v)| (*k, v.as_str())).collect();
        self.agent_call(method, agent, tail, &query, body).await
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    /// The person reads the domain's own sentence, with no status before it.
    #[test]
    fn a_key_the_bot_refuses_is_said_as_the_domain_says_it() {
        let said = "Grok Bot refused the key. Copy it from the routine again.";
        let refused = super::super::remote::failure_of(422, None, &json!({ "error": said }).to_string());
        assert_eq!(describe("docs.example.com", refused), said);
    }

    /// As src/cloud.ts and Payloads.swift write them.
    #[test]
    fn an_ask_is_read_as_the_apps_write_it() {
        let read = |raw: &str| serde_json::from_str::<WebhookAsk>(raw).unwrap();
        assert_eq!(read(r#"{"do":"show"}"#), WebhookAsk::Show);
        assert_eq!(read(r#"{"do":"most","most":50}"#), WebhookAsk::Most { most: 50 });
        assert_eq!(
            read(r#"{"do":"follow","space":"","dir":"Meetings","added":true}"#),
            WebhookAsk::Follow { folder: AgentFolder { space: String::new(), dir: "Meetings".into() }, added: true, changed: false, removed: false }
        );
        assert_eq!(
            read(r#"{"do":"unfollow","space":"s-0a1b2c3d","dir":""}"#),
            WebhookAsk::Unfollow { folder: AgentFolder { space: "s-0a1b2c3d".into(), dir: String::new() } }
        );
        assert_eq!(
            read(r#"{"do":"set","service":"grok","url":"https://hooks.example.com/1","key":"k"}"#),
            WebhookAsk::Set { service: "grok".into(), url: Some("https://hooks.example.com/1".into()), key: "k".into() }
        );
    }
}

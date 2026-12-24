//! The integrations: another service's things as notes here. The domain
//! brings them in (cloud-worker/src/integrations.ts); this is what the
//! Integrations page asks of it, with this person's sign-in: to connect
//! their own account, to choose where its notes go, to stop. The notes
//! arrive as any other does, by sync.
//!
//! A service's API key goes up once and is never answered, and a sign-in to
//! one is only ever the domain's: nothing of a connection is kept on this
//! device.

use std::sync::Arc;

use super::remote::{Connection, IntegrationChange, IntegrationWebhook, Integrations, OutsideFolder, RemoteError};
use super::{flows, workspace_call};
use crate::Core;

/// This person's connections, and to an owner everybody else's.
pub async fn cloud_integrations(core: &Arc<Core>, root: String) -> Result<Integrations, String> {
    let call = workspace_call(core, &root)?;
    call.remote.list_integrations().await.map_err(|e| describe(&call.domain, e))
}

/// Connect this person's account with a service by the API key they made
/// there, or replace the key. The service is asked first: a key it does not
/// take is refused in a sentence, and nothing changes.
pub async fn cloud_integration_key(core: &Arc<Core>, root: String, service: String, key: String) -> Result<Connection, String> {
    let call = workspace_call(core, &root)?;
    call.remote.set_integration_key(&service, key.trim()).await.map_err(|e| describe(&call.domain, e))
}

/// The page this person signs in to a service on, in the browser. Their
/// connection is made, or taken up again, once they come back from it.
pub async fn cloud_integration_sign_in(core: &Arc<Core>, root: String, service: String) -> Result<String, String> {
    let call = workspace_call(core, &root)?;
    match call.remote.sign_in_integration(&service).await {
        Ok(url) => Ok(url),
        // There is nothing yet to be gone: the worker doesn't know the service.
        Err(RemoteError::NotFound) => Err(format!("{} runs an older version of Doklin's worker, which can't do this yet. Its admin updates it in the Cloud window, under Worker.", call.domain)),
        Err(e) => Err(describe(&call.domain, e)),
    }
}

/// This person's folders at a service they signed in to, to limit what comes
/// in to some of them.
pub async fn cloud_integration_folders(core: &Arc<Core>, root: String, service: String) -> Result<Vec<OutsideFolder>, String> {
    let call = workspace_call(core, &root)?;
    call.remote.integration_folders(&service).await.map_err(|e| describe(&call.domain, e))
}

/// Change where a connection's notes go, or what it brings in.
pub async fn cloud_integration_change(
    core: &Arc<Core>,
    root: String,
    service: String,
    change: IntegrationChange,
) -> Result<Connection, String> {
    let call = workspace_call(core, &root)?;
    call.remote.update_integration(&service, &change).await.map_err(|e| describe(&call.domain, e))
}

/// What this person gives the service, to call the domain by: an address
/// and what its calls are signed with.
pub async fn cloud_integration_webhook(core: &Arc<Core>, root: String, service: String) -> Result<IntegrationWebhook, String> {
    let call = workspace_call(core, &root)?;
    call.remote.integration_webhook(&service).await.map_err(|e| describe(&call.domain, e))
}

/// Bring in the one thing that has waited the longest, after asking a
/// service that is asked for what is new. Asked again for as long as
/// `waiting` goes down.
pub async fn cloud_integration_catch_up(core: &Arc<Core>, root: String, service: String) -> Result<Connection, String> {
    let call = workspace_call(core, &root)?;
    call.remote.catch_up_integration(&service).await.map_err(|e| describe(&call.domain, e))
}

/// Disconnect this person's account, or, with `member_id`, as an owner that
/// person's. The notes it brought in stay. One that is gone already is what
/// was asked for.
pub async fn cloud_integration_remove(
    core: &Arc<Core>,
    root: String,
    service: String,
    member_id: Option<String>,
) -> Result<(), String> {
    let call = workspace_call(core, &root)?;
    match call.remote.delete_integration(&service, member_id.as_deref()).await {
        Ok(()) | Err(RemoteError::NotFound) => Ok(()),
        Err(e) => Err(describe(&call.domain, e)),
    }
}

/// A failed call in words. `NotFound` is the connection being gone: this
/// person took it away on another device, or an owner did.
fn describe(domain: &str, e: RemoteError) -> String {
    match e {
        RemoteError::NotFound => "That isn't connected any more. It may have been disconnected from another device.".to_string(),
        other => flows::describe(domain, other.into()),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    const ANSWER: &str = r#"{"connections":[{"service":"fireflies","how":"key","account":{"name":"Maya Chen","email":""},"madeAt":5,"folder":{"space":"","dir":"Meetings"},"private":false,"heardAt":null,"unsigned":true,"only":[],"typed":false,"trouble":"key","troubleAt":9,"waiting":2,"recent":[{"state":"left","why":"private","title":null,"at":7},{"state":"in","title":"2026-12-23 Standup","at":8,"note":{"space":"","file":"f-1"}}]},{"service":"granola","how":"signin","account":{"name":"","email":"maya@acme.com"},"madeAt":6,"folder":null,"private":false,"heardAt":null,"unsigned":false,"checks":{"every":180,"last":8,"next":null},"only":[{"id":"fol_1","name":"Sales"}],"typed":true,"trouble":null,"troubleAt":null,"waiting":0,"recent":[]}],"others":[{"service":"fireflies","member":"m-2","madeAt":6,"folder":null,"hidden":true},{"service":"fireflies","member":"m-3","madeAt":7,"folder":null}]}"#;

    /// The apps are told what the worker answered, as it spells it
    /// (cloud-worker/src/wire.ts): the frontend reads both with one type.
    #[test]
    fn an_answer_is_handed_on_as_the_worker_spells_it() {
        let lists: Integrations = serde_json::from_str(ANSWER).unwrap();
        let mine = &lists.connections[0];
        assert_eq!((mine.made_at, mine.unsigned, mine.trouble.as_deref(), mine.trouble_at), (5, true, Some("key"), Some(9)));
        assert_eq!(mine.recent[1].note.as_ref().map(|note| note.file.as_str()), Some("f-1"));
        assert_eq!(serde_json::to_string(&lists).unwrap(), ANSWER);
    }

    #[test]
    fn a_change_sends_only_what_it_names() {
        for sent in [r#"{"private":true}"#, r#"{"typed":false,"every":60,"only":[]}"#] {
            let change: IntegrationChange = serde_json::from_str(sent).unwrap();
            assert_eq!(serde_json::to_string(&change).unwrap(), sent);
        }
    }
}

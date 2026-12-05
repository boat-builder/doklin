//! Being told while the app is closed: this device signing up with a
//! workspace's domain, which then sends what it tells this person through
//! Apple (cloud-worker/src/push.ts, relay/).
//!
//! The app says where Apple reaches the device and hands over the device's
//! secret, once a launch (`cloud_set_push`). Each workspace's engine keeps
//! its own domain in step with that (`Engine::keep_push`): it signs up with
//! a key made from the secret for that domain alone, says so again when the
//! address or the key changes, and signs off when the device is not to be
//! told. The secret is held in memory and nowhere else; what is written down
//! (`push.json`, in the workspace's sync state) opens nothing.
//!
//! The key is what verify-harness/push-fixture.json holds every side to:
//! HKDF-SHA256 of the device's secret, no salt, info `doklin-push-1:<keyId>`,
//! 32 bytes. Whatever opens a notification on the device makes the same key
//! from the same secret and the `key` the notification names
//! (cloud-worker/README.md, *Push*).

use std::path::Path;
use std::sync::{Arc, Mutex};

use base64::engine::general_purpose::STANDARD as BASE64;
use base64::Engine as _;
use ring::hkdf;
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};

use super::parse_u32;
use super::scan::{read_json, write_json};

/// What an engine wrote down of its sign-up, in its sync state.
const HELD_FILE: &str = "push.json";
/// What a key is made for: this, then the key's id.
const KEY_INFO: &str = "doklin-push-1:";
/// A sign-up that has not changed is said again once it is this old: a row
/// the domain lost for a reason this device never heard of is back within it.
pub(crate) const SAY_AGAIN_MS: u64 = 30 * 24 * 60 * 60 * 1000;
/// How long an address is, in hex digits, and the id of a key: the relay's
/// rules (relay/src/apns.ts, parsed by build.rs), which the worker takes a
/// sign-up by.
const ADDRESS_MIN: usize = parse_u32(env!("DOKLIN_PUSH_ADDRESS_MIN")) as usize;
const ADDRESS_MAX: usize = parse_u32(env!("DOKLIN_PUSH_ADDRESS_MAX")) as usize;
const KEY_ID_LENGTH: usize = parse_u32(env!("DOKLIN_PUSH_KEY_ID_LENGTH")) as usize;

/// Which of Apple's two services reaches a build: the App Store's and
/// TestFlight's, or one run from Xcode.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum PushEnv {
    Production,
    Sandbox,
}

impl PushEnv {
    fn word(self) -> &'static str {
        match self {
            PushEnv::Production => "production",
            PushEnv::Sandbox => "sandbox",
        }
    }
}

/// Where Apple reaches this device, and the secret its keys are made from.
#[derive(Clone, PartialEq, Eq)]
pub struct PushDevice {
    /// The device token Apple gave the app, in hex.
    address: String,
    env: PushEnv,
    secret: [u8; 32],
}

impl PushDevice {
    /// What the app handed over, checked: the address as the worker takes
    /// one (cloud-worker/src/push.ts), the secret 32 bytes in base64.
    pub fn read(address: &str, env: &str, secret: &str) -> Result<Self, String> {
        if !is_hex(address) || !(ADDRESS_MIN..=ADDRESS_MAX).contains(&address.len()) {
            return Err("That is not an address Apple gives a device.".to_string());
        }
        let env = match env {
            "production" => PushEnv::Production,
            "sandbox" => PushEnv::Sandbox,
            _ => return Err("A device is reached through Apple's production service or its sandbox.".to_string()),
        };
        let secret: [u8; 32] = BASE64
            .decode(secret)
            .ok()
            .and_then(|bytes| bytes.try_into().ok())
            .ok_or_else(|| "This device's notification secret is not 32 bytes.".to_string())?;
        Ok(PushDevice { address: address.to_string(), env, secret })
    }

    /// This device's key for the domain it calls `key_id`, in base64 — the
    /// derivation the fixture holds every side to.
    pub(crate) fn key_for(&self, key_id: &str) -> String {
        let info = format!("{}{}", KEY_INFO, key_id);
        let mut key = [0u8; 32];
        hkdf::Salt::new(hkdf::HKDF_SHA256, &[])
            .extract(&self.secret)
            .expand(&[info.as_bytes()], hkdf::HKDF_SHA256)
            .and_then(|okm| okm.fill(&mut key))
            .expect("32 bytes are within what HKDF-SHA256 gives");
        BASE64.encode(key)
    }

    /// What a sign-up with `key` is known by afterwards: it changes when the
    /// address, the service or the key does, and says none of them.
    fn mark(&self, key: &str) -> String {
        let mut hash = Sha256::new();
        for part in [self.address.as_str(), self.env.word(), key] {
            hash.update(part.as_bytes());
            hash.update([0]);
        }
        hash.finalize().iter().take(8).map(|b| format!("{:02x}", b)).collect()
    }
}

/// What the app last said of this device being told while it is closed.
#[derive(Clone, Default, PartialEq, Eq)]
pub enum Push {
    /// Nothing since the app started: no domain is asked anything. A Mac
    /// never says, and an iPhone not until Apple has answered it.
    #[default]
    Unsaid,
    /// It is not to be told: its person said no to notifications.
    Off,
    On(PushDevice),
}

/// The device's, so one for every engine (`ManagerInner::push`).
pub type SharedPush = Arc<Mutex<Push>>;

/// `PUT /api/push`: this device signing up.
#[derive(Clone, Debug, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SignUp {
    pub address: String,
    pub env: PushEnv,
    /// The key the domain seals with, in base64.
    pub key: String,
    /// What this device calls that key: 16 hex digits, which a notification
    /// carries in the clear and which say nothing of the workspace.
    pub key_id: String,
}

/// An engine's record of its sign-up: which key the domain holds, a mark of
/// what was said, and when.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct Held {
    pub key_id: String,
    pub mark: String,
    pub at: u64,
}

impl Held {
    pub(crate) fn read(state_dir: &Path) -> Option<Held> {
        read_json(&state_dir.join(HELD_FILE))
    }

    /// Write it down, or — with none — forget it.
    pub(crate) fn keep(state_dir: &Path, held: Option<&Held>) {
        let path = state_dir.join(HELD_FILE);
        let _ = match held {
            Some(held) => write_json(&path, held),
            None => std::fs::remove_file(&path),
        };
    }
}

/// What an engine owes its domain.
#[derive(Debug, PartialEq, Eq)]
pub(crate) enum Owed {
    Nothing,
    /// Sign up with this, and write that down once the domain has it.
    Up(SignUp, Held),
    /// Sign off.
    Off,
}

/// What an engine owes its domain, given what the app said, whether this
/// device shows banners at all (`quiet` — one that shows none is not told
/// while closed either), and what the engine last signed up with.
pub(crate) fn owed(said: &Push, quiet: bool, held: Option<&Held>, now: u64) -> Owed {
    let device = match said {
        Push::Unsaid => return Owed::Nothing,
        Push::On(device) if !quiet => device,
        _ => return if held.is_some() { Owed::Off } else { Owed::Nothing },
    };
    // The key's id stays for as long as the sign-up does: the key is then
    // the same one, and what is on its way to the phone still opens.
    let key_id = held.map(|h| h.key_id.clone()).filter(|id| is_key_id(id)).unwrap_or_else(new_key_id);
    let key = device.key_for(&key_id);
    let mark = device.mark(&key);
    if held.is_some_and(|h| h.mark == mark && now.saturating_sub(h.at) < SAY_AGAIN_MS) {
        return Owed::Nothing;
    }
    let sign_up = SignUp { address: device.address.clone(), env: device.env, key, key_id: key_id.clone() };
    Owed::Up(sign_up, Held { key_id, mark, at: now })
}

/// Lower-case hex, as both ends spell an address and a key's id.
fn is_hex(text: &str) -> bool {
    text.bytes().all(|b| b.is_ascii_digit() || (b'a'..=b'f').contains(&b))
}

fn is_key_id(id: &str) -> bool {
    id.len() == KEY_ID_LENGTH && is_hex(id)
}

fn new_key_id() -> String {
    let mut buf = [0u8; KEY_ID_LENGTH / 2];
    let _ = getrandom::getrandom(&mut buf);
    buf.iter().map(|b| format!("{:02x}", b)).collect()
}

#[cfg(test)]
mod tests {
    use super::*;

    const DAY: u64 = 24 * 60 * 60 * 1000;

    fn device(address: &str, secret: &[u8; 32]) -> PushDevice {
        PushDevice::read(address, "production", &BASE64.encode(secret)).unwrap()
    }

    /// The key a device makes is the one the worker's tests seal with and a
    /// phone opens with: all three read the same fixture.
    #[test]
    fn the_key_is_the_fixtures() {
        let fixture: serde_json::Value =
            serde_json::from_str(include_str!("../../../verify-harness/push-fixture.json")).unwrap();
        let word = |key: &str| fixture[key].as_str().unwrap().to_string();
        let device = PushDevice::read(&"ab".repeat(32), "sandbox", &word("secret")).unwrap();
        assert_eq!(device.key_for(&word("keyId")), word("key"));
        assert_ne!(device.key_for("0000000000000001"), word("key"), "a key for each domain");
    }

    #[test]
    fn what_the_app_hands_over_is_checked() {
        let secret = BASE64.encode([7u8; 32]);
        assert!(PushDevice::read(&"a".repeat(ADDRESS_MIN), "production", &secret).is_ok());
        assert!(PushDevice::read(&"a".repeat(ADDRESS_MAX), "sandbox", &secret).is_ok());
        for (address, env, secret) in [
            ("a".repeat(ADDRESS_MIN - 1), "production", secret.clone()),
            ("AB".repeat(32), "production", secret.clone()),
            ("a".repeat(ADDRESS_MAX + 1), "production", secret.clone()),
            ("ab".repeat(32), "staging", secret.clone()),
            ("ab".repeat(32), "production", BASE64.encode([7u8; 31])),
            ("ab".repeat(32), "production", "not base64".to_string()),
        ] {
            let refused = PushDevice::read(&address, env, &secret).err().expect("refused");
            assert!(refused.ends_with('.'), "in a sentence: {}", refused);
        }
    }

    #[test]
    fn an_engine_owes_a_sign_up_when_something_changed_and_a_sign_off_when_the_device_is_not_told() {
        let on = Push::On(device(&"a1".repeat(32), &[1; 32]));
        let now = 100 * DAY;

        // Nothing said, nothing asked, whatever is held.
        assert_eq!(owed(&Push::Unsaid, false, None, now), Owed::Nothing);

        // The first sign-up: a key id of its own, and the record to keep.
        let Owed::Up(first, held) = owed(&on, false, None, now) else { panic!("a sign-up") };
        assert!(is_key_id(&first.key_id));
        assert_eq!((first.address.as_str(), first.env), ("a1".repeat(32).as_str(), PushEnv::Production));
        assert_eq!((held.key_id.as_str(), held.at), (first.key_id.as_str(), now));
        let Owed::Up(other, _) = owed(&on, false, None, now) else { panic!("a sign-up") };
        assert_ne!(other.key_id, first.key_id, "minted, not derived from anything");
        assert!(!serde_json::to_string(&held).unwrap().contains(&first.key), "the record holds no key");

        // Held and unchanged: nothing, until it is old.
        assert_eq!(owed(&on, false, Some(&held), now + DAY), Owed::Nothing);
        assert_eq!(owed(&on, false, Some(&held), now - DAY), Owed::Nothing, "a clock set back asks nothing");
        let Owed::Up(again, kept) = owed(&on, false, Some(&held), now + SAY_AGAIN_MS) else { panic!("said again") };
        assert_eq!((again.clone(), kept.at), (first.clone(), now + SAY_AGAIN_MS), "the same sign-up, the same key");

        // Apple gave it another address, or its secret is another: said again, under the id it had.
        for changed in [device(&"a2".repeat(32), &[1; 32]), device(&"a1".repeat(32), &[2; 32])] {
            let Owed::Up(next, _) = owed(&Push::On(changed), false, Some(&held), now) else { panic!("said again") };
            assert_eq!(next.key_id, first.key_id);
            assert!(next.address != first.address || next.key != first.key);
        }
        let sandbox = PushDevice::read(&"a1".repeat(32), "sandbox", &BASE64.encode([1u8; 32])).unwrap();
        assert!(matches!(owed(&Push::On(sandbox), false, Some(&held), now), Owed::Up(..)));

        // Not to be told — the app said so, or the device shows no banners: signed off, once.
        assert_eq!(owed(&Push::Off, false, Some(&held), now), Owed::Off);
        assert_eq!(owed(&on, true, Some(&held), now), Owed::Off);
        assert_eq!(owed(&Push::Off, false, None, now), Owed::Nothing);
        assert_eq!(owed(&on, true, None, now), Owed::Nothing);

        // A record whose key id is none is not signed up with.
        let broken = Held { key_id: "nope".into(), ..held.clone() };
        let Owed::Up(mended, _) = owed(&on, false, Some(&broken), now) else { panic!("a sign-up") };
        assert!(is_key_id(&mended.key_id));
    }
}

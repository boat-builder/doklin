// A notification as it reaches a phone whose app is closed: sealed by the
// workspace's own worker for this device alone, passed on by the relay and by
// Apple, neither of which can read it, and opened here. The format is the
// worker's (cloud-worker/README.md *Push*, cloud-worker/src/push.ts), and
// `verify-harness/push-fixture.json` is the one example the worker, the
// engine and this are all held to: change all three.
//
// When its person reads some of theirs somewhere else, the worker seals
// what is left unread the same way (`PushedRead`), and that reaches the app
// as what shows nothing: the banners of the rest come down (`PushRead`).
//
// This module is what the app and its notification extension share. It
// imports nothing of the engine: iOS gives an extension 24 MB.

import Foundation
#if canImport(CryptoKit)
import CryptoKit
#endif

/// What a sealed notification opens to. The worker adds fields and never
/// changes one, so only what the phone shows is read.
public struct Pushed: Decodable, Equatable, Sendable {
    /// The format: 1. Another is a newer worker's, which this build cannot
    /// read.
    public let v: Int
    /// The notification's id, as the Notifications list has it.
    public let id: String
    /// The workspace's id, and its name.
    public let ws: String
    public let title: String
    /// The whole of it as one sentence, the one its row in the list says.
    public let text: String
    /// How many of this person's notifications are unread in that
    /// workspace, this one counted.
    public let unread: Int
    /// When it was written, in milliseconds: what places it among the ones
    /// a `PushedRead` lists.
    public let at: Double?

    public static let format = 1
}

/// What its person has left unread in one workspace, as its domain says
/// when they read some somewhere else (`SealedRead`,
/// cloud-worker/src/push.ts: change both). What is left, never what was
/// read: iOS hands a sleeping app only the newest of these, so each is the
/// whole of it.
public struct PushedRead: Decodable, Equatable, Sendable {
    public let v: Int
    public let ws: String
    /// When the domain worked this out, by the clock a notification's `at`
    /// is by.
    public let at: Double
    /// How many are unread there then.
    public let unread: Int
    /// Their ids, newest first.
    public let left: [String]
    /// Where `left` stops short of all of them: when its oldest was written.
    /// Nil when it is all of them.
    public let since: Double?

    /// The banners that come down for it.
    public var read: PushRead { PushRead(ws: ws, left: Set(left), since: since, upTo: at) }
}

/// What this device has learned is read in one workspace, as the banners
/// that come down for it: every one of that workspace's written no later
/// than `upTo`, but the ones of `left`.
///
/// `upTo` is there because word comes late and in no promised order: a
/// notification written after it was unknown to whoever said this.
public struct PushRead: Equatable, Sendable {
    public let ws: String
    /// The ones still unread.
    public let left: Set<String>
    /// Where `left` stops short of every unread one: only what was written
    /// after this is known to be read. Nil when `left` is all of them.
    public let since: Double?
    public let upTo: Double

    public init(ws: String, left: Set<String>, since: Double? = nil, upTo: Double) {
        self.ws = ws
        self.left = left
        self.since = since
        self.upTo = upTo
    }

    /// Whether the banner of this notification comes down. One that does
    /// not say when it was written stays: it cannot be placed.
    public func covers(_ named: PushInfo.Named) -> Bool {
        guard named.ws == ws, !left.contains(named.id), let at = named.at, at <= upTo else { return false }
        return since.map { at > $0 } ?? true
    }
}

public enum PushSeal {
    /// A device's secret, in bytes.
    public static let secretBytes = 32
    /// What a workspace's key is made for: this, then the key's id.
    public static let info = "doklin-push-1:"

    #if canImport(CryptoKit)
    /// The key one workspace seals with: HKDF-SHA256 of the device's secret,
    /// no salt, 32 bytes (`PushDevice::key_for`, engine/src/cloud/push.rs).
    public static func key(secret: Data, keyId: String) -> SymmetricKey {
        HKDF<SHA256>.deriveKey(
            inputKeyMaterial: SymmetricKey(data: secret), info: Data((info + keyId).utf8), outputByteCount: 32
        )
    }

    /// What `sealed` holds: base64 of the nonce (12 bytes), the AES-256-GCM
    /// ciphertext and the tag (16). Nil for anything that does not open
    /// under this device's key.
    private static func plain(_ sealed: String, keyId: String, secret: Data) -> Data? {
        guard secret.count == secretBytes, let bytes = Data(base64Encoded: sealed),
              let box = try? AES.GCM.SealedBox(combined: bytes)
        else { return nil }
        return try? AES.GCM.open(box, using: key(secret: secret, keyId: keyId))
    }

    /// Open a sealed notification. Nil for anything that does not open under
    /// this device's key, or that opens to a format this build does not know.
    public static func open(_ sealed: String, keyId: String, secret: Data) -> Pushed? {
        guard let plain = plain(sealed, keyId: keyId, secret: secret),
              let pushed = try? JSONDecoder().decode(Pushed.self, from: plain), pushed.v == Pushed.format
        else { return nil }
        return pushed
    }

    /// Open sealed word of what is left unread, by the same rules. Nil for a
    /// notification: the two are told apart by what they hold.
    public static func openRead(_ sealed: String, keyId: String, secret: Data) -> PushedRead? {
        guard let plain = plain(sealed, keyId: keyId, secret: secret),
              let read = try? JSONDecoder().decode(PushedRead.self, from: plain), read.v == Pushed.format
        else { return nil }
        return read
    }
    #endif
}

/// What Apple hands over with a notification (`userInfo`): the two fields
/// the relay put beside its own line (`payloadOf`, relay/src/apns.ts: change
/// both), and the three the extension adds once it has opened it.
public enum PushInfo {
    public static let sealed = "sealed"
    public static let key = "key"
    public static let id = "doklin-id"
    public static let ws = "doklin-ws"
    public static let at = "doklin-at"

    /// Which notification a banner is of: its id, its workspace's, and when
    /// it was written (milliseconds; nil when what came did not say).
    public struct Named: Equatable, Sendable {
        public let id: String
        public let ws: String
        public let at: Double?

        public init(id: String, ws: String, at: Double? = nil) {
            self.id = id
            self.ws = ws
            self.at = at
        }
    }

    /// Which notification this is, as the extension wrote it down, or opened
    /// now when it could not (a phone not unlocked since it started). Nil
    /// when it does not open here either.
    public static func named(_ userInfo: [AnyHashable: Any]) -> Named? {
        if let id = userInfo[Self.id] as? String, let ws = userInfo[Self.ws] as? String {
            let at = userInfo[Self.at]
            return Named(id: id, ws: ws, at: (at as? Double) ?? (at as? NSNumber)?.doubleValue)
        }
        #if canImport(CryptoKit) && canImport(Security)
        guard let sealed = userInfo[Self.sealed] as? String, let keyId = userInfo[Self.key] as? String,
              let secret = try? PushSecret.read(), let pushed = PushSeal.open(sealed, keyId: keyId, secret: secret)
        else { return nil }
        return Named(id: pushed.id, ws: pushed.ws, at: pushed.at)
        #else
        return nil
        #endif
    }
}

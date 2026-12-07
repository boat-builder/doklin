// A notification as it reaches a phone whose app is closed: sealed by the
// workspace's own worker for this device alone, passed on by the relay and by
// Apple, neither of which can read it, and opened here. The format is the
// worker's (cloud-worker/README.md *Push*, cloud-worker/src/push.ts), and
// `verify-harness/push-fixture.json` is the one example the worker, the
// engine and this are all held to: change all three.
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

    public static let format = 1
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

    /// Open `sealed`: base64 of the nonce (12 bytes), the AES-256-GCM
    /// ciphertext and the tag (16). Nil for anything that does not open under
    /// this device's key, or that opens to a format this build does not know.
    public static func open(_ sealed: String, keyId: String, secret: Data) -> Pushed? {
        guard secret.count == secretBytes, let bytes = Data(base64Encoded: sealed),
              let box = try? AES.GCM.SealedBox(combined: bytes),
              let plain = try? AES.GCM.open(box, using: key(secret: secret, keyId: keyId)),
              let pushed = try? JSONDecoder().decode(Pushed.self, from: plain), pushed.v == Pushed.format
        else { return nil }
        return pushed
    }
    #endif
}

/// What Apple hands over with a notification (`userInfo`): the two fields
/// the relay put beside its own line (`payloadOf`, relay/src/apns.ts: change
/// both), and the two the extension adds once it has opened it.
public enum PushInfo {
    public static let sealed = "sealed"
    public static let key = "key"
    public static let id = "doklin-id"
    public static let ws = "doklin-ws"

    /// Which notification this is and which workspace's, as the extension
    /// wrote them down, or opened now when it could not (a phone not
    /// unlocked since it started). Nil when it does not open here either.
    public static func named(_ userInfo: [AnyHashable: Any]) -> (id: String, ws: String)? {
        if let id = userInfo[Self.id] as? String, let ws = userInfo[Self.ws] as? String { return (id, ws) }
        #if canImport(CryptoKit) && canImport(Security)
        guard let sealed = userInfo[Self.sealed] as? String, let keyId = userInfo[Self.key] as? String,
              let secret = try? PushSecret.read(), let pushed = PushSeal.open(sealed, keyId: keyId, secret: secret)
        else { return nil }
        return (pushed.id, pushed.ws)
        #else
        return nil
        #endif
    }
}

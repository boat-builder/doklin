// The one secret this device keeps for notifications: 32 random bytes, made
// by the app the first time it signs up, from which the engine makes each
// workspace a key of its own (HKDF) and the extension makes the same key to
// open what that workspace sent. It is in the Keychain, in the group the app
// and the extension share, readable once the phone has been unlocked since it
// started — a notification comes while it is locked — and never carried to
// another device. It leaves the phone only as those keys, one a workspace.

import Foundation
#if canImport(Security)
import Security

/// The Keychain would not answer.
public struct PushSecretError: Error, LocalizedError, Equatable, Sendable {
    public let status: Int32

    public var errorDescription: String? {
        "This device's Keychain would not keep what opens its notifications (error \(status))."
    }
}

public enum PushSecret {
    private static var query: [String: Any] {
        [
            kSecClass as String: kSecClassGenericPassword,
            kSecAttrService as String: "doklin-push",
            kSecAttrAccount as String: "secret",
            // An app group is a Keychain group too, and never the default
            // one: without this line the extension could not see it.
            kSecAttrAccessGroup as String: PushShared.group,
        ]
    }

    /// The secret, nil when this device has none yet.
    public static func read() throws -> Data? {
        var search = query
        search[kSecReturnData as String] = true
        search[kSecMatchLimit as String] = kSecMatchLimitOne
        var found: CFTypeRef?
        let status = SecItemCopyMatching(search as CFDictionary, &found)
        if status == errSecItemNotFound { return nil }
        guard status == errSecSuccess, let data = found as? Data, data.count == PushSeal.secretBytes else {
            throw PushSecretError(status: status)
        }
        return data
    }

    /// The secret, made now when this device has none. The app's alone: the
    /// extension only reads.
    public static func readOrMake() throws -> Data {
        if let kept = try read() { return kept }
        var bytes = [UInt8](repeating: 0, count: PushSeal.secretBytes)
        let random = SecRandomCopyBytes(kSecRandomDefault, bytes.count, &bytes)
        guard random == errSecSuccess else { throw PushSecretError(status: random) }
        var item = query
        item[kSecValueData as String] = Data(bytes)
        item[kSecAttrAccessible as String] = kSecAttrAccessibleAfterFirstUnlockThisDeviceOnly
        let status = SecItemAdd(item as CFDictionary, nil)
        guard status == errSecSuccess else { throw PushSecretError(status: status) }
        return Data(bytes)
    }
}
#endif

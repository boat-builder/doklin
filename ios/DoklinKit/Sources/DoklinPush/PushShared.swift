// What the app and its notification extension tell each other, in the
// defaults of the group they share. Two things, each a key of its own so
// that neither process ever writes over what the other just wrote:
//
// - `said:<notification id>`: a banner said this one while the app was
//   closed, so the app does not say it again when it next asks its domain.
// - `unread:<workspace id>`: how many notifications are unread there, as the
//   newest notification or the app's last poll said. The count on the app's
//   icon is all of them added up.

import Foundation

public struct PushShared: @unchecked Sendable {
    /// The group the app and the extension are both in. Their entitlements
    /// name it (ios/Doklin.entitlements, ios/DoklinNotify.entitlements):
    /// change all three.
    public static let group = "group.com.sherin.doklin.ios"

    private static let said = "said:"
    private static let unread = "unread:"

    private let defaults: UserDefaults

    /// The group's own, nil where there is none.
    public init?() {
        guard let defaults = UserDefaults(suiteName: Self.group) else { return nil }
        self.defaults = defaults
    }

    public init(defaults: UserDefaults) {
        self.defaults = defaults
    }

    /* ---------- Said ---------- */

    /// A banner said the notification with this id.
    public func say(_ id: String, at: Date = Date()) {
        defaults.set(at.timeIntervalSince1970, forKey: Self.said + id)
    }

    /// No banner said it after all: it came while the app was in front.
    public func unsay(_ id: String) {
        defaults.removeObject(forKey: Self.said + id)
    }

    public func said(_ id: String) -> Bool {
        defaults.object(forKey: Self.said + id) != nil
    }

    /// Forget what was said before `then`: the app has long asked its
    /// domain since.
    public func forget(before then: Date) {
        for key in keys(Self.said) where defaults.double(forKey: key) < then.timeIntervalSince1970 {
            defaults.removeObject(forKey: key)
        }
    }

    /* ---------- Unread ---------- */

    /// One workspace's count, as a notification just said it.
    public func setUnread(_ count: Int, for ws: String) {
        defaults.set(max(0, count), forKey: Self.unread + ws)
    }

    /// Every workspace's count, as the app knows them: these and no others.
    public func keep(unread counts: [String: Int]) {
        var kept: [String: Int] = [:]
        for key in keys(Self.unread) {
            let ws = String(key.dropFirst(Self.unread.count))
            if counts[ws] == nil { defaults.removeObject(forKey: key) } else { kept[ws] = defaults.integer(forKey: key) }
        }
        for (ws, count) in counts where kept[ws] != max(0, count) { setUnread(count, for: ws) }
    }

    /// What the app's icon says: every workspace's count added up.
    public var unread: Int {
        keys(Self.unread).reduce(0) { $0 + defaults.integer(forKey: $1) }
    }

    /// The keys kept here that begin with `prefix`.
    private func keys(_ prefix: String) -> [String] {
        defaults.dictionaryRepresentation().keys.filter { $0.hasPrefix(prefix) }
    }
}

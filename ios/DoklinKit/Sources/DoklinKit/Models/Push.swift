// Being told while the app is closed, as this device sees it: a mention or
// a share reaches the phone through Apple, sealed by the workspace's own
// worker for this device alone (cloud.md *Notifications*, cloud-worker's
// README *Push*). What opens one is DoklinPush, which the notification
// extension shares; this is what the app's own screens need of it: which of
// Apple's services this build is on, where one workspace stands for this
// device, and the words for both. And the banners iOS still shows, which
// come down once their notifications are read (`PushBanners`).

import DoklinPush
import Foundation

/// Which of Apple's two services gives this build its address: an address
/// is good on its own service only, so the engine says which with it
/// (`cloud_set_push`, `env`).
public enum PushEnvironment: String, Equatable, Sendable {
    /// A build from TestFlight or the App Store.
    case production
    /// A build run from Xcode, and every simulator.
    case sandbox

    /// As the build's provisioning profile says (`embedded.mobileprovision`
    /// in the app, a signed wrapper round a property list in plain text):
    /// `aps-environment` is `development` in one Xcode installs. A build
    /// from TestFlight or the App Store carries no profile.
    public static func of(profile: Data?) -> PushEnvironment {
        guard let profile else { return .production }
        let text = String(decoding: profile, as: UTF8.self)
        guard let key = text.range(of: "<key>aps-environment</key>"),
              let open = text.range(of: "<string>", range: key.upperBound..<text.endIndex),
              let close = text.range(of: "</string>", range: open.upperBound..<text.endIndex)
        else { return .production }
        return text[open.upperBound..<close.lowerBound] == "development" ? .sandbox : .production
    }
}

/// A banner iOS still shows of one of this app's notifications.
public struct PushBanner: Equatable, Sendable {
    /// What iOS knows it by.
    public let key: String
    /// Which notification it is of.
    public let named: PushInfo.Named

    public init(key: String, named: PushInfo.Named) {
        self.key = key
        self.named = named
    }
}

/// The banners iOS still shows of this app's notifications, on its lock
/// screen and in its Notification Centre. The app's are iOS's own
/// (`ShownBanners`, ios/Doklin/Alerts.swift).
public protocol PushBanners: Sendable {
    /// Every one still up that says which notification it is of.
    func shown() async -> [PushBanner]
    /// Take these down, each by its `key`.
    func takeDown(_ keys: [String]) async
}

extension PushBanners {
    /// This device learned what its person has read: the banners of those
    /// come down.
    public func clear(_ read: PushRead) async {
        let down = await shown().filter { read.covers($0.named) }.map(\.key)
        if !down.isEmpty { await takeDown(down) }
    }
}

extension PushRead {
    /// What the newest page of a workspace's Notifications list says is
    /// read: every one from its oldest row to its newest that it does not
    /// show unread. Nil for a page with no rows, which says nothing of any
    /// banner.
    init?(ws: String, newest page: CloudNotifications) {
        guard let first = page.items.first, let last = page.items.last else { return nil }
        self.init(
            ws: ws, left: Set(page.items.filter { !$0.read }.map(\.id)),
            // There are older rows: one written when the last of these was
            // may be among them.
            since: page.next == nil ? nil : Double(last.at), upTo: Double(first.at)
        )
    }
}

/// What this person has told iOS about Doklin's notifications.
public enum PushPermission: Equatable, Sendable {
    /// Nothing yet: iOS asks once, and the app has it ask at a tap.
    case unasked
    case allowed
    /// No, or turned off in the device's Settings since: only they can
    /// turn it back on, there.
    case off
}

/// Where one workspace stands for this device while the app is closed: the
/// first of these that holds, in the order of who can do something about it.
public enum PushState: Equatable, Sendable {
    /// The workspace's worker is from before it could tell a phone.
    case workerBehind
    /// The workspace's superadmin turned it off for everybody.
    case workspaceOff
    /// *Show banners* is off on this device: it asked not to be told.
    case noBanners
    case unasked
    case off
    /// Allowed, but this device has no address from Apple, or could not keep
    /// what opens a notification: why, as a sentence.
    case unregistered(String)
    /// Allowed and registered; the domain has not heard yet.
    case pending
    case told

    /// Nil while it is not known: before the domain has answered, or before
    /// iOS has said what this person allowed.
    public static func of(_ status: CloudStatus, banners: Bool, permission: PushPermission?, problem: String?) -> PushState? {
        guard let on = status.push.on else { return status.workerVersion == nil ? nil : .workerBehind }
        if !on { return .workspaceOff }
        if !banners { return .noBanners }
        switch permission {
        case nil: return nil
        case .unasked?: return .unasked
        case .off?: return .off
        case .allowed?: break
        }
        if status.push.signedUp { return .told }
        if let problem { return .unregistered(problem) }
        return .pending
    }
}

public enum PushWords {
    /// What the workspace's switch is called (`PUSH_LABEL`, src/cloud.ts:
    /// change both).
    public static let label = "Notify iPhones when Doklin is closed"

    /// What is said under the switch: what it does and what passes through
    /// whom, or, to somebody who cannot change it, that it is off and whose
    /// it is to turn on (`pushHint`, src/cloud.ts: change both).
    public static func hint(on: Bool, manages: Bool, superadmin: String?) -> String {
        if on || manages {
            return "A mention or a share reaches an iPhone or iPad whose app is closed. Each notification is sealed for the device it goes to and passes through push.doklin.cc to Apple. Neither can read it."
        }
        return "Off for this workspace: an iPhone or iPad hears of a mention or a share only when Doklin is opened. Turning it on is the superadmin’s — \(superadmin.map { "ask \($0)" } ?? "whoever set the domain up")."
    }

    /// What the app asks iOS's question with, at the top of the
    /// Notifications list and in Settings. One question answers for
    /// banners and for the count on the icon, so where this workspace sends
    /// nothing to a closed app it is still worth asking, for the count.
    public static func ask(tells: Bool) -> String {
        tells ? "Notify me when Doklin is closed" : "Show the count on Doklin’s icon"
    }

    /// What the question is for, under it.
    public static func askHint(tells: Bool, device: String) -> String {
        tells
            ? "A mention or a share reaches this \(device) while the app is closed. It asks you to allow it, once."
            : "How many notifications you have not read. This \(device) asks you to allow it, once."
    }

    /// What iOS's Settings are for, once this person has said no.
    public static let settings = "Open Settings"

    /// What Settings calls the line that says where this device stands.
    public static let stateLabel = "While Doklin is closed"

    /// Where this `device` ("iPhone") stands in one workspace, as a sentence.
    public static func state(_ state: PushState, device: String, domain: String, manages: Bool, superadmin: String?) -> String {
        switch state {
        case .workerBehind:
            let who = manages ? "Update it from a Mac." : "\(superadmin ?? "Whoever set the domain up") can update it from a Mac."
            return "This workspace’s worker needs an update before it can notify this \(device). \(who)"
        case .workspaceOff:
            return "Off for everyone in this workspace, so nothing reaches this \(device) until Doklin is opened."
        case .noBanners:
            return "Off with Show banners: this \(device) is not told of anything new, open or closed."
        case .unasked:
            return "This \(device) asks you to allow it, once."
        case .off:
            return "Notifications are turned off for Doklin in this \(device)’s Settings."
        case .unregistered(let why):
            return "\(why) Doklin tries again each time it opens."
        case .pending:
            return "This \(device) has not signed up with \(domain) yet. It does the next time it reaches it."
        case .told:
            return "This \(device) is told of a mention or a share."
        }
    }

    /// Apple gave this device no address: `why` in Apple's words.
    public static func noAddress(_ why: String, device: String) -> String {
        "Apple gave this \(device) no address for notifications: \(DoklinError.sentence(why))"
    }
}

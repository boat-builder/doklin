// The webhooks of a person's agents (docs/cloud-people-agents.md,
// *Webhooks*): where Doklin calls each, and what about. What their screens
// say and work out is the Mac's (src/webhookPage.ts, src/CloudWebhook.tsx:
// change both), held to verify-harness/webhooks-fixture.json with it. What
// each service calls things, and what the person does there, is the domain's
// (`WebhookSetup`).
//
// Only for an agent of one's own, and only its person: the domain answers
// nobody else. The address and the key go to the domain once and are never
// shown again; nothing of a webhook is kept on this device.

import Foundation
import Observation

/* ---------- In words ---------- */

public enum WebhookWords {
    private static func some(_ n: Int, _ one: String) -> String { "\(n.formatted()) \(one)\(n == 1 ? "" : "s")" }

    /// "today at 14:32", "31 Dec 2026": a time where no "on" fits.
    private static func bareDay(_ at: Int, _ dates: HistoryDates) -> String {
        let when = IntegrationWords.when(at, dates: dates)
        return when.hasPrefix("on ") ? String(when.dropFirst(3)) : when
    }

    /// What an agent's row says of its webhook; nil when it has none. An
    /// owner is told of somebody else's which service it is, and no more.
    public static func row(_ webhook: AgentWebhook?) -> (text: String, warns: Bool)? {
        switch webhook {
        case nil: return nil
        case .others(let others): return ("Called at \(others.name.isEmpty ? "an address of its person’s own" : others.name)", false)
        case .own(let webhook):
            let name = webhook.name
            switch webhook.paused {
            case .key: return ("\(name) refused the key, so nothing is sent", true)
            case .limit, .unreachable: return ("Called at \(name) when you tag it. Calls about files are paused", true)
            case nil:
                let about = webhook.folders.isEmpty ? "" : ", and about \(some(webhook.folders.count, "folder"))"
                return ("Called at \(name) when you tag it\(about)", false)
            }
        }
    }

    public static func setUpLede(_ agent: String) -> String { "So Doklin can call \(agent) when you tag it, or when files change." }

    /// The tag under the agent's name.
    public static func badge(_ webhook: Webhook) -> (text: String, warns: Bool) {
        switch webhook.paused {
        case .key: return ("Key refused", true)
        case .limit, .unreachable: return ("Files paused", true)
        case nil: return webhook.failingAt == nil ? ("Webhook on", false) : ("Not answering", true)
        }
    }

    /// What puts a webhook right, and the button that does.
    public enum Act: String, Sendable {
        case resume, key, test

        public var label: String {
            switch self {
            case .resume: return "Resume"
            case .key: return "Update key"
            case .test: return "Send a test"
            }
        }
    }

    /// What waits while calls about files are paused.
    private static func waits(_ waiting: Int, _ until: String) -> String {
        waiting == 0 ? "" : " \(some(waiting, "file")) \(waiting == 1 ? "is" : "are") waiting, and \(waiting == 1 ? "goes" : "go") in one call \(until)."
    }

    /// Why an agent is not called, or not about files, and what puts it
    /// right; nil while nothing is the matter.
    public static func trouble(
        _ agent: String, _ webhook: Webhook, waiting: Int, dates: HistoryDates = HistoryDates()
    ) -> (title: String, text: String, act: Act)? {
        switch webhook.paused {
        case .limit:
            let often = webhook.today > 0 ? "\(some(webhook.today, "time")) today" : "as many times in a day as you allow"
            return (
                "Calls about files are paused",
                "\(agent) was called about files \(often).\(waits(waiting, "when you resume")) Tags still work.", .resume
            )
        case .unreachable:
            return (
                "Calls about files are paused",
                "Nothing answered at \(webhook.host) for an hour.\(waits(waiting, "when you resume"))", .resume
            )
        case .key:
            return ("\(webhook.name) refused the key", "\(agent) isn’t called until there is a new one.\(waits(waiting, "then"))", .key)
        case nil:
            guard let since = webhook.failingAt else { return nil }
            return (
                "\(webhook.name) doesn’t answer",
                "Nothing has answered at \(webhook.host) since \(bareDay(since, dates)). Doklin tries again every five minutes.", .test
            )
        }
    }

    /// How many calls about files a day can be chosen, with the one there is.
    public static func mostChoices(_ most: Int) -> [Int] { Set([10, 30, 50, 100, 200, 500, most]).sorted() }

    /// What being called about a folder comes to.
    public static func added(_ added: Int) -> String {
        added == 0
            ? "No files were added here in the last 30 days."
            : "\(some(added, "file")) \(added == 1 ? "was" : "were") added here in the last 30 days."
    }

    /// What a call carries, and what it never does.
    public static let sends = (
        what: "What Doklin sends:",
        text: "what happened, the file’s path and a link, and your own comment when you tag it. Never what a file says."
    )

    /// Under a folder's boxes.
    public static func folderHint(_ service: String) -> String {
        "\(service) is sent each file’s path and a link, never what the file says. What agents write doesn’t call anyone."
    }

    /// What is asked before a webhook is removed.
    public static func remove(_ agent: String) -> String {
        "Doklin forgets the address, the key and the folders, and you can’t tag \(agent) any more. The agent itself stays, and so does what it wrote."
    }

    /// One of the last calls: what it was about, and what became of it.
    /// `note`: the name of a tag's note, nil when it is not here. `folder`:
    /// the folder all its files were in, nil when they were in several or it
    /// is not here.
    public static func call(
        _ call: WebhookCall, note: String?, folder: String?, dates: HistoryDates = HistoryDates()
    ) -> (title: String, state: String, warns: Bool) {
        let sending = call.state == .trying && call.why == nil
        let state: String
        switch call.state {
        case .sent: state = "Delivered"
        case .trying, .waiting: state = sending ? "Sending" : "Trying again"
        case .failed: state = call.why == .key ? "Key refused" : "Not delivered"
        }
        let title: String
        switch call.kind {
        case .tag:
            title = note.map { "Tagged in \($0)" } ?? "Tagged in a note"
        case .files:
            let parts = [(call.added, FolderKind.added), (call.changed, .changed), (call.removed, .removed)]
                .compactMap { n, kind in (n ?? 0) > 0 ? (n ?? 0, kind.rawValue) : nil }
            let said = parts.enumerated().map { i, part in i == 0 ? "\(some(part.0, "file")) \(part.1)" : "\(part.0.formatted()) \(part.1)" }
                .joined(separator: ", ")
            title = folder.map { "\(said) in \($0)" } ?? said
        }
        return (title, "\(state) · \(bareDay(call.at, dates))", call.state != .sent && !sending)
    }
}

/// What an agent is called about in a folder.
public enum FolderKind: String, CaseIterable, Identifiable, Sendable {
    case added, changed, removed

    public var id: String { rawValue }

    public var label: String {
        switch self {
        case .added: return "Added"
        case .changed: return "Changed"
        case .removed: return "Removed"
        }
    }

    public var what: String {
        switch self {
        case .added: return "Created here, or moved in"
        case .changed: return "Edited or renamed. At most once an hour for each file"
        case .removed: return "Deleted, or moved out"
        }
    }

    /// Where it is in a folder.
    public var path: WritableKeyPath<WebhookFolder, Bool> {
        switch self {
        case .added: return \.added
        case .changed: return \.changed
        case .removed: return \.removed
        }
    }
}

extension WebhookFolder {
    /// Which folder it is.
    public var at: IntegrationFolder { IntegrationFolder(space: space, dir: dir) }

    /// What an agent is called about in it.
    public var kinds: [FolderKind] { FolderKind.allCases.filter { self[keyPath: $0.path] } }

    /// The one box still ticked of its three, which is not to be unticked: a
    /// folder an agent is called about for nothing is removed.
    public var last: FolderKind? { kinds.count == 1 ? kinds[0] : nil }

    /// "Added, changed", at the end of its row.
    public var words: String {
        let said = kinds.map(\.label).joined(separator: ", ")
        return said.prefix(1) + said.dropFirst().lowercased()
    }
}

extension WebhookSetup {
    /// The service in the list of them, and what its two parts are called.
    public var label: String { name.isEmpty ? "Another address" : name }
    public var ready: String { "Get the \(runs) ready" }
    public var pastes: String { "Paste the \(runs)’s address and \(key)" }

    /// What its key's field is called.
    public var field: String {
        let label = key == "key" ? "Key" : "Token"
        return keyless ? "\(label), if it asks for one" : label
    }
}

/* ---------- Asking the domain ---------- */

/// The webhooks of a person's own agents, which the screens of one share:
/// what the domain last answered of each, and the changes made to it.
@MainActor
@Observable
public final class WebhooksModel {
    private let root: String
    /// By agent: what the domain last answered.
    private var answers: [String: WebhookAnswer] = [:]
    /// By agent: why the domain could not be asked.
    private var problems: [String: String] = [:]
    /// An answer that was on its way when something changed is older than
    /// the change, and says nothing.
    @ObservationIgnored private var turns: [String: Int] = [:]

    public init(root: String) {
        self.root = root
    }

    /// What the domain last answered of an agent's webhook; nil until it has.
    public func answer(_ agent: String) -> WebhookAnswer? { answers[agent] }

    public func phase(_ agent: String) -> LoadPhase {
        if answers[agent] != nil { return .loaded }
        return problems[agent].map(LoadPhase.failed) ?? .loading
    }

    /// Change it, or `show` it: every screen then shows what it is. Throws
    /// why not.
    public func ask(_ agent: String, _ what: WebhookAsk) async throws {
        let mine = turns[agent, default: 0] + 1
        turns[agent] = mine
        let answer: WebhookAnswer = try await Engine.shared.call(
            "cloud_webhook", ["root": .string(root), "agent": .string(agent), "ask": what.json]
        )
        guard turns[agent] == mine else { return }
        problems[agent] = nil
        if answers[agent] != answer { answers[agent] = answer }
    }

    public func load(_ agent: String) async {
        do {
            try await ask(agent, .show)
        } catch {
            problems[agent] = (error as? DoklinError)?.message ?? error.localizedDescription
        }
    }

    /// How many files were added to a folder in the last 30 days: what being
    /// called about it comes to.
    public func added(_ agent: String, in folder: IntegrationFolder) async throws -> Int {
        try await Engine.shared.call("cloud_webhook_added", [
            "root": .string(root), "agent": .string(agent),
            "folder": .object(["space": .string(folder.space), "dir": .string(folder.dir)]),
        ])
    }

    /// A login to be kept as a secret where the agent runs, told this once.
    public func login(_ agent: String) async throws -> String {
        try await Engine.shared.call("cloud_agent_login", ["root": .string(root), "agent": .string(agent)])
    }

    /// Whether a call is being tried again, which a screen that shows it
    /// asks about while it does.
    public func trying(_ agent: String) -> Bool {
        guard let answer = answers[agent], let webhook = answer.webhook else { return false }
        return webhook.failingAt != nil || answer.recent.contains { $0.state == .trying }
    }
}

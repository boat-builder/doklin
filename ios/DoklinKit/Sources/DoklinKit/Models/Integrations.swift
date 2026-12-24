// The integrations: another service's things as notes here (docs/cloud-
// people-agents.md, *Integrations*). What their screens say and work out is
// the Mac's (src/integrationsPage.ts, src/CloudIntegrations.tsx: change
// both), held to verify-harness/integrations-fixture.json with it: a
// service's own words and addresses, how far a connection has come, the
// folders its notes can go in, and when something was.
//
// Everybody connects their own account, by hand: the key, the folder, the
// webhook. The domain does the rest. The key goes to it once and is never
// shown again; nothing of a connection is kept on this device.

import Foundation
import Observation

/* ---------- A service ---------- */

/// What a service's screens say of it (`ServicePage`, src/integrationsPage.ts,
/// and its `Integration`, src/integrations.ts).
public struct IntegrationService: Equatable, Sendable, Identifiable {
    public enum Icon: String, Equatable, Sendable { case list, folder, lock }

    public struct Feature: Equatable, Sendable {
        public let icon: Icon
        public let title: String
        public let text: String
    }

    public struct Site: Equatable, Sendable {
        public let label: String
        public let url: String
    }

    public struct Key: Equatable, Sendable {
        /// Where its person makes an API key, and in words how to get there.
        public let url: String
        public let `where`: String
    }

    public struct Webhook: Equatable, Sendable {
        /// Where its person adds the webhook, and what they tick there.
        public let url: String
        public let events: [String]
    }

    public let id: String
    /// What signs the notes it brings in.
    public let author: String
    public let name: String
    /// Under its name on its own screen.
    public let about: String
    /// What it does here.
    public let does: String
    public let category: String
    public let website: Site
    /// What Doklin may do there.
    public let may: String
    public let needs: String
    public let features: [Feature]
    public let key: Key
    public let webhook: Webhook
    /// What the folder offered first is called.
    public let folder: String

    public static let fireflies = IntegrationService(
        id: "fireflies",
        author: "x-fireflies",
        name: "Fireflies",
        about: "Meeting notes and transcripts",
        does: "Every meeting you organise, as a note with its summary, action items and transcript.",
        category: "Meetings",
        website: Site(label: "fireflies.ai", url: "https://fireflies.ai"),
        may: "Read your Fireflies meetings. It changes nothing there.",
        needs: "A Fireflies account",
        features: [
            Feature(icon: .list, title: "Summary, action items and transcript", text: "With who said what, when, and a link to the recording."),
            Feature(icon: .folder, title: "In the folder you choose", text: "Everyone who can open that folder can read the notes."),
            Feature(icon: .lock, title: "Private meetings stay out", text: "Unless you turn them on in the settings."),
        ],
        key: Key(url: "https://app.fireflies.ai/integrations/custom/fireflies", where: "Copy it from Fireflies, under Integrations, Fireflies API."),
        webhook: Webhook(url: "https://app.fireflies.ai/integrations/api/webhook", events: ["meeting.transcribed", "meeting.summarized"]),
        folder: "Meetings"
    )

    public static let all: [IntegrationService] = [fireflies]

    public static func named(_ id: String) -> IntegrationService? { all.first { $0.id == id } }

    /// The service whose notes `author` signs (`integrationBy`).
    public static func by(_ author: String) -> IntegrationService? { all.first { $0.author == author } }
}

/* ---------- How far a connection has come ---------- */

/// The step a connection waits on, or `connected` (`stageOf`): it is made in
/// three, the key (there is a connection), the folder, and the service's
/// first signed call. Until that call, a key or a folder that stopped
/// working is a step to take again.
public enum IntegrationStage: String, Equatable, Sendable {
    case key, folder, webhook, connected

    public static func of(_ connection: IntegrationConnection?) -> IntegrationStage {
        guard let connection else { return .key }
        if connection.heardAt != nil, connection.folder != nil { return .connected }
        if connection.trouble == "key" { return .key }
        return connection.folder == nil || connection.trouble != nil ? .folder : .webhook
    }
}

/// Why nothing arrives: what the domain says, or that the service signs its
/// calls with another secret than ours (`troubleOf`).
public enum IntegrationTrouble: Equatable, Sendable {
    case key, folder, full, secret

    /// A connection still being made has only its step to say.
    public static func of(_ connection: IntegrationConnection) -> IntegrationTrouble? {
        guard IntegrationStage.of(connection) == .connected else { return nil }
        switch connection.trouble {
        case nil: return connection.unsigned ? .secret : nil
        case "key": return .key
        case "full": return .full
        default: return .folder
        }
    }
}

/* ---------- In words ---------- */

public enum IntegrationWords {
    public static let title = "Integrations"

    public static func lede(_ workspace: String) -> String {
        "Connect the tools you use, and what they make arrives in \(workspace) as notes."
    }

    public static let privateLabel = "Include private meetings"
    public static func privateHint(_ service: IntegrationService) -> String {
        "Meetings that only you, or only their participants, can open in \(service.name)."
    }

    /// Under a page the workspace keeps an API key from.
    public static func keyKept(_ workspace: String) -> String { "\(workspace) keeps it encrypted, and nobody can see it again." }

    /// What the folder step says of a folder.
    public static let folderHint = "Every meeting becomes a note here. Everyone who can open the folder can read them."

    public static let noRecent = "None yet. The next meeting you organise is a note here a few minutes after it ends."

    /// The tag under a service's name; `warns` for one with something to do.
    public static func badge(_ connection: IntegrationConnection?) -> (text: String, warns: Bool)? {
        guard let connection else { return nil }
        guard IntegrationStage.of(connection) == .connected else { return ("Not finished", true) }
        switch IntegrationTrouble.of(connection) {
        case nil: return ("Connected", false)
        case .key: return ("Needs a new key", true)
        case .secret: return ("Needs its secret", true)
        case .folder, .full: return ("Needs a folder", true)
        }
    }

    /// What a connection that stopped says of it, and what its button does.
    public static func trouble(
        _ service: IntegrationService, _ connection: IntegrationConnection, dates: HistoryDates = HistoryDates()
    ) -> (title: String, text: String, button: String)? {
        let since = connection.troubleAt.map { "Notes stopped arriving \(when($0, dates: dates))." } ?? "Notes stopped arriving."
        switch IntegrationTrouble.of(connection) {
        case nil:
            return nil
        case .key:
            return (
                "\(service.name) no longer accepts your API key",
                "\(since) Paste a new key, and the meetings from since then arrive too.", "Update key"
            )
        case .folder:
            return (
                "You can’t open the folder any more",
                "\(since) Choose another folder, and the meetings from since then arrive too.", "Choose a folder"
            )
        case .full:
            return (
                "The folder is full",
                "\(since) Its section holds all the notes it can. Choose another folder, and the meetings from since then arrive too.",
                "Choose a folder"
            )
        case .secret:
            return (
                "\(service.name) signs its calls with another secret",
                "Notes don’t arrive until it has the right one. Copy the signing secret into the webhook in \(service.name) again.",
                "Show details"
            )
        }
    }

    /// "Fireflies’", "Maya Chen’s".
    public static func whose(_ name: String) -> String { name.lowercased().hasSuffix("s") ? "\(name)’" : "\(name)’s" }

    /// Whose account a connection is with, as its done step says it.
    public static func account(_ service: IntegrationService, _ account: IntegrationAccount) -> String {
        let who = account.name.isEmpty ? account.email : account.name
        return "\(who.isEmpty ? "Your" : whose(who)) \(service.name) account"
    }

    /// One of the recent meetings: its words, and what is said of one that
    /// is no note.
    public static func item(_ item: IntegrationItem) -> (title: String, note: String?, icon: String) {
        let title = item.title ?? "A meeting"
        switch item.state {
        case "in":
            return (title, nil, "note")
        case "left":
            return item.why == "private" ? ("A private meeting, left out", nil, "lock") : (title, "Couldn’t be brought in", "wait")
        default:
            return (title, item.why == "summary" ? "Waiting for its summary" : "On its way", "wait")
        }
    }

    /// When something was, inside a sentence: "today at 14:32", "on Tue 2 Sep".
    public static func when(_ at: Int, dates: HistoryDates = HistoryDates()) -> String {
        switch dates.daysAgo(at) {
        case ...0: return "today at \(dates.time(at))"
        case 1: return "yesterday at \(dates.time(at))"
        default: return "on \(dates.day(at))"
        }
    }

    /// The same on its own: "Today 14:32", "Yesterday 09:31", "Tue 2 Sep".
    public static func row(_ at: Int, dates: HistoryDates = HistoryDates()) -> String {
        dates.daysAgo(at) > 1 ? dates.day(at) : "\(dates.day(at)) \(dates.time(at))"
    }
}

/* ---------- The folder ---------- */

/// A folder to choose; `fresh`: nobody made it yet, the first note does.
public struct IntegrationFolderChoice: Equatable, Sendable, Identifiable {
    public let path: String
    public let fresh: Bool

    public var id: String { path }

    public init(path: String, fresh: Bool) {
        self.path = path
        self.fresh = fresh
    }
}

/// Which folders a connection's notes can go in. Every path is
/// workspace-relative.
public enum IntegrationFolders {
    /// Where a folder is here, from the section it is in ("" Library) and
    /// its path there. Nil while that section is not on this device.
    public static func path(of folder: IntegrationFolder, in status: CloudStatus) -> String? {
        let top = folder.space.isEmpty ? TreeModel.libraryFolder : status.spaces.first { $0.id == folder.space }?.path
        guard let top, !top.isEmpty else { return nil }
        return folder.dir.isEmpty ? top : "\(top)/\(folder.dir)"
    }

    /// The section a folder is in: never a shared document of the same name
    /// beside it.
    public static func place(of path: String, in status: CloudStatus) -> Place {
        Sections.place(of: path, among: status.spaces.filter { $0.kind != .document })
    }

    /// The section and the path in it of the folder at `path`, which nobody
    /// need have made. Nil for one in no section.
    public static func folder(at path: String, in status: CloudStatus) -> IntegrationFolder? {
        let space: String
        let top: String
        switch place(of: path, in: status) {
        case .nowhere: return nil
        case .library: (space, top) = ("", TreeModel.libraryFolder)
        case .mine(let found), .team(let found), .share(let found): (space, top) = (found.id, found.path)
        }
        return IntegrationFolder(space: space, dir: String(path.dropFirst(top.count + 1)))
    }

    /// A folder as the screens name it: "Library / Sales / Calls".
    public static func words(_ path: String) -> String { path.split(separator: "/").joined(separator: " / ") }

    /// "Everyone in Acme", "Only you", "You and 2 others".
    public static func whoOpens(_ path: String, in status: CloudStatus) -> String { Sections.audience(place(of: path, in: status), in: status) }

    /// A private library's folders wear its lock, as in Browse.
    public static func locked(_ path: String, in status: CloudStatus) -> Bool {
        if case .team = place(of: path, in: status) { return true }
        return false
    }

    /// The folder offered first: `name` in My files, which only its person
    /// opens.
    public static func offered(_ name: String, in status: CloudStatus) -> String {
        "\(status.spaces.first { $0.kind == .private && !$0.path.isEmpty }?.path ?? TreeModel.libraryFolder)/\(name)"
    }

    /// The folders to choose from, of the workspace's `folders` in the
    /// tree's order (`folderChoices`). With nothing typed: the one offered,
    /// whether it is there or not, then the others called `name`, then the
    /// rest. Else those whose path holds what was typed, and last what was
    /// typed as a new folder, unless there is one. With no `name`, only the
    /// folders there are.
    public static func choices(_ folders: [String], name: String?, typed: String, in status: CloudStatus) -> [IntegrationFolderChoice] {
        let there = folders.filter { folder(at: $0, in: status) != nil }
        let existing = { (path: String) in there.first { $0.lowercased() == path.lowercased() } }
        let wanted = typed.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !wanted.isEmpty else {
            guard let name else { return there.map { IntegrationFolderChoice(path: $0, fresh: false) } }
            let offered = offered(name, in: status)
            let first = existing(offered) ?? offered
            let rest = there.filter { $0 != first }
            let named = { (path: String) in path.split(separator: "/").last.map { $0.lowercased() == name.lowercased() } ?? false }
            return [IntegrationFolderChoice(path: first, fresh: existing(offered) == nil)]
                + (rest.filter(named) + rest.filter { !named($0) }).map { IntegrationFolderChoice(path: $0, fresh: false) }
        }
        let plain = wanted.lowercased().replacingOccurrences(of: #"\s*/\s*"#, with: "/", options: .regularExpression)
        let found = there.filter { $0.lowercased().contains(plain) }.map { IntegrationFolderChoice(path: $0, fresh: false) }
        guard name != nil, let made = self.typed(wanted, in: status), existing(made) == nil, folder(at: made, in: status) != nil else { return found }
        return found + [IntegrationFolderChoice(path: made, fresh: true)]
    }

    /// What was typed, as a folder's path: under the section it starts
    /// with, or in My files. Nil when it names no folder.
    private static func typed(_ typed: String, in status: CloudStatus) -> String? {
        let parts = typed.split(separator: "/").map { $0.trimmingCharacters(in: .whitespacesAndNewlines) }.filter { !$0.isEmpty }
        guard let head = parts.first else { return nil }
        let tops = [TreeModel.libraryFolder, TreeModel.myFilesFolder, TreeModel.sharedFolder]
            + status.spaces.filter { $0.kind == .team && !$0.path.isEmpty }.map(\.path)
        if let top = tops.first(where: { $0.lowercased() == head.lowercased() }) {
            return ([top] + parts.dropFirst()).joined(separator: "/")
        }
        return offered(parts.joined(separator: "/"), in: status)
    }
}

/* ---------- Asking the domain ---------- */

/// A workspace's connections, which Settings' row and the integrations'
/// screens share: what the domain last answered, and the changes made to
/// this person's own.
@MainActor
@Observable
public final class IntegrationsModel {
    private let root: String
    /// Nil until the domain has answered.
    public private(set) var lists: Integrations?
    public private(set) var phase: LoadPhase = .idle

    /// An answer that was on its way when something changed is older than
    /// the change, and says nothing.
    @ObservationIgnored private var turn = 0
    @ObservationIgnored private var catching = false

    public init(root: String) {
        self.root = root
    }

    public func mine(_ service: IntegrationService) -> IntegrationConnection? {
        lists?.connections.first { $0.service == service.id }
    }

    /// To an owner, whose accounts are connected beside their own.
    public func others(_ service: IntegrationService) -> [OthersConnection] {
        lists?.others.filter { $0.service == service.id } ?? []
    }

    /// What Settings says of the integrations: something is to be put
    /// right, or how many are connected (`railBadge`).
    public var badge: (fix: Bool, connected: Int) { Self.badge(lists) }

    nonisolated static func badge(_ lists: Integrations?) -> (fix: Bool, connected: Int) {
        let mine = lists?.connections ?? []
        return (mine.contains { IntegrationTrouble.of($0) != nil }, mine.filter { IntegrationStage.of($0) == .connected }.count)
    }

    public func load() async {
        if lists == nil { phase = .loading }
        turn += 1
        let mine = turn
        do {
            let answer: Integrations = try await Engine.shared.call("cloud_integrations", ["root": .string(root)])
            guard turn == mine else { return }
            if answer != lists { lists = answer }
            phase = .loaded
        } catch {
            guard turn == mine, lists == nil else { return }
            phase = .failed((error as? DoklinError)?.message ?? error.localizedDescription)
        }
    }

    private func put(_ connection: IntegrationConnection) {
        turn += 1
        let rest = lists?.connections.filter { $0.service != connection.service } ?? []
        lists = Integrations(connections: rest + [connection], others: lists?.others ?? [])
        phase = .loaded
    }

    private func arguments(_ service: IntegrationService, _ more: [String: JSONValue] = [:]) -> [String: JSONValue] {
        more.merging(["root": .string(root), "service": .string(service.id)]) { _, new in new }
    }

    /// One change of this person's connection, answered with the connection
    /// as it is then: what waited for it comes in.
    private func change(_ service: IntegrationService, _ command: String, _ args: [String: JSONValue]) async throws {
        put(try await Engine.shared.call(command, arguments(service, args)))
        Task { await self.catchUp(service) }
    }

    /// Connect the account `key` is for, or replace its key.
    public func key(_ service: IntegrationService, _ key: String) async throws {
        try await change(service, "cloud_integration_key", ["key": .string(key.trimmingCharacters(in: .whitespacesAndNewlines))])
    }

    /// Change where its notes go, or whether private things come too: with
    /// the time zone this person is in, whose days its notes are called by.
    public func change(_ service: IntegrationService, folder: IntegrationFolder? = nil, isPrivate: Bool? = nil) async throws {
        var what: [String: JSONValue] = ["zone": .string(TimeZone.current.identifier)]
        if let folder { what["folder"] = .object(["space": .string(folder.space), "dir": .string(folder.dir)]) }
        if let isPrivate { what["private"] = .bool(isPrivate) }
        try await change(service, "cloud_integration_change", ["change": .object(what)])
    }

    /// Bring in what waits, one a request, for as long as fewer wait after
    /// each. What is left then is the domain's to try, once a day.
    public func catchUp(_ service: IntegrationService) async {
        guard !catching, let now = mine(service), now.waiting > 0, now.trouble == nil, now.folder != nil else { return }
        catching = true
        defer { catching = false }
        var left = now.waiting
        while let next: IntegrationConnection = try? await Engine.shared.call("cloud_integration_catch_up", arguments(service)),
              mine(service) != nil
        {
            put(next)
            if next.waiting == 0 || next.waiting >= left || next.trouble != nil { return }
            left = next.waiting
        }
    }

    /// The address and the signing secret its person gives the service.
    public func webhook(_ service: IntegrationService) async throws -> IntegrationWebhook {
        try await Engine.shared.call("cloud_integration_webhook", arguments(service))
    }

    /// Disconnect this person's account, or, as an owner, `member`'s. The
    /// notes stay.
    public func disconnect(_ service: IntegrationService, member: String? = nil) async throws {
        try await Engine.shared.run("cloud_integration_remove", arguments(service, ["memberId": .optional(member)]))
        await load()
    }

    /// The last step is done by a call that arrives at the domain: ask
    /// whether one did, now, every few seconds and then less often, until
    /// it did or this is cancelled.
    public func watch(_ service: IntegrationService) async {
        let since = Clock.now
        while !Task.isCancelled, IntegrationStage.of(mine(service)) == .webhook {
            await load()
            try? await Task.sleep(nanoseconds: Clock.now - since < 5 * 60_000 ? 3_000_000_000 : 20_000_000_000)
        }
    }
}

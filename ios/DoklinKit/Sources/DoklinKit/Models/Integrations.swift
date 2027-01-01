// The integrations: another service's things as notes here (docs/cloud-
// people-agents.md, *Integrations*). What their screens say and work out is
// the Mac's (src/integrationsPage.ts, src/CloudIntegrations.tsx: change
// both), held to verify-harness/integrations-fixture.json with it: a
// service's own words and addresses, how far a connection has come, the
// folders its notes can go in, and when something was.
//
// Everybody connects their own account, by hand: the account (its API key, or
// signing in to it on its own page, whichever its person picks where there
// are both), the folder, and for a service whose key makes none, the webhook.
// The domain does the rest. A key goes to it once and is
// never shown again, and a sign-in is only ever the domain's; nothing of a
// connection is kept on this device.

import Foundation
import Observation

/* ---------- A service ---------- */

/// What a service's screens say of it (`ServicePage`, src/integrationsPage.ts,
/// and its `Integration`, src/integrations.ts).
public struct IntegrationService: Equatable, Sendable, Identifiable {
    public enum Icon: String, Equatable, Sendable { case list, folder, lock, wait }

    public struct Feature: Equatable, Sendable {
        public let icon: Icon
        public let title: String
        public let text: String
    }

    public struct Site: Equatable, Sendable {
        public let label: String
        public let url: String
    }

    /// Signing in to it on its own page, after which it is asked for what is
    /// new every so often.
    public struct SignIn: Equatable, Sendable {
        /// Said while it has brought nothing in.
        public let none: String
    }

    /// An API key its person makes there, with which it calls.
    public struct Key: Equatable, Sendable {
        /// Where they make it, and in words how to get there.
        public let url: String
        public let `where`: String
        /// What it gives over signing in.
        public let better: String?
        /// Said while it has brought nothing in.
        public let none: String
    }

    public struct Webhook: Equatable, Sendable {
        /// Where its person adds the webhook, and what they tick there.
        public let url: String
        public let events: [String]
    }

    /// What is in the notes only once its person turns it on.
    public struct Extra: Equatable, Sendable {
        public enum What: String, Equatable, Sendable { case `private`, typed }

        public let what: What
        public let label: String
        public let hint: String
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
    /// The ways to its account, one at least. Signing in is offered first.
    public let signIn: SignIn?
    public let key: Key?
    /// Nil: there is none to add, since a key makes its own.
    public let webhook: Webhook?
    /// What comes in can be limited to folders its person has there.
    public let limits: Bool
    public let extra: Extra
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
        signIn: nil,
        key: Key(
            url: "https://app.fireflies.ai/integrations/custom/fireflies",
            where: "Copy it from Fireflies, under Integrations, Fireflies API.",
            better: nil,
            none: "None yet. The next meeting you organise is a note here a few minutes after it ends."
        ),
        webhook: Webhook(url: "https://app.fireflies.ai/integrations/api/webhook", events: ["meeting.transcribed", "meeting.summarized"]),
        limits: false,
        extra: Extra(what: .private, label: "Include private meetings", hint: "Meetings that only you, or only their participants, can open in Fireflies."),
        folder: "Meetings"
    )

    public static let granola = IntegrationService(
        id: "granola",
        author: "x-granola",
        name: "Granola",
        about: "Meeting notes",
        does: "Every meeting you record, as a note with the summary Granola wrote.",
        category: "Meetings",
        website: Site(label: "granola.ai", url: "https://www.granola.ai"),
        may: "Read your Granola meetings. It changes nothing there.",
        needs: "A Granola account. A free one will do. An API key needs a Business or Enterprise plan.",
        features: [
            Feature(icon: .list, title: "The summary Granola wrote", text: "With who was there, and a link to the meeting in Granola. With an API key, the transcript too."),
            Feature(icon: .folder, title: "In the folder you choose", text: "Everyone who can open that folder can read the notes."),
            Feature(icon: .wait, title: "Every 3 hours, or as often as you like", text: "And at once when you press Check now. With an API key, always at once."),
        ],
        signIn: SignIn(none: "None yet. The next meeting you record is a note here at the first check after Granola has written its summary."),
        key: Key(
            url: "https://grano.la/app?path=%2Fsettings%2Fintegrations%2Fapi-keys",
            where: "Make a key in the Granola app, under Connect, Personal API keys, with access to your personal notes.",
            better: "On a Business or Enterprise plan, an API key brings each meeting in as soon as Granola has written it up, with its transcript.",
            none: "None yet. The next meeting you record is a note here as soon as Granola has written its summary."
        ),
        webhook: nil,
        limits: true,
        extra: Extra(what: .typed, label: "Include what you typed", hint: "Your own notes in Granola, under its summary."),
        folder: "Meetings"
    )

    public static let all: [IntegrationService] = [fireflies, granola]

    public static func named(_ id: String) -> IntegrationService? { all.first { $0.id == id } }

    /// The service whose notes `author` signs (`integrationBy`).
    public static func by(_ author: String) -> IntegrationService? { all.first { $0.author == author } }
}

/* ---------- How far a connection has come ---------- */

/// The step a connection waits on, or `connected` (`stageOf`). It is made of
/// the account (there is a connection), the folder, and, for a service whose
/// webhook its person adds, its first signed call. Until the last of them, an account or a
/// folder that stopped working is a step to take again.
public enum IntegrationStage: String, Equatable, Sendable {
    case account, folder, webhook, connected

    public static func of(_ connection: IntegrationConnection?) -> IntegrationStage {
        guard let connection else { return .account }
        if connection.folder != nil, connection.heardAt != nil || !connection.callsByHand { return .connected }
        if connection.trouble == "key" || connection.trouble == "signin" { return .account }
        return connection.folder == nil || connection.trouble != nil ? .folder : .webhook
    }
}

/// Why nothing arrives: what the domain says, or, where it says nothing,
/// that the service signs its calls with another secret than ours
/// (`troubleOf`).
public enum IntegrationTrouble: Equatable, Sendable {
    case key, signin, folder, full, down, secret

    /// A connection still being made has only its step to say.
    public static func of(_ connection: IntegrationConnection) -> IntegrationTrouble? {
        guard IntegrationStage.of(connection) == .connected else { return nil }
        switch connection.trouble {
        case nil: return connection.unsigned && connection.callsByHand ? .secret : nil
        case "key": return .key
        case "signin": return .signin
        case "full": return .full
        case "down": return .down
        default: return .folder
        }
    }
}

extension IntegrationConnection {
    /// Its account is one its person signed in to, rather than gave a key of.
    public var signedInTo: Bool { how == "signin" }

    /// Whether its person adds a webhook for it, by hand.
    public var callsByHand: Bool { !signedInTo && IntegrationService.named(service)?.webhook != nil }

    /// Whether `extra` is in its notes.
    public func has(_ extra: IntegrationService.Extra) -> Bool {
        switch extra.what {
        case .private: return `private`
        case .typed: return typed
        }
    }
}

/* ---------- In words ---------- */

public enum IntegrationWords {
    public static let title = "Integrations"

    public static func lede(_ workspace: String) -> String {
        "Connect the tools you use, and what they make arrives in \(workspace) as notes."
    }

    /// Over the button that opens its page to sign in on. The page is over
    /// this app, and closes by itself.
    public static func signInHint(_ service: IntegrationService, _ workspace: String) -> String {
        "Sign in to \(service.name) on the page that opens, and let Doklin read your meetings. \(workspace) keeps the sign-in encrypted."
    }

    /// The other way to an account there are two to.
    public static let keyInstead = "Use an API key"
    public static func signInInstead(_ service: IntegrationService) -> String { "Sign in to \(service.name) instead" }

    /// What disconnecting does.
    public static func leave(_ service: IntegrationService, how: String, _ workspace: String) -> String {
        "New meetings stop arriving, and \(workspace) \(how == "signin" ? "signs out of \(service.name)" : "forgets your API key"). The notes you have stay where they are."
    }

    /// Under a page the workspace keeps an API key from.
    public static func keyKept(_ workspace: String) -> String { "\(workspace) keeps it encrypted, and nobody can see it again." }

    /// What the folder step says of a folder.
    public static let folderHint = "Every meeting becomes a note here. Everyone who can open the folder can read them."

    /// The tag under a service's name; `warns` for one with something to do.
    public static func badge(_ connection: IntegrationConnection?) -> (text: String, warns: Bool)? {
        guard let connection else { return nil }
        guard IntegrationStage.of(connection) == .connected else { return ("Not finished", true) }
        switch IntegrationTrouble.of(connection) {
        case nil: return ("Connected", false)
        case .key: return ("Needs a new key", true)
        case .signin: return ("Signed out", true)
        case .down: return ("Not answering", true)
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
        case .signin:
            return (
                "\(service.name) signed you out",
                "\(since) Sign in again, and the meetings from since then arrive too.", "Sign in"
            )
        case .down:
            return (
                "\(service.name) isn’t answering",
                "\(since) Doklin keeps trying, and the meetings from since then arrive once it answers.", "Check now"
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

    public static let checkLabel = "Check for new meetings"

    /// How often a service can be asked for what is new, in minutes
    /// (`CHECK_EVERY`, src/integrations.ts).
    public static let everyChoices = [15, 30, 60, 180, 360, 1440]

    /// How often, by name.
    public static func every(_ minutes: Int) -> String {
        switch minutes {
        case 1440: return "Once a day"
        case 60: return "Every hour"
        case 61...: return "Every \(minutes / 60) hours"
        default: return "Every \(minutes) minutes"
        }
    }

    /// When it was last asked, and when it is asked next.
    public static func checked(_ checks: IntegrationChecks, dates: HistoryDates = HistoryDates()) -> String {
        let next = checks.next.map { soon($0, dates.now) }
        guard let last = checks.last else { return next.map { "The first check is \($0)." } ?? "Not checked yet." }
        return "Last checked \(when(last, dates: dates))." + (next.map { " The next check is \($0)." } ?? "")
    }

    /// How far off a check is: "in a few minutes", "in about 3 hours".
    private static func soon(_ at: Int, _ now: Date) -> String {
        let minutes = (Double(at) - now.timeIntervalSince1970 * 1000) / 60_000
        if minutes <= 5 { return "in a few minutes" }
        if minutes < 55 { return "in about \(Int((minutes / 5).rounded()) * 5) minutes" }
        return minutes < 90 ? "in about an hour" : "in about \(Int((minutes / 60).rounded())) hours"
    }

    /// Whether *Check now*, which made `after` of `before`, got no answer.
    /// What its person is to put right first says so itself.
    public static func unanswered(_ before: IntegrationConnection, _ after: IntegrationConnection) -> Bool {
        (after.trouble == nil || after.trouble == "down") && after.waiting >= before.waiting && after.checks?.last == before.checks?.last
    }

    public static func unanswered(_ service: IntegrationService) -> String {
        "\(service.name) didn’t answer. Doklin tries again within half an hour."
    }

    public static func onlyLabel(_ service: IntegrationService) -> String { "\(service.name) folders" }
    /// One that is asked looks again at a meeting put in a folder later; one
    /// that calls says it once.
    public static func onlyHint(_ service: IntegrationService, _ connection: IntegrationConnection) -> String {
        "Which of your \(service.name) folders meetings come from."
            + (connection.signedInTo ? "" : " A meeting has to be in one by the time \(service.name) writes its summary.")
    }
    public static let onlyAll = "All meetings"
    /// The most of them (`ONLY_MOST`, src/integrations.ts).
    private static let onlyMost = 10
    public static func onlyFull(_ only: [OutsideFolder]) -> Bool { only.count >= onlyMost }
    public static let onlyFull = "\(onlyMost) folders at most."

    /// The folders there it is limited to, as its row says them.
    public static func only(_ only: [OutsideFolder]) -> String {
        only.isEmpty ? onlyAll : only.count == 1 ? only[0].name : "\(only.count) folders"
    }

    /// The folders there to choose from: those there are, and any chosen
    /// that is gone since, to take off.
    public static func onlyChoices(_ there: [OutsideFolder], _ only: [OutsideFolder]) -> [OutsideFolder] {
        there + only.filter { one in !there.contains { $0.id == one.id } }
    }

    /// Of the webhook a key made: that it is there, and when it was last used.
    public static func made(_ service: IntegrationService, _ connection: IntegrationConnection, dates: HistoryDates = HistoryDates()) -> String {
        "Doklin made it in \(service.name) with your key."
            + (connection.heardAt.map { " Last heard from \(service.name) \(when($0, dates: dates))." } ?? "")
    }

    /// Said while nothing has come in.
    public static func none(_ service: IntegrationService, _ connection: IntegrationConnection) -> String {
        (connection.signedInTo ? service.signIn?.none : service.key?.none) ?? "None yet."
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
        default: return "on \(dates.dated(at))"
        }
    }

    /// The same on its own: "Today 14:32", "Yesterday 09:31", "Tue 2 Sep".
    public static func row(_ at: Int, dates: HistoryDates = HistoryDates()) -> String {
        dates.daysAgo(at) > 1 ? dates.dated(at) : "\(dates.day(at)) \(dates.time(at))"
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

/// One thing that changes of a connection.
public enum IntegrationChange: Equatable, Sendable {
    case folder(IntegrationFolder)
    /// What its service leaves out until its person turns it on.
    case extra(IntegrationService.Extra.What, Bool)
    /// How often it is asked for what is new, in minutes.
    case every(Int)
    /// The folders there that things come from, none for all of them.
    case only([OutsideFolder])

    var field: (String, JSONValue) {
        switch self {
        case .folder(let folder): return ("folder", .object(["space": .string(folder.space), "dir": .string(folder.dir)]))
        case .extra(let what, let on): return (what.rawValue, .bool(on))
        case .every(let minutes): return ("every", .int(minutes))
        case .only(let folders): return ("only", .array(folders.map { .object(["id": .string($0.id), "name": .string($0.name)]) }))
        }
    }
}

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
    /// The services being asked for what is new, or for what waits.
    private var asked: Set<String> = []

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
        let mine = lists?.connections.filter { IntegrationService.named($0.service) != nil } ?? []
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

    /// The page this person signs in to `service` on. Their connection is
    /// there, or taken up again, once they are done with it (`signedIn`).
    public func signIn(_ service: IntegrationService) async throws -> URL {
        let page: String = try await Engine.shared.call("cloud_integration_sign_in", arguments(service))
        guard let url = URL(string: page), url.scheme == "https" || url.scheme == "http" else {
            throw DoklinError("\(service.name)’s page to sign in on couldn’t be opened.")
        }
        return url
    }

    /// Whether the domain has an account at `service` they signed in to, and
    /// can still read it.
    public func signedIn(_ service: IntegrationService) -> Bool {
        mine(service).map { $0.signedInTo && $0.trouble != "signin" } ?? false
    }

    /// Change a connection: with the time zone this person is in, whose
    /// days its notes are called by.
    public func change(_ service: IntegrationService, _ changes: IntegrationChange...) async throws {
        let what = Dictionary(changes.map(\.field) + [("zone", .string(TimeZone.current.identifier))]) { _, last in last }
        try await change(service, "cloud_integration_change", ["change": .object(what)])
    }

    /// This person's folders at `service`, to limit what comes in to some.
    public func folders(_ service: IntegrationService) async throws -> [OutsideFolder] {
        try await Engine.shared.call("cloud_integration_folders", arguments(service))
    }

    public func checking(_ service: IntegrationService) -> Bool { asked.contains(service.id) }

    /// Ask `service` for what is new, and bring it in: the connection as it
    /// is then. Nil while it is being asked already.
    @discardableResult
    public func check(_ service: IntegrationService) async throws -> IntegrationConnection? {
        try await bringIn(service, waiting: .max)
    }

    /// Bring in what waits. What is left then is the domain's to try.
    public func catchUp(_ service: IntegrationService) async {
        guard let now = mine(service), now.waiting > 0, now.trouble == nil, now.folder != nil else { return }
        _ = try? await bringIn(service, waiting: now.waiting)
    }

    /// One a request, for as long as fewer wait after each. A service that
    /// is asked for what is new is asked first.
    private func bringIn(_ service: IntegrationService, waiting: Int) async throws -> IntegrationConnection? {
        guard !asked.contains(service.id) else { return nil }
        asked.insert(service.id)
        defer { asked.remove(service.id) }
        var left = waiting
        while true {
            let now: IntegrationConnection = try await Engine.shared.call("cloud_integration_catch_up", arguments(service))
            // Disconnected meanwhile.
            guard mine(service) != nil else { return nil }
            put(now)
            if now.waiting == 0 || now.waiting >= left || now.trouble != nil { return now }
            left = now.waiting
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

    /// Wait for the service's first signed call.
    public func watchForCall(_ service: IntegrationService) async {
        await watch { IntegrationStage.of(self.mine(service)) != .webhook }
    }

    /// Wait for this person to be done on the service's page.
    public func watchForSignIn(_ service: IntegrationService) async {
        await watch { self.signedIn(service) }
    }

    /// While `service` is connected and its screen is up: what came in, and
    /// when it was asked, every so often (`FOLLOW_MS`,
    /// src/CloudIntegrations.tsx: change both).
    public func follow(_ service: IntegrationService) async {
        while !Task.isCancelled {
            try? await Task.sleep(nanoseconds: 20_000_000_000)
            if !Task.isCancelled, IntegrationStage.of(mine(service)) == .connected { await load() }
        }
    }

    /// Both are done by something that arrives at the domain: ask whether it
    /// did, now, every few seconds and then less often, until it did or this
    /// is cancelled.
    private func watch(until done: () -> Bool) async {
        let since = Clock.now
        while !Task.isCancelled, !done() {
            await load()
            if done() { return }
            try? await Task.sleep(nanoseconds: Clock.now - since < 5 * 60_000 ? 3_000_000_000 : 20_000_000_000)
        }
    }
}

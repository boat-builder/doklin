// A private library, made and managed from this iPhone: a section of its
// own beside Library, for the people in it and nobody else — to everyone
// outside it, it does not exist. It is nobody's in particular. Anyone in it
// adds people, takes them out, renames it and deletes it, and any of them
// restores it; and it always has somebody in it, so its last person cannot
// leave — the domain says so in a sentence, which is shown as it is. One
// left with nobody, because its last person was removed from the workspace,
// is the superadmin's to take over.
//
// A workspace agent — a bot that is nobody's (`AgentsModel`) — is put on a
// library by its people, as a person is, and only after the sheet says that
// everyone who uses the bot can then read the library. It is not one of the
// library's people: the count leaves it out, it never keeps a library from
// being its last person's, and it is never on a share.
//
// The rules and the words are the Mac's (src/LibraryDialog.tsx,
// src/RecentlyDeleted.tsx, src/cloud.ts, src/App.tsx) — change both. What a
// screen shows comes from the workspace's status, as Share's does: a person
// added or taken out shows the moment the command answers, and when the
// library leaves this iPhone its sheet closes.

import Foundation
import Observation

/// What a private library's screens say: the Mac's two dialogs and its list
/// of what was deleted, word for word (src/LibraryDialog.tsx,
/// src/RecentlyDeleted.tsx, src/App.tsx) — change both.
public enum LibraryWords {
    /* ---------- A new one ---------- */

    public static let newTitle = "New private library"
    /// What it makes (`NEW_LIBRARY_HINT`).
    public static let newHint = "Only the people you pick can open it. To everyone else it does not exist."
    public static let namePlaceholder = "Founders"
    public static func alone(in workspace: String) -> String {
        "Nobody else is in \(workspace) yet. It starts with only you in it, and you add people as they join."
    }

    public static let create = "Create library"
    public static let creating = "Making it…"

    /* ---------- The people of one ---------- */

    public static func peopleTitle(_ name: String) -> String { "People in “\(name)”" }
    public static func peopleHint(_ name: String) -> String {
        "Only the people here can open what is in “\(name)”. To everyone else it does not exist. Anyone in it can add people, take them out, rename it and delete it."
    }

    public static func count(_ people: Int) -> String {
        people == 1 ? "1 person is in it" : "\(people) people are in it"
    }

    public static func everyoneIn(_ workspace: String) -> String { "Everyone in \(workspace) is in it already." }

    /// What taking somebody out asks first: their copy goes
    /// (`ShareWords.stopping`).
    public static func takingOut(_ person: String, of name: String) -> ShareQuestion {
        ShareQuestion(title: "Take \(person) out of “\(name)”?", body: ShareWords.stopping, button: "Take out")
    }

    /// The button that leaves one.
    public static let leave = "Leave this library"

    /// What leaving one asks first (`ShareWords.leaving`).
    public static func leaving(_ name: String) -> ShareQuestion {
        ShareQuestion(title: "Leave “\(name)”?", body: ShareWords.leaving, button: "Leave")
    }

    /* ---------- Workspace agents on one ---------- */

    /// The heading over the workspace agents a new one can be made with.
    public static let workspaceAgents = "Workspace agents"
    /// The heading over the workspace agents that can be put on one.
    public static let addWorkspaceAgent = "Add a workspace agent"
    /// What a workspace agent's row says after its name.
    public static let workspaceAgentTag = "workspace agent"

    /// "A", "A and B", "A, B and C".
    static func listed(_ names: [String]) -> String {
        guard let last = names.last, names.count > 1 else { return names.joined() }
        return names.dropLast().joined(separator: ", ") + " and " + last
    }

    /// What is said under the workspace agents picked for one being made:
    /// everyone who uses them can read what is in it
    /// (`workspaceAgentWarning`, with no library).
    public static func agentsReading(_ agents: [String]) -> String {
        "Everyone who uses \(listed(agents)) will be able to read what is in it."
    }

    /// What putting a workspace agent on one asks first: the Mac's
    /// `workspaceAgentWarning` for a library, its question the title and
    /// the rest the body.
    public static func addingAgent(_ agent: String, to name: String) -> ShareQuestion {
        ShareQuestion(title: "Add \(agent) to “\(name)”?", body: agentsReading([agent]), button: "Add")
    }

    /// What taking a workspace agent off one asks first.
    public static func takingOutAgent(_ agent: String, of name: String) -> ShareQuestion {
        ShareQuestion(title: "Take \(agent) out of “\(name)”?", body: "It cannot open anything in it from its next command.", button: "Take out")
    }

    /* ---------- Its name ---------- */

    /// Under the field a new name is typed in.
    public static let renaming = "It is renamed for everyone in it."

    /* ---------- Deleted, and left with nobody ---------- */

    /// Once it is deleted: the one delete with no way back on this screen,
    /// so the way back is offered at once (`deleteShare`, src/App.tsx).
    public static func deleted(_ name: String) -> String {
        "“\(name)” is deleted for everyone, and kept for \(DeletedShare.keptDays) days."
    }

    /// Under the deleted libraries, what restoring one does: the Mac says
    /// it on its Restore button.
    public static let restoring = "Restored, it comes back for everyone in it, with its history."

    /// Once one is back (the Mac's toast, src/App.tsx).
    public static func restored(_ name: String) -> String { "“\(name)” is back, for everyone in it." }

    /// Under the libraries left with nobody, what taking one over does: the
    /// Mac says it on its Take over button.
    public static let takingOver = "Taken over, you become the one person in it, and it comes back with its history."

    /// Once one is taken over (the Mac's toast, src/App.tsx).
    public static func takenOver(_ name: String) -> String { "“\(name)” is back, and you are the one person in it." }
}

public enum Libraries {
    /// Whether *New private library…* is offered: the domain's worker is
    /// one that turns away every iPhone build too old to show a library —
    /// at least `from`, the engine's `libraries_from`, which is the
    /// worker's `LIBRARIES_FROM` (cloud-worker/src/version.ts). Not before
    /// the domain has said which worker it runs, nor before the engine has
    /// said the number. The Mac's rule (`mayMakeLibrary`, src/cloud.ts) —
    /// change both.
    public static func mayMake(_ status: CloudStatus?, from: Int?) -> Bool {
        guard let worker = status?.workerVersion, let from else { return false }
        return worker >= from
    }

    /// A private library this person is in, live, by its id: what its
    /// heading's menu and its people sheet are about (`libraryOf`,
    /// src/cloud.ts).
    public static func library(_ id: String, in status: CloudStatus?) -> SpaceStatus? {
        status?.spaces.first { $0.id == id && $0.kind == .team && $0.deletedAt == nil }
    }

    /// A folder as the list of places to move something to calls it: a
    /// private library's own folder by the library's name — whatever the
    /// folder is called on this device — and a folder inside one below that
    /// name. Any other folder by its path. `library` says it is a library's
    /// own folder, which is shown with its lock.
    public static func shown(_ folder: String, in status: CloudStatus?) -> (name: String, library: Bool) {
        let top = String(folder.prefix { $0 != "/" })
        guard let library = Sections.library(at: top, in: status) else { return (folder, false) }
        return (library.name + folder.dropFirst(top.count), folder.count == top.count)
    }
}

extension UnownedLibrary {
    /// "private library · nobody is in it · kept 27 more days": the Mac's
    /// line under one (src/RecentlyDeleted.tsx) — change both.
    public func words(now: Int = Clock.now) -> String {
        ["private library", "nobody is in it", DeletedShare.kept(since: deletedAt, now: now)].joined(separator: " · ")
    }
}

extension Workspace {
    /// Whether *New private library…* is offered here (`Libraries.mayMake`).
    public var mayMakeLibrary: Bool { Libraries.mayMake(status, from: librariesFrom) }

    /// Whether this person takes over a private library left with nobody:
    /// the superadmin, once the domain has said so (`mayOn`, src/cloud.ts —
    /// never before, where `may` says yes).
    public var recoversLibraries: Bool { status?.can.contains("libraries.recover") ?? false }

    /// A private library this person is in, live, by its id.
    public func library(_ id: String) -> SpaceStatus? { Libraries.library(id, in: status) }

    /// Make a private library called `name`, with this person and `members`
    /// in it. Its folder is here at once; the other people's devices get
    /// theirs by their next poll. What refuses it — a name it cannot carry,
    /// one this person already has a library called — is the engine's
    /// sentence.
    public func makeLibrary(named name: String, with members: [String]) async throws -> SpaceStatus {
        let made: SpaceStatus = try await Engine.shared.call("cloud_library_new", [
            "root": .string(root), "name": .string(name), "members": .strings(members),
        ])
        await refresh()
        if !made.path.isEmpty { changed([made.path]) }
        return made
    }

    /// Rename a private library, for everyone in it: its folder here takes
    /// the name now — or the first of that name that is free on this iPhone
    /// — and everyone else's at their next poll. The name it has already is
    /// no change, and nothing is asked.
    public func renameLibrary(_ library: SpaceStatus, to name: String) async throws {
        let wanted = name.trimmingCharacters(in: .whitespacesAndNewlines)
        guard wanted != library.name else { return }
        try await Engine.shared.run("cloud_library_rename", ["root": .string(root), "id": .string(library.id), "name": .string(wanted)])
        await refresh()
        changed([library.path] + (self.library(library.id).map { [$0.path] } ?? []))
    }

    /// Delete a private library for everyone in it: any of its people may.
    /// It is kept thirty days, and any of them restores it from Recently
    /// deleted. Its going from this iPhone is then this person's own doing,
    /// and no news to them.
    public func deleteLibrary(_ library: SpaceStatus) async throws {
        try await giveUp(library)
    }

    /// The private libraries left with nobody, oldest first: asked of the
    /// domain each time, since nothing of one is on any device. The
    /// superadmin's to ask; anyone else is refused in a sentence.
    public func unownedLibraries() async throws -> [UnownedLibrary] {
        try await Engine.shared.call("cloud_libraries_unowned", ["root": .string(root)])
    }

    /// Take over a private library left with nobody: this person, the
    /// superadmin, becomes the one person in it, and it comes back with its
    /// history and what was shared from inside it. Its folder is here at
    /// once, and its files by the pass this starts.
    public func takeOver(_ library: UnownedLibrary) async throws {
        try await Engine.shared.run("cloud_library_adopt", ["root": .string(root), "id": .string(library.id)])
        await refresh()
        if let path = self.library(library.id)?.path, !path.isEmpty { changed([path]) }
    }
}

/// One person in a private library.
public struct LibraryPerson: Identifiable, Equatable, Sendable {
    public let id: String
    public let name: String
    public let you: Bool

    /// What the row says after the name.
    public var tags: [String] { you ? ["you"] : [] }
}

/// A workspace agent on a private library, or one that can be put on it.
public struct LibraryAgent: Identifiable, Equatable, Sendable {
    public let id: String
    public let name: String

    /// What the row says after the name.
    public var tags: [String] { [LibraryWords.workspaceAgentTag] }
}

extension Workspace {
    /// The workspace agents there are, as the directory last listed them.
    var libraryAgents: [LibraryAgent] {
        directory.filter { $0.workspaceAgent && !$0.gone }.map { LibraryAgent(id: $0.id, name: $0.name) }
    }
}

/// *New private library…*: a name, and the people — and workspace agents —
/// picked to be in it with this person.
@MainActor
@Observable
public final class NewLibraryModel {
    public let workspace: Workspace
    public var name = ""
    /// The people and the workspace agents picked, by id.
    public var picked: Set<String> = []
    /// Everyone on the workspace; nil until the domain said.
    public private(set) var everyone: [MemberRecord]?
    public private(set) var busy = false
    public var problem: String?
    private var meId: String?

    public init(workspace: Workspace) {
        self.workspace = workspace
        meId = workspace.status?.meId
    }

    /// Everyone on the workspace but this person; nil until the domain said.
    public var others: [MemberRecord]? { everyone?.filter { $0.id != (meId ?? workspace.status?.meId) } }

    /// The workspace agents it can be made with.
    public var workspaceAgents: [LibraryAgent] { workspace.libraryAgents }

    /// What is said once a workspace agent is picked: everyone who uses it
    /// can read what is in the library. Nil while none is.
    public var agentsWarning: String? {
        let names = workspaceAgents.filter { picked.contains($0.id) }.map(\.name)
        return names.isEmpty ? nil : LibraryWords.agentsReading(names)
    }

    /// The name as it will be: what is typed, without the space around it.
    public var called: String { name.trimmingCharacters(in: .whitespacesAndNewlines) }

    /// It has a name, and nothing is on its way.
    public var ready: Bool { !called.isEmpty && !busy }

    public func load() async {
        do {
            let people: People = try await Engine.shared.call("cloud_people", ["root": .string(workspace.root)])
            everyone = people.members
            meId = people.me
        } catch {
            problem = (error as? DoklinError)?.message ?? error.localizedDescription
        }
        await workspace.loadDirectory(fresh: true)
    }

    /// Make it. Answers the library, or nil with `problem` saying why not.
    public func make() async -> SpaceStatus? {
        guard ready else { return nil }
        busy = true
        problem = nil
        defer { busy = false }
        do {
            return try await workspace.makeLibrary(named: called, with: Array(picked).sorted())
        } catch {
            problem = (error as? DoklinError)?.message ?? error.localizedDescription
            return nil
        }
    }
}

/// *People…* on a private library's heading: who is in it, adding somebody,
/// taking somebody out, leaving it, and the workspace agents on it. Read
/// from the workspace's status, by the library's id, so the sheet follows
/// it through a rename and closes when it is gone; names come from the
/// People list, and an agent's from the directory.
@MainActor
@Observable
public final class LibraryModel {
    public let workspace: Workspace
    public let id: String
    /// Everyone on the workspace, for names and for who can be added.
    public private(set) var everyone: [MemberRecord]?
    public private(set) var busy = false
    public var problem: String?
    private var meId: String?
    /// The status has listed it.
    private var listed: Bool
    /// What it was last called: its sheet's title until the sheet has closed
    /// behind it.
    private var lastName: String

    public init(workspace: Workspace, id: String) {
        self.workspace = workspace
        self.id = id
        meId = workspace.status?.meId
        let library = workspace.library(id)
        listed = library != nil
        lastName = library?.name ?? ""
    }

    /// The library as the status lists it now: nil once it has left this
    /// iPhone — left, deleted, or this person taken out of it.
    public var library: SpaceStatus? { workspace.library(id) }

    /// It was listed and no longer is: it is gone from here.
    public var gone: Bool { listed && library == nil && !busy }

    public var name: String { library?.name ?? lastName }
    public var me: String? { meId ?? workspace.status?.meId }

    /// A person by name — or by id when the list cannot say.
    public func name(of memberId: String) -> String {
        if let found = everyone?.first(where: { $0.id == memberId }) { return found.name.isEmpty ? found.email : found.name }
        return memberId == me ? (workspace.status?.me ?? memberId) : memberId
    }

    /// The people in it: this person first, then the others as the domain
    /// lists them.
    public var people: [LibraryPerson] {
        let inIt = library?.members ?? []
        return (inIt.filter { $0 == me } + inIt.filter { $0 != me })
            .map { LibraryPerson(id: $0, name: name(of: $0), you: $0 == me) }
    }

    /// The people on the workspace who are not in it.
    public var addable: [MemberRecord] {
        let inIt = Set(library?.members ?? [])
        return (everyone ?? []).filter { !inIt.contains($0.id) }
    }

    /// The workspace agents on it, listed after its people and never counted
    /// among them.
    public var agents: [LibraryAgent] {
        let known = workspace.libraryAgents
        return (library?.agents ?? []).map { id in LibraryAgent(id: id, name: known.first { $0.id == id }?.name ?? id) }
    }

    /// The workspace agents that are not on it.
    public var agentsAddable: [LibraryAgent] {
        let on = Set(library?.agents ?? [])
        return workspace.libraryAgents.filter { !on.contains($0.id) }
    }

    /// This person is its last: they cannot leave it, and the domain says
    /// what they can do instead. A workspace agent on it does not count.
    public var alone: Bool { (library?.members.count ?? 0) <= 1 }

    public func load() async {
        do {
            let people: People = try await Engine.shared.call("cloud_people", ["root": .string(workspace.root)])
            everyone = people.members
            meId = people.me
        } catch {
            problem = (error as? DoklinError)?.message ?? error.localizedDescription
        }
        seen()
        await workspace.loadDirectory(fresh: true)
    }

    /// What the status says of it now, kept for when it says nothing.
    private func seen() {
        guard let library else { return }
        listed = true
        lastName = library.name
    }

    private func act(_ change: () async throws -> Void) async {
        busy = true
        problem = nil
        defer { busy = false }
        seen()
        do {
            try await change()
        } catch {
            problem = (error as? DoklinError)?.message ?? error.localizedDescription
        }
        await workspace.refresh()
        seen()
    }

    private func member(_ library: SpaceStatus, _ memberId: String, add: Bool) async throws {
        try await Engine.shared.run("cloud_share_member", [
            "root": .string(workspace.root), "id": .string(library.id), "memberId": .string(memberId), "add": .bool(add),
        ])
    }

    /// Put one more person in it, or a workspace agent on it.
    public func add(_ memberId: String) async {
        guard let library else { return }
        await act { try await member(library, memberId, add: true) }
    }

    /// Take somebody else out of it — their devices delete their copy — or
    /// a workspace agent off it, which cannot open it from its next command.
    public func takeOut(_ memberId: String) async {
        guard let library else { return }
        await act { try await member(library, memberId, add: false) }
    }

    /// Leave it: it goes from this person's devices, and the others keep
    /// theirs. Its last person does not leave — the domain says why, which
    /// is `problem` — and then nothing here is given up for it.
    public func leave() async {
        guard let library else { return }
        let last = alone
        await act {
            guard let me else { throw DoklinError("This iPhone does not know who you are here yet — try again in a moment.") }
            if !last { workspace.givingUp(library.path) }
            do {
                try await member(library, me, add: false)
            } catch {
                if !last { workspace.givingUp(library.path, false) }
                throw error
            }
            workspace.changed([library.path])
        }
    }
}

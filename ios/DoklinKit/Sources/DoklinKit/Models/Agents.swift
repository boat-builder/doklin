// A person's agents: bots that work with the workspace from another
// computer through the `doklin` command line, with no copy of the folder.
// An agent sees what its person sees; the boxes ticked for it are what it
// may do there. Everybody adds, changes, logs in and removes their own; an
// owner is also shown everyone else's, to log out or remove and nothing
// more — a login code for somebody's agent would be a way in as them.
//
// An owner also keeps the workspace agents: bots that are nobody's, which
// see Library and the private libraries their people add them to, and no
// one's My files — for a bot many people use. Owners add, change, log in and
// remove them; a library's people put one on it (`LibraryModel`). The domain
// lists them to an owner only.
//
// As with people, every list is asked of the domain and read again after a
// change, and a login code made here is held in memory until it is put away
// or runs out. What the screens say is Access.swift's.

import Foundation
import Observation

/// What an agent may do, in the order the boxes are shown. Reading is not a
/// choice: an agent that cannot read can do nothing else.
public enum AgentScope: String, CaseIterable, Identifiable, Sendable {
    case read, comment, edit, publish

    public var id: String { rawValue }

    public var label: String {
        switch self {
        case .read: return "Read"
        case .comment: return "Comment"
        case .edit: return "Edit"
        case .publish: return "Publish"
        }
    }

    public var what: String {
        switch self {
        case .read: return "List, read and search documents, and read their comments"
        case .comment: return "Start, answer and remove comment threads"
        case .edit: return "Write, move and remove documents and files"
        case .publish: return "Make anything it can open public, and stop publishing"
        }
    }

    /// What a new agent starts with. Publishing is off until its person says
    /// so: an agent cannot be asked to confirm, so the box is the whole gate.
    public static let usual: Set<AgentScope> = [.read, .comment, .edit]

    /// The scopes in the order the engine keeps them, read always among them.
    public static func ordered(_ picked: Set<AgentScope>) -> [String] {
        allCases.filter { $0 == .read || picked.contains($0) }.map(\.rawValue)
    }
}

extension AgentRecord {
    /// A workspace agent: nobody's.
    public var isWorkspace: Bool { memberId == nil }

    /// Whether this person keeps it: their own, or, to an owner, the
    /// workspace's. The rest of what an owner is shown is another person's.
    public var kept: Bool { mine || isWorkspace }

    public var picked: Set<AgentScope> { Set(scopes.compactMap(AgentScope.init(rawValue:))) }
}

/// What a person hands an agent to log it in — pasted into its chat, or read
/// by whoever sets its machine up: what Doklin is, the command that installs
/// `doklin`, the login line, and where its work goes when nobody says: a
/// personal agent's under My files, and a workspace agent, which has none,
/// asks. `buildAgentLoginPrompt` (src/cloudPrompts.ts) writes the same —
/// change both.
public enum AgentPrompt {
    public static let installLine = "curl -fsSL https://github.com/boat-builder/doklin/releases/latest/download/install-doklin.sh | sh"

    /// Where an agent works and where its new work goes, by its kind
    /// (`PERSONAL_SECTIONS`, `WORKSPACE_SECTIONS`).
    static let personalSections = "You see what the person who gave you this sees. Every path starts with its section: `Library/` is what everyone sees, `My files/` is theirs, `Shared with me/` is what others shared with them. Put anything new under `My files/` unless they tell you where it goes, and put a path with a space in quotes."
    static let workspaceSections = "You are a workspace agent: you belong to nobody. Every path starts with its section: `Library/` is what everyone sees, and each private library you were added to is a section of its own — `doklin ls` lists them. You have no `My files/`. When nobody has said where something new goes, ask, since everyone can read `Library/`; and put a path with a space in quotes."

    /// `workspace`: a workspace agent's — nobody's, no My files.
    public static func login(domain: String, line: String, expiresAt: Int, workspace: Bool) -> String {
        // UTC and spelled out: the reader is on another machine, in no known zone.
        let formatter = DateFormatter()
        formatter.locale = Locale(identifier: "en_US_POSIX")
        formatter.timeZone = TimeZone(identifier: "UTC")
        formatter.dateFormat = "yyyy-MM-dd HH:mm"
        let expires = formatter.string(from: Date(timeIntervalSince1970: Double(expiresAt) / 1000)) + " UTC"
        return """
        Doklin is a workspace of Markdown documents. Its command line, `doklin`, lets you read, write, search, comment on and publish them over the network, with no copy of the folder.

        The first command below installs `doklin` (skip it if it is already installed). The second logs you in: \(domain) is the workspace's address, and the code after it works once and expires at \(expires).

        \(installLine)
        \(line)

        \(workspace ? workspaceSections : personalSections)

        Then run `doklin help agent` to see what you can do.
        """
    }
}

/// The agents of a workspace, which the screens of them share: this person's
/// own (and, for an owner, everyone else's and the workspace agents), the
/// changes made to them, and a login just made for one until it is put away.
@MainActor
@Observable
public final class AgentsModel {
    private let root: String
    public private(set) var lists: AgentLists?
    /// Everyone on the workspace, for whose somebody else's agent is.
    public private(set) var people: People?
    public private(set) var phase: LoadPhase = .idle
    /// By agent: the login just made for it, never told again.
    private var logins: [String: AgentLogin] = [:]
    /// An answer that was on its way when another was asked for is older,
    /// and says nothing.
    @ObservationIgnored private var turn = 0

    public init(root: String) {
        self.root = root
    }

    /// The agents of one list. `workspace` is nil for anyone but an owner, to
    /// whom the domain lists them; `others`, everyone else's, is empty for
    /// anyone but an owner.
    public var mine: [AgentRecord] { lists?.agents.filter(\.mine) ?? [] }
    public var workspace: [AgentRecord]? { lists?.workspaceAgents }
    public var others: [AgentRecord] {
        guard people?.may("agents.manage") == true else { return [] }
        return lists?.agents.filter { !$0.mine } ?? []
    }

    public func agent(_ id: String) -> AgentRecord? {
        lists.flatMap { ($0.agents + ($0.workspaceAgents ?? [])).first { $0.id == id } }
    }

    /// How many agents of a person's this one is shown.
    public func count(of member: MemberRecord) -> Int { lists?.agents.filter { $0.memberId == member.id }.count ?? 0 }

    /// The login just made for an agent, while its code is good.
    public func login(of id: String, now: Int = Clock.now) -> AgentLogin? { logins[id].flatMap { $0.expiresAt > now ? $0 : nil } }

    /// It was handed over: it is gone.
    public func putAway(loginOf id: String) { logins[id] = nil }

    /// Ask the domain for them. Throws why not.
    public func refresh() async throws {
        turn += 1
        let this = turn
        async let listed: AgentLists = Engine.shared.call("cloud_agents", ["root": .string(root)])
        async let everyone: People = Engine.shared.call("cloud_people", ["root": .string(root)])
        let (answer, who) = (try await listed, try? await everyone)
        guard this == turn else { return }
        lists = answer
        if let who { people = who }
        phase = .loaded
    }

    /// The same as a screen opens, which says why there is nothing on it.
    public func load() async {
        if lists == nil { phase = .loading }
        do {
            try await refresh()
        } catch {
            if lists == nil { phase = .failed((error as? DoklinError)?.message ?? error.localizedDescription) }
        }
    }

    /// Add an agent of this person's own — or, `workspace`, a workspace
    /// agent, an owner's to add — and make its first login.
    public func add(name: String, scopes: Set<AgentScope>, workspace: Bool) async throws -> AgentRecord {
        let added: AgentAdded = try await Engine.shared.call("cloud_agent_add", [
            "root": .string(root),
            "name": .string(name.trimmingCharacters(in: .whitespacesAndNewlines)),
            "scopes": .strings(AgentScope.ordered(scopes)),
            "workspace": .bool(workspace),
        ])
        logins[added.agent.id] = added.login
        try await refresh()
        return added.agent
    }

    /// Give it a new name, or change what it may do: it hears on its next
    /// command.
    public func rename(_ agent: AgentRecord, to name: String) async throws {
        try await update(agent, name: .string(name.trimmingCharacters(in: .whitespacesAndNewlines)), scopes: .null)
    }

    public func allow(_ agent: AgentRecord, _ scopes: Set<AgentScope>) async throws {
        try await update(agent, name: .null, scopes: .strings(AgentScope.ordered(scopes)))
    }

    private func update(_ agent: AgentRecord, name: JSONValue, scopes: JSONValue) async throws {
        try await Engine.shared.run("cloud_agent_update", ["root": .string(root), "agentId": .string(agent.id), "name": name, "scopes": scopes])
        try await refresh()
    }

    /// A new login code, for another machine or a lost one. The last one
    /// stops working.
    public func newLogin(for agent: AgentRecord) async throws {
        logins[agent.id] = try await Engine.shared.call("cloud_agent_code", ["root": .string(root), "agentId": .string(agent.id)])
        try await refresh()
    }

    /// Every machine it is logged in on is refused from its next command,
    /// and a workspace agent comes off every library it is on.
    public func remove(_ agent: AgentRecord) async throws {
        try await Engine.shared.run("cloud_agent_remove", ["root": .string(root), "agentId": .string(agent.id)])
        logins[agent.id] = nil
        try await refresh()
    }

    public func logOut(_ agent: AgentRecord, from machine: AgentMachine) async throws {
        try await Engine.shared.run(
            "cloud_agent_revoke_machine", ["root": .string(root), "agentId": .string(agent.id), "tokenId": .string(machine.id)]
        )
        try await refresh()
    }
}

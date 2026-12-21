// What changed lately: every document of a workspace by when it last
// changed, newest first, with who changed it — a person, or whose agent —
// and whether it changed since this person last read it here. Read off the
// engine (`cloud_recent`), which reads the file lists it last applied, so it
// is there offline and costs the domain nothing.

import Foundation
import Observation

/* ---------- Who, in words ---------- */

/// The name a change is signed with, as a person reads it: a person is
/// their name, this person is "You", a personal agent is its person's first
/// name and the name its person gave it — "Maya’s Research agent" — and a
/// workspace agent, which is nobody's, its own name.
public enum WhoWords {
    public static func isAgent(_ by: String) -> Bool { by.hasPrefix("a-") }

    /// `by` (a member id or an agent's) in words, read with the workspace's
    /// directory; `me` is who this device works as.
    public static func name(_ by: String, me: String?, people: [DirectoryPerson], workspace: String) -> String {
        if by.isEmpty || by == me { return "You" }
        let row = { (id: String) in people.first { $0.id == id } }
        guard isAgent(by) else {
            return row(by)?.name ?? "Someone no longer in \(workspace)"
        }
        guard let agent = row(by) else { return "An agent" }
        guard let personId = agent.person else { return agent.name }
        let agentName = agent.name.trimmingCharacters(in: .whitespaces)
        if personId == me {
            return agentName.isEmpty ? "Your agent" : "Your \(agentName)"
        }
        guard let person = row(personId) else { return agentName.isEmpty ? "An agent" : agentName }
        let first = firstName(person.name)
        // A name that says whose it is already — the Mac's terminal agent is
        // "<name>'s terminal (<Mac>)" — is shown as it stands.
        let lower = agentName.lowercased()
        if !first.isEmpty, lower.hasPrefix(first.lowercased()) || lower.hasPrefix(person.name.lowercased()) {
            return agentName
        }
        // Two people of one first name: the whole name, so it says whose.
        let shared = people.contains { $0.id != person.id && $0.isPerson && firstName($0.name).lowercased() == first.lowercased() }
        let owner = shared || first.isEmpty ? person.name : first
        return agentName.isEmpty ? "\(owner)’s agent" : "\(owner)’s \(agentName)"
    }

    static func firstName(_ name: String) -> String {
        String(name.trimmingCharacters(in: .whitespaces).split(separator: " ").first ?? "")
    }

    /// Up to two letters for a person's badge: "MC" for Maya Chen.
    public static func initials(_ name: String) -> String {
        let words = name.split(separator: " ").filter { $0.first?.isLetter == true }
        let letters = words.prefix(2).compactMap { $0.first }.map { String($0).uppercased() }
        return letters.joined()
    }
}

/* ---------- One row ---------- */

/// A document as Recent lists it.
public struct RecentItem: Identifiable, Hashable, Sendable {
    /// Its markdown file, which opens.
    public let path: String
    /// When its content last changed, ms.
    public let changed: Int
    /// Who changed it last: a member id, or an agent's.
    public let by: String
    /// That, in words.
    public let who: String
    public let byAgent: Bool
    public let byMe: Bool
    /// Nobody has changed it since it was made.
    public let created: Bool
    /// Changed since this person last read it here.
    public let unread: Bool
    /// Read here before, and changed since.
    public let changedSinceRead: Bool
    /// Its file, as the engine listed it.
    public let file: RecentFile

    public var id: String { path.lowercased() }
    public var name: String { DocLinks.stem(of: DocLinks.name(of: path)) }
    public var folder: String { DocLinks.directory(of: path) }

    /// "created" or "edited".
    public var verb: String { created ? "created" : "edited" }
}

/// Which changes Recent shows.
public enum RecentFilter: String, CaseIterable, Sendable {
    case all, unread, agents, people

    public var label: String {
        switch self {
        case .all: return "All"
        case .unread: return "Unread"
        case .agents: return "Agents"
        case .people: return "People"
        }
    }

    public func keeps(_ item: RecentItem) -> Bool {
        switch self {
        case .all: return true
        case .unread: return item.unread
        case .agents: return item.byAgent
        case .people: return !item.byAgent
        }
    }
}

extension RecentItem {
    /// The engine's files as documents, newest first: each markdown file a
    /// row.
    public static func items(
        _ recent: RecentFiles, seen: SeenStore?, wsId: String, workspace: String
    ) -> [RecentItem] {
        let since = seen?.since ?? 0
        return recent.files.compactMap { file -> RecentItem? in
            guard FileKind.of(file.path) == .markdown else { return nil }
            let byMe = file.by.isEmpty || file.by == recent.me
            var unread = false
            var readBefore = false
            if let hash = file.hash, file.by != recent.me {
                let shown = seen?.hash(wsId, SeenStore.key(fileId: file.fileId, path: file.path))
                if let shown {
                    readBefore = true
                    unread = shown != hash
                } else {
                    unread = file.mtime > since
                }
            }
            return RecentItem(
                path: file.path,
                changed: file.mtime,
                by: file.by,
                who: WhoWords.name(file.by, me: recent.me, people: recent.people, workspace: workspace),
                byAgent: WhoWords.isAgent(file.by),
                byMe: byMe,
                created: (file.rev == 1 && file.hash != nil) || file.fileId == nil,
                unread: unread && !byMe,
                changedSinceRead: unread && readBefore && !byMe,
                file: file
            )
        }
        .sorted { $0.changed != $1.changed ? $0.changed > $1.changed : $0.path < $1.path }
    }
}

/* ---------- Words ---------- */

public enum RecentWords {
    /// How long ago, as a row says it: `now`, `12m`, `3h` today; the time of
    /// day before that, the row's day being its heading.
    public static func time(_ ms: Int, now: Int = Clock.now, dates: HistoryDates = HistoryDates()) -> String {
        let minutes = max(0, (now - ms) / 60_000)
        if dates.day(ms) == "Today" {
            if minutes < 1 { return "now" }
            if minutes < 60 { return "\(minutes)m" }
            return "\(minutes / 60)h"
        }
        return dates.time(ms)
    }

    /// The first words of a note, as a row shows them under its name: the
    /// first paragraph, past the frontmatter and the title, without comment
    /// marks.
    public static func excerpt(ofNote source: String, limit: Int = 160) -> String? {
        let document = MarkdownDocument.parse(String(source.prefix(6000)))
        func first(_ nodes: [BlockNode]) -> String? {
            for node in nodes {
                switch node.block {
                case .paragraph(let content):
                    let text = CriticMarkup.stripComments(content.plainText).trimmingCharacters(in: .whitespacesAndNewlines)
                    if !text.isEmpty { return text }
                case .list(let list):
                    if let text = first(list.items.flatMap(\.blocks)) { return text }
                case .blockquote(let inner), .callout(_, let inner):
                    if let text = first(inner) { return text }
                default:
                    continue
                }
            }
            return nil
        }
        return first(document.blocks).map { cut($0, limit) }
    }

    private static func cut(_ text: String, _ limit: Int) -> String {
        guard text.count > limit else { return text }
        let head = text.prefix(limit)
        let words = head.split(separator: " ").dropLast()
        return (words.isEmpty ? String(head) : words.joined(separator: " ")) + "…"
    }
}

/* ---------- Recent ---------- */

/// One day of Recent's list.
public struct RecentDay: Identifiable, Sendable {
    public let label: String
    public var items: [RecentItem]

    public var id: String { label }
}

/// Recent's list: what changed in one workspace, filtered, in days.
@MainActor
@Observable
public final class RecentModel {
    public let workspace: Workspace
    public var filter: RecentFilter = .all
    public private(set) var phase: LoadPhase = .idle
    /// A row's first words, by path, read once.
    public private(set) var excerpts: [String: String] = [:]

    public init(workspace: Workspace) {
        self.workspace = workspace
    }

    public var all: [RecentItem] { workspace.recentItems }
    public var items: [RecentItem] { all.filter(filter.keeps) }
    public var unreadCount: Int { all.filter(\.unread).count }

    /// The rows in days: Today, Yesterday, then each day before.
    public func days(dates: HistoryDates = HistoryDates()) -> [RecentDay] {
        var out: [RecentDay] = []
        for item in items {
            let label = dates.day(item.changed)
            if out.last?.label == label {
                out[out.count - 1].items.append(item)
            } else {
                out.append(RecentDay(label: label, items: [item]))
            }
        }
        return out
    }

    public func load() async {
        if workspace.recent == nil { phase = .loading }
        do {
            try await workspace.loadRecent()
            phase = .loaded
        } catch {
            phase = workspace.recent == nil ? .failed((error as? DoklinError)?.message ?? error.localizedDescription) : .loaded
        }
        readExcerpts()
    }

    /// The first words of the rows shown, read off this device's copy; what
    /// changed is read again.
    private func readExcerpts() {
        let files = workspace.files
        for item in all.prefix(80) {
            let key = "\(item.path)\u{0}\(item.changed)"
            guard excerpts[key] == nil else { continue }
            excerpts[key] = (try? files.text(item.path)).flatMap { RecentWords.excerpt(ofNote: $0) } ?? ""
        }
    }

    public func excerpt(_ item: RecentItem) -> String? {
        let words = excerpts["\(item.path)\u{0}\(item.changed)"]
        return words?.isEmpty == false ? words : nil
    }
}

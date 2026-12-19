// Searching one workspace on this iPhone's copy: what it finds is what the
// Mac's `search_workspace` and the worker's search find (`WorkspaceFiles
// .search`) — documents by their names, and notes by their words, narrowed
// by the tags typed as `status:Doing` (`Tags.searchQuery`). Here it is put
// in two groups, narrowed to notes, pages or one folder, and the last few
// searches are kept on the device.
//
// The Drive's files are no files of this iPhone: the same words and tags
// are asked of the domain (`GET /api/drive/search`, docs/drive-plan.md
// *Tags, descriptions and search*) and listed as a group of their own,
// after the documents. Offline that group says so, and the documents are
// found as ever.

import Foundation
import Observation

/// Where a search looks.
public enum SearchScope: Hashable, Sendable {
    case all
    case notes
    case pages
    /// One folder and what is under it, workspace-relative.
    case folder(String)

    public var label: String {
        switch self {
        case .all: return "All"
        case .notes: return "Notes"
        case .pages: return "Pages"
        case .folder(let path): return DocLinks.name(of: path)
        }
    }

    public func keeps(_ result: SearchResult) -> Bool {
        switch self {
        case .all: return true
        case .notes: return FileKind.of(result.path) == .markdown
        case .pages: return FileKind.of(result.path) == .html
        case .folder(let folder): return Sections.holds(folder, result.path)
        }
    }
}

/// Which side of the workspace a search lists: both, in two groups, the
/// documents first; or one alone.
public enum SearchOnly: String, CaseIterable, Hashable, Sendable {
    case all
    case documents
    case drive

    public var label: String {
        switch self {
        case .all: DriveWords.searchAll
        case .documents: DriveWords.searchDocuments
        case .drive: DriveWords.searchDrive
        }
    }
}

/// How a search's results are listed: as it found them, or by when each
/// document was last changed or made, newest or oldest first, one with no
/// time last. The Mac's `ORDERS` (src/WorkspaceSearch.tsx): change both.
public enum SearchOrder: String, CaseIterable, Hashable, Sendable {
    case found
    case editedNew
    case editedOld
    case createdNew
    case createdOld

    public var label: String {
        switch self {
        case .found: return "Best match"
        case .editedNew: return "Newest edit"
        case .editedOld: return "Oldest edit"
        case .createdNew: return "Newest created"
        case .createdOld: return "Oldest created"
        }
    }

    /// Whether it goes by when documents were made.
    public var byCreated: Bool { self == .createdNew || self == .createdOld }

    /// `results` in this order; of two at the same time, or with none, as
    /// they were found.
    public func sorted(_ results: [SearchResult]) -> [SearchResult] {
        guard self != .found else { return results }
        let newest = self == .editedNew || self == .createdNew
        let time = { (r: SearchResult) in byCreated ? r.facts?.created : r.facts?.edited }
        return results.enumerated().sorted { a, b in
            switch (time(a.element), time(b.element)) {
            case let (x?, y?) where x != y: return newest ? x > y : x < y
            case (.some, nil): return true
            case (nil, .some): return false
            default: return a.offset < b.offset
            }
        }.map(\.element)
    }
}

/// A document's automatic tags in words: a chip's value (the Mac's
/// TagsRow `autoShown`), a result's line (WorkspaceSearch's `FactsLine`) and
/// Info's rows (InfoDialog.tsx).
@MainActor
public enum FactWords {
    /// An automatic tag's value, as its chip says it: "3 h ago", "Nov 6",
    /// "Maya Chen", "you". Nil when the facts don't say.
    public static func chip(_ kind: TagKind, _ facts: DocFacts?, workspace: Workspace, now: Int = Clock.now) -> String? {
        guard let facts else { return nil }
        switch kind {
        case .created: return facts.created.map { Clock.agoOrDay(Int($0), now: now) }
        case .edited: return facts.edited.map { Clock.agoOrDay(Int($0), now: now) }
        case .createdBy: return facts.createdBy.map { workspace.whoWords($0, sentence: false) }
        case .editedBy: return facts.editedBy.map { workspace.whoWords($0, sentence: false) }
        default: return nil
        }
    }

    /// When a result was last edited and by whom, or made (`created`):
    /// "Edited 3 h ago by Maya". Nil when the facts don't say.
    public static func line(_ facts: DocFacts?, created: Bool, workspace: Workspace, now: Int = Clock.now) -> String? {
        guard let facts, let at = created ? facts.created : facts.edited else { return nil }
        let lead = "\(created ? "Created" : "Edited") \(Clock.agoOrDay(Int(at), now: now))"
        guard let by = created ? facts.createdBy : facts.editedBy else { return lead }
        return "\(lead) by \(workspace.whoWords(by, sentence: false))"
    }

    /// Info's row for when it was made (`created`) or last changed: the day
    /// and time, then how long ago and by whom. Nil when nothing says.
    public static func info(_ facts: DocFacts?, created: Bool, workspace: Workspace, now: Int = Clock.now) -> (at: String, sub: String)? {
        guard let facts, let at = created ? facts.created : facts.edited else { return nil }
        let date = Date(timeIntervalSince1970: Double(at) / 1000)
        let by = (created ? facts.createdBy : facts.editedBy).map { " · by \(workspace.whoWords($0, sentence: false))" } ?? ""
        return (date.formatted(date: .abbreviated, time: .shortened), Clock.agoOrDay(Int(at), now: now) + by)
    }
}

/// One line a search found, cut to show the words around what was found.
public struct SearchSnippet: Equatable, Sendable {
    public let before: String
    public let match: String
    public let after: String

    /// `line` around the first place `query` is in it, at most about
    /// `width` characters, with an ellipsis where it was cut.
    public static func around(_ query: String, in line: String, width: Int = 90) -> SearchSnippet {
        let text = CriticMarkup.stripComments(line)
        guard let found = text.range(of: query, options: [.caseInsensitive, .diacriticInsensitive]) else {
            return SearchSnippet(before: String(text.prefix(width)), match: "", after: "")
        }
        let lead = max(0, (width - text.distance(from: found.lowerBound, to: found.upperBound)) / 3)
        var start = found.lowerBound
        var taken = 0
        while start > text.startIndex, taken < lead {
            start = text.index(before: start)
            taken += 1
        }
        // Start at a word, not inside one.
        if start > text.startIndex, let space = text[start..<found.lowerBound].firstIndex(of: " ") {
            start = text.index(after: space)
        }
        let rest = width - text.distance(from: start, to: found.upperBound)
        let end = text.index(found.upperBound, offsetBy: max(0, rest), limitedBy: text.endIndex) ?? text.endIndex
        return SearchSnippet(
            before: (start > text.startIndex ? "…" : "") + String(text[start..<found.lowerBound]),
            match: String(text[found]),
            after: String(text[found.upperBound..<end]) + (end < text.endIndex ? "…" : "")
        )
    }
}

/// A search of one workspace, on this iPhone's copy.
@MainActor
@Observable
public final class SearchModel {
    public let workspace: Workspace
    /// Everything found for the last query, before the scope narrows it.
    public private(set) var results: [SearchResult] = []
    public private(set) var phase: LoadPhase = .idle
    /// The words that were last searched for, without their tags.
    public private(set) var query = ""
    /// The tags that were last searched for.
    public private(set) var tags: [TagFilter] = []
    public var scope: SearchScope = .all
    public var order: SearchOrder = .found
    /// Documents, the Drive, or both.
    public var only: SearchOnly = .all
    @ObservationIgnored private var asked = 0

    /// The Drive files found for the last query, a page of them, and how
    /// many more matched.
    public private(set) var drive: [DriveFound] = []
    public private(set) var driveMore = 0
    public private(set) var drivePhase: LoadPhase = .idle
    /// Whether the workspace has a Drive to search: without one there is
    /// no group for it.
    public private(set) var hasDrive = false
    /// What the Drive was last asked, so the same search is not asked twice
    /// when a file of the workspace changes under it.
    @ObservationIgnored private var driveAsk: DriveSearchAsk?
    @ObservationIgnored private var readingMore = false

    /// Whether the documents' group is listed, and the Drive's.
    public var showsDocuments: Bool { only != .drive }
    public var showsDrive: Bool { only != .documents && hasDrive }

    /// How many Drive files matched, on this page and past it.
    public var driveCount: Int { drive.count + driveMore }

    /// Why the Drive's group has no files, in a sentence, when it could
    /// not be asked.
    public var driveProblem: String? {
        if case .failed(let why) = drivePhase { return why }
        return nil
    }

    /// Whether what is listed found nothing at all, once every side that
    /// is listed has answered.
    public var foundNothing: Bool {
        guard phase == .loaded else { return false }
        let documents = !showsDocuments || isEmpty
        let files = !showsDrive || (drivePhase == .loaded && drive.isEmpty)
        return documents && files
    }

    public init(workspace: Workspace) {
        self.workspace = workspace
    }

    private var shown: [SearchResult] { order.sorted(results.filter(scope.keeps)) }

    /// Whether anything found says when it was made or changed: only then
    /// can it be put in that order.
    public var hasFacts: Bool { results.contains { $0.facts != nil } }

    /// A search for tags alone: every note that has them, by name.
    public var onlyTags: Bool { query.isEmpty && !tags.isEmpty }

    /// What a search for tags alone found.
    public var tagged: [SearchResult] { onlyTags ? shown : [] }

    /// Documents called something with the words in it: first.
    public var named: [SearchResult] {
        guard !onlyTags else { return [] }
        let wanted = query.lowercased()
        return shown.filter { $0.name.lowercased().contains(wanted) }
    }

    /// Notes with the words in their text, and not in their name.
    public var inText: [SearchResult] {
        guard !onlyTags else { return [] }
        let wanted = query.lowercased()
        return shown.filter { !$0.name.lowercased().contains(wanted) }
    }

    public var isEmpty: Bool { shown.isEmpty }

    /// Search for `text`, its tag tokens split off; an empty one clears
    /// what was found.
    public func run(_ text: String) async {
        asked += 1
        let ticket = asked
        let list = workspace.tagList
        let split = Tags.searchQuery(text, list: list, today: Dates.today())
        let query = split.text.trimmingCharacters(in: .whitespacesAndNewlines)
        let people = workspace.mentionable
        let me = people.first { $0.id == workspace.status?.meId }
        let tags = Tags.withSpans(
            Tags.personFilters(split.tags, list: list, people: people, me: me, agents: workspace.agents),
            spanOf: { Tags.localSpan($0) }
        )
        guard !query.isEmpty || !tags.isEmpty else {
            results = []
            self.query = ""
            self.tags = []
            phase = .idle
            drive = []
            driveMore = 0
            drivePhase = .idle
            driveAsk = nil
            return
        }
        phase = .loading
        let files = workspace.files
        let status = workspace.status
        let facts = await workspace.facts()
        guard ticket == asked else { return }
        // The sections, a private library's among them, never what is in
        // none at the top of the workspace.
        let found = await Task.detached(priority: .userInitiated) {
            files.search(query, in: files.sectionFolders(in: status), tags: tags, facts: facts)
        }.value
        guard ticket == asked else { return }
        self.query = query
        self.tags = tags
        results = found
        phase = .loaded
        // The tags as they were typed: the domain reads whom a name means
        // and when a day begins.
        await searchDrive(DriveSearchAsk(query: query, filters: split.tags.map(DriveFilter.written)), ticket: ticket)
    }

    /// The Drive's part of a search, asked of the domain. The same ask
    /// answered already is not asked again.
    private func searchDrive(_ ask: DriveSearchAsk, ticket: Int) async {
        if ask == driveAsk, drivePhase == .loaded { return }
        let ready = await workspace.drive.ready()
        guard ticket == asked else { return }
        hasDrive = ready
        guard ready else {
            drive = []
            driveMore = 0
            drivePhase = .idle
            driveAsk = nil
            return
        }
        guard workspace.status?.phase != .offline else {
            failDrive(DriveWords.searchOffline)
            return
        }
        if ask != driveAsk { drive = [] }
        driveAsk = ask
        drivePhase = .loading
        do {
            let page = try await workspace.drive.client.search(ask)
            guard ticket == asked else { return }
            drive = page.files
            driveMore = page.more
            drivePhase = .loaded
        } catch {
            guard ticket == asked else { return }
            // Out of reach is the engine's sentence, the offline one.
            failDrive(DriveModel.words(error))
        }
    }

    private func failDrive(_ why: String) {
        drive = []
        driveMore = 0
        driveAsk = nil
        drivePhase = .failed(why)
    }

    /// The Drive's next page, after the files listed. A failure is thrown
    /// for the screen to say.
    public func moreDrive() async throws {
        guard let ask = driveAsk, driveMore > 0, !readingMore else { return }
        readingMore = true
        defer { readingMore = false }
        let ticket = asked
        let page = try await workspace.drive.client.search(ask, after: drive.count)
        guard ticket == asked, ask == driveAsk else { return }
        let held = Set(drive.map(\.id))
        drive += page.files.filter { !held.contains($0.id) }
        driveMore = page.more
    }
}

/// The last few searches of a workspace, kept on this device.
public struct RecentSearches: Sendable {
    public static let kept = 8
    private let key: String
    private nonisolated(unsafe) let defaults: UserDefaults

    public init(wsId: String, defaults: UserDefaults = .standard) {
        key = Self.key(wsId)
        self.defaults = defaults
    }

    private static func key(_ wsId: String) -> String { "recent-searches-\(wsId)" }

    /// A workspace left this device: its searches go too.
    public static func forget(_ wsId: String, in defaults: UserDefaults) {
        defaults.removeObject(forKey: key(wsId))
    }

    public var all: [String] { defaults.stringArray(forKey: key) ?? [] }

    /// `query` was searched for: it goes to the top.
    public func add(_ query: String) {
        let trimmed = query.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !trimmed.isEmpty else { return }
        var list = all.filter { $0.lowercased() != trimmed.lowercased() }
        list.insert(trimmed, at: 0)
        defaults.set(Array(list.prefix(Self.kept)), forKey: key)
    }

    public func clear() {
        defaults.removeObject(forKey: key)
    }
}

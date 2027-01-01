// A workspace's history, as the screens show it: a note's versions, one
// version read back with what putting it back would change, the moments of a
// whole folder, and what was deleted from it. A note's versions are the
// engine's one list: what the domain keeps of the note, with who wrote each,
// and what this iPhone's and other devices' snapshots add to that. Every
// restore is the engine's own write, which keeps what it replaces as one
// more version first; so an undo is one more restore, and history never
// branches. The engine then says `versions-applied`, and every screen of the
// workspace reads its files again.
//
// Each section keeps a store of its own — Library, My files, each thing
// shared — and the workspace's root, which holds them, keeps none. A store is
// called by where its section is: its folder, or, for a shared document's,
// the document's path without its extension. What this iPhone's stores hold
// starts when it joined.

import Foundation
import Observation

/// One version, opened from a note's history — or the last of a deleted
/// document, opened from Recently deleted.
public struct OpenVersion: Hashable, Sendable {
    /// The store that holds it: what reading and restoring it name.
    public let store: String
    /// The document now, workspace-relative: where a restore writes.
    public let path: String
    public let version: VersionAt
    /// What it is called, and whoever made it, as its row said.
    public let label: String?
    public let maker: Maker?
    /// It can be called something: what another device mirrored can't.
    public let nameable: Bool
    /// Set when this is what a deleted document last held.
    public let deleted: DeletedDocument?
}

extension Workspaces {
    /// The version stores of a workspace: Library's, then each other section's.
    public func stores(of workspace: Workspace) -> [String] {
        let library = workspace.libraryStore
        return [library] + versions.map(\.root).filter { $0.hasPrefix(workspace.root + "/") && $0 != library }.sorted()
    }

    /// The stores that keep a folder's moments, for a timeline: Library's,
    /// My files' and each shared folder's. A shared document's history is
    /// its own versions, read from the document.
    public func folderStores(of workspace: Workspace) -> [String] {
        stores(of: workspace).filter { workspace.documentShare(keptIn: $0) == nil }
    }
}

extension Workspace {
    /// The version store of Library, the section everyone has: where its
    /// history is read, and where its restores land.
    public var libraryStore: String { files.absolute(TreeModel.libraryFolder) }

    /// The shared document a store is the history of, when it is one's.
    func documentShare(keptIn store: String) -> SpaceStatus? {
        guard let at = relative(store)?.lowercased() else { return nil }
        return status?.spaces.first { $0.kind == .document && !$0.path.isEmpty && $0.path.lowercased() == at }
    }

    /// What a person calls what a store keeps: Library, My files, or
    /// something shared by its name.
    public func storeName(_ store: String) -> String {
        let at = relative(store) ?? store
        guard !TreeModel.isSectionFolder(at) else { return DocLinks.name(of: at) }
        return status?.spaces.first { $0.path.lowercased() == at.lowercased() }?.name ?? DocLinks.name(of: at)
    }

    /// A store-relative path as a path of this workspace. A shared
    /// document's store holds that document's files alone, by the name its
    /// section calls it: here they are beside each other in the folder it
    /// sits in, under the name it has on this iPhone.
    public func path(_ path: String, in store: String) -> String {
        if let document = documentShare(keptIn: store) { return document.path + HistoryWords.split(path).ext }
        return relative("\(store)/\(path)") ?? path
    }

    /// What `store` is called now, when sync moved its section.
    public func store(_ store: String, after moved: SharesMoved) -> String? {
        relative(store).flatMap(moved.nowItem).map(files.absolute)
    }
}

extension OpenVersion {
    /// The same version where sync moved its document, or nil when it did
    /// not move.
    @MainActor
    public func following(_ moved: SharesMoved, in workspace: Workspace) -> OpenVersion? {
        let path = moved.now(self.path), store = workspace.store(self.store, after: moved)
        guard path != nil || store != nil else { return nil }
        return OpenVersion(
            store: store ?? self.store, path: path ?? self.path, version: version, label: label, maker: maker, nameable: nameable,
            deleted: deleted
        )
    }
}

private func words(_ error: Error) -> String {
    (error as? DoklinError)?.message ?? error.localizedDescription
}

/* ---------- A note's versions ---------- */

extension Workspace {
    /// Every version of the document at `path`, newest first. `here`: only
    /// what this device's own snapshots say, which waits for nobody.
    func versions(of path: String, here: Bool = false) async throws -> FileHistory {
        try await Engine.shared.call("versions_history", ["path": .string(files.absolute(path)), "here": .bool(here)])
    }

    /// What a version of `store` said.
    func read(_ version: VersionAt, in store: String) async throws -> String {
        try await Engine.shared.call("versions_read", ["root": .string(store), "version": version.json])
    }

    /// Call a version something, so it is never thinned out, or nothing
    /// again. `current`: it is the document as it is now.
    func name(_ version: VersionAt, _ name: String?, in store: String, current: Bool = false) async throws {
        try await Engine.shared.run("versions_name", [
            "root": .string(store), "version": version.json, "current": .bool(current), "name": .optional(name),
        ])
    }

    /// Put a version back as the file at `path`, and answer the one it
    /// replaced.
    @discardableResult
    func putBack(_ version: VersionAt, as path: String, in store: String) async throws -> VersionAt? {
        let done: RestoreOutcome = try await Engine.shared.call("versions_restore_file", [
            "root": .string(store), "path": .string(files.absolute(path)), "version": version.json,
        ])
        return done.replaced
    }
}

@MainActor
@Observable
public final class NoteHistory {
    public let workspace: Workspace
    /// The note, workspace-relative.
    public let path: String
    public private(set) var history: FileHistory?
    /// The list is all there is, and not this device's part of it.
    public private(set) var whole = false
    public private(set) var phase: LoadPhase = .idle
    private var asked = 0

    /// How long the whole list may take before this device's part of it
    /// shows (`PATIENCE_MS`, src/HistoryRail.tsx).
    private static let patience: Duration = .milliseconds(600)

    public init(workspace: Workspace, path: String) {
        self.workspace = workspace
        self.path = path
    }

    public var versions: [FileVersion] { history?.versions ?? [] }

    /// Nobody is named in the whole list: one device's own.
    public var plain: Bool { versions.allSatisfy { $0.by == nil && $0.device == versions[0].device } }

    /// Read the versions. An answer that is nearly always there at once is
    /// never a list that jumps: this device's own show only where the
    /// domain takes long.
    public func load() async {
        asked += 1
        let ask = asked
        if history == nil { phase = .loading }
        let early = Task {
            try await Task.sleep(for: Self.patience)
            let here = try await workspace.versions(of: path, here: true)
            guard ask == asked, history == nil, !Task.isCancelled else { return }
            history = here
            phase = .loaded
        }
        defer { early.cancel() }
        do {
            let read = try await workspace.versions(of: path)
            guard ask == asked else { return }
            history = read
            whole = true
            phase = .loaded
        } catch {
            guard ask == asked else { return }
            phase = .failed(words(error))
        }
    }

    /// A version, to read.
    public func open(_ version: FileVersion) -> OpenVersion? {
        history.map {
            OpenVersion(
                store: $0.root, path: path, version: version.at, label: version.label, maker: workspace.maker(version.by),
                nameable: version.source != .cloud, deleted: nil
            )
        }
    }

    /// Call a version something, or ("") nothing again.
    public func name(_ version: FileVersion, _ label: String) async throws {
        guard let store = history?.root else { return }
        let label = label.trimmingCharacters(in: .whitespacesAndNewlines)
        try await workspace.name(version.at, label.isEmpty ? nil : label, in: store, current: version.current)
        await load()
    }
}

/* ---------- One version, read back ---------- */

/// What putting a version back would change.
public struct Comparison: Equatable, Sendable {
    public enum Found: Equatable, Sendable {
        /// The document says the same now.
        case same
        /// Only what a note doesn't show differs, such as its comments.
        case unseen
        case marked
        /// The two are too far apart to compare.
        case tooMany
    }

    public let found: Found
    /// The note's blocks, with what differs marked in them.
    public let changes: VersionChanges?
    /// The note as it is now, where what is above its blocks differs: its
    /// tags, mostly.
    public let head: String?

    /// `then` held to `now`, both as they are in the file.
    static func between(_ then: String, _ now: String) -> Comparison {
        guard then != now else { return Comparison(found: .same, changes: nil, head: nil) }
        let was = MarkdownDocument.parse(CriticMarkup.stripComments(then)), isNow = MarkdownDocument.parse(CriticMarkup.stripComments(now))
        let block = { (note: MarkdownDocument) in note.frontmatter?.trimmingCharacters(in: .whitespacesAndNewlines) ?? "" }
        let head = block(was) == block(isNow) ? nil : now
        guard let changes = VersionChanges.between(was, isNow) else { return Comparison(found: .tooMany, changes: nil, head: head) }
        let marked = !changes.isEmpty
        return Comparison(found: marked || head != nil ? .marked : .unseen, changes: marked ? changes : nil, head: head)
    }
}

@MainActor
@Observable
public final class VersionReader {
    public let workspace: Workspace
    public let opened: OpenVersion
    /// What the version is called now.
    public private(set) var label: String?
    /// What the version says.
    public private(set) var text: String?
    /// A note's version, read into blocks, its comments left out: the
    /// threads are the note's, not the version's.
    public private(set) var document: MarkdownDocument?
    public private(set) var phase: LoadPhase = .idle
    /// What putting it back would change in the note as it is now; nil
    /// until that is known, and for what has no note now to hold it to.
    public private(set) var comparison: Comparison?
    private var compared = 0

    public init(workspace: Workspace, opened: OpenVersion) {
        self.workspace = workspace
        self.opened = opened
        label = opened.label
    }

    public var kind: FileKind { FileKind.of(opened.path) }

    /// Read it, and hold it to the note as it is now.
    public func load() async {
        guard text == nil else { return }
        phase = .loading
        do {
            let read = try await workspace.read(opened.version, in: opened.store)
            text = read
            if kind == .markdown { document = MarkdownDocument.parse(CriticMarkup.stripComments(read)) }
            phase = .loaded
            await compare()
        } catch {
            phase = .failed(words(error))
        }
    }

    /// Hold it to the note as it is now: again when the note changes.
    public func compare() async {
        guard opened.deleted == nil, let text, let now = try? workspace.files.text(opened.path) else { return }
        compared += 1
        let asked = compared
        // An html page is shown as it was: there is no note to mark.
        let found: Comparison? = kind == .markdown
            ? await Task.detached(priority: .userInitiated) { Comparison.between(text, now) }.value
            : text == now ? Comparison(found: .same, changes: nil, head: nil) : nil
        if asked == compared { comparison = found }
    }

    /// Put this version back as the note. Answers what to say of it, and
    /// the version it replaced, which takes the restore back.
    public func restore(_ dates: HistoryDates) async throws -> (words: String, replaced: VersionAt?) {
        let before = await workspace.facts(of: opened.path)
        let replaced = try await workspace.putBack(opened.version, as: opened.path, in: opened.store)
        let did = HistoryWords.restored(opened.version.ts, by: opened.maker, dates)
        return (replaced == nil ? did : "\(did) \(HistoryWords.stillThere(workspace.maker(before?.editedBy)))", replaced)
    }

    /// Take a restore back: put back the version it replaced.
    public static func undo(_ replaced: VersionAt, of opened: OpenVersion, in workspace: Workspace) async throws {
        try await workspace.putBack(replaced, as: opened.path, in: opened.store)
    }

    /// Call it something, or ("") nothing again.
    public func name(_ label: String) async throws {
        let label = label.trimmingCharacters(in: .whitespacesAndNewlines)
        try await workspace.name(opened.version, label.isEmpty ? nil : label, in: opened.store)
        self.label = label.isEmpty ? nil : label
    }

    /// Write this version out beside the note as a note of its own, and
    /// answer its path.
    public func copy(_ dates: HistoryDates) async throws -> String {
        guard let text else { throw DoklinError("That version is still being read.") }
        var target = dates.copyName(of: opened.path, ts: opened.version.ts)
        for n in 2..<50 where workspace.files.exists(target) {
            target = dates.copyName(of: opened.path, ts: opened.version.ts, n: n)
        }
        let changed = try workspace.files.write(target, Data(text.utf8))
        await workspace.wrote(changed)
        return target
    }
}

/* ---------- The moments of a folder ---------- */

@MainActor
@Observable
public final class WorkspaceTimeline {
    public let workspace: Workspace
    /// The store being looked at: Library's, or another section's.
    public private(set) var store: String
    public private(set) var moments: [SnapshotMeta] = []
    public private(set) var phase: LoadPhase = .idle

    public init(workspace: Workspace, store: String) {
        self.workspace = workspace
        self.store = store
    }

    public func load() async {
        let asked = store
        if moments.isEmpty { phase = .loading }
        do {
            let read: [SnapshotMeta] = try await Engine.shared.call("versions_snapshots", ["root": .string(asked)])
            // Another folder was picked while this one was read: its own
            // load answers for it.
            guard asked == store else { return }
            moments = read
            phase = .loaded
        } catch {
            guard asked == store else { return }
            moments = []
            phase = .failed(words(error))
        }
    }

    /// Look at another store's moments.
    public func show(_ store: String) async {
        guard store != self.store else { return }
        self.store = store
        moments = []
        await load()
    }
}

/// One moment of a folder: what restoring it would change, and the restore.
@MainActor
@Observable
public final class MomentPlan {
    public let workspace: Workspace
    public let store: String
    public let moment: SnapshotMeta
    public private(set) var rows: [PlanRow] = []
    /// The rows a restore of the selected ones takes: every one, to begin with.
    public private(set) var ticked: Set<String> = []
    public private(set) var phase: LoadPhase = .idle

    public init(workspace: Workspace, store: String, moment: SnapshotMeta) {
        self.workspace = workspace
        self.store = store
        self.moment = moment
    }

    /// Compare the moment with the folder now.
    public func load() async {
        if rows.isEmpty { phase = .loading }
        do {
            let diff: SnapshotDiff = try await Engine.shared.call(
                "versions_snapshot_diff", ["root": .string(store), "ts": .int(moment.ts)]
            )
            rows = PlanRow.plan(diff)
            ticked = Set(rows.map(\.path))
            phase = .loaded
        } catch {
            phase = .failed(words(error))
        }
    }

    public func toggle(_ path: String) {
        if ticked.contains(path) { ticked.remove(path) } else { ticked.insert(path) }
    }

    /// The rows a restore takes: every one, or the ticked ones.
    public func scope(all: Bool) -> [PlanRow] {
        all ? rows : rows.filter { ticked.contains($0.path) }
    }

    /// The question to confirm a restore with, in real counts.
    public func question(all: Bool) -> String {
        let rows = scope(all: all)
        return HistoryWords.restoreQuestion(
            write: rows.filter { $0.kind == .changes }.count,
            back: rows.filter { $0.kind == .comesBack }.count,
            remove: rows.filter { $0.kind == .isRemoved }.count
        )
    }

    /// Whether a restore would remove anything — which a phone cannot put in a Trash.
    public func removes(all: Bool) -> Bool {
        scope(all: all).contains { $0.kind == .isRemoved }
    }

    /// Restore every file, or the ticked ones. Answers what it did and the
    /// paths it was asked about. "Every file" names none to the engine: the
    /// moment is the intent, and the folder may have moved on since.
    public func restore(all: Bool) async throws -> (report: RestoreReport, paths: [String]) {
        let paths = scope(all: all).map(\.path)
        let report: RestoreReport = try await Engine.shared.call("versions_restore_snapshot", [
            "root": .string(store),
            "ts": .int(moment.ts),
            "paths": all ? .null : .strings(paths),
        ])
        await Self.keep(report, store: store)
        await load()
        return (report, paths)
    }

    /// Take a restore back: restore the moment it kept first, for the paths
    /// it was asked about and no others — an undo tapped later must not
    /// remove what reached the folder since, another person's note say.
    public static func undo(_ report: RestoreReport, paths: [String], store: String) async throws {
        guard let before = report.preRestoreTs, !paths.isEmpty else { return }
        let undone: RestoreReport = try await Engine.shared.call("versions_restore_snapshot", [
            "root": .string(store),
            "ts": .int(before),
            "paths": .strings(paths),
        ])
        await keep(undone, store: store)
    }

    /// A restore that removed files keeps the moment before it for good. A
    /// Mac's restore moves them to the Trash; this iPhone's removes them,
    /// and that moment is then their only copy — which the thinning would
    /// drop for the restore's own once the hour is out.
    private static func keep(_ report: RestoreReport, store: String) async {
        guard report.trashed > 0, let before = report.preRestoreTs else { return }
        // The restore has landed either way: a moment that could not be
        // pinned is still kept as long as the thinning keeps it.
        try? await Engine.shared.run("versions_set_pinned", ["root": .string(store), "ts": .int(before), "pinned": true])
    }
}

/* ---------- Recently deleted ---------- */

@MainActor
@Observable
public final class RecentlyDeleted {
    public let workspace: Workspace
    /// Across the workspace's sections, the most recently seen first.
    public private(set) var documents: [DeletedDocument] = []
    public private(set) var phase: LoadPhase = .idle
    /// The private libraries left with nobody, for the superadmin: theirs
    /// to take over. Asked of the domain, since nothing of one is on any
    /// device.
    public private(set) var unowned: [UnownedLibrary] = []

    public init(workspace: Workspace) {
        self.workspace = workspace
    }

    /// Ask the domain for the libraries left with nobody, where this person
    /// takes one over. Unreachable, what was last heard stands until it can
    /// be asked again.
    public func loadUnowned() async {
        guard workspace.recoversLibraries else {
            unowned = []
            return
        }
        if let listed = try? await workspace.unownedLibraries() { unowned = listed }
    }

    /// Take one of them over. Taken or not, the list is what the domain now
    /// says.
    public func takeOver(_ library: UnownedLibrary) async throws {
        do {
            try await workspace.takeOver(library)
        } catch {
            await loadUnowned()
            throw error
        }
        await loadUnowned()
    }

    /// Read what every store of the workspace holds that its folders do not.
    public func load(stores: [String]) async {
        if documents.isEmpty { phase = .loading }
        var found: [DeletedDocument] = []
        var problem: String?
        var read = 0
        for store in stores {
            do {
                let files: [DeletedFile] = try await Engine.shared.call("versions_deleted", ["root": .string(store)])
                found += DeletedDocument.group(files, store: store)
                read += 1
            } catch {
                problem = problem ?? words(error)
            }
        }
        documents = found.sorted { $0.lastSeenMs > $1.lastSeenMs }
        phase = read == 0 ? .failed(problem ?? "This workspace has no history on this iPhone yet.") : .loaded
    }

    /// Where it was, in words: its folder, which starts with its section.
    public func place(of document: DeletedDocument) -> String {
        DocLinks.directory(of: workspace.path(document.primary.path, in: document.store))
    }

    /// Its last version, to read.
    public func open(_ document: DeletedDocument) -> OpenVersion {
        let file = document.primary
        return OpenVersion(
            store: document.store, path: workspace.path(file.path, in: document.store), version: file.at, label: nil, maker: nil,
            nameable: false, deleted: document
        )
    }
}

extension DeletedDocument {
    /// Bring every file of it back, where it was or beside it, and answer the
    /// workspace-relative path it opens as now.
    @MainActor
    public func bringBack(in workspace: Workspace) async throws -> String {
        let store = store
        let targets = targets(at: { workspace.files.absolute(workspace.path($0, in: store)) }) {
            FileManager.default.fileExists(atPath: $0)
        }
        // The sidecar and the view first, as a save writes the sidecar: the
        // note on disk always finds the records it uses (`restore`,
        // src/RecentlyDeleted.tsx — change both).
        let sidecarFirst = targets.filter { DocLinks.partSuffix(of: $0.path) != nil }
            + targets.filter { DocLinks.partSuffix(of: $0.path) == nil }
        for (file, path) in sidecarFirst {
            try await Engine.shared.run("versions_restore_file", [
                "root": .string(store), "path": .string(path), "version": file.at.json,
            ])
        }
        return targets.first.flatMap { workspace.relative($0.path) } ?? primary.path
    }
}

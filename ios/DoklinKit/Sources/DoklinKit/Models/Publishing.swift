// Publishing: a document given an address on the domain that anyone with
// the link can read. Only a document has a page, and it lives as long as the
// document: deleting it stops the page. Nothing is pushed — the worker draws
// the page from the synced files when it is asked for — so publishing is an
// entry in the workspace's public map, which the engine queues and syncs
// like a file (`cloud_publish`, `cloud_unpublish`, `cloud_set_root`). What
// this device believes is public is `CloudStatus.public`; an owner can also
// ask the domain for every page, the ones in sections this person is not in
// included (`cloud_pages`), and take any of them down.
//
// The words are the Mac's (src/cloud.ts, LiveChip.tsx, PublishedPages.tsx).

import Foundation
import Observation

/// Where a document's own page stands.
public enum PageState: Equatable, Sendable {
    /// No page of its own.
    case unpublished
    /// Up to date.
    case live
    /// Changes from here are still on their way.
    case updating
    /// Sync has stopped short of the page, so it keeps what it had.
    case stale
    /// The domain doesn't take this device's sign-in, so it can't update
    /// the page.
    case offline

    /// What the page is, in a word or two: the Mac's Live chip.
    public var label: String {
        switch self {
        case .unpublished: return "Publish"
        case .live: return "Live"
        case .updating: return "Updating"
        case .stale: return "Not updating"
        case .offline: return "Page offline"
        }
    }

    /// How a page in this state is, after the document's name.
    public var heading: String {
        switch self {
        case .unpublished: return "isn’t published"
        case .live: return "is live"
        case .updating: return "is updating"
        case .stale: return "isn’t updating"
        case .offline: return "is offline"
        }
    }
}

public enum Publishing {
    /// The address of a page of its own: its slug under the domain.
    public static func url(of page: PublicPage, in status: CloudStatus) -> String {
        "\(status.endpoint)/\(page.slug)"
    }

    /// The page published for exactly this document.
    public static func page(for rel: String, in status: CloudStatus) -> PublicPage? {
        status.public.first { $0.path == rel }
    }

    /// Where a document's own page stands. `pending`: it changed here since
    /// the last sync.
    public static func state(of page: PublicPage?, in status: CloudStatus?, pending: Bool) -> PageState {
        guard let status, let page else { return .unpublished }
        if status.phase == .revoked { return .offline }
        // New documents held for a yes hold nothing else: edits go out.
        if status.phase != .idle, status.phase != .syncing, status.phase != .pendingAdds { return .stale }
        return pending ? .updating : .live
    }

    /// Why a page is in the state it is, in a sentence; nil for one that is
    /// simply live.
    public static func reason(_ state: PageState, in status: CloudStatus, now: Int) -> String? {
        switch state {
        case .unpublished, .live: return nil
        case .updating: return "Your latest changes appear once synced."
        case .offline:
            return "\(status.domain) doesn’t accept this iPhone’s sign-in, so it can’t update the page."
        case .stale:
            switch status.phase {
            case .offline:
                let synced = status.lastSyncMs.map { "synced \(Clock.ago($0, now: now))" } ?? "not synced yet"
                return "Offline, so the page keeps what it had (\(synced))."
            case .paused: return "Sync is paused, so the page keeps what it had."
            case .pendingDeletes: return "Sync is holding a deletion for your go, and the page waits with it."
            case .workerOutdated: return "\(status.domain) needs a worker update before the page changes again."
            case .appOutdated: return "\(status.domain) turns this Doklin away until it is updated, so the page keeps what it had."
            case .limited: return "Today’s Cloudflare requests are used up, so the page keeps what it had."
            default: return "Sync stopped: \(status.error ?? "an error")."
            }
        }
    }


    /// What a page is called in a list: its title, else its document's name.
    public static func name(of page: PublicPage) -> String {
        if let title = page.title?.trimmingCharacters(in: .whitespacesAndNewlines), !title.isEmpty { return title }
        return DocLinks.stem(of: DocLinks.name(of: page.path))
    }

    /// The pages a delete of `path` stops: a page lives as long as its
    /// document, so the document's own (either of its versions), or every
    /// one under a folder — src/App.tsx `pagesGoing`, change both.
    public static func pagesGoing(_ path: String, folder: Bool, in status: CloudStatus) -> [PublicPage] {
        let stem = DocLinks.stem(of: path).lowercased()
        return status.public.filter { page in
            folder ? page.path.utf16.starts(with: (path + "/").utf16) : DocLinks.stem(of: page.path).lowercased() == stem
        }
    }

    /// What a delete asked first says of the pages it stops, in a sentence;
    /// nil when it stops none — the Mac's words (src/App.tsx `pagesGoingLine`).
    public static func pagesGoingLine(_ going: [PublicPage], in status: CloudStatus) -> String? {
        guard let first = going.first else { return nil }
        return going.count == 1
            ? "The public page at \(status.domain)/\(first.slug) stops working."
            : "\(going.count) public pages in it stop working."
    }

    /// Who published it and when, for this device: "Published 3 min ago by
    /// you" — `me` is the person this device works as, so a page published
    /// from their other device reads as theirs too.
    public static func byline(of page: PublicPage, in status: CloudStatus, now: Int) -> String {
        let ago = Clock.ago(page.at, now: now)
        if !page.by.isEmpty, page.by != status.me { return "Published by \(page.by) · \(ago)" }
        return "Published \(ago) by you"
    }

    /// The sub-line of a page in Published pages.
    public static func detail(of page: PublicPage, now: Int) -> String {
        let parts = [page.path, "/\(page.slug)", page.by.isEmpty ? "someone" : page.by]
        return (parts + [Clock.ago(page.at, now: now)]).joined(separator: " · ")
    }

    /// What a typed address is sent as: trimmed and lowercased, as the
    /// engine reads it, or nil for a random one.
    public static func slug(typed: String) -> String? {
        let slug = typed.trimmingCharacters(in: .whitespacesAndNewlines).lowercased()
        return slug.isEmpty ? nil : slug
    }

    /* ---------- Addresses ---------- */

    /// What an address may be, and the ones the worker's own routes speak
    /// for — `app` is the browser version's: the rule src/cloud.ts, the
    /// engine (manifest.rs) and the worker (layout.ts) check — change all four.
    private static let slugGrammar = try! NSRegularExpression(pattern: "\\A[a-z0-9][a-z0-9-]{2,63}\\z")
    static let reservedSlugs: Set<String> = ["api", "__web", "raw", "og.png", "robots.txt", "favicon.ico", "apple-touch-icon.png", "join", "app"]

    /// Why a typed address cannot be one, in a sentence; nil when it can.
    /// The engine refuses the same, in its own words.
    public static func slugProblem(_ typed: String) -> String? {
        let slug = slug(typed: typed) ?? ""
        if slugGrammar.firstMatch(in: slug, range: NSRange(location: 0, length: (slug as NSString).length)) == nil {
            return "An address is 3 to 64 characters: lowercase letters, digits and dashes, starting with a letter or digit."
        }
        if reservedSlugs.contains(slug) { return "“\(slug)” is taken by the site itself." }
        return nil
    }
}

/* ---------- Asking the engine ---------- */

extension Workspace {
    /// Publish a document. `slug` nil keeps its address, or picks a random
    /// one for a new page; a page already public at another address moves
    /// to this one, keeping its title and description. Works offline: the
    /// engine sends it with the next sync. Answers the address's slug.
    @discardableResult
    public func publish(_ path: String, slug: String?) async throws -> String {
        try await Engine.shared.call("cloud_publish", ["path": .string(files.absolute(path)), "slug": .optional(slug)])
    }

    /// Stop a page: its address stops working.
    public func unpublish(_ slug: String) async throws {
        try await Engine.shared.run("cloud_unpublish", ["root": .string(root), "slug": .string(slug)])
    }

    /// Make a page the one the domain's own address shows, or with nil have none.
    public func useAsHomePage(_ slug: String?) async throws {
        try await Engine.shared.run("cloud_set_root", ["root": .string(root), "slug": .optional(slug)])
    }

    /// Whether this device's person may publish here: anyone who may work.
    public var mayPublish: Bool { may("work") }

    /// Whether a file changed on this iPhone since the last sync — so its
    /// page has yet to catch up.
    public func changedSinceSync(_ path: String) -> Bool {
        guard let modified = (try? FileManager.default.attributesOfItem(atPath: files.absolute(path)))?[.modificationDate] as? Date
        else { return false }
        return Int(modified.timeIntervalSince1970 * 1000) > (status?.lastSyncMs ?? 0)
    }
}

/// Every page on the domain, for whoever may see them all: an owner sees
/// what was published from sections they are not in, and can take it down.
@MainActor
@Observable
public final class EveryPageModel {
    public let workspace: Workspace
    /// The pages from sections this person is not in.
    public private(set) var elsewhere: [EveryPage] = []
    public private(set) var truncated = false
    /// Why the domain could not be asked, in its words.
    public private(set) var problem: String?

    public init(workspace: Workspace) {
        self.workspace = workspace
    }

    /// Whether this person may see every page: known to, not merely not
    /// yet known not to — the domain refuses anyone else.
    public var seesAll: Bool { workspace.status?.can.contains("pages.manage") == true }

    public func load() async {
        guard seesAll else { return }
        do {
            let every: EveryPages = try await Engine.shared.call("cloud_pages", ["root": .string(workspace.root)])
            let mine = Set(workspace.status?.public.map(\.slug) ?? [])
            elsewhere = every.pages.filter { !$0.shared && !mine.contains($0.slug) }
            truncated = every.truncated
            problem = nil
        } catch {
            problem = (error as? DoklinError)?.message ?? error.localizedDescription
        }
    }

    /// Take a page down from the domain, wherever it was published from.
    public func takeDown(_ slug: String) async throws {
        try await Engine.shared.run("cloud_page_take_down", ["root": .string(workspace.root), "slug": .string(slug)])
        await load()
    }

    public func url(of page: EveryPage) -> String {
        "\(workspace.status?.endpoint ?? "")/\(page.slug)"
    }
}

// This device's workspaces: what the engine says about them, kept current
// by its events, and the few things done to them as a whole — join, leave,
// sync. The phone is a device of its person's, like a Mac: it holds every
// workspace it joined as files of its own (`Workspace`), and the engine keeps
// them in step in the background.

import DoklinPush
import Foundation
import Observation

/// A page a followed link asked to see: the screens of its workspace open it.
public struct Opening: Identifiable, Equatable, Sendable {
    public let id = UUID()
    public let root: String
    /// Workspace-relative.
    public let path: String
}

/// A Drive file a followed link asked to see (docs/drive.md, *Links*):
/// the screens of its workspace show the Drive and open it there. `space`
/// is the section the link says ("" Library), `version` what it pins.
public struct DriveOpening: Identifiable, Equatable, Sendable {
    public let id = UUID()
    public let root: String
    public let space: String
    public let file: String
    public let version: Int?
}

/// A followed link whose page is not on this device yet: its workspace's
/// screens show it on its way, and it opens by itself when sync brings it —
/// or, after a while, says why it can't (`cloud_await_link`).
public struct Arriving: Identifiable, Equatable, Sendable {
    public let id = UUID()
    public let root: String
    public let url: URL
    /// Why it never came, as a sentence, once the wait is over.
    public var problem: String?
}

/// What a person was just told in one workspace (`cloud-notified`): the
/// notifications no screen of this device has shown yet, newest first.
public struct News: Identifiable, Equatable, Sendable {
    public let id = UUID()
    public let root: String
    public let items: [CloudNotification]

    public static func == (a: News, b: News) -> Bool { a.id == b.id }
}

/// A banner of this device's that was chosen: its workspace's screens open
/// what the notification is about.
public struct Chosen: Identifiable, Equatable, Sendable {
    public let id = UUID()
    public let root: String
    /// The notification's id.
    public let notification: String
}

/// Something sync said that a person should read once.
public struct Notice: Identifiable, Equatable, Sendable {
    public let id = UUID()
    public let root: String
    public let text: String
    /// A workspace-relative file it is about, to open from the notice.
    public let path: String?
}

@MainActor
@Observable
public final class Workspaces {
    /// Every connected workspace, as the engine last said.
    public private(set) var statuses: [CloudStatus] = []
    /// The domains whose worker turns this app away (`app-outdated`): a
    /// release marked mandatory. The app covers itself until it is updated.
    public var turnedAwayBy: [String] {
        statuses.filter { $0.phase == .appOutdated }.map(\.domain).reduce(into: []) { domains, domain in
            if !domains.contains(domain) { domains.append(domain) }
        }
    }
    /// Every version store, as the engine last said.
    public private(set) var versions: [VersionsStatus] = []
    /// The root of the workspace being looked at.
    public private(set) var selected: String?
    /// Set once the engine has answered for the first time.
    public private(set) var ready = false
    /// Why the engine could not start, as a sentence. Nothing works then.
    public private(set) var failure: String?
    /// A join's download, while one runs.
    public private(set) var joining: CloudProgress?
    /// What sync said that a person should see; the view shows the first.
    public private(set) var notices: [Notice] = []
    /// A workspace taken off this device, until the person has read so.
    public private(set) var removed: Removed?
    /// The page a followed link asked to see, until its workspace has opened it.
    public private(set) var opening: Opening?
    /// The Drive file a followed link asked to see, until its workspace has
    /// opened it.
    public private(set) var openingDrive: DriveOpening?
    /// Why a followed link opened nothing, as a sentence — when there is no
    /// workspace on this device to show it in.
    public private(set) var linkProblem: String?
    /// A followed link whose page is still on its way here.
    public private(set) var arrivingPage: Arriving?
    /// What this person has read on this device (Recent's dots).
    public private(set) var seen: SeenStore?
    /// What a person calls this device in a sentence: `iPhone`, `iPad`
    /// (`EngineSetup.deviceKind`).
    public private(set) var kind = "iPhone"
    /// Where the engine keeps its own files (`EngineSetup.dataDirectory`):
    /// the Drive's uploads are copied in beside them (`DriveStaging`).
    @ObservationIgnored public private(set) var dataDirectory: URL?
    /// The first worker a new private library is offered on: the worker's
    /// `LIBRARIES_FROM` (cloud-worker/src/version.ts), which the engine
    /// carries (`libraries_from`). Nil until it has said, and none is
    /// offered before.
    public internal(set) var librariesFrom: Int?
    /// The last question about many new documents, by workspace root, until
    /// it is answered. Shown only while the workspace's phase asks it.
    public private(set) var adds: [String: CloudPendingAdds] = [:]
    /// What this person was just told, until a screen has said it
    /// (`cloud-notified`).
    public private(set) var news: News?
    /// The workspace whose Notifications list was asked for from outside
    /// its own screens, until they show it.
    public private(set) var listing: String?
    /// A banner that was chosen, until its workspace's screens have opened
    /// what it is about.
    public private(set) var chosen: Chosen?

    @ObservationIgnored private var open: [String: Workspace] = [:]
    /// The numbers of the newest status lists heard.
    @ObservationIgnored private var heardStatuses: UInt64 = 0
    @ObservationIgnored private var heardVersions: UInt64 = 0
    @ObservationIgnored private let remembered: UserDefaults
    /// A sign-in a line bought whose download has not finished: the line's
    /// code works once, so trying again downloads with this rather than
    /// asking for a new line. Held in memory only.
    @ObservationIgnored private var bought: (endpoint: String, code: String, redeemed: Redeemed)?
    @ObservationIgnored private var starting = false
    /// Those waiting for the engine's first answer (`answered`).
    @ObservationIgnored private var waiters: [CheckedContinuation<Void, Never>] = []
    /// What is shared that this person is giving up here — leaving it, or
    /// deleting it for everyone — as `<root>/<path>` lowercased: when one
    /// goes, that is no news to them.
    @ObservationIgnored private var givenUp: Set<String> = []
    /// Whether the app is on screen: the workspace selected then is the one
    /// the engine polls for most often.
    @ObservationIgnored private var onScreen = true
    /// What the engine was last told about that, so it is told once.
    @ObservationIgnored private var told: (folder: String?, focused: Bool)?
    /// What this app and its notification extension tell each other; none
    /// in a test.
    @ObservationIgnored private let shared: PushShared?
    /// The unread counts last written there, so they are written when they
    /// change. Forgotten when the app comes back in front: a notification may
    /// have written its own meanwhile.
    @ObservationIgnored private var keptUnread: [String: Int]?
    /// What came from Apple while the app was in front, by id: no banner
    /// said those, whatever the extension wrote down.
    @ObservationIgnored private var cameInFront: Set<String> = []
    /// What the engine named that a banner had already said, by id, kept in
    /// case that banner was never shown after all (`arrived`).
    @ObservationIgnored private var heldBack: [String: (root: String, item: CloudNotification)] = [:]
    /// The banners iOS still shows of this app's notifications; none in a
    /// test that brings none. (`banners()` is another thing: the switch.)
    @ObservationIgnored private let shownBanners: (any PushBanners)?
    /// What each workspace's status said of its person's notifications when
    /// its banners were last looked at, by workspace id. Forgotten when the
    /// app comes back in front: banners may have come meanwhile.
    @ObservationIgnored private var settled: [String: CloudUnread] = [:]
    /// The banners are being looked at.
    @ObservationIgnored private var settling = false

    public init(
        remembered: UserDefaults = .standard, seen: SeenStore? = nil, shared: PushShared? = nil, banners: (any PushBanners)? = nil
    ) {
        self.remembered = remembered
        self.seen = seen
        self.shared = shared
        shownBanners = banners
    }

    /// How long a chosen banner waits for what it is about to arrive. (A
    /// followed link's page is the engine's to wait for: `cloud_await_link`.)
    public nonisolated static let arrivalWait: TimeInterval = 30

    /// How long a banner counts as having said its notification: the engine
    /// names what is new at its next poll, and never again after that.
    nonisolated static let saidFor: TimeInterval = 7 * 24 * 3600

    /* ---------- Starting ---------- */

    /// Start the engine and listen to it, once: a second call changes nothing.
    public func start(_ setup: EngineSetup) {
        guard !starting else { return }
        starting = true
        kind = setup.deviceKind
        dataDirectory = setup.dataDirectory
        if seen == nil { seen = SeenStore(file: setup.dataDirectory.appendingPathComponent("seen.json")) }
        shared?.forget(before: Date().addingTimeInterval(-Self.saidFor))
        let events = Engine.shared.events()
        Task { [weak self] in
            for await event in events {
                self?.hear(event)
            }
        }
        do {
            try Engine.shared.start(setup)
        } catch {
            failure = (error as? DoklinError)?.message ?? error.localizedDescription
            isReady()
            return
        }
        Task {
            librariesFrom = try? await Engine.shared.call("libraries_from", as: Int.self)
            await refresh()
            await followLayoutMoved()
            // Every connected workspace has a history of its own here.
            try? await Engine.shared.run("versions_reconcile")
            isReady()
            await focus()
            await sweepDriveCopies()
        }
    }

    /// Let go of every Drive upload's copy that no workspace's uploads name
    /// any more: one left by an upload that ended while the app was closed.
    private func sweepDriveCopies() async {
        guard let dataDirectory else { return }
        var kept: [String] = []
        for status in statuses {
            guard let jobs = try? await DriveClient(root: status.root).uploads() else { return }
            kept += jobs.map(\.path)
        }
        DriveStaging.sweep(keeping: kept, in: dataDirectory)
    }

    /// The engine has answered, or could not start: whoever waited goes on.
    private func isReady() {
        ready = true
        for waiter in waiters { waiter.resume() }
        waiters = []
    }

    /// Returns once the engine has answered for the first time (`ready`):
    /// at once when it has, and otherwise when it does. What launched the
    /// app — a link, a banner — waits here for the model it is shown in.
    private func answered() async {
        if ready { return }
        await withCheckedContinuation { waiters.append($0) }
    }

    /// Ask the engine for its whole model again.
    public func refresh() async {
        if let list: StatusList<CloudStatus> = try? await Engine.shared.call("cloud_status") { heard(list) }
        if let list: StatusList<VersionsStatus> = try? await Engine.shared.call("versions_status") { heard(list) }
    }

    /// The workspaces, unless a list taken after this one was heard first.
    func heard(_ list: StatusList<CloudStatus>) {
        guard list.seq >= heardStatuses else { return }
        heardStatuses = list.seq
        take(list.all)
    }

    /// The version stores, unless a list taken after this one was heard first.
    func heard(_ list: StatusList<VersionsStatus>) {
        guard list.seq >= heardVersions else { return }
        heardVersions = list.seq
        versions = list.all
    }

    /// The engine's whole model, as it last said it.
    func take(_ all: [CloudStatus]) {
        statuses = all
        keepUnread()
        settleBanners()
        defer { Task { await focus() } }
        if let selected, let status = all.first(where: { $0.root == selected }) {
            // By id, not by path: iOS moves the app's folder between launches.
            remembered.set(status.wsId, forKey: Self.selectedKey)
            return
        }
        let wanted = remembered.string(forKey: Self.selectedKey)
        selected = (all.first { $0.wsId == wanted } ?? all.first)?.root
    }

    private static let selectedKey = "selected-workspace"

    /* ---------- ONE-TIME: from Private and Restricted ----------
       To be deleted with the engine's `from_library`
       (engine/src/cloud/layout.rs). A workspace laid out by the build before
       sharing in place has its `Private/` renamed `My files/` and what was
       under `Restricted/` moved under `Shared with me/` as the engine
       starts. What this iPhone keeps about paths in it — the folders open in
       its tree, what was read of a file with no id yet — follows, by the
       same rule (`Sections.fromLibraryLayout`), before any screen reads it. */

    private func followLayoutMoved() async {
        guard let roots: [String] = try? await Engine.shared.call("cloud_layout_moved") else { return }
        for root in roots {
            guard let wsId = status(root)?.wsId else { continue }
            TreeModel.moveFromLibraryLayout(wsId, in: remembered)
            seen?.moveFromLibraryLayout(wsId)
        }
    }

    /* ---------- Looking at one ---------- */

    public func status(_ root: String) -> CloudStatus? {
        statuses.first { $0.root == root }
    }

    /// The workspace at `root`, made on first use.
    public func workspace(_ root: String) -> Workspace {
        if let made = open[root] { return made }
        let made = Workspace(root: root, device: self)
        open[root] = made
        return made
    }

    /// The workspace being looked at.
    public var current: Workspace? { selected.map(workspace) }

    public func select(_ root: String) {
        selected = root
        if let status = status(root) { remembered.set(status.wsId, forKey: Self.selectedKey) }
        Task { await focus() }
    }

    /* ---------- Links ---------- */

    /// A link to a page (engine/src/cloud/link.rs), handed to the app by iOS
    /// — straight from doklin.cc, or by the page there as `doklin://open#…`.
    /// Its workspace is shown and opens the page (`opening`), or the person
    /// is told why it can't be (`linkProblem`). A link that launched the app
    /// waits for the engine first. A link to a Drive file (`target.drive`)
    /// is handed to its workspace's Drive instead (`openingDrive`).
    ///
    /// A page this device holds opens at once, whatever sync is busy with:
    /// the engine finds it in what it last wrote down. One another device
    /// made a moment ago may not be here yet: then its workspace shows it on
    /// its way (`arriving`) while the engine waits for it
    /// (`cloud_await_link`), and it opens the moment sync brings it — or the
    /// engine's sentence says why not, which never tells a deleted page from
    /// one in a folder this person is not in: a link is an address, never
    /// access.
    public func follow(_ url: URL) async {
        await answered()
        let target: PageLinkTarget
        do {
            target = try await Engine.shared.call("cloud_link_target", ["url": .string(url.absoluteString)])
        } catch {
            linkProblem = (error as? DoklinError)?.message ?? error.localizedDescription
            return
        }
        guard let root = target.root else {
            linkProblem = LinkWords.notJoined(domain: target.domain, kind: kind)
            return
        }
        // A Drive file is never on this device to wait for: its workspace
        // shows the Drive and asks the domain for it there.
        if let drive = target.drive {
            select(root)
            openingDrive = DriveOpening(root: root, space: drive.space, file: drive.file, version: drive.version)
            return
        }
        if let held = target.path, await openPage(held) { return }
        select(root)
        let waiting = Arriving(root: root, url: url)
        arrivingPage = waiting
        Task { [weak self] in
            do {
                let absolute: String = try await Engine.shared.call("cloud_await_link", ["url": .string(url.absoluteString)])
                guard let self, self.arrivingPage?.id == waiting.id else { return }
                if await self.openPage(absolute, waited: waiting.id) { return }
                guard self.arrivingPage?.id == waiting.id else { return }
                self.arrivingPage?.problem = LinkWords.neverCame
            } catch {
                guard let self, self.arrivingPage?.id == waiting.id else { return }
                self.arrivingPage?.problem = (error as? DoklinError)?.message ?? error.localizedDescription
            }
        }
    }

    /// Show the page at `absolute` (a path the engine answered) in the
    /// workspace that holds it: false when none here holds it, or — for a
    /// page that was on its way (`waited`) — when it is no longer waited for.
    private func openPage(_ absolute: String, waited: UUID? = nil) async -> Bool {
        let holder = { self.statuses.first { absolute.hasPrefix($0.root + "/") } }
        if holder() == nil { await refresh() }
        guard waited == nil || arrivingPage?.id == waited, let status = holder() else { return false }
        arrivingPage = nil
        select(status.root)
        opening = Opening(root: status.root, path: String(absolute.dropFirst(status.root.count + 1)))
        return true
    }

    /// The page being waited for is not wanted any more.
    public func dismissArriving() {
        arrivingPage = nil
    }

    /// Whether `url` is a link to a page, which the app follows rather than
    /// a browser: the address and the scheme of engine/src/cloud/link.rs
    /// (`PAGE`, `SCHEME`: change both). The engine reads the rest, keys
    /// and all: a Drive file's link (its `f` starts `d-`, a `v` may pin a
    /// version) is one too, which `cloud_link_target` names in `drive` and
    /// the app opens in the Drive.
    public nonisolated static func isPageLink(_ url: URL) -> Bool {
        switch url.scheme?.lowercased() {
        case "https", "http":
            return url.host?.lowercased() == "doklin.cc" && ["/open", "/open/"].contains(url.path) && url.fragment != nil
        case "doklin":
            return url.host == "open"
        default:
            return false
        }
    }

    /// The workspace opened the page a link asked for.
    public func opened(_ done: Opening) {
        if opening == done { opening = nil }
    }

    /// The workspace took the Drive file a link asked for.
    public func opened(_ done: DriveOpening) {
        if openingDrive == done { openingDrive = nil }
    }

    public func dismissLinkProblem() {
        linkProblem = nil
    }

    /* ---------- Joining and leaving ---------- */

    /// Join a workspace with the line from another device — `Add a device`
    /// on a Mac — or from an invite: the code becomes this iPhone's own
    /// sign-in and the whole workspace comes down. Answers its folder.
    @discardableResult
    public func join(pasted text: String) async throws -> String {
        let pasted: Pasted = try await Engine.shared.call("cloud_parse_invite", ["text": .string(text)])
        guard let endpoint = pasted.endpoint, let code = pasted.code else {
            throw DoklinError(
                pasted.endpoint == nil && pasted.code == nil
                    ? "That is not a line from Doklin. On a Mac that has the workspace, open its menu, choose Devices… → Add a device, and paste the line it shows."
                    : "That line is cut short — it needs both the address and the code. Copy the whole line again."
            )
        }
        let redeemed: Redeemed
        if let held = bought, held.endpoint == endpoint, held.code == code {
            redeemed = held.redeemed
        } else {
            redeemed = try await Engine.shared.call("cloud_redeem", ["endpoint": .string(endpoint), "code": .string(code)])
            bought = (endpoint, code, redeemed)
        }
        joining = CloudProgress(root: "", kind: "download", done: 0, total: 0, step: nil)
        defer { joining = nil }
        let root: String
        do {
            root = try await Engine.shared.call(
                "cloud_join", ["endpoint": .string(redeemed.endpoint), "token": .string(redeemed.token)]
            )
        } catch let error as DoklinError {
            throw DoklinError("\(error.message) The line is still good on this iPhone: choose Join again to retry.")
        }
        bought = nil
        // The engine lists a workspace from the moment it holds it, so the
        // list asked for now has this one, and any list taken before it is
        // older and dropped: chosen once it is in.
        await refresh()
        select(root)
        try? await Engine.shared.run("versions_reconcile")
        await refresh()
        return root
    }

    /// Whether everything written on this iPhone in a workspace has reached
    /// its domain: sync now, and wait a little for the pass to finish.
    public func synced(_ root: String, within seconds: Double = 10) async -> Bool {
        let started = Int(Date().timeIntervalSince1970 * 1000)
        await syncNow(root)
        let deadline = Date().addingTimeInterval(seconds)
        while Date() < deadline {
            await refresh()
            guard let status = status(root) else { return false }
            if status.phase == .idle, (status.lastSyncMs ?? 0) >= started { return true }
            if status.phase != .syncing, status.phase != .idle { return false }
            try? await Task.sleep(nanoseconds: 300_000_000)
        }
        return false
    }

    /// Sign this iPhone out of a workspace and delete its copy here — with
    /// whatever of it had not synced yet. Nothing changes for anybody else,
    /// and nothing is deleted in the cloud. False when the copy could not be
    /// deleted, though the sign-in is gone either way.
    @discardableResult
    public func leave(_ root: String) async throws -> Bool {
        let wsId = status(root)?.wsId
        let deleted = try await Engine.shared.call("cloud_leave", ["root": .string(root)], as: Bool.self)
        if let wsId {
            // Nothing of what was read, opened or searched for here stays.
            seen?.forget(wsId)
            TreeModel.forget(wsId, in: remembered)
            RecentSearches.forget(wsId, in: remembered)
            DriveRecent.forget(wsId, in: remembered)
        }
        open[root] = nil
        if selected == root { selected = nil }
        try? await Engine.shared.run("versions_reconcile")
        await refresh()
        await focus()
        return deleted
    }

    /* ---------- Sync ---------- */

    public func syncNow(_ root: String) async {
        try? await Engine.shared.run("cloud_sync_now", ["root": .string(root)])
    }

    /// The app is about to stop running: keep what is pending and send it,
    /// within `seconds` — iOS gives an app leaving the screen about thirty.
    public func settle(within seconds: Double) async {
        onScreen = false
        await focus()
        let started = Int(Date().timeIntervalSince1970 * 1000)
        try? await Engine.shared.run("versions_flush", ["ms": 2000])
        for status in statuses { await syncNow(status.root) }
        let deadline = Date().addingTimeInterval(seconds)
        while Date() < deadline {
            await refresh()
            let busy = statuses.contains { $0.phase == .syncing || ($0.phase == .idle && ($0.lastSyncMs ?? 0) < started) }
            if !busy { return }
            try? await Task.sleep(nanoseconds: 300_000_000)
        }
    }

    /// The app is in front again: whatever changed meanwhile comes now.
    public func woke() async {
        onScreen = true
        keptUnread = nil
        settled = [:]
        settleBanners()
        await focus()
        for status in statuses { await syncNow(status.root) }
    }

    /// Tell the engine whether the workspace on screen has a person looking
    /// at it — it polls that one often, and the rest seldom. The phone has
    /// one window, `main`; on screen means the app is active.
    private func focus() async {
        guard ready else { return }
        let now = (folder: selected, focused: onScreen)
        if let told, told.folder == now.folder, told.focused == now.focused { return }
        told = now
        do {
            try await Engine.shared.run(
                "cloud_set_focus", ["window": "main", "folder": .optional(now.folder), "focused": .bool(now.focused)]
            )
        } catch {
            told = nil
        }
    }

    /* ---------- What the engine says ---------- */

    private func hear(_ event: EngineEvent) {
        switch event.name {
        case "cloud-status":
            if let list = event.decode(StatusList<CloudStatus>.self) { heard(list) }
        case "versions-status":
            if let list = event.decode(StatusList<VersionsStatus>.self) { heard(list) }
        case "cloud-applied":
            if let applied = event.decode(CloudApplied.self) {
                open[applied.root]?.changed(applied.paths)
            }
        case "versions-applied":
            if let applied = event.decode(VersionsApplied.self) {
                for workspace in open.values {
                    let mine = applied.paths.compactMap { workspace.relative($0) }
                    if !mine.isEmpty { workspace.changed(mine) }
                }
            }
        case "cloud-progress":
            // A join's download; the worker's update is heard on its own screen.
            if let progress = event.decode(CloudProgress.self), progress.kind != "worker", joining != nil { joining = progress }
        case "cloud-conflict":
            if let conflict = event.decode(CloudConflict.self) {
                say(conflict.root, "\(conflict.by) and this iPhone both changed \(DocLinks.name(of: conflict.path)) — both versions are kept, the other one beside it.", path: conflict.conflictPath)
            }
        case "cloud-space-left":
            if let left = event.decode(CloudSpaceLeft.self) {
                open[left.root]?.lost(left.path)
                if givenUp.remove("\(left.root)/\(left.path)".lowercased()) == nil {
                    say(left.root, ShareWords.left(left.name, library: left.library), path: nil)
                }
            }
        case "cloud-space-moved":
            if let moved = event.decode(CloudSpaceMoved.self) { open[moved.root]?.relocate(moved.moves) }
        case "cloud-address-taken":
            if let taken = event.decode(CloudAddressTaken.self) {
                say(taken.root, "The address “\(taken.slug)” is already taken on this domain, so \(DocLinks.name(of: taken.path)) was not published.", path: nil)
            }
        case "cloud-pending-adds":
            if let asked = event.decode(CloudPendingAdds.self) { adds[asked.root] = asked }
        case "cloud-notified":
            if let told = event.decode(CloudNotified.self) { notified(told.root, told.items) }
        case "cloud-agent-tags":
            if let told = event.decode(CloudAgentTags.self) { open[told.root]?.heard(told.tags, on: told.path) }
        case "cloud-drive-uploads", "cloud-drive-uploaded", "cloud-drive-loading":
            if let told = DriveEvent(event) { open[told.root]?.drive.heard(told) }
        case "cloud-removed":
            if let gone = event.decode(Removed.self) {
                removed = gone
                open[gone.root] = nil
                if arrivingPage?.root == gone.root { dismissArriving() }
            }
        default:
            break
        }
    }

    func say(_ root: String, _ text: String, path: String?) {
        notices.append(Notice(root: root, text: text, path: path))
    }

    /// This person is giving up what is shared at `path` (or, with `false`,
    /// is not after all).
    func givingUp(_ root: String, _ path: String, _ giving: Bool) {
        let key = "\(root)/\(path)".lowercased()
        if giving { givenUp.insert(key) } else { givenUp.remove(key) }
    }

    public func dismiss(_ notice: Notice) {
        notices.removeAll { $0.id == notice.id }
    }

    /* ---------- Notifications ---------- */

    /// How many notifications are unread in every workspace on this device:
    /// what the app's icon says.
    public var unread: Int { statuses.reduce(0) { $0 + $1.notifications.unread } }

    /// A screen said what was new.
    public func said(_ told: News) {
        if news == told { news = nil }
    }

    /// Show a workspace's Notifications list: it is the one looked at, and
    /// its screens open the list.
    public func showNotifications(in root: String) {
        select(root)
        listing = root
    }

    /// The workspace's screens are showing the list that was asked for.
    public func listed(_ root: String) {
        if listing == root { listing = nil }
    }

    /* ---------- Told while the app is closed ---------- */

    /// What the engine says is new in `root`, less what a banner of this
    /// device's already said while the app was closed: each is said once.
    func notified(_ root: String, _ items: [CloudNotification]) {
        let unsaid = items.filter { item in
            guard let shared, shared.said(item.id), !cameInFront.contains(item.id) else { return true }
            if heldBack.count >= 100 { heldBack.removeAll() }
            heldBack[item.id] = (root, item)
            return false
        }
        if !unsaid.isEmpty { news = News(root: root, items: unsaid) }
    }

    /// The unread counts, where the notification extension reads them: the
    /// count on the app's icon is every workspace's, and a notification
    /// knows only its own.
    private func keepUnread() {
        guard let shared else { return }
        let counts = Dictionary(statuses.map { ($0.wsId, $0.notifications.unread) }, uniquingKeysWith: { first, _ in first })
        if counts == keptUnread { return }
        keptUnread = counts
        shared.keep(unread: counts)
    }

    /// The banners of what this person has read come down, wherever they
    /// read it and whether or not Apple brought word of it as it happened
    /// (`readElsewhere`). Looked at whenever what a workspace's status says
    /// of its notifications has moved, and when the app comes back in
    /// front; the domain is asked for its list only where a banner of that
    /// workspace's is still up.
    private func settleBanners() {
        guard let banners = shownBanners, !settling else { return }
        let moved = statuses.filter { settled[$0.wsId] != $0.notifications }
        guard !moved.isEmpty else { return }
        settling = true
        for status in moved { settled[status.wsId] = status.notifications }
        Task {
            let up = Set(await banners.shown().map(\.named.ws))
            var asked = true
            for status in moved where up.contains(status.wsId) {
                guard let page: CloudNotifications = try? await Engine.shared.call(
                    "cloud_notifications", ["root": .string(status.root), "before": .null]
                ) else {
                    // Not now: again the next time the engine says anything.
                    settled[status.wsId] = nil
                    asked = false
                    continue
                }
                if let read = PushRead(ws: status.wsId, newest: page) { await banners.clear(read) }
            }
            settling = false
            // What moved meanwhile.
            if asked { settleBanners() }
        }
    }

    /// Apple brought word that this person read some of a workspace's
    /// somewhere else (the app took its banners down by it): the engine
    /// asks the domain now rather than at its next poll, and the counts in
    /// the app follow.
    public func readElsewhere(ws: String) async {
        guard ready, failure == nil, statuses.contains(where: { $0.wsId == ws }) else { return }
        try? await Engine.shared.run("cloud_pushed", ["ws": .string(ws)])
    }

    /// Where Apple reaches this device and which of its services gave the
    /// address, with the secret that opens what comes; or, with no address,
    /// that this device is not to be told. The engine keeps every
    /// workspace's domain in step (`cloud_set_push`).
    public func setPush(address: String?, env: PushEnvironment, secret: Data?) async throws {
        try await Engine.shared.run(
            "cloud_set_push",
            ["address": .optional(address), "env": .string(env.rawValue), "secret": .optional(secret?.base64EncodedString())]
        )
    }

    /// Apple brought a notification while the app was in front: the phone
    /// shows no banner then, and the app says it as it says anything new.
    /// Its engine asks the domain at once (`cloud_pushed`); `id` and `ws`
    /// are nil when what came would not open. False when the app cannot say
    /// it, and the banner should.
    public func arrived(id: String?, ws: String?) async -> Bool {
        guard ready, failure == nil else { return false }
        if let ws, !statuses.contains(where: { $0.wsId == ws }) { return false }
        if let id, unsaid(id) { return true }
        do {
            try await Engine.shared.run("cloud_pushed", ["ws": .optional(ws)])
            return true
        } catch {
            return false
        }
    }

    /// No banner said the notification with this id after all, whatever the
    /// extension wrote down: it came while the app was in front. True when
    /// the engine had already named it, between the extension writing it
    /// down and iOS asking the app: it is said now, and there is nothing to
    /// ask the domain.
    func unsaid(_ id: String) -> Bool {
        cameInFront.insert(id)
        shared?.unsay(id)
        guard let held = heldBack.removeValue(forKey: id) else { return false }
        news = News(root: held.root, items: [held.item])
        return true
    }

    /// A banner was chosen, which may be what opened the app: its workspace
    /// is the one looked at, and its screens open what the notification is
    /// about (`chosen`), or the list when what came would not open. The
    /// domain is asked now for what the banner is about, rather than at the
    /// next poll.
    public func chose(notification id: String?, ws: String?) async {
        await answered()
        guard let ws, let status = statuses.first(where: { $0.wsId == ws }) else { return }
        try? await Engine.shared.run("cloud_pushed", ["ws": .string(ws)])
        guard let id else {
            showNotifications(in: status.root)
            return
        }
        select(status.root)
        chosen = Chosen(root: status.root, notification: id)
    }

    /// The workspace's screens took the banner that was chosen.
    public func took(_ done: Chosen) {
        if chosen == done { chosen = nil }
    }

    /// *Show banners*: whether this device says what is new as it comes.
    /// The device's, for every workspace on it; on until turned off.
    public func banners() async -> Bool {
        (try? await Engine.shared.call("cloud_banners", as: Bool.self)) ?? true
    }

    public func setBanners(_ on: Bool) async throws {
        try await Engine.shared.run("cloud_set_banners", ["on": .bool(on)])
    }

    /// The question about many new documents in `root` was answered.
    func answered(_ root: String) {
        adds[root] = nil
    }

    public func dismissRemoved() {
        removed = nil
    }

    /// Where a join has got to, in words.
    public var joiningWords: String? {
        guard let joining else { return nil }
        if joining.total == 0 { return "Joining…" }
        return "Downloading \(joining.done) of \(joining.total) files…"
    }
}

/// One workspace this device holds: its folder, what the engine says about
/// it, and a count that moves whenever its files change under the screens.
@MainActor
@Observable
public final class Workspace: Identifiable {
    /// Its folder on this device, absolute.
    public let root: String
    public let files: WorkspaceFiles
    @ObservationIgnored private weak var device: Workspaces?
    /// Moves whenever files here changed — written by sync, by a restore, or
    /// from this device — so a screen showing one reads it again.
    public private(set) var changes = 0
    /// The workspace-relative paths of the last change.
    public private(set) var lastChanged: Set<String> = []
    /// The last thing shared to leave this iPhone: the screens inside it
    /// close when it moves.
    public private(set) var left: ShareLeft?
    /// Where sync last moved something shared on this iPhone: the screens
    /// open from where it was follow it.
    public private(set) var relocated: SharesMoved?
    /// What changed lately, as the engine last said (`cloud_recent`).
    public private(set) var recent: RecentFiles?
    /// Every document here, in every section, as the engine last listed
    /// them (`cloud_documents`): what links to documents are resolved
    /// against.
    public private(set) var documents = DocumentIndex([])
    /// The same once the engine has listed them, nil before: whatever asks
    /// is on a document, which is one of them, so a list with none in it is
    /// one not heard yet.
    public var knownDocuments: DocumentIndex? { documents.documents.isEmpty ? nil : documents }
    /// The workspace's people, then its agents, as the engine last listed
    /// them (`cloud_directory`): whom a mention can mean, and by what name.
    public internal(set) var directory: [DirectoryPerson] = []
    /// Moves whenever something is marked read here, so the dots follow.
    public private(set) var reads = 0
    /// Its Drive (docs/drive.md): the Drive tab's and the viewer's.
    public let drive: DriveModel
    /// Its integrations: what Settings and their own screens share.
    public let integrations: IntegrationsModel
    /// The agents and what each may do: what the screens of them share.
    public let agentAccess: AgentsModel
    /// The webhooks of this person's agents: what their screens share.
    public let webhooks: WebhooksModel
    /// What became of this person's tags of their agents, by the note's
    /// path here, lowercased: as the engine last said.
    private var agentTags: [String: [AgentTag]] = [:]

    public nonisolated var id: String { root }

    init(root: String, device: Workspaces) {
        self.root = root
        files = WorkspaceFiles(root: URL(fileURLWithPath: root))
        self.device = device
        drive = DriveModel(root: root) { [weak device] in device?.dataDirectory }
        integrations = IntegrationsModel(root: root)
        agentAccess = AgentsModel(root: root)
        webhooks = WebhooksModel(root: root)
    }

    public var status: CloudStatus? { device?.status(root) }
    public var name: String { status?.name ?? DocLinks.name(of: root) }
    public var domain: String { status?.domain ?? "" }

    /// Whether this device may do `action` here, in the worker's words.
    public func may(_ action: String) -> Bool { status?.may(action) ?? true }

    /// The first worker a new private library is offered on, once the
    /// engine has said (`Workspaces.librariesFrom`).
    var librariesFrom: Int? { device?.librariesFrom }

    /* ---------- What changed, and what was read ---------- */

    /// Ask the engine what changed lately.
    public func loadRecent() async throws {
        recent = try await Engine.shared.call("cloud_recent", ["root": .string(root), "limit": 400])
    }

    /// Ask the engine for every document here, in every section.
    public func loadDocuments() async {
        guard let listed: [WorkspaceDocument]? = try? await Engine.shared.call("cloud_documents", ["root": .string(root)]) else { return }
        let index = DocumentIndex(listed ?? [])
        if index != documents { documents = index }
    }

    /// Ask the engine who is in the workspace. `fresh`: somebody is about
    /// to pick a person, so the domain is asked first when what the device
    /// holds is old (`Engine::directory`), and somebody invited a minute
    /// ago is in it.
    public func loadDirectory(fresh: Bool = false) async {
        guard let listed: [DirectoryPerson] = try? await Engine.shared.call(
            "cloud_directory", ["root": .string(root), "fresh": .bool(fresh)]
        ) else { return }
        if listed != directory { directory = listed }
    }

    /// The people a mention can mean, each by their name now: no agent of
    /// either kind is one. Somebody removed is among them, `gone`.
    public var mentionable: [MentionPerson] {
        directory.filter(\.isPerson).map { MentionPerson(id: $0.id, name: $0.name, gone: $0.gone) }
    }

    /// Who `by` (a member id or an agent's) is, in words (`WhoWords.name`);
    /// inside a sentence, "you" and "your …" as such.
    public func whoWords(_ by: String, sentence: Bool = true) -> String {
        let words = WhoWords.name(by, me: status?.meId, people: directory, workspace: name)
        guard !sentence, words == "You" || words.hasPrefix("Your ") else { return words }
        return "y" + words.dropFirst()
    }

    /// The agents of either kind, who put files in the Drive too.
    public var agents: [MentionPerson] { Agents.all(in: directory) }

    /// This person's tags of their agents in the comments on the note at
    /// `path`, as last heard.
    func tags(on path: String) -> [AgentTag] { agentTags[path.lowercased()] ?? [] }

    func heard(_ tags: [AgentTag], on path: String) {
        let key = path.lowercased()
        if tags != agentTags[key] { agentTags[key] = tags }
    }

    /// The agents and the integrations, which make and change documents:
    /// what a filter of Created by or Edited by can also name.
    public var bots: [MentionPerson] {
        directory.filter { !$0.isPerson }.map { MentionPerson(id: $0.id, name: $0.name, gone: $0.gone) }
    }

    /// Each document's four automatic tags as this device holds them
    /// (`cloud_facts`), under the workspace-relative path of every file it
    /// is made of. None where the engine has nothing to say.
    public func facts() async -> [String: DocFacts] {
        (try? await Engine.shared.call("cloud_facts", ["root": .string(root)])) ?? [:]
    }

    /// The same of the one document at `path`: who made it and edited it
    /// last, and when (`cloud_facts_of`).
    public func facts(of path: String) async -> DocFacts? {
        let found: DocFacts?? = try? await Engine.shared.call(
            "cloud_facts_of", ["root": .string(root), "path": .string(files.absolute(path))]
        )
        return found ?? nil
    }

    /// Whom an id names in a document's history: a person or an agent, and
    /// whether it is the person here. Nil for nobody this workspace knows.
    public func maker(_ id: String?) -> Maker? {
        guard let id else { return nil }
        let row = directory.first { $0.id == id }
        if id == status?.meId { return Maker(name: row?.name ?? "", agent: false, me: true) }
        return row.map { Maker(name: $0.name, agent: !$0.isPerson, me: false) }
    }

    /// Mark notifications read: these, or (nil) every one. Answers how many
    /// are still unread; the status says the same from then on.
    @discardableResult
    public func readNotifications(_ ids: [String]?) async throws -> Int {
        try await Engine.shared.call(
            "cloud_notifications_read", ["root": .string(root), "ids": ids.map(JSONValue.strings) ?? .null]
        )
    }

    /// Every document by when it last changed, newest first — Recent's rows.
    public var recentItems: [RecentItem] {
        _ = reads
        guard let recent else { return [] }
        return RecentItem.items(recent, seen: device?.seen, wsId: status?.wsId ?? root, workspace: name)
    }

    /// The row of the document at `path` (its note or its page).
    public func recentItem(_ path: String) -> RecentItem? {
        let key = path.lowercased()
        return recentItems.first { $0.id == key || $0.html?.lowercased() == key }
    }

    /// What this person last read of the file at `path` here — its content
    /// address then — and what it holds now, as the engine last said.
    public func lastRead(_ path: String) -> (seen: String?, now: RecentFile?) {
        let file = recent?.files.first { $0.path.lowercased() == path.lowercased() }
        let key = SeenStore.key(fileId: file?.fileId, path: path)
        return (device?.seen?.hash(status?.wsId ?? root, key), file)
    }

    /// The document at `path` was shown: what its files hold now is what
    /// this person has read. Asks the engine first, so it is what is here.
    public func markRead(_ path: String) async {
        try? await loadRecent()
        guard let item = recentItem(path) else { return }
        let entries = item.parts.compactMap { part in
            part.hash.map { (key: SeenStore.key(fileId: part.fileId, path: part.path), hash: $0) }
        }
        guard !entries.isEmpty else { return }
        device?.seen?.saw(status?.wsId ?? root, entries)
        reads += 1
    }

    /// Ask the engine for the status again, after a change that shows in it.
    func refreshStatus() async {
        await device?.refresh()
    }

    /// Sync now rather than at the next poll.
    public func syncNow() async {
        try? await Engine.shared.run("cloud_sync_now", ["root": .string(root)])
    }

    /// Where the many new documents of the last question here appeared,
    /// until it is answered.
    public var adds: CloudPendingAdds? { device?.adds[root] }

    /// Answer it: sync them, or leave them on this device until it asks
    /// again.
    public func confirmAdds(sync: Bool) async throws {
        try await Engine.shared.run("cloud_confirm_adds", ["root": .string(root), "sync": .bool(sync)])
        device?.answered(root)
        await device?.refresh()
    }

    /// Send this device's held-back big changes now rather than at the next
    /// UTC day: for today, and only when `usage.liftable`.
    public func liftWait() async throws {
        try await Engine.shared.run("cloud_lift_wait", ["root": .string(root)])
        await device?.refresh()
    }

    /// The notification with this id, named as this device has it now: looked
    /// for in the newest pages of the list, nil when it is further back than
    /// that or gone.
    public func notification(_ id: String) async -> CloudNotification? {
        var before: String?
        for _ in 0..<3 {
            guard let page: CloudNotifications = try? await Engine.shared.call(
                "cloud_notifications", ["root": .string(root), "before": .optional(before)]
            ) else { return nil }
            if let found = page.items.first(where: { $0.id == id }) { return found }
            guard let next = page.next else { return nil }
            before = next
        }
        return nil
    }

    /// Whether this workspace tells phones whose app is closed: the
    /// superadmin's to change (`workspace.manage`), for everybody in it.
    public func setWorkspacePush(_ on: Bool) async throws {
        try await Engine.shared.run("cloud_set_workspace_push", ["root": .string(root), "on": .bool(on)])
        await device?.refresh()
    }

    /// The domain's Cloudflare plan, which every limit is derived from: the
    /// superadmin's to change (`workspace.manage`).
    public func setPlan(_ plan: CloudPlan) async throws {
        try await Engine.shared.run("cloud_set_plan", ["root": .string(root), "plan": .string(plan.rawValue)])
        await device?.refresh()
    }

    /// This person is leaving what is shared at `path`, or deleting it for
    /// everyone.
    func givingUp(_ path: String, _ giving: Bool = true) {
        device?.givingUp(root, path, giving)
    }

    /// Ask the engine for its model again, so what a command just changed
    /// is what the next screen reads.
    func refresh() async {
        await device?.refresh()
    }

    func changed(_ paths: [String]) {
        lastChanged = Set(paths.map { $0.lowercased() })
        changes += 1
        // A rename or a move elsewhere changes where this note's links lead.
        Task { await loadDocuments() }
    }

    /// What was shared at `path` — a folder, or a document without its
    /// extension — left this iPhone, its copy already deleted by the engine.
    func lost(_ path: String) {
        left = ShareLeft(path: path, count: (left?.count ?? 0) + 1)
        changed([path])
    }

    /// Sync moved something shared on this iPhone, or renamed it.
    func relocate(_ moves: [SpaceMove]) {
        relocated = SharesMoved(moves: moves, count: (relocated?.count ?? 0) + 1)
        changed(moves.flatMap { [$0.from, $0.to] })
    }

    /// A change made from this device: the engine hears of it, and so does
    /// every screen of this workspace.
    public func wrote(_ paths: [String]) async {
        for path in paths {
            try? await Engine.shared.run("touched", ["path": .string(files.absolute(path))])
        }
        changed(paths)
    }

    /// A rename or a move made from this device: the engine hears which file
    /// or folder went where, so a note renamed and typed on at once stays the
    /// same document and something shared stays that share, and then that
    /// both ends were written. A card's key follows its document's new name,
    /// in the same step.
    public func moved(_ moved: WorkspaceFiles.Moved) async {
        let boards = followCards(moved)
        for (from, to) in moved {
            try? await Engine.shared.run("moved", ["from": .string(files.absolute(from)), "to": .string(files.absolute(to))])
        }
        await wrote(moved.flatMap { [$0.from, $0.to] } + boards)
        await relink(moved)
    }

    /// What a rename or a move left stale in this workspace's notes, written
    /// by the engine (`cloud_links_moved`, engine/src/links/moved.rs): the
    /// links to what moved, and the links of the notes that moved, each as a
    /// save writes it. Every screen hears of the notes it wrote, and the
    /// ones it could not write are said once. Either way each link opens its
    /// document, by its record.
    private func relink(_ moved: WorkspaceFiles.Moved) async {
        guard let first = moved.first else { return }
        let moves = moved.map { JSONValue.object(["from": .string(files.absolute($0.from)), "to": .string(files.absolute($0.to))]) }
        let asked: [String: JSONValue] = ["root": .string(root), "moves": .array(moves)]
        guard let did = try? await Engine.shared.call("cloud_links_moved", asked, as: LinksRewritten.self) else { return }
        if !did.written.isEmpty { changed(did.written.flatMap { [$0, DocLinks.metaFile(of: $0)] }) }
        guard let failed = did.failed.first else { return }
        let notes = did.failed.count == 1 ? DocLinks.name(of: failed) : "\(did.failed.count) notes"
        let text = "Couldn’t write the links in \(notes) to where “\(DocLinks.name(of: first.to))” is now. "
            + "They still open it, and are written the next time each note is saved."
        device?.say(root, text, path: did.failed.count == 1 ? failed : nil)
    }

    /// `absolute` as a path of this workspace, or nil when it is not in it.
    public func relative(_ absolute: String) -> String? {
        if absolute == root { return "" }
        guard absolute.hasPrefix(root + "/") else { return nil }
        return String(absolute.dropFirst(root.count + 1))
    }

    /// *Copy link* on the file at `path` (workspace-relative): the link
    /// that opens it in Doklin for anybody who can see it, and who that is.
    /// A file made a moment ago is synced first, so this can take a beat.
    public func link(to path: String) async throws -> PageLinkCopy {
        try await Engine.shared.call("cloud_link", ["path": .string(files.absolute(path))])
    }

    /// The document a link to a page leads to, when it is one of this
    /// workspace's and is on this iPhone: its path here, for a tap in a note
    /// to push onto the note's own stack. Nil for any other, which the app
    /// follows as it follows a link from outside (`Workspaces.follow`),
    /// saying why when it opens nothing.
    public func page(_ url: URL) async -> String? {
        guard let absolute: String = try? await Engine.shared.call("cloud_follow_link", ["url": .string(url.absoluteString)]),
              let path = relative(absolute), !path.isEmpty, files.exists(path)
        else { return nil }
        return path
    }

    /// The other device that holds a document, when one does.
    public func lease(of path: String) -> LeaseHolder? {
        let key = path.lowercased()
        return status?.leases.first { $0.path == key }
    }

    /// The public pages of a document.
    public func pages(of path: String) -> [PublicPage] {
        status?.public.filter { $0.path == path } ?? []
    }
}

/// What a followed link says when it opens nothing.
public enum LinkWords {
    /// The link's workspace is not on this device: how to get it here.
    public static func notJoined(domain: String, kind: String) -> String {
        "That page is in \(domain), which this \(kind) hasn't joined. To join it, choose Join another workspace and paste the line from a device that has it: on a Mac, open the workspace’s menu and choose Devices… → Add a device."
    }

    /// The engine said the page came, to a folder no workspace here holds.
    public static let neverCame = "That page didn't arrive. It may have been deleted, or moved where you can't see it."
}

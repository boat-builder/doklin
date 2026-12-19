// The Notifications list on this iPhone: what was shared with this person
// and where they were mentioned, newest first, as a Mac lists it
// (src/Notifications.tsx: change both). A row opens what it is about and is
// read from then on; *Mark all as read* reads the lot. Read is the person's:
// a row read on a Mac is read here at the next poll.
//
// The domain's rows hold ids alone, and the engine names each as this device
// has it (`CloudNotification`). How many are unread is the status's, so the
// tab's badge costs no request. The list is never blank: it shows the newest
// page this device last read the moment it opens (`showHeld`), reads the
// newest page at once and puts it in place, the page after on *Show older*,
// and the newest again when the status says something moved that this list
// did not move itself. A page that cannot be read says so above what is held.

import Foundation
import Observation

/* ---------- In words ---------- */

/// What a notification's screens say, in the Mac's words (src/cloud.ts,
/// src/Notifications.tsx, src/App.tsx: change both).
public enum NotificationWords {
    /// How what is new is said in a banner: one notification is its own
    /// sentence, and more than one is one line for them all. A Mac says up
    /// to three each (`NOTIFIED_EACH`); this screen has one line to say it in.
    public static let each = 1

    /// A count of unread notifications as a badge says it: two digits at
    /// most, and nothing for none (`unreadLabel`).
    public static func badge(_ unread: Int) -> String? {
        unread <= 0 ? nil : unread > 99 ? "99+" : String(unread)
    }

    /// The one line for many (`newNotifications`).
    public static func many(_ count: Int) -> String { "\(count) new notifications" }

    /// A row's second line: where it is — a private library, what others
    /// shared, or the section a mention's document is in — and how long ago
    /// (`notificationPlace`, src/cloud.ts: change both).
    public static func sub(_ item: CloudNotification, now: Int = Clock.now) -> String {
        let place: String? = item.library ? "Private library" : item.kind == .shared ? TreeModel.sharedFolder : item.section
        return [place, Clock.ago(item.at, now: now)].compactMap { $0 }.joined(separator: " · ")
    }

    /// What choosing one says when what it is about cannot be opened here:
    /// it is not on this `device` ("iPhone") yet — or it is a private
    /// library left with nobody, which nobody opens
    /// (`notificationNotHere`, src/cloud.ts: change both).
    public static func notHere(_ item: CloudNotification, on device: String) -> String {
        if item.kind == .unowned {
            return "\(item.name.map { "“\($0)”" } ?? "That private library") has nobody in it now. It is kept for 30 days, then erased."
        }
        return "\(item.name.map { "“\($0)”" } ?? "That") isn't on this \(device) yet. It opens once sync has brought it."
    }

    public static let empty = "Nothing yet. What people share with you, and where they mention you, shows here."

    /// What a banner says of `items`, newest first: `workspace` names where,
    /// when that is not the workspace on screen.
    public static func banner(_ items: [CloudNotification], workspace: String? = nil) -> String {
        let said = items.count > each ? many(items.count) : items.first?.text ?? ""
        return workspace.map { "\($0): \(said)" } ?? said
    }
}

/* ---------- The list ---------- */

@MainActor
@Observable
public final class NotificationsModel {
    public let workspace: Workspace
    /// The rows, newest first; nil until the first page is here.
    public private(set) var items: [CloudNotification]?
    /// There are older ones: what *Show older* asks from.
    public private(set) var next: String?
    public private(set) var error: String?
    public enum Busy: Sendable { case older, all }
    public private(set) var busy: Busy?

    /// What this list knows of: how many the status will say are unread once
    /// it has heard what was last read or done here, and when the newest row
    /// held was written. A status that says otherwise has news from
    /// somewhere else, and the newest page is read again.
    private var known: (unread: Int, newest: Int)?
    private var asked = 0

    public init(workspace: Workspace) {
        self.workspace = workspace
    }

    private func page(before: String? = nil) async throws -> CloudNotifications {
        try await Engine.shared.call(
            "cloud_notifications", ["root": .string(workspace.root), "before": before.map(JSONValue.string) ?? .null]
        )
    }

    /// Read the newest page, showing what is held until it is here.
    public func load() async {
        asked += 1
        let mine = asked
        await showHeld()
        do {
            let page = try await page()
            guard mine == asked else { return }
            known = (page.unread, page.items.first?.at ?? 0)
            items = page.items
            next = page.next
            error = nil
        } catch {
            guard mine == asked else { return }
            self.error = error.localizedDescription
        }
    }

    /// Show the newest page this device last read, at once and asking the
    /// domain nothing, while the list has nothing yet
    /// (`cloud_notifications_held`).
    public func showHeld() async {
        guard items == nil else { return }
        let held = try? await Engine.shared.call(
            "cloud_notifications_held", ["root": .string(workspace.root)], as: CloudNotifications?.self
        )
        guard let page = held, items == nil else { return }
        items = page.items
        next = page.next
    }

    /// The status's count moved, or the list came on screen: read the
    /// newest page unless it says only what this list did itself.
    public func follow(_ unread: CloudUnread) async {
        if let known, known.unread == unread.unread, known.newest >= unread.latest { return }
        await load()
    }

    public func older() async {
        guard let from = next, busy == nil else { return }
        busy = .older
        defer { busy = nil }
        do {
            let page = try await page(before: from)
            items = (items ?? []) + page.items
            next = page.next
            error = nil
        } catch {
            self.error = error.localizedDescription
        }
    }

    public func markAll() async {
        guard busy == nil else { return }
        busy = .all
        defer { busy = nil }
        // The status says none are unread before the answer is back: known
        // first, so that is no news.
        let before = known?.unread
        known?.unread = 0
        do {
            known?.unread = try await workspace.readNotifications(nil)
            items = items?.map { item in
                var read = item
                read.read = true
                return read
            }
            error = nil
        } catch {
            if let before { known?.unread = before }
            self.error = error.localizedDescription
        }
    }

    /// A row was chosen: it is read from now on, here at once and for the
    /// person once the domain has heard.
    public func chose(_ item: CloudNotification) {
        guard !item.read else { return }
        if let known { self.known = (max(0, known.unread - 1), known.newest) }
        if let at = items?.firstIndex(where: { $0.id == item.id }) { items?[at].read = true }
        Task { try? await workspace.readNotifications([item.id]) }
    }
}

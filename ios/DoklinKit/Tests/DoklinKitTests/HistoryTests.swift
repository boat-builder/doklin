// How the history screens lay a history out and what they say: days and
// times in a fixed language and time zone, the words for a version and a
// moment, and where a deleted document comes back. No engine: what it
// answers is written out here as it would answer. What a restore would
// change is VersionChangesTests'.

import XCTest
@testable import DoklinKit

final class HistoryTests: XCTestCase {
    private var utc: Calendar {
        var calendar = Calendar(identifier: .gregorian)
        calendar.timeZone = TimeZone(identifier: "UTC")!
        return calendar
    }

    /// Milliseconds for a moment in UTC.
    private func ms(_ year: Int, _ month: Int, _ day: Int, _ hour: Int = 12, _ minute: Int = 0) -> Int {
        let date = utc.date(from: DateComponents(year: year, month: month, day: day, hour: hour, minute: minute))!
        return Int(date.timeIntervalSince1970 * 1000)
    }

    /// Wednesday 3 September 2025, 10:00 UTC, read in British English.
    private var dates: HistoryDates {
        HistoryDates(now: Date(timeIntervalSince1970: Double(ms(2025, 9, 3, 10)) / 1000), calendar: utc, locale: Locale(identifier: "en_GB"))
    }

    private func version(_ ts: Int, device: String? = "Ada's iPhone", restoredFrom: Int? = nil) -> FileVersion {
        FileVersion(ts: ts, hash: "h\(ts)", size: 1, by: nil, device: device, label: nil, pinned: false, restoredFrom: restoredFrom,
                    path: "Scratch.md", source: .local, kept: nil, current: false)
    }

    private let ada = Maker(name: "Ada Park", agent: false, me: true)
    private let maya = Maker(name: "Maya Chen", agent: false, me: false)

    func testDaysAndTimesReadAsTheMacWritesThem() {
        XCTAssertEqual(dates.day(ms(2025, 9, 3, 9)), "Today")
        XCTAssertEqual(dates.day(ms(2025, 9, 2, 23)), "Yesterday")
        XCTAssertEqual(dates.day(ms(2025, 9, 1)), "Mon 1 Sep")
        XCTAssertEqual(dates.time(ms(2025, 9, 1, 14, 32)), "14:32")
        XCTAssertEqual(dates.moment(ms(2025, 9, 1, 14, 32)), "Mon 1 Sep, 14:32")
        XCTAssertEqual(dates.moment(ms(2025, 9, 3, 9, 5)), "Today, 09:05")
        XCTAssertEqual(dates.inWords(ms(2025, 9, 2, 23)), "yesterday, 23:00")

        // A day less than half a year ago needs no year, whichever year it
        // was in; an older one has it.
        XCTAssertEqual(dates.day(ms(2025, 3, 8)), "Sat 8 Mar")
        XCTAssertEqual(dates.day(ms(2025, 3, 7)), "7 Mar 2025")
        let newYear = HistoryDates(
            now: Date(timeIntervalSince1970: Double(ms(2027, 1, 1, 10)) / 1000), calendar: utc, locale: Locale(identifier: "en_US")
        )
        XCTAssertEqual(newYear.day(ms(2026, 12, 29)), "Tue, Dec 29")
        XCTAssertEqual(newYear.goesBack(to: ms(2026, 12, 2)), "Versions go back to Dec 2")
        XCTAssertEqual(newYear.goesBack(to: ms(2026, 3, 2)), "Versions go back to Mar 2, 2026")

        let now = ms(2025, 9, 3, 10)
        XCTAssertEqual(Clock.ago(now - 10_000, now: now), "just now")
        XCTAssertEqual(Clock.ago(now - 5 * 60_000, now: now), "5 min ago")
        XCTAssertEqual(Clock.ago(now - 3 * 3_600_000, now: now), "3 h ago")
        XCTAssertEqual(Clock.ago(now - 2 * 86_400_000, now: now), "2 d ago")
    }

    func testAVersionIsCalledByWhoMadeItAndWhatARestoreDidIsSaid() {
        let noon = ms(2025, 9, 3, 9, 30)
        XCTAssertEqual(HistoryWords.who(version(noon), ada), "You")
        XCTAssertEqual(HistoryWords.who(version(noon), maya), "Maya Chen")
        XCTAssertEqual(HistoryWords.who(version(noon), nil), "On Ada's iPhone")
        XCTAssertEqual(HistoryWords.who(version(noon, device: nil), nil), "Someone")
        XCTAssertEqual(HistoryWords.name(nil, ada), "Your version")
        XCTAssertEqual(HistoryWords.name(nil, nil), "The version")
        XCTAssertEqual(HistoryWords.name("Before the rewrite", maya), "“Before the rewrite”, Maya Chen’s version")
        XCTAssertEqual([1, 3].map(HistoryWords.versions), ["1 version", "3 versions"])

        // "Today" is the day of the version it says it of.
        XCTAssertNil(HistoryWords.restoredFrom(version(noon), dates))
        let yesterday = ms(2025, 9, 2, 16)
        XCTAssertEqual(HistoryWords.restoredFrom(version(yesterday, restoredFrom: ms(2025, 9, 2, 9)), dates), "Restored from 09:00")
        XCTAssertEqual(HistoryWords.restoredFrom(version(noon, restoredFrom: yesterday), dates), "Restored from yesterday, 16:00")

        XCTAssertEqual(HistoryWords.restored(noon, by: ada, dates), "Restored your version from 09:30.")
        XCTAssertEqual(HistoryWords.restored(yesterday, by: nil, dates), "Restored the version from yesterday, 16:00.")
        XCTAssertEqual(HistoryWords.stillThere(maya), "Maya Chen’s version is still in the history.")
        XCTAssertEqual(HistoryWords.stillThere(ada), "The version you had is still in the history.")
        XCTAssertEqual(HistoryWords.stillThere(nil), "What it replaced is still in the history.")
    }

    /// The engine's list as it writes it, and a version handed back as it came.
    func testAHistoryIsReadAndItsVersionsHandedBackAsTheyCame() throws {
        let json = """
        {"root":"/ws/Library","partial":true,"versions":[
          {"ts":9,"hash":"aa","path":"Plan.md","kept":{"space":"s-1","file":"f-1","rev":4,"meta":"m","view":null},"size":3,
           "by":"m-2","device":null,"label":"Before the rewrite","pinned":true,"restoredFrom":5,"source":"domain","current":true},
          {"ts":5,"hash":"bb","path":"Old plan.md","kept":null,"size":2,
           "by":null,"device":"Ada’s Mac","label":null,"pinned":false,"restoredFrom":null,"source":"cloud","current":false}]}
        """
        let history = try JSONDecoder().decode(FileHistory.self, from: Data(json.utf8))
        XCTAssertTrue(history.partial)
        XCTAssertEqual(history.versions.map(\.source), [.domain, .cloud])
        XCTAssertEqual(history.versions[0].at, VersionAt(ts: 9, hash: "aa", path: "Plan.md", kept: Kept(space: "s-1", file: "f-1", rev: 4, meta: "m")))
        XCTAssertEqual(
            history.versions[0].at.json,
            .object(["ts": 9, "hash": "aa", "path": "Plan.md",
                     "kept": .object(["space": "s-1", "file": "f-1", "rev": 4, "meta": "m", "view": nil])])
        )
        XCTAssertEqual(history.versions[1].at.json, .object(["ts": 5, "hash": "bb", "path": "Old plan.md", "kept": nil]))
        XCTAssertNotEqual(history.versions[0].id, history.versions[1].id)
    }

    func testAHistoryFallsIntoDaysAndOnlyTheLastTwoStayOpen() {
        let versions = [
            version(ms(2025, 9, 3, 9)), version(ms(2025, 9, 3, 8)),
            version(ms(2025, 9, 2, 20)),
            version(ms(2025, 9, 1, 12)), version(ms(2025, 9, 1, 11)),
        ]
        let groups = dates.groups(versions)
        XCTAssertEqual(groups.map(\.label), ["Today", "Yesterday", "Mon 1 Sep"])
        XCTAssertEqual(groups.map(\.recent), [true, true, false])
        XCTAssertEqual(groups.map(\.items.count), [2, 1, 2])
    }

    func testACopyIsNamedForItsMomentWithADotInTheTime() {
        let ts = ms(2025, 9, 2, 14, 32)
        XCTAssertEqual(dates.copyName(of: "Notes/plan.md", ts: ts), "Notes/plan (version 2 Sep 14.32).md")
        XCTAssertEqual(dates.copyName(of: "Notes/plan.md", ts: ts, n: 2), "Notes/plan (version 2 Sep 14.32 2).md")
        XCTAssertEqual(dates.copyName(of: "README", ts: ts), "README (version 2 Sep 14.32)")
    }

    func testTheWordsOfAMoment() {
        XCTAssertEqual(
            ["interval", "closing", "seed", "pre-restore", "restore", "manual", "", "from-elsewhere"].map(HistoryWords.reason),
            ["while editing", "end of session", "first seen", "before a restore", "restored", "marked", "", ""]
        )
        func moment(_ delta: SnapshotDelta?, files: Int = 3) -> SnapshotMeta {
            SnapshotMeta(ts: 1, reason: "interval", files: files, bytes: 10, pinned: false, label: nil, restoredFrom: nil, delta: delta)
        }
        XCTAssertEqual(HistoryWords.delta(moment(SnapshotDelta(added: 2, removed: 1, changed: 5))), "+2 −1 ~5")
        XCTAssertEqual(HistoryWords.delta(moment(SnapshotDelta(added: 0, removed: 0, changed: 1))), "~1")
        XCTAssertEqual(HistoryWords.delta(moment(SnapshotDelta(added: 0, removed: 0, changed: 0))), "no change")
        XCTAssertEqual(HistoryWords.delta(moment(nil, files: 1)), "1 file")
        XCTAssertEqual(HistoryWords.delta(moment(nil, files: 12)), "12 files")
    }

    func testARestoreAsksWithItsCountsAndSaysWhatItDid() {
        XCTAssertEqual(HistoryWords.restoreQuestion(write: 2, back: 1, remove: 1), "Write 2 files, bring back 1, remove 1?")
        XCTAssertEqual(HistoryWords.restoreQuestion(write: 1, back: 0, remove: 0), "Write 1 file?")
        XCTAssertEqual(HistoryWords.restoreQuestion(write: 0, back: 3, remove: 0), "Bring back 3?")
        XCTAssertEqual(HistoryWords.restoreQuestion(write: 0, back: 0, remove: 0), "Nothing is ticked.")

        XCTAssertEqual(HistoryWords.restored(RestoreReport(written: 3, trashed: 1, preRestoreTs: 1)), "Restored — 3 files written, 1 removed.")
        XCTAssertEqual(HistoryWords.restored(RestoreReport(written: 1, trashed: 0, preRestoreTs: 1)), "Restored — 1 file written.")
        XCTAssertEqual(HistoryWords.restored(RestoreReport(written: 0, trashed: 0, preRestoreTs: nil)), "Nothing needed changing.")

        let diff = SnapshotDiff(
            changed: [ChangedFile(path: "a.md", thenHash: "1", nowHash: "2")],
            added: ["new.md"],
            missing: ["gone.md", "Projects/old.md"]
        )
        let plan = PlanRow.plan(diff)
        XCTAssertEqual(plan.map(\.path), ["a.md", "gone.md", "Projects/old.md", "new.md"])
        XCTAssertEqual(plan.map(\.word), ["changes", "comes back", "comes back", "is removed"])
    }

    func testAnEngineRefusalReadsAsASentence() {
        XCTAssertEqual(DoklinError.sentence("there's no version to restore"), "There's no version to restore.")
        XCTAssertEqual(DoklinError.sentence("That folder isn't connected."), "That folder isn't connected.")
        XCTAssertEqual(DoklinError.sentence("notes.example.com rejected this token"), "notes.example.com rejected this token.")
        XCTAssertEqual(
            HistoryWords.failed("Couldn't restore that version", DoklinError("That version couldn't be read.")),
            "Couldn't restore that version. That version couldn't be read."
        )
    }

    func testADeletedNoteComesBackWithItsPageCommentsAndView() {
        let files = [
            DeletedFile(path: "Comments.md", lastSeenMs: 100, hash: "c", size: 1),
            DeletedFile(path: "pic.png", lastSeenMs: 50, hash: "p", size: 1),
            DeletedFile(path: "Comments.meta.jsonl", lastSeenMs: 100, hash: "cm", size: 1),
            DeletedFile(path: "Comments.view", lastSeenMs: 100, hash: "cv", size: 1),
            DeletedFile(path: "Projects/plan.html", lastSeenMs: 200, hash: "ph", size: 1),
            DeletedFile(path: "Notes/a.meta.jsonl", lastSeenMs: 10, hash: "a", size: 1),
        ]
        let rows = DeletedDocument.group(files, store: "/ws")
        XCTAssertEqual(rows.map(\.name), ["plan", "Comments", "pic.png", "a.meta.jsonl"])
        XCTAssertEqual(rows[1].primary.path, "Comments.md")
        XCTAssertEqual(rows[1].companions.map(\.path), ["Comments.meta.jsonl", "Comments.view"])

        // Where it was, when that is free.
        let comments = rows[1]
        let inStore = { (path: String) in "/ws/\(path)" }
        XCTAssertEqual(comments.targets(at: inStore) { _ in false }.map(\.path), ["/ws/Comments.md", "/ws/Comments.meta.jsonl", "/ws/Comments.view"])
        // Beside it, one name for all its files, when something lives there now.
        var taken: Set<String> = ["/ws/Comments.md"]
        XCTAssertEqual(
            comments.targets(at: inStore) { taken.contains($0) }.map(\.path),
            ["/ws/Comments (restored).md", "/ws/Comments (restored).meta.jsonl", "/ws/Comments (restored).view"]
        )
        taken.insert("/ws/Comments (restored).meta.jsonl")
        XCTAssertEqual(
            comments.targets(at: inStore) { taken.contains($0) }.map(\.path),
            ["/ws/Comments (restored 2).md", "/ws/Comments (restored 2).meta.jsonl", "/ws/Comments (restored 2).view"]
        )
        XCTAssertEqual(rows[2].targets(at: inStore) { $0 == "/ws/pic.png" }.map(\.path), ["/ws/pic (restored).png"])
    }

    @MainActor
    func testASectionsStoreIsNamedAndItsPathsAreTheWorkspaces() {
        let device = Workspaces(remembered: UserDefaults(suiteName: "doklin-history-\(UUID().uuidString)")!)
        let workspace = device.workspace("/phone/Documents/Team")
        // Library keeps a store of its own, as each section does; the root, which holds them, none.
        XCTAssertEqual(workspace.libraryStore, "/phone/Documents/Team/Library")
        XCTAssertEqual(device.stores(of: workspace), ["/phone/Documents/Team/Library"], "Library's, before the engine has listed any")
        XCTAssertEqual(workspace.storeName("/phone/Documents/Team/Library"), "Library")
        XCTAssertEqual(workspace.storeName("/phone/Documents/Team/My files"), "My files")
        XCTAssertEqual(workspace.path("Ideas.md", in: "/phone/Documents/Team/Library"), "Library/Ideas.md")
        XCTAssertEqual(workspace.path("Mine/plan.md", in: "/phone/Documents/Team/My files"), "My files/Mine/plan.md")

        let deleted = RecentlyDeleted(workspace: workspace)
        let row = DeletedDocument.group([DeletedFile(path: "Mine/plan.md", lastSeenMs: 5, hash: "p", size: 3)], store: "/phone/Documents/Team/My files")[0]
        XCTAssertEqual(deleted.place(of: row), "My files/Mine")
        let opened = deleted.open(row)
        XCTAssertEqual(opened.path, "My files/Mine/plan.md")
        XCTAssertEqual(opened.store, "/phone/Documents/Team/My files")
        XCTAssertEqual(opened.version, VersionAt(ts: 5, hash: "p", path: "Mine/plan.md"))
        XCTAssertEqual(opened.deleted, row)

        let top = DeletedDocument.group([DeletedFile(path: "Ideas.md", lastSeenMs: 5, hash: "i", size: 3)], store: workspace.libraryStore)[0]
        XCTAssertEqual(deleted.place(of: top), "Library")
        XCTAssertEqual(deleted.open(top).path, "Library/Ideas.md", "it comes back into Library")
    }

    /// A shared folder's store is called by its folder, wherever that is; a
    /// shared document's by the document, and holds its files alone.
    @MainActor
    func testWhatIsSharedKeepsAHistoryOfItsOwn() throws {
        func space(_ id: String, _ kind: String, _ name: String, _ path: String) -> String {
            """
            {"id":"\(id)","kind":"\(kind)","name":"\(name)","path":"\(path)","by":"Ada","owner":"m-1","parent":"p-1","placed":true,
             "members":[],"agents":[],"above":["m-1"],"deletedAt":null}
            """
        }
        let json = """
        {"root":"/phone/Team","domain":"d","endpoint":"https://d","wsId":"w-1","name":"Team","phase":"idle",
         "lastSyncMs":1,"error":null,"pendingDeletes":0,"pendingAdds":0,
         "usage":{"mode":"normal","cause":null,"today":0,"fleetToday":null,"cap":null,"plan":null,"resumesAt":null,"waiting":0,"liftable":false,"lifted":false},
         "me":"Ada","meId":"m-1","can":[],"workerVersion":35,"public":[],"tags":[],"presence":[],"leases":[],"notifications":{"unread":0,"latest":0},"push":{"on":true,"signedUp":false},
         "spaces":[\(space("s-fin", "folder", "Finance", "My files/Work/Finance")),\(space("s-plan", "document", "Plan", "My files/Work/Plan (Dee)"))]}
        """
        let device = Workspaces(remembered: UserDefaults(suiteName: "doklin-history-\(UUID().uuidString)")!)
        device.take([try JSONDecoder().decode(CloudStatus.self, from: Data(json.utf8))])
        let workspace = device.workspace("/phone/Team")
        let finance = "/phone/Team/My files/Work/Finance", plan = "/phone/Team/My files/Work/Plan (Dee)"
        XCTAssertEqual(workspace.storeName(finance), "Finance")
        XCTAssertEqual(workspace.storeName(plan), "Plan")
        XCTAssertEqual(workspace.storeName("/phone/Team/My files"), "My files")
        XCTAssertEqual(workspace.path("Q1/q.md", in: finance), "My files/Work/Finance/Q1/q.md")
        // The document's store names its files as its section does; here they wear the name it has on this iPhone.
        XCTAssertEqual(workspace.path("Plan.md", in: plan), "My files/Work/Plan (Dee).md")
        XCTAssertEqual(workspace.path("Plan.meta.jsonl", in: plan), "My files/Work/Plan (Dee).meta.jsonl")
        XCTAssertNotNil(workspace.documentShare(keptIn: plan))
        XCTAssertNil(workspace.documentShare(keptIn: finance))

        let page = DeletedDocument.group([DeletedFile(path: "Plan.html", lastSeenMs: 5, hash: "h", size: 3)], store: plan)[0]
        let deleted = RecentlyDeleted(workspace: workspace)
        XCTAssertEqual(deleted.place(of: page), "My files/Work")
        XCTAssertEqual(deleted.open(page).path, "My files/Work/Plan (Dee).html")
        XCTAssertEqual(
            page.targets(at: { workspace.files.absolute(workspace.path($0, in: plan)) }) { _ in false }.map(\.path),
            ["/phone/Team/My files/Work/Plan (Dee).html"],
            "its page comes back beside it"
        )
    }
}

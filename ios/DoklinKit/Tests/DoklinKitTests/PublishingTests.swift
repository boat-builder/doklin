// Where a page stands and how it is said: the Mac's rules (src/cloud.ts),
// read off a status as the engine sends one. No engine, no worker.

import XCTest
@testable import DoklinKit

final class PublishingTests: XCTestCase {
    private func status(phase: String = "idle", lastSyncMs: Int? = 1_000, me: String = "Ada", pages: String = "[]") throws -> CloudStatus {
        let json = """
        {"root":"/w","domain":"notes.example.com","endpoint":"https://notes.example.com","wsId":"w1","name":"Notes",
         "phase":"\(phase)","lastSyncMs":\(lastSyncMs.map(String.init) ?? "null"),"error":null,"pendingDeletes":0,"pendingAdds":0,
         "usage":{"mode":"normal","cause":null,"today":0,"fleetToday":null,"cap":null,"plan":null,"resumesAt":null,"waiting":0,"liftable":false,"lifted":false},
         "me":"\(me)",
         "meId":"m1","can":["work"],"workerVersion":17,"public":\(pages),"tags":[],"presence":[],"leases":[],"notifications":{"unread":0,"latest":0},"push":{"on":true,"signedUp":false},"spaces":[]}
        """
        return try JSONDecoder().decode(CloudStatus.self, from: Data(json.utf8))
    }

    private let pages = """
    [{"slug":"plan","path":"Library/Projects/plan.md","title":null,"desc":null,"by":"Ada","at":1000,"root":false},
     {"slug":"roadmap","path":"Library/Projects/Roadmap/Ship.html","title":"Our roadmap","desc":null,"by":"Bo","at":1000,"root":true},
     {"slug":"diary","path":"My files/diary.md","title":null,"desc":null,"by":"","at":1000,"root":false}]
    """

    func testWhereAPageStands() throws {
        let idle = try status(pages: pages)
        let plan = Publishing.page(for: "Library/Projects/plan.md", in: idle)
        XCTAssertNil(Publishing.page(for: "Library/Projects", in: idle), "a folder has no page")
        XCTAssertEqual(Publishing.state(of: nil, in: idle, pending: false), .unpublished)
        XCTAssertEqual(Publishing.state(of: plan, in: idle, pending: false), .live)
        XCTAssertEqual(Publishing.state(of: plan, in: idle, pending: true), .updating)
        XCTAssertEqual(Publishing.state(of: plan, in: try status(phase: "paused", pages: pages), pending: true), .stale)
        XCTAssertEqual(Publishing.state(of: plan, in: try status(phase: "revoked", pages: pages), pending: false), .offline)
        XCTAssertNil(Publishing.reason(.live, in: idle, now: 0))
        XCTAssertEqual(
            Publishing.reason(.offline, in: try status(phase: "revoked"), now: 0),
            "notes.example.com doesn’t accept this iPhone’s sign-in, so it can’t update the page."
        )
        XCTAssertEqual(
            Publishing.reason(.stale, in: try status(phase: "offline", lastSyncMs: 0), now: 180_000),
            "Offline, so the page keeps what it had (synced 3 min ago)."
        )
        XCTAssertEqual(Publishing.state(of: plan, in: try status(phase: "app-outdated", pages: pages), pending: false), .stale)
        XCTAssertEqual(
            Publishing.reason(.stale, in: try status(phase: "app-outdated"), now: 0),
            "notes.example.com turns this Doklin away until it is updated, so the page keeps what it had."
        )
        XCTAssertEqual(PageState.updating.label, "Updating")
        XCTAssertEqual(PageState.stale.heading, "isn’t updating")
    }

    func testAddressesAndWhatADeleteStops() throws {
        let s = try status(pages: pages)
        let plan = try XCTUnwrap(Publishing.page(for: "Library/Projects/plan.md", in: s))
        XCTAssertEqual(Publishing.url(of: plan, in: s), "https://notes.example.com/plan")
        // A page lives as long as its document: either of its versions, or
        // everything under a folder.
        XCTAssertEqual(Publishing.pagesGoing("Library/Projects/plan.html", folder: false, in: s).map(\.slug), ["plan"])
        XCTAssertEqual(Publishing.pagesGoing("Library/Projects/PLAN.md", folder: false, in: s).map(\.slug), ["plan"])
        XCTAssertEqual(Publishing.pagesGoing("Library/Projects", folder: true, in: s).map(\.slug), ["plan", "roadmap"])
        XCTAssertEqual(Publishing.pagesGoing("Library/Project", folder: true, in: s).map(\.slug), [])
        XCTAssertEqual(Publishing.pagesGoing("Library/Projects/other.md", folder: false, in: s).map(\.slug), [])
        // The Mac's words (src/App.tsx `pagesGoingLine`).
        XCTAssertEqual(Publishing.pagesGoingLine([plan], in: s), "The public page at notes.example.com/plan stops working.")
        XCTAssertEqual(Publishing.pagesGoingLine(s.public, in: s), "3 public pages in it stop working.")
        XCTAssertNil(Publishing.pagesGoingLine([], in: s))
    }

    func testHowAPageIsSaid() throws {
        let s = try status(pages: pages)
        let plan = try XCTUnwrap(Publishing.page(for: "Library/Projects/plan.md", in: s))
        let roadmap = try XCTUnwrap(Publishing.page(for: "Library/Projects/Roadmap/Ship.html", in: s))
        let diary = try XCTUnwrap(Publishing.page(for: "My files/diary.md", in: s))
        XCTAssertEqual(Publishing.name(of: plan), "plan")
        XCTAssertEqual(Publishing.name(of: roadmap), "Our roadmap")
        XCTAssertEqual(Publishing.name(of: diary), "diary")
        XCTAssertEqual(Publishing.byline(of: plan, in: s, now: 61_000), "Published 1 min ago by you")
        XCTAssertEqual(Publishing.byline(of: roadmap, in: s, now: 61_000), "Published by Bo · 1 min ago")
        XCTAssertEqual(Publishing.detail(of: plan, now: 61_000), "Library/Projects/plan.md · /plan · Ada · 1 min ago")
        XCTAssertEqual(Publishing.detail(of: diary, now: 61_000), "My files/diary.md · /diary · someone · 1 min ago")
        XCTAssertEqual(Publishing.slug(typed: "  My-Page \n"), "my-page")
        XCTAssertNil(Publishing.slug(typed: "   "))
    }

    /// The Mac's `slugProblem` (src/cloud.ts), case for case.
    func testTypedAddresses() {
        let grammar = "An address is 3 to 64 characters: lowercase letters, digits and dashes, starting with a letter or digit."
        XCTAssertNil(Publishing.slugProblem("my-plan"))
        XCTAssertNil(Publishing.slugProblem("  My-Plan "))
        XCTAssertNil(Publishing.slugProblem("a2c"))
        XCTAssertNil(Publishing.slugProblem(String(repeating: "x", count: 64)))
        XCTAssertEqual(Publishing.slugProblem(""), grammar)
        XCTAssertEqual(Publishing.slugProblem("ab"), grammar)
        XCTAssertEqual(Publishing.slugProblem("-plan"), grammar)
        XCTAssertEqual(Publishing.slugProblem("my plan"), grammar)
        XCTAssertEqual(Publishing.slugProblem("plan_b"), grammar)
        XCTAssertEqual(Publishing.slugProblem(String(repeating: "x", count: 65)), grammar)
        XCTAssertEqual(Publishing.slugProblem("API"), "“api” is taken by the site itself.")
        XCTAssertEqual(Publishing.slugProblem("join"), "“join” is taken by the site itself.")
        XCTAssertEqual(Publishing.slugProblem("app"), "“app” is taken by the site itself.")
    }

    func testWhenACommentWasWritten() throws {
        var calendar = Calendar(identifier: .gregorian)
        calendar.timeZone = try XCTUnwrap(TimeZone(identifier: "UTC"))
        let locale = Locale(identifier: "en_US")
        let now = 1_784_020_353_000.0 // 2026-07-14
        let words = { (ago: Double) in CommentTime.words(now - ago, now: now, calendar: calendar, locale: locale) }
        XCTAssertNil(CommentTime.words(0, now: now))
        XCTAssertEqual(words(30_000), "just now")
        XCTAssertEqual(words(5 * 60_000), "5m ago")
        XCTAssertEqual(words(3 * 3_600_000), "3h ago")
        XCTAssertEqual(words(2 * 86_400_000), "2d ago")
        XCTAssertEqual(words(30 * 86_400_000), "Jun 14")
        XCTAssertEqual(words(400 * 86_400_000), "Jun 9, 2025")
    }
}

// What the Notifications tab says, in the Mac's words (src/cloud.ts,
// src/Notifications.tsx, src/App.tsx). The list itself, and what a row
// opens, are driven against a worker in EngineLiveTests.

import XCTest
@testable import DoklinKit

final class NotificationsTests: XCTestCase {
    private func notification(
        _ kind: NotificationKind, name: String? = "Plan", section: String? = "Library", library: Bool = false, at: Int = 1_000_000,
        read: Bool = false
    ) throws -> CloudNotification {
        let text = kind == .shared ? "Maya shared “\(name ?? "something")” with you" : "Maya mentioned you in “\(name ?? "a document")”"
        let fields: [String: Any?] = [
            "id": "n-\(kind.rawValue)-\(at)", "kind": kind.rawValue, "actor": "m-maya", "by": "Maya", "text": text, "name": name,
            "path": kind == .unowned ? nil : name.map { "Library/\($0).md" }, "dir": kind == .shared, "section": section,
            "library": library, "at": at, "read": read,
        ]
        let data = try JSONSerialization.data(withJSONObject: fields.mapValues { $0 ?? NSNull() })
        return try JSONDecoder().decode(CloudNotification.self, from: data)
    }

    func testTheBadgeIsTwoDigitsAtMostAndNothingForNone() {
        XCTAssertNil(NotificationWords.badge(0))
        XCTAssertEqual(NotificationWords.badge(1), "1")
        XCTAssertEqual(NotificationWords.badge(99), "99")
        XCTAssertEqual(NotificationWords.badge(100), "99+")
    }

    func testARowSaysWhereAndHowLongAgo() throws {
        let minute = 60_000
        XCTAssertEqual(NotificationWords.sub(try notification(.mention), now: 1_000_000 + 5 * minute), "Library · 5 min ago")
        XCTAssertEqual(
            NotificationWords.sub(try notification(.shared, section: "Budget"), now: 1_000_000), "Shared with me · just now",
            "what was shared is under Shared with me, whatever it is called"
        )
        XCTAssertEqual(NotificationWords.sub(try notification(.mention, section: nil), now: 1_000_000), "just now", "a section not heard of yet")
        XCTAssertEqual(
            NotificationWords.sub(try notification(.shared, name: "Founders", section: "Founders", library: true), now: 1_000_000),
            "Private library · just now", "added to a private library"
        )
        XCTAssertEqual(
            NotificationWords.sub(try notification(.unowned, name: "Board", section: nil, library: true), now: 1_000_000),
            "Private library · just now", "one left with nobody"
        )
    }

    func testABannerSaysOneAsItsSentenceAndMoreAsACount() throws {
        let one = try notification(.mention)
        let two = [try notification(.shared, at: 2_000_000), one]
        XCTAssertEqual(NotificationWords.banner([one]), "Maya mentioned you in “Plan”")
        XCTAssertEqual(NotificationWords.banner(two), "2 new notifications")
        XCTAssertEqual(NotificationWords.banner([one], workspace: "Acme"), "Acme: Maya mentioned you in “Plan”", "another workspace's is named")
        XCTAssertEqual(NotificationWords.banner(two, workspace: "Acme"), "Acme: 2 new notifications")
    }

    func testWhatIsNotHereYetSaysSo() throws {
        XCTAssertEqual(
            NotificationWords.notHere(try notification(.mention), on: "iPhone"),
            "“Plan” isn't on this iPhone yet. It opens once sync has brought it."
        )
        XCTAssertEqual(
            NotificationWords.notHere(try notification(.mention, name: nil), on: "iPad"),
            "That isn't on this iPad yet. It opens once sync has brought it."
        )
        // A private library left with nobody is opened by nobody.
        XCTAssertEqual(
            NotificationWords.notHere(try notification(.unowned, name: "Board", section: nil, library: true), on: "iPhone"),
            "“Board” has nobody in it now. It is kept for 30 days, then erased."
        )
        XCTAssertEqual(
            NotificationWords.notHere(try notification(.unowned, name: nil, section: nil, library: true), on: "iPhone"),
            "That private library has nobody in it now. It is kept for 30 days, then erased."
        )
    }

    func testADriveMentionSaysWhichFileToOpen() throws {
        let row = """
            {"id":"n-1","kind":"mention","actor":"m-maya","by":"Maya","text":"Maya mentioned you on logo.svg","name":"logo.svg",
             "path":null,"dir":false,"section":"Library","library":false,"drive":{"space":"","file":"d-0a1b2c3d4e5f"},"at":1,"read":false}
            """
        let item = try JSONDecoder().decode(CloudNotification.self, from: Data(row.utf8))
        XCTAssertEqual(item.drive, NotificationDrive(space: "", file: "d-0a1b2c3d4e5f"))
        XCTAssertNil(item.path)
        XCTAssertEqual(NotificationWords.banner([item]), "Maya mentioned you on logo.svg")
        XCTAssertNil(try notification(.mention).drive, "a document's mention names no Drive file")
    }

    func testADriveShareSaysWhatToOpen() throws {
        let folder = """
            {"id":"n-2","kind":"shared","actor":"m-maya","by":"Maya","text":"Maya shared “Partner kit” with you","name":"Partner kit",
             "path":null,"dir":false,"section":null,"library":false,"drive":{"space":"s-0000000000a1","file":null},"at":2,"read":false}
            """
        let item = try JSONDecoder().decode(CloudNotification.self, from: Data(folder.utf8))
        XCTAssertEqual(item.drive, NotificationDrive(space: "s-0000000000a1", file: nil))
        XCTAssertNil(item.path)
        XCTAssertEqual(NotificationWords.banner([item]), "Maya shared “Partner kit” with you")
    }
}

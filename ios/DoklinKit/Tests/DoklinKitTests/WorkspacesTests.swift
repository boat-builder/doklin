// What the phone keeps of the engine's status lists, which reach it from the
// event and from the command in no promised order: no engine, no worker.

import XCTest
@testable import DoklinKit

@MainActor
final class WorkspacesTests: XCTestCase {
    /// A workspace just joined, and then a list the engine took before it
    /// was there, heard last: that list is older and dropped, and the
    /// workspace stays selected. A newer one is taken.
    func testAStatusListOlderThanOneHeardIsDropped() throws {
        let device = Workspaces(remembered: try XCTUnwrap(UserDefaults(suiteName: "doklin-test-\(UUID().uuidString)")))
        device.heard(StatusList(seq: 2, all: [try status("/w")]))
        XCTAssertEqual(device.selected, "/w")

        device.heard(StatusList<CloudStatus>(seq: 1, all: []))
        XCTAssertEqual(device.statuses.map(\.root), ["/w"])
        XCTAssertEqual(device.selected, "/w")

        device.heard(StatusList(seq: 3, all: [try status("/w"), try status("/v")]))
        XCTAssertEqual(device.statuses.map(\.root), ["/w", "/v"])
        XCTAssertEqual(device.selected, "/w")
    }

    private func status(_ root: String) throws -> CloudStatus {
        try JSONDecoder().decode(CloudStatus.self, from: Data("""
        {"root":"\(root)","domain":"d","endpoint":"https://d","wsId":"ws\(root)","name":"Team","phase":"idle",
         "lastSyncMs":1,"error":null,"pendingDeletes":0,"pendingAdds":0,
         "usage":{"mode":"normal","cause":null,"today":0,"fleetToday":null,"cap":null,"plan":null,"resumesAt":null,"waiting":0,"liftable":false,"lifted":false},
         "me":"Ada","meId":"m-1","can":[],"superadmin":null,"workerVersion":37,"public":[],"tags":[],"presence":[],"leases":[],"notifications":{"unread":0,"latest":0},"push":{"on":true,"signedUp":false},"spaces":[]}
        """.utf8))
    }
}

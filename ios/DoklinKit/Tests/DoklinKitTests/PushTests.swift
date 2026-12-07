// Being told while the app is closed, as far as it goes without Apple:
// opening what a workspace's worker sealed (the same example the worker and
// the engine are held to, verify-harness/push-fixture.json), which of
// Apple's services a build is on, where a workspace stands for this device
// and the words for it, what the app and its notification extension tell
// each other, and each notification said once. The sign-up itself, and what
// a worker then hands the relay, are driven against a worker in
// EngineLiveTests.

import XCTest
#if canImport(CryptoKit)
import CryptoKit
#endif
@testable import DoklinKit
import DoklinPush

private let repository = URL(fileURLWithPath: #filePath)
    .deletingLastPathComponent().deletingLastPathComponent().deletingLastPathComponent()
    .deletingLastPathComponent().deletingLastPathComponent()

private func suite() throws -> UserDefaults {
    try XCTUnwrap(UserDefaults(suiteName: "doklin-test-\(UUID().uuidString)"))
}

final class PushTests: XCTestCase {
    private struct Fixture: Decodable {
        struct Payload: Decodable {
            let v: Int
            let id: String
            let ws: String
            let title: String
            let text: String
            let unread: Int
        }

        let secret: String
        let keyId: String
        let key: String
        let sealed: String
        let payload: Payload
    }

    private func fixture() throws -> Fixture {
        try JSONDecoder().decode(
            Fixture.self, from: Data(contentsOf: repository.appendingPathComponent("verify-harness/push-fixture.json"))
        )
    }

    func testASealedNotificationOpensUnderThisDevicesKeyAndNoOther() throws {
        #if canImport(CryptoKit)
        let fixture = try fixture()
        let secret = try XCTUnwrap(Data(base64Encoded: fixture.secret))
        XCTAssertEqual(secret.count, PushSeal.secretBytes)
        let key = PushSeal.key(secret: secret, keyId: fixture.keyId)
        XCTAssertEqual(key.withUnsafeBytes { Data($0) }.base64EncodedString(), fixture.key, "the key the engine signed up with")

        let pushed = try XCTUnwrap(PushSeal.open(fixture.sealed, keyId: fixture.keyId, secret: secret))
        XCTAssertEqual(pushed.v, fixture.payload.v)
        XCTAssertEqual(pushed.id, fixture.payload.id)
        XCTAssertEqual(pushed.ws, fixture.payload.ws)
        XCTAssertEqual(pushed.title, fixture.payload.title)
        XCTAssertEqual(pushed.text, fixture.payload.text)
        XCTAssertEqual(pushed.unread, fixture.payload.unread)

        // Another workspace's key, another device's secret, a byte changed
        // on the way, and what is no notification at all.
        XCTAssertNil(PushSeal.open(fixture.sealed, keyId: "00000000000000ff", secret: secret))
        XCTAssertNil(PushSeal.open(fixture.sealed, keyId: fixture.keyId, secret: Data(repeating: 7, count: 32)))
        XCTAssertNil(PushSeal.open(fixture.sealed, keyId: fixture.keyId, secret: secret.prefix(31)))
        var changed = try XCTUnwrap(Data(base64Encoded: fixture.sealed))
        changed[20] ^= 1
        XCTAssertNil(PushSeal.open(changed.base64EncodedString(), keyId: fixture.keyId, secret: secret))
        XCTAssertNil(PushSeal.open("not base64", keyId: fixture.keyId, secret: secret))
        XCTAssertNil(PushSeal.open("", keyId: fixture.keyId, secret: secret))

        // A format this build does not know keeps the relay's line.
        let newer = Data(#"{"v":2,"id":"n-1","ws":"w-1","title":"T","text":"x","unread":1}"#.utf8)
        let sealed = try XCTUnwrap(try AES.GCM.seal(newer, using: key).combined).base64EncodedString()
        XCTAssertNil(PushSeal.open(sealed, keyId: fixture.keyId, secret: secret))
        // A field more is a newer worker's, and opens.
        let more = Data(#"{"v":1,"id":"n-1","ws":"w-1","title":"T","text":"x","unread":1,"at":5,"later":true}"#.utf8)
        let sealedMore = try XCTUnwrap(try AES.GCM.seal(more, using: key).combined).base64EncodedString()
        XCTAssertEqual(PushSeal.open(sealedMore, keyId: fixture.keyId, secret: secret)?.id, "n-1")
        #else
        throw XCTSkip("CryptoKit is Apple's: the app's check on a Mac runs this (ios.yml)")
        #endif
    }

    func testWhatAppleHandsOverNamesTheNotificationOnceTheExtensionHasOpenedIt() {
        let named = PushInfo.named([PushInfo.sealed: "x", PushInfo.key: "y", PushInfo.id: "n-1", PushInfo.ws: "w-1"])
        XCTAssertEqual(named?.id, "n-1")
        XCTAssertEqual(named?.ws, "w-1")
    }

    func testABuildSaysWhichOfApplesServicesGaveItsAddress() {
        // A profile is a signed wrapper round a property list in plain text.
        func profile(_ inside: String) -> Data {
            Data([0x30, 0x82, 0xFF, 0xFE, 0x00]) + Data("<plist><dict>\(inside)</dict></plist>".utf8) + Data([0xA0, 0xFF, 0x00])
        }
        XCTAssertEqual(PushEnvironment.of(profile: nil), .production, "TestFlight and the App Store carry none")
        XCTAssertEqual(
            PushEnvironment.of(profile: profile("<key>Entitlements</key><dict><key>aps-environment</key>\n\t\t<string>development</string></dict>")),
            .sandbox, "a build Xcode installs"
        )
        XCTAssertEqual(
            PushEnvironment.of(profile: profile("<key>aps-environment</key><string>production</string><key>x</key><string>development</string>")),
            .production
        )
        XCTAssertEqual(PushEnvironment.of(profile: profile("<key>get-task-allow</key><true/>")), .production)
        XCTAssertEqual(PushEnvironment.sandbox.rawValue, "sandbox", "as the engine takes it (cloud_set_push)")
        XCTAssertEqual(PushEnvironment.production.rawValue, "production")
    }

    private func status(on: Bool?, signedUp: Bool = false, worker: Int? = 37, can: [String] = []) throws -> CloudStatus {
        let said = on.map { $0 ? "true" : "false" } ?? "null"
        let listed = can.map { "\"\($0)\"" }.joined(separator: ",")
        return try JSONDecoder().decode(CloudStatus.self, from: Data("""
        {"root":"/w","domain":"notes.example.com","endpoint":"https://notes.example.com","wsId":"ws-1","name":"Team","phase":"idle",
         "lastSyncMs":1,"error":null,"pendingDeletes":0,"pendingAdds":0,
         "usage":{"mode":"normal","cause":null,"today":0,"fleetToday":null,"cap":null,"plan":null,"resumesAt":null,"waiting":0,"liftable":false,"lifted":false},
         "me":"Ada","meId":"m-1","can":[\(listed)],"superadmin":"Maya","workerVersion":\(worker.map { "\($0)" } ?? "null"),"public":[],"tags":[],"presence":[],"leases":[],
         "notifications":{"unread":0,"latest":0},"push":{"on":\(said),"signedUp":\(signedUp)},"spaces":[]}
        """.utf8))
    }

    func testWhereAWorkspaceStandsForThisDeviceIsTheFirstThingInTheWay() throws {
        func state(_ status: CloudStatus, banners: Bool = true, _ permission: PushPermission? = .allowed, problem: String? = nil) -> PushState? {
            PushState.of(status, banners: banners, permission: permission, problem: problem)
        }
        // Not known yet: the domain has not answered, or iOS has not.
        XCTAssertNil(state(try status(on: nil, worker: nil)))
        XCTAssertNil(state(try status(on: true), nil))
        // The workspace's side first: nothing on this device changes it.
        XCTAssertEqual(state(try status(on: nil, signedUp: true), banners: false, .off), .workerBehind)
        XCTAssertEqual(state(try status(on: false, signedUp: true), banners: false, .off), .workspaceOff)
        // Then this device's own.
        XCTAssertEqual(state(try status(on: true, signedUp: true), banners: false, .unasked), .noBanners)
        XCTAssertEqual(state(try status(on: true), .unasked), .unasked)
        XCTAssertEqual(state(try status(on: true, signedUp: true), .off), .off)
        XCTAssertEqual(state(try status(on: true), problem: "No."), .unregistered("No."))
        XCTAssertEqual(state(try status(on: true)), .pending)
        XCTAssertEqual(state(try status(on: true, signedUp: true), problem: "No."), .told, "signed up is signed up, whatever went wrong since")
    }

    func testTheWordsNameWhoCanDoSomethingAboutIt() {
        func words(_ state: PushState, manages: Bool = false, superadmin: String? = "Maya") -> String {
            PushWords.state(state, device: "iPhone", domain: "notes.example.com", manages: manages, superadmin: superadmin)
        }
        XCTAssertEqual(words(.told), "This iPhone is told of a mention or a share.")
        XCTAssertEqual(words(.pending), "This iPhone has not signed up with notes.example.com yet. It does the next time it reaches it.")
        XCTAssertEqual(words(.off), "Notifications are turned off for Doklin in this iPhone’s Settings.")
        XCTAssertEqual(
            words(.workerBehind), "This workspace’s worker needs an update before it can notify this iPhone. Maya can update it from a Mac."
        )
        XCTAssertEqual(
            words(.workerBehind, manages: true), "This workspace’s worker needs an update before it can notify this iPhone. Update it from a Mac."
        )
        XCTAssertEqual(
            words(.workerBehind, superadmin: nil),
            "This workspace’s worker needs an update before it can notify this iPhone. Whoever set the domain up can update it from a Mac."
        )
        XCTAssertEqual(
            words(.unregistered(PushWords.noAddress("no valid “aps-environment” entitlement string found for application", device: "iPhone"))),
            "Apple gave this iPhone no address for notifications: No valid “aps-environment” entitlement string found for application. Doklin tries again each time it opens."
        )
        XCTAssertEqual(PushWords.ask(tells: true), "Notify me when Doklin is closed")
        XCTAssertEqual(PushWords.ask(tells: false), "Show the count on Doklin’s icon")
    }

    /// The switch and what is under it say what the Mac's Cloud panel says
    /// (src/cloud.ts): change both.
    func testTheSwitchIsCalledWhatTheMacCallsIt() throws {
        let mac = try String(contentsOf: repository.appendingPathComponent("src/cloud.ts"), encoding: .utf8)
        XCTAssertTrue(mac.contains("PUSH_LABEL = \"\(PushWords.label)\""), PushWords.label)
        let on = PushWords.hint(on: true, manages: false, superadmin: nil)
        XCTAssertTrue(mac.contains("return \"\(on)\";"), on)
        XCTAssertEqual(PushWords.hint(on: false, manages: true, superadmin: nil), on, "whoever can turn it on reads what it does")
        let asked = PushWords.hint(on: false, manages: false, superadmin: "Maya")
        let unnamed = PushWords.hint(on: false, manages: false, superadmin: nil)
        let stem = "Off for this workspace: an iPhone or iPad hears of a mention or a share only when Doklin is opened. Turning it on is the superadmin’s — "
        XCTAssertEqual(asked, stem + "ask Maya.")
        XCTAssertEqual(unnamed, stem + "whoever set the domain up.")
        XCTAssertTrue(mac.contains("`\(stem)${"), stem)
        XCTAssertTrue(mac.contains("`ask ${superadmin}` : \"whoever set the domain up\""))
    }

    func testWhatTheAppAndItsExtensionTellEachOther() throws {
        let shared = PushShared(defaults: try suite())
        // Said: a key each, so neither side writes over the other's.
        XCTAssertFalse(shared.said("n-1"))
        shared.say("n-1", at: Date(timeIntervalSince1970: 1_000))
        shared.say("n-2", at: Date(timeIntervalSince1970: 2_000))
        XCTAssertTrue(shared.said("n-1") && shared.said("n-2"))
        shared.unsay("n-2")
        XCTAssertFalse(shared.said("n-2"))
        shared.unsay("n-2")
        shared.say("n-3", at: Date(timeIntervalSince1970: 3_000))
        shared.forget(before: Date(timeIntervalSince1970: 2_500))
        XCTAssertFalse(shared.said("n-1"), "long said")
        XCTAssertTrue(shared.said("n-3"))

        // Unread: the icon says every workspace's, added up.
        XCTAssertEqual(shared.unread, 0)
        shared.setUnread(3, for: "w-1")
        shared.setUnread(4, for: "w-2")
        XCTAssertEqual(shared.unread, 7)
        shared.setUnread(5, for: "w-1")
        XCTAssertEqual(shared.unread, 9, "a workspace's newest count takes the place of its last")
        // The app knows better once it has asked: these, and no others.
        shared.keep(unread: ["w-1": 0, "w-3": 2])
        XCTAssertEqual(shared.unread, 2, "w-2 is no longer on this device")
        shared.setUnread(-4, for: "w-3")
        XCTAssertEqual(shared.unread, 0)
        XCTAssertTrue(shared.said("n-3"), "one does not touch the other")
    }

    /// The app and the extension are in the group this names, or neither
    /// can read what the other kept.
    func testBothEntitlementsNameTheGroup() throws {
        for file in ["ios/Doklin.entitlements", "ios/DoklinNotify.entitlements"] {
            let text = try String(contentsOf: repository.appendingPathComponent(file), encoding: .utf8)
            XCTAssertTrue(
                text.contains("<key>com.apple.security.application-groups</key>\n\t<array>\n\t\t<string>\(PushShared.group)</string>"),
                file
            )
        }
    }
}

@MainActor
final class PushOnceTests: XCTestCase {
    private func notification(_ id: String) throws -> CloudNotification {
        try JSONDecoder().decode(CloudNotification.self, from: Data("""
        {"id":"\(id)","kind":"mention","actor":"m-maya","by":"Maya","text":"Maya mentioned you in “Plan”","name":"Plan",
         "path":"Library/Plan.md","dir":false,"section":"Library","library":false,"at":1000,"read":false}
        """.utf8))
    }

    /// A banner said one while the app was closed: the app's next poll names
    /// it too, and it is not said twice. What no banner said is.
    func testWhatABannerSaidIsNotSaidAgain() throws {
        let shared = PushShared(defaults: try suite())
        let device = Workspaces(remembered: try suite(), shared: shared)
        shared.say("n-banner")
        device.notified("/w", [try notification("n-new"), try notification("n-banner")])
        XCTAssertEqual(device.news?.items.map(\.id), ["n-new"])
        XCTAssertEqual(device.news?.root, "/w")

        let news = try XCTUnwrap(device.news)
        device.said(news)
        device.notified("/w", [try notification("n-banner")])
        XCTAssertNil(device.news, "nothing but what the banner said")
    }

    /// One that comes while the app is in front shows no banner, though the
    /// extension wrote it down as it does every one: the app says it,
    /// whichever of the engine and iOS speaks first.
    func testWhatCameWhileTheAppWasInFrontIsSaidByTheApp() throws {
        let shared = PushShared(defaults: try suite())
        let device = Workspaces(remembered: try suite(), shared: shared)

        // iOS first, then the engine's poll.
        shared.say("n-1")
        XCTAssertFalse(device.unsaid("n-1"), "the engine has not named it yet: it is asked")
        XCTAssertFalse(shared.said("n-1"))
        device.notified("/w", [try notification("n-1")])
        XCTAssertEqual(device.news?.items.map(\.id), ["n-1"])
        device.said(try XCTUnwrap(device.news))

        // The engine's poll first, then iOS.
        shared.say("n-2")
        device.notified("/w", [try notification("n-2")])
        XCTAssertNil(device.news, "held: a banner may have said it")
        XCTAssertTrue(device.unsaid("n-2"), "none did")
        XCTAssertEqual(device.news?.items.map(\.id), ["n-2"])
        XCTAssertEqual(device.news?.root, "/w")

        // The extension's mark landing late changes nothing.
        device.said(try XCTUnwrap(device.news))
        XCTAssertFalse(device.unsaid("n-3"))
        shared.say("n-3")
        device.notified("/w", [try notification("n-3")])
        XCTAssertEqual(device.news?.items.map(\.id), ["n-3"])
    }

    /// Without the extension's store (a test, a device with no group),
    /// everything new is said, as before push.
    func testWithNothingSharedEverythingNewIsSaid() throws {
        let device = Workspaces(remembered: try suite())
        device.notified("/w", [try notification("n-1")])
        XCTAssertEqual(device.news?.items.map(\.id), ["n-1"])
        device.said(try XCTUnwrap(device.news))
        device.notified("/w", [])
        XCTAssertNil(device.news, "nothing new is no news")
    }
}

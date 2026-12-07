// Being told while the app is closed, as far as it goes without Apple:
// opening what a workspace's worker sealed (the same example the worker and
// the engine are held to, verify-harness/push-fixture.json), which of
// Apple's services a build is on, where a workspace stands for this device
// and the words for it, what the app and its notification extension tell
// each other, each notification said once, and which banners come down once
// what they are of is read. The sign-up itself, what a worker then hands the
// relay, and a read on another device are driven against a worker in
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

/// The banners a test says are up, in place of iOS's.
@MainActor
final class Banners: PushBanners {
    private(set) var up: [PushBanner]
    /// Each time some were taken down: their keys.
    private(set) var takenDown: [[String]] = []

    init(_ up: [PushBanner] = []) {
        self.up = up
    }

    func put(_ banners: [PushBanner]) {
        up = banners
    }

    func shown() async -> [PushBanner] { up }

    func takeDown(_ keys: [String]) async {
        takenDown.append(keys)
        up.removeAll { keys.contains($0.key) }
    }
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

        struct Read: Decodable {
            struct Payload: Decodable {
                let v: Int
                let ws: String
                let at: Double
                let unread: Int
                let left: [String]
                let since: Double
            }

            let sealed: String
            let payload: Payload
        }

        let secret: String
        let keyId: String
        let key: String
        let sealed: String
        let payload: Payload
        let read: Read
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
        let written: [AnyHashable: Any] = [
            PushInfo.sealed: "x", PushInfo.key: "y", PushInfo.id: "n-1", PushInfo.ws: "w-1", PushInfo.at: 1_782_900_000_000.0,
        ]
        XCTAssertEqual(PushInfo.named(written), PushInfo.Named(id: "n-1", ws: "w-1", at: 1_782_900_000_000))
        // As iOS hands a number back.
        var bridged = written
        bridged[PushInfo.at] = NSNumber(value: 1_782_900_000_000.0)
        XCTAssertEqual(PushInfo.named(bridged)?.at, 1_782_900_000_000)
        // One that did not say when it was written is still named.
        XCTAssertEqual(PushInfo.named([PushInfo.id: "n-1", PushInfo.ws: "w-1"]), PushInfo.Named(id: "n-1", ws: "w-1"))
        XCTAssertNil(PushInfo.named([PushInfo.sealed: "x", PushInfo.key: "y"]), "what does not open names nothing")
    }

    /// Word of what is left unread after a read somewhere else, as the
    /// worker seals it: the same example the worker's tests open.
    func testWordOfAReadOpensUnderThisDevicesKeyAsWhatIsLeftUnread() throws {
        #if canImport(CryptoKit)
        let fixture = try fixture()
        let secret = try XCTUnwrap(Data(base64Encoded: fixture.secret))
        let word = try XCTUnwrap(PushSeal.openRead(fixture.read.sealed, keyId: fixture.keyId, secret: secret))
        XCTAssertEqual(word.v, fixture.read.payload.v)
        XCTAssertEqual(word.ws, fixture.read.payload.ws)
        XCTAssertEqual(word.at, fixture.read.payload.at)
        XCTAssertEqual(word.unread, fixture.read.payload.unread)
        XCTAssertEqual(word.left, fixture.read.payload.left)
        XCTAssertEqual(word.since, fixture.read.payload.since)
        XCTAssertEqual(word.read, PushRead(ws: word.ws, left: Set(word.left), since: word.since, upTo: word.at))

        // Neither opens as the other: they are told apart by what they hold.
        XCTAssertNil(PushSeal.open(fixture.read.sealed, keyId: fixture.keyId, secret: secret))
        XCTAssertNil(PushSeal.openRead(fixture.sealed, keyId: fixture.keyId, secret: secret))
        XCTAssertNil(PushSeal.openRead(fixture.read.sealed, keyId: "00000000000000ff", secret: secret))
        // A format this build does not know says nothing.
        let key = PushSeal.key(secret: secret, keyId: fixture.keyId)
        let newer = Data(#"{"v":2,"kind":"read","ws":"w-1","at":5,"unread":0,"left":[]}"#.utf8)
        let sealed = try XCTUnwrap(try AES.GCM.seal(newer, using: key).combined).base64EncodedString()
        XCTAssertNil(PushSeal.openRead(sealed, keyId: fixture.keyId, secret: secret))
        #else
        throw XCTSkip("CryptoKit is Apple's: the app's check on a Mac runs this (ios.yml)")
        #endif
    }

    /// The fixture's word, as it is written: what the worker's own test
    /// opens (cloud-worker/test/run.mjs), read here without CryptoKit.
    func testWordOfAReadIsReadByTheNamesTheWorkerWritesItIn() throws {
        let example = try XCTUnwrap(
            (try JSONSerialization.jsonObject(
                with: Data(contentsOf: repository.appendingPathComponent("verify-harness/push-fixture.json"))
            ) as? [String: Any])?["read"] as? [String: Any]
        )
        let payload = try JSONSerialization.data(withJSONObject: try XCTUnwrap(example["payload"]))
        let word = try JSONDecoder().decode(PushedRead.self, from: payload)
        XCTAssertEqual(word.v, Pushed.format)
        XCTAssertEqual(word.ws, "w-5eed0001")
        XCTAssertEqual(word.at, 1_782_900_060_000)
        XCTAssertEqual(word.unread, 2)
        XCTAssertEqual(word.left, ["n-0123456789abcdef", "n-00000000000000aa"])
        XCTAssertEqual(word.since, 1_782_899_000_000)
        // Where `left` is every unread one, it says no `since`.
        let whole = try JSONDecoder().decode(PushedRead.self, from: Data(#"{"v":1,"kind":"read","ws":"w-1","at":9,"unread":0,"left":[]}"#.utf8))
        XCTAssertEqual(whole.read, PushRead(ws: "w-1", left: [], upTo: 9))
    }

    @MainActor
    func testTheBannersOfWhatWasReadComeDownAndNoOthers() async {
        func banner(_ id: String, ws: String = "w-1", at: Double? = 100) -> PushBanner {
            PushBanner(key: "\(ws)/\(id)", named: PushInfo.Named(id: id, ws: ws, at: at))
        }
        // Everything of w-1's up to when the word was worked out, but what
        // is left unread.
        let read = PushRead(ws: "w-1", left: ["n-2"], upTo: 200)
        XCTAssertTrue(read.covers(banner("n-1").named))
        XCTAssertFalse(read.covers(banner("n-2").named), "still unread")
        XCTAssertFalse(read.covers(banner("n-1", ws: "w-2").named), "another workspace's")
        XCTAssertTrue(read.covers(banner("n-3", at: 200).named))
        XCTAssertFalse(read.covers(banner("n-3", at: 201).named), "written after the word: whoever said it did not know of it")
        XCTAssertFalse(read.covers(banner("n-4", at: nil).named), "one that cannot be placed stays")
        // More unread than the word lists: only what was written after the
        // oldest it lists is known to be read.
        let cut = PushRead(ws: "w-1", left: ["n-2"], since: 50, upTo: 200)
        XCTAssertTrue(cut.covers(banner("n-1", at: 51).named))
        XCTAssertFalse(cut.covers(banner("n-1", at: 50).named))
        XCTAssertFalse(cut.covers(banner("n-1", at: 10).named))

        let shown = Banners([
            banner("n-1"), banner("n-2"), banner("n-1", ws: "w-2"), banner("n-3", at: 201), banner("n-4", at: nil), banner("n-5", at: 7),
        ])
        await shown.clear(read)
        XCTAssertEqual(shown.up.map(\.key), ["w-1/n-2", "w-2/n-1", "w-1/n-3", "w-1/n-4"])
        XCTAssertEqual(shown.takenDown, [["w-1/n-1", "w-1/n-5"]], "in one go")
        await shown.clear(read)
        XCTAssertEqual(shown.takenDown.count, 1, "nothing to take down asks iOS nothing")
    }

    func testAPageOfTheListSaysWhichBannersComeDown() throws {
        func row(_ id: String, at: Int, read: Bool) throws -> CloudNotification {
            try JSONDecoder().decode(CloudNotification.self, from: Data("""
            {"id":"\(id)","kind":"mention","actor":"m-1","by":"Maya","text":"Maya mentioned you","name":null,"path":null,
             "dir":false,"section":null,"library":false,"at":\(at),"read":\(read)}
            """.utf8))
        }
        let rows = [try row("n-3", at: 300, read: false), try row("n-2", at: 200, read: true), try row("n-1", at: 100, read: true)]
        // The whole list: everything up to its newest row but what it shows unread.
        let whole = PushRead(ws: "w-1", newest: CloudNotifications(items: rows, unread: 1, next: nil))
        XCTAssertEqual(whole, PushRead(ws: "w-1", left: ["n-3"], upTo: 300))
        // There are older rows: what was written when its last was, or
        // before, is not this page's to say.
        let first = PushRead(ws: "w-1", newest: CloudNotifications(items: rows, unread: 1, next: "100.n-1"))
        XCTAssertEqual(first, PushRead(ws: "w-1", left: ["n-3"], since: 100, upTo: 300))
        XCTAssertNil(PushRead(ws: "w-1", newest: CloudNotifications(items: [], unread: 0, next: nil)), "no rows say nothing")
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
        XCTAssertTrue(shared.setUnread(3, for: "w-1", at: 1_000))
        XCTAssertTrue(shared.setUnread(4, for: "w-2", at: 1_000))
        XCTAssertEqual(shared.unread, 7)
        XCTAssertTrue(shared.setUnread(5, for: "w-1", at: 2_000))
        XCTAssertEqual(shared.unread, 9, "a workspace's newest count takes the place of its last")
        // Apple hands them over in no promised order: what was written
        // before the one that last said the count says nothing new.
        XCTAssertFalse(shared.setUnread(0, for: "w-1", at: 1_500), "word of a read, from before the notification after it")
        XCTAssertEqual(shared.unread, 9)
        XCTAssertTrue(shared.setUnread(4, for: "w-1", at: 2_000), "the same moment is taken as it comes")
        XCTAssertTrue(shared.setUnread(5, for: "w-1", at: nil), "and so is what does not say when")
        XCTAssertFalse(shared.setUnread(1, for: "w-1", at: 1_999))
        XCTAssertEqual(shared.unread, 9)
        // The app knows better once it has asked: these, and no others.
        shared.keep(unread: ["w-1": 0, "w-3": 2])
        XCTAssertEqual(shared.unread, 2, "w-2 is no longer on this device")
        XCTAssertTrue(shared.setUnread(6, for: "w-2", at: 500), "and what last counted there is forgotten with it")
        shared.keep(unread: ["w-1": 0, "w-3": 2])
        XCTAssertTrue(shared.setUnread(-4, for: "w-3", at: nil))
        XCTAssertEqual(shared.unread, 0)
        XCTAssertFalse(shared.setUnread(3, for: "w-1", at: 1_999), "what the app asked does not make old word new")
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

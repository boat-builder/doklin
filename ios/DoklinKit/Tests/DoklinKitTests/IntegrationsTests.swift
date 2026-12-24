// What the integrations' screens say and work out, held to the cases the
// Mac's are held to: verify-harness/integrations-fixture.json, which
// verify-harness/integrations.test.mjs checks src/integrationsPage.ts
// against. What the domain answers is the engine's, which its own tests
// drive.

import XCTest
@testable import DoklinKit

final class IntegrationsTests: XCTestCase {
    private struct Badge: Decodable { let text: String; let tone: String }
    private struct Trouble: Decodable { let title: String; let text: String; let button: String }
    private struct StageCase: Decodable {
        let about: String
        let connection: IntegrationConnection?
        let stage: String
        let badge: Badge?
        let trouble: Trouble?
    }
    private struct ItemCase: Decodable {
        struct Words: Decodable { let title: String; let note: String?; let icon: String }
        let item: IntegrationItem
        let words: Words
    }
    private struct AccountCase: Decodable { let account: IntegrationAccount; let line: String }
    private struct PlaceCase: Decodable { let path: String; let folder: IntegrationFolder?; let icon: String; let who: String }
    private struct ChoiceCase: Decodable {
        struct Choice: Decodable { let path: String; let fresh: Bool }
        let typed: String
        let folders: [String]
        let out: [Choice]
    }
    private struct Service: Decodable {
        struct Site: Decodable { let label: String; let url: String }
        struct Feature: Decodable { let icon: String; let title: String; let text: String }
        struct Key: Decodable { let url: String; let `where`: String }
        struct Webhook: Decodable { let url: String; let events: [String] }
        let id: String, name: String, about: String, does: String, category: String, may: String, needs: String, folder: String
        let website: Site
        let features: [Feature]
        let key: Key
        let webhook: Webhook
    }
    private struct Fixture: Decodable {
        let services: [Service]
        let stages: [StageCase]
        let items: [ItemCase]
        let accounts: [AccountCase]
        let places: [PlaceCase]
        let choices: [ChoiceCase]
    }

    private static let data: Data = {
        let url = URL(fileURLWithPath: #filePath)
            .deletingLastPathComponent().deletingLastPathComponent().deletingLastPathComponent()
            .deletingLastPathComponent().deletingLastPathComponent()
            .appendingPathComponent("verify-harness/integrations-fixture.json")
        guard let data = try? Data(contentsOf: url) else { fatalError("\(url.path) is missing") }
        return data
    }()

    private func fixture() throws -> Fixture { try JSONDecoder().decode(Fixture.self, from: Self.data) }

    /// The fixture's workspace, as the engine would tell it.
    private func status() throws -> CloudStatus {
        let fixture = try XCTUnwrap(JSONSerialization.jsonObject(with: Self.data) as? [String: Any])
        let json: [String: Any] = [
            "root": "/w", "domain": "acme.test", "endpoint": "https://acme.test", "wsId": "w-1", "name": fixture["workspace"]!,
            "phase": "idle", "pendingDeletes": 0, "pendingAdds": 0, "me": "You", "meId": fixture["me"]!, "can": [String](),
            "public": [String](), "tags": [String](), "presence": [String](), "leases": [String](), "spaces": fixture["spaces"]!,
            "usage": ["mode": "normal", "today": 0, "waiting": 0, "liftable": false, "lifted": false],
            "notifications": ["unread": 0, "latest": 0], "push": ["signedUp": false],
        ]
        return try JSONDecoder().decode(CloudStatus.self, from: JSONSerialization.data(withJSONObject: json))
    }

    private let service = IntegrationService.fireflies

    func testServices() throws {
        let services = try fixture().services
        XCTAssertEqual(services.map(\.id), IntegrationService.all.map(\.id))
        for (want, got) in zip(services, IntegrationService.all) {
            XCTAssertEqual([got.name, got.about, got.does, got.category], [want.name, want.about, want.does, want.category])
            XCTAssertEqual([got.may, got.needs, got.folder], [want.may, want.needs, want.folder])
            XCTAssertEqual([got.website.label, got.website.url], [want.website.label, want.website.url])
            XCTAssertEqual([got.key.url, got.key.where], [want.key.url, want.key.where])
            XCTAssertEqual([got.webhook.url] + got.webhook.events, [want.webhook.url] + want.webhook.events)
            XCTAssertEqual(got.features.map { [$0.icon.rawValue, $0.title, $0.text] }, want.features.map { [$0.icon, $0.title, $0.text] })
            XCTAssertEqual(IntegrationService.by(got.author), got)
        }
    }

    func testStages() throws {
        for c in try fixture().stages {
            XCTAssertEqual(IntegrationStage.of(c.connection).rawValue, c.stage, "stage: \(c.about)")
            let badge = IntegrationWords.badge(c.connection)
            XCTAssertEqual(badge?.text, c.badge?.text, "badge: \(c.about)")
            XCTAssertEqual(badge?.warns, c.badge.map { $0.tone == "warn" }, "badge: \(c.about)")
            guard let connection = c.connection else { continue }
            let trouble = IntegrationWords.trouble(service, connection)
            XCTAssertEqual(trouble?.title, c.trouble?.title, "trouble: \(c.about)")
            XCTAssertEqual(trouble?.text, c.trouble?.text, "trouble: \(c.about)")
            XCTAssertEqual(trouble?.button, c.trouble?.button, "trouble: \(c.about)")
        }
    }

    func testItemsAndAccounts() throws {
        for c in try fixture().items {
            let words = IntegrationWords.item(c.item)
            XCTAssertEqual([words.title, words.note, words.icon], [c.words.title, c.words.note, c.words.icon], "\(c.item)")
        }
        for c in try fixture().accounts { XCTAssertEqual(IntegrationWords.account(service, c.account), c.line) }
    }

    func testFolders() throws {
        let status = try status()
        for c in try fixture().places {
            XCTAssertEqual(IntegrationFolders.folder(at: c.path, in: status), c.folder, "the section of \(c.path)")
            XCTAssertEqual(IntegrationFolders.locked(c.path, in: status), c.icon == "lock", "the icon of \(c.path)")
            XCTAssertEqual(IntegrationFolders.whoOpens(c.path, in: status), c.who, "who opens \(c.path)")
            if let folder = c.folder { XCTAssertEqual(IntegrationFolders.path(of: folder, in: status), c.path, "\(c.path) and back") }
        }
        XCTAssertNil(IntegrationFolders.path(of: IntegrationFolder(space: "s-gone", dir: "x"), in: status))
        for c in try fixture().choices {
            XCTAssertEqual(
                IntegrationFolders.choices(c.folders, name: service.folder, typed: c.typed, in: status),
                c.out.map { IntegrationFolderChoice(path: $0.path, fresh: $0.fresh) }, "folders for \(c.typed.debugDescription)"
            )
        }
    }

    func testWhen() throws {
        var calendar = Calendar(identifier: .gregorian)
        calendar.timeZone = try XCTUnwrap(TimeZone(identifier: "Asia/Kolkata"))
        func at(_ y: Int, _ mo: Int, _ d: Int, _ h: Int, _ mi: Int) -> Date {
            calendar.date(from: DateComponents(year: y, month: mo, day: d, hour: h, minute: mi))!
        }
        func ms(_ date: Date) -> Int { Int(date.timeIntervalSince1970 * 1000) }
        let dates = HistoryDates(now: at(2027, 1, 2, 9, 0), calendar: calendar, locale: Locale(identifier: "en_GB"))
        XCTAssertEqual(IntegrationWords.when(ms(at(2027, 1, 2, 0, 5)), dates: dates), "today at 00:05")
        XCTAssertEqual(IntegrationWords.when(ms(at(2027, 1, 1, 23, 59)), dates: dates), "yesterday at 23:59")
        XCTAssertEqual(IntegrationWords.when(ms(at(2026, 12, 31, 12, 0)), dates: dates), "on 31 Dec 2026")
        XCTAssertEqual(IntegrationWords.row(ms(at(2027, 1, 2, 8, 0)), dates: dates), "Today 08:00")
        XCTAssertEqual(IntegrationWords.row(ms(at(2026, 12, 31, 12, 0)), dates: dates), "31 Dec 2026")
    }
}

// Dates a comment's field offers, held to the cases the Mac's rules are
// (verify-harness/dates-fixture.json, which verify-harness/people.test.mjs
// checks the TypeScript against): what a query offers on a day, which
// queries are the start of a typed date, and the day a date tag's words name.

import XCTest
@testable import DoklinKit

final class DatesTests: XCTestCase {
    private struct Fixture: Decodable {
        struct Today: Decodable { let year: Int; let month: Int; let day: Int }
        struct Offer: Decodable, Equatable { let label: String; let hint: String; let words: String }
        struct Offers: Decodable { let q: String; let today: Today; let offers: [Offer] }
        struct Begun: Decodable { let q: String; let begun: Bool }
        struct Named: Decodable { let words: String; let today: Today; let day: String? }
        struct Short: Decodable { let day: Today; let today: Today; let short: String }
        let offers: [Offers]
        let begun: [Begun]
        let named: [Named]
        let short: [Short]
    }

    private static let fixture: Fixture = {
        let repo = URL(fileURLWithPath: #filePath)
            .deletingLastPathComponent().deletingLastPathComponent().deletingLastPathComponent()
            .deletingLastPathComponent().deletingLastPathComponent()
        let url = repo.appendingPathComponent("verify-harness/dates-fixture.json")
        guard let data = try? Data(contentsOf: url), let fixture = try? JSONDecoder().decode(Fixture.self, from: data) else {
            fatalError("\(url.path) is missing, or is not the fixture")
        }
        return fixture
    }()

    func testAQueryOffersTheDatesTheMacOffers() {
        XCTAssertFalse(Self.fixture.offers.isEmpty)
        for c in Self.fixture.offers {
            let today = Day(year: c.today.year, month: c.today.month, day: c.today.day)
            let got = Dates.offers(for: c.q, today: today).map { Fixture.Offer(label: $0.label, hint: $0.hint, words: $0.words) }
            XCTAssertEqual(got, c.offers, "\"\(c.q)\" on \(Dates.words(today))")
        }
    }

    func testTheStartOfATypedDateIsKnownAsTheMacKnowsIt() {
        XCTAssertFalse(Self.fixture.begun.isEmpty)
        for c in Self.fixture.begun {
            XCTAssertEqual(Dates.begun(c.q), c.begun, "\"\(c.q)\"")
        }
    }

    func testWordsNameTheDayTheMacsDo() {
        XCTAssertFalse(Self.fixture.named.isEmpty)
        for c in Self.fixture.named {
            let today = Day(year: c.today.year, month: c.today.month, day: c.today.day)
            let got = Dates.named(c.words, today: today)
            XCTAssertEqual(got.map(Dates.iso), c.day, "\"\(c.words)\" on \(Dates.words(today))")
            // The day it names is a day a line holds, and back.
            if let got { XCTAssertEqual(Dates.day(iso: Dates.iso(got)), got) }
        }
        XCTAssertEqual(Dates.iso(Day(year: 999, month: 1, day: 5)), "0999-01-05")
        XCTAssertNil(Dates.day(iso: "2026-1-05"))
        XCTAssertNil(Dates.day(iso: "２０２６-01-05"), "digits are ASCII ones")
    }

    func testAChipShowsADayAsTheMacDoes() {
        XCTAssertFalse(Self.fixture.short.isEmpty)
        for c in Self.fixture.short {
            let today = Day(year: c.today.year, month: c.today.month, day: c.today.day)
            let day = Day(year: c.day.year, month: c.day.month, day: c.day.day)
            XCTAssertEqual(Dates.short(day, today: today), c.short)
        }
    }

    func testADateIsWrittenAsWords() {
        XCTAssertEqual(Dates.words(Day(year: 2026, month: 11, day: 28)), "November 28, 2026")
    }
}

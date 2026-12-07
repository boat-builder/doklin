// Dates a comment's field offers, held to the cases the Mac's rules are
// (verify-harness/dates-fixture.json, which verify-harness/people.test.mjs
// checks the TypeScript against): what a query offers on a day, and which
// queries are the start of a typed date.

import XCTest
@testable import DoklinKit

final class DatesTests: XCTestCase {
    private struct Fixture: Decodable {
        struct Today: Decodable { let year: Int; let month: Int; let day: Int }
        struct Offer: Decodable, Equatable { let label: String; let hint: String; let words: String }
        struct Offers: Decodable { let q: String; let today: Today; let offers: [Offer] }
        struct Begun: Decodable { let q: String; let begun: Bool }
        let offers: [Offers]
        let begun: [Begun]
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

    func testADateIsWrittenAsWords() {
        XCTAssertEqual(Dates.words(Day(year: 2026, month: 11, day: 28)), "November 28, 2026")
    }
}

// What the `@` list offers a comment's field, held to the cases the Mac's
// list is (verify-harness/at-fixture.json, which
// verify-harness/people.test.mjs checks the TypeScript against): where an
// `@` opens it, what it offers for what was typed, what it says with
// nothing to offer, and when it has ended. Then what is this port's own: a
// field that has no caret to go by, and what a document's row says.

import XCTest
@testable import DoklinKit

final class AtListTests: XCTestCase {
    private struct Fixture: Decodable {
        struct Today: Decodable { let year: Int; let month: Int; let day: Int }
        struct Person: Decodable { let id: String; let name: String; let gone: Bool }
        struct Documents: Decodable { let known: Bool; let from: String?; let recent: [String] }
        struct Source: Decodable { let people: Bool; let readers: [String]?; let docs: Documents? }
        struct Opens: Decodable { let text: String; let at: Int; let opens: Bool }
        struct Holds: Decodable { let query: String; let holds: Bool }
        /// A row: a date by its words, a person by their id and whether
        /// they can open the document, or a document by its path.
        struct Row: Decodable, Equatable {
            var date: String?
            var person: String?
            var opens: Bool?
            var doc: String?
        }
        struct Rows: Decodable {
            let source: String
            let query: String
            let rows: [Row]
            let none: String?
            let ended: Bool
        }
        let today: Today
        let people: [Person]
        let documents: [WorkspaceDocument]
        let sources: [String: Source]
        let opens: [Opens]
        let holds: [Holds]
        let rows: [Rows]
    }

    private static let fixture: Fixture = {
        let repo = URL(fileURLWithPath: #filePath)
            .deletingLastPathComponent().deletingLastPathComponent().deletingLastPathComponent()
            .deletingLastPathComponent().deletingLastPathComponent()
        let url = repo.appendingPathComponent("verify-harness/at-fixture.json")
        guard let data = try? Data(contentsOf: url), let fixture = try? JSONDecoder().decode(Fixture.self, from: data) else {
            fatalError("\(url.path) is missing, or is not the fixture")
        }
        return fixture
    }()

    private static var today: Day { Day(year: fixture.today.year, month: fixture.today.month, day: fixture.today.day) }

    /// One of the fixture's sources, as the list is handed it.
    private static func source(_ name: String) -> AtSource {
        guard let said = fixture.sources[name] else { fatalError("the fixture has no source called \(name)") }
        let people = fixture.people.map { MentionPerson(id: $0.id, name: $0.name, gone: $0.gone) }
        return AtSource(
            people: said.people ? people : nil,
            readers: said.readers.map(Set.init),
            documents: said.docs.map {
                AtSource.Documents(index: $0.known ? DocumentIndex(fixture.documents) : nil, from: $0.from, recent: $0.recent)
            }
        )
    }

    private func said(_ rows: [AtRow]) -> [Fixture.Row] {
        rows.map { row in
            switch row {
            case .date(let offer): return Fixture.Row(date: offer.words)
            case .person(let person, let opens): return Fixture.Row(person: person.id, opens: opens)
            case .document(let document): return Fixture.Row(doc: document.path)
            // None is handed to it here: WebhooksTests has them.
            case .agent(let agent): return Fixture.Row(person: agent.id)
            }
        }
    }

    /* ---------- The cases the Mac answers too ---------- */

    func testAnAtOpensTheListWhereItDoesOnTheMac() {
        XCTAssertFalse(Self.fixture.opens.isEmpty)
        for c in Self.fixture.opens {
            XCTAssertEqual(AtList.opens(c.text, at: c.at), c.opens, "\"\(c.text)\" at \(c.at)")
        }
        XCTAssertFalse(Self.fixture.holds.isEmpty)
        for c in Self.fixture.holds {
            XCTAssertEqual(AtList.holds(c.query), c.holds, "\"\(c.query)\"")
        }
    }

    func testTheListOffersWhatTheMacsOffers() {
        XCTAssertFalse(Self.fixture.rows.isEmpty)
        for c in Self.fixture.rows {
            let source = Self.source(c.source)
            let rows = AtList.rows(for: c.query, from: source, today: Self.today)
            let about = "\(c.source), \"\(c.query)\""
            XCTAssertEqual(said(rows), c.rows, about)
            XCTAssertEqual(rows.isEmpty ? AtList.none(for: c.query, from: source) : nil, c.none, "what it says with nothing to offer: \(about)")
            XCTAssertEqual(AtList.ended(c.query, rows: rows), c.ended, "whether it has ended: \(about)")
        }
    }

    func testTheGroupsAreCalledWhatTheMacCallsThem() {
        let rows = AtList.rows(for: "", from: Self.source("all"), today: Self.today)
        var groups: [String] = []
        for row in rows where groups.last != row.group { groups.append(row.group) }
        XCTAssertEqual(groups, ["Date", "People", "Documents"], "dates, then people, then documents")
        XCTAssertEqual(rows.filter { $0.group == "People" }.count, 5, "five people at most")
        XCTAssertEqual(rows.filter { $0.group == "Documents" }.count, 6, "six documents at most")
        XCTAssertEqual(said(AtList.rows(for: "", from: Self.source("nothing"), today: Self.today)).compactMap(\.date).count, 1)
    }

    /* ---------- A field ---------- */

    private func asking(_ text: String, from settled: Int = 0, source: String = "all") -> AtList.Asking? {
        AtList.asking(in: text, from: settled, source: Self.source(source), today: Self.today)
    }

    /// The rows a field's list shows for its text; nil when it is not up.
    private func shown(_ text: String, source: String = "all") -> [Fixture.Row]? {
        asking(text, source: source).map { said($0.rows) }
    }

    private func person(_ id: String, _ opens: Bool) -> Fixture.Row { Fixture.Row(person: id, opens: opens) }
    private func doc(_ path: String) -> Fixture.Row { Fixture.Row(doc: path) }
    private func date(_ words: String) -> Fixture.Row { Fixture.Row(date: words) }

    /// The list is up from the moment an `@` is typed, and narrows with
    /// each character after it.
    func testAFieldAsksForTheListFromTheAtOn() {
        XCTAssertEqual(asking("@")?.query, "")
        let everything: [Fixture.Row]? = said(AtList.rows(for: "", from: Self.source("all"), today: Self.today))
        XCTAssertEqual(shown("@"), everything, "everything, at once")
        let narrowed: [Fixture.Row]? = [
            person("m-1", true), person("m-8", false),
            doc("Library/Money/may forecast.md"), doc("Library/Roadmap/q1.md"), doc("Library/Roadmap/q2.md"),
        ]
        XCTAssertEqual(shown("thanks @ma"), narrowed)
        let closer: [Fixture.Row]? = [person("m-1", true), doc("Library/Money/may forecast.md")]
        XCTAssertEqual(shown("thanks @may"), closer, "narrower with each character")
        XCTAssertEqual(asking("thanks (@Maya Ch")?.query, "Maya Ch", "a name has spaces in it")
        let spaced: [Fixture.Row]? = [doc("Library/Ops/the plan for ops.md")]
        XCTAssertEqual(shown("see @the plan f"), spaced, "and so has a document's")
        XCTAssertEqual(asking("🎉 @bo")?.at, 3, "counted as JavaScript counts")
        let tomorrow: [Fixture.Row]? = [date("December 3, 2026")]
        XCTAssertEqual(shown("on @tom"), tomorrow)
    }

    func testAFieldAsksForNothingWhereTheNoteWouldNot() {
        XCTAssertNil(asking("mail me at bo@li"), "inside a word it is an address")
        XCTAssertNil(asking("no at here"))
        XCTAssertNil(asking("@ later"), "a space straight after it: it was text")
        XCTAssertNil(asking("@maya\nand more"), "never past a line's end")
        XCTAssertNil(asking("@" + String(repeating: "x", count: 61)), "too long to be a pick")
        // What was picked is settled: the list does not open on it again.
        let picked = "thanks @Maya Chen "
        XCTAssertNil(asking(picked, from: picked.utf16.count))
        XCTAssertEqual(asking(picked + "and @bo", from: picked.utf16.count)?.query, "bo")
        let linked = "@Bo Li see [budget](../../Library/Money/budget.md) "
        XCTAssertNil(asking(linked, from: linked.utf16.count))
    }

    /// With nothing to offer the list says so, until a space ends it; once
    /// ended it stays down, whatever is typed next. A date being typed
    /// keeps it up through its space.
    func testAFieldsListEndsAtASpaceWithNothingToOffer() {
        XCTAssertEqual(asking("@zz")?.none, "No person or document is called that.")
        XCTAssertEqual(asking("@zz")?.rows.count, 0)
        XCTAssertNil(asking("@zz "), "it was text after all")
        XCTAssertNil(asking("@zz maya"), "and stays text")
        XCTAssertEqual(asking("@5 ")?.none, Dates.hint)
        let typed: [Fixture.Row]? = [date("December 5, 2026")]
        XCTAssertEqual(shown("@5 dec"), typed)
        XCTAssertNil(asking("@5 dec")?.none, "nothing is said over rows")
        XCTAssertEqual(asking("@plan", source: "finding")?.none, "Finding documents…")
        XCTAssertEqual(asking("@plan", source: "people")?.none, "No person is called that.")
        XCTAssertEqual(asking("@maya", source: "documents")?.none, "No document is called that.")
        // A document in no workspace is offered a date alone, and told nothing else.
        let today: [Fixture.Row]? = [date("December 2, 2026")]
        XCTAssertEqual(shown("@", source: "nothing"), today)
        XCTAssertNil(asking("@zz", source: "nothing"), "nothing to offer, and nothing to say")
    }

    /* ---------- A document's row ---------- */

    func testADocumentsRowSaysWhereItIs() {
        let library = WorkspaceDocument(path: "Library/GTM/launch-plan.md", fileId: "f-launch", section: nil)
        let mine = WorkspaceDocument(path: "My files/todo.md", fileId: "f-todo", section: "p-me")
        let shared = WorkspaceDocument(path: "Shared with me/Board/Notes/board-plan.md", fileId: "f-board", section: "s-board")
        let founders = WorkspaceDocument(path: "Founders/Deals/terms.md", fileId: "f-terms", section: "s-founders")
        // From a document in Library: one beside it says its folder alone.
        XCTAssertEqual(
            AtList.words(of: library, among: nil, workspace: "Acme"),
            AtList.DocumentWords(name: "launch-plan", folder: "GTM", section: nil, who: nil)
        )
        XCTAssertEqual(
            AtList.words(of: mine, among: nil, workspace: "Acme"),
            AtList.DocumentWords(name: "todo", folder: "", section: "My files", who: "Only you can open it, on any device of yours.")
        )
        XCTAssertEqual(
            AtList.words(of: shared, among: nil, workspace: "Acme"),
            AtList.DocumentWords(name: "board-plan", folder: "Board/Notes", section: "Board", who: "Only the people it is shared with can open it.")
        )
        // One in a private library: the library's own folder is its
        // section's, so it is not said twice.
        XCTAssertEqual(
            AtList.words(of: founders, among: nil, workspace: "Acme"),
            AtList.DocumentWords(name: "terms", folder: "Deals", section: "Founders", who: "Only the people it is shared with can open it.")
        )
        // Told what is shared and which private libraries there are, the
        // row names the one a document is in, as the note's own list does.
        let shares = [
            "s-founders": DocLinks.ShareNamed(name: "Founders", alone: false, library: true),
            "s-board": DocLinks.ShareNamed(name: "Board", alone: false),
        ]
        XCTAssertEqual(
            AtList.words(of: founders, among: nil, workspace: "Acme", shares: shares).who, "Only the people in “Founders” can open it."
        )
        XCTAssertEqual(
            AtList.words(of: shared, among: nil, workspace: "Acme", shares: shares).who, "Only the people “Board” is shared with can open it."
        )
        XCTAssertEqual(
            AtList.words(of: founders, among: nil, workspace: "Acme", shares: ["s-founders": DocLinks.ShareNamed(name: "Founders", alone: true, library: true)]).who,
            "Only you can open it, on any device of yours.", "nobody else is in it yet"
        )
        XCTAssertEqual(AtList.words(of: mine, among: nil, workspace: "Acme", shares: shares).who, "Only you can open it, on any device of yours.")
        XCTAssertNil(AtList.words(of: founders, among: "s-founders", workspace: "Acme", shares: shares).who, "from a note in the library itself")
        // From a document in something shared: Library is named, and who can open it is not said of what everyone can.
        XCTAssertEqual(
            AtList.words(of: library, among: "s-board", workspace: "Acme"),
            AtList.DocumentWords(name: "launch-plan", folder: "GTM", section: "Library", who: nil)
        )
        XCTAssertEqual(
            AtList.words(of: shared, among: "s-board", workspace: "Acme"),
            AtList.DocumentWords(name: "board-plan", folder: "Board/Notes", section: nil, who: nil)
        )
    }
}

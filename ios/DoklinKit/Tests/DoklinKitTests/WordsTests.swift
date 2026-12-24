// What a comment shows of its words, held to the cases the Mac's comments
// are (verify-harness/words-fixture.json, which
// verify-harness/doclinks.test.mjs checks the TypeScript against): text,
// each mention as its person now, each link to a document as its words,
// what it opens and the address a tap follows.

import XCTest
@testable import DoklinKit

final class WordsTests: XCTestCase {
    private struct Fixture: Decodable {
        struct Person: Decodable { let id: String; let name: String; let gone: Bool }
        struct PersonSaid: Decodable { let id: String; let member: String }
        struct LinkSaid: Decodable { let id: String; let file: String }
        /// A part: text; a person by their id, with the name shown and
        /// whether they are gone; or a link by its destination as written,
        /// with the words shown, the document it opens, whether it is
        /// closed and the address a tap follows.
        struct Part: Decodable, Equatable {
            var text: String?
            var person: String?
            var name: String?
            var gone: Bool?
            var link: String?
            var words: String?
            var opens: String?
            var closed: Bool?
            var follow: String?
        }
        struct Case: Decodable {
            let about: String
            let text: String
            let people: Bool
            let links: Bool
            let known: Bool
            let parts: [Part]
        }
        let from: String
        let people: [Person]
        let personRecords: [PersonSaid]
        let linkRecords: [LinkSaid]
        let documents: [WorkspaceDocument]
        let cases: [Case]
    }

    private static let fixture: Fixture = {
        let repo = URL(fileURLWithPath: #filePath)
            .deletingLastPathComponent().deletingLastPathComponent().deletingLastPathComponent()
            .deletingLastPathComponent().deletingLastPathComponent()
        let url = repo.appendingPathComponent("verify-harness/words-fixture.json")
        guard let data = try? Data(contentsOf: url), let fixture = try? JSONDecoder().decode(Fixture.self, from: data) else {
            fatalError("\(url.path) is missing, or is not the fixture")
        }
        return fixture
    }()

    func testACommentShowsWhatItShowsOnTheMac() {
        let fixture = Self.fixture
        XCTAssertFalse(fixture.cases.isEmpty)
        let people = Words.People(
            records: fixture.personRecords.map { PersonRecord(id: JSString($0.id), member: JSString($0.member)) },
            list: fixture.people.map { MentionPerson(id: $0.id, name: $0.name, gone: $0.gone) }
        )
        let records = fixture.linkRecords.map { LinkRecord(id: JSString($0.id), file: JSString($0.file)) }
        let index = DocumentIndex(fixture.documents)
        for c in fixture.cases {
            let links = Words.Links(from: fixture.from, records: records, documents: c.known ? index : nil)
            let parts = Words.parts(of: c.text, people: c.people ? people : nil, links: c.links ? links : nil)
            let said = parts.map { part -> Fixture.Part in
                switch part {
                case .text(let text):
                    return Fixture.Part(text: text)
                case .person(let member, let name, let gone):
                    return Fixture.Part(person: member, name: name, gone: gone)
                // None is handed to it here: WebhooksTests has them.
                case .agent(let id, let name):
                    return Fixture.Part(person: id, name: name)
                case .link(let link):
                    return Fixture.Part(
                        link: link.link, words: link.words, opens: link.document?.path, closed: link.closed,
                        follow: Words.follow(link, from: fixture.from)
                    )
                }
            }
            XCTAssertEqual(said, c.parts, c.about)
        }
    }

    /// What a tap follows is read back as the document's path, whatever
    /// its name holds.
    func testTheAddressATapFollowsLeadsToTheDocument() {
        let from = "Library/Roadmap/q1.md"
        for name in ["a b", "100%25", "a#b", "ä?ö", "x+y&z", "we\\_ird <1>"] {
            let document = WorkspaceDocument(path: "Library/Odd/\(name).md", fileId: "f-1", section: nil)
            let address = Words.follow(WordsLink(link: "x.md", words: "x", document: document, closed: false), from: from)
            XCTAssertEqual(DocLinks.target(of: address, from: from), .document(document.path), name)
        }
        // A link with no document here goes as it is written.
        XCTAssertEqual(Words.follow(WordsLink(link: "../a b.md", words: "x", document: nil, closed: false), from: from), "../a b.md")
    }
}

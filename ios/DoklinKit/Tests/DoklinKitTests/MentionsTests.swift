// People mentioned in a document, held to the cases the Mac's rules are
// (verify-harness/people-fixture.json, which verify-harness/people.test.mjs
// checks the TypeScript against): the name a record is filed under, the
// mentions a run of text makes, and the records a sidecar holds with its
// comments' mentions. Then what is this port's own to show: a mention's
// pill in the reader and in a comment, the list a field offers, and the
// records a save and a comment leave in a sidecar.

import XCTest
@testable import DoklinKit

final class MentionsTests: XCTestCase {
    private struct Fixture: Decodable {
        struct Person: Decodable { let id: String; let name: String; let gone: Bool }
        struct Fold: Decodable { let name: String; let folded: String }
        struct Found: Decodable, Equatable { let at: Int; let end: Int; let name: String }
        struct Find: Decodable { let about: String; let text: String; let names: [String]; let found: [Found] }
        struct Record: Decodable, Equatable { let id: String; let member: String }
        struct Sidecar: Decodable {
            let about: String
            let note: [Record]?
            let bodies: [String]
            let records: [Record]
            let out: [Record]
        }
        let people: [Person]
        let fold: [Fold]
        let find: [Find]
        let sidecar: [Sidecar]
    }

    private static let fixture: Fixture = {
        let repo = URL(fileURLWithPath: #filePath)
            .deletingLastPathComponent().deletingLastPathComponent().deletingLastPathComponent()
            .deletingLastPathComponent().deletingLastPathComponent()
        let url = repo.appendingPathComponent("verify-harness/people-fixture.json")
        guard let data = try? Data(contentsOf: url), let fixture = try? JSONDecoder().decode(Fixture.self, from: data) else {
            fatalError("\(url.path) is missing, or is not the fixture")
        }
        return fixture
    }()

    private static var directory: [MentionPerson] { fixture.people.map { MentionPerson(id: $0.id, name: $0.name, gone: $0.gone) } }

    private func records(_ list: [Fixture.Record]) -> [PersonRecord] {
        list.map { PersonRecord(id: JSString($0.id), member: JSString($0.member)) }
    }

    private func said(_ list: [PersonRecord]) -> [Fixture.Record] {
        list.map { Fixture.Record(id: $0.id.string, member: $0.member.string) }
    }

    /// As JavaScript tells two strings apart: `é` is not `e` and an accent.
    private func units(_ text: String) -> [UInt16] { Array(text.utf16) }

    /* ---------- The cases the Mac answers too ---------- */

    func testANameIsFoldedAsTheMacFoldsIt() {
        XCTAssertFalse(Self.fixture.fold.isEmpty)
        for c in Self.fixture.fold {
            XCTAssertEqual(units(Mentions.fold(c.name)), units(c.folded), "fold \(c.name.debugDescription)")
        }
    }

    func testMentionsAreFoundInTextAsTheMacFindsThem() {
        XCTAssertFalse(Self.fixture.find.isEmpty)
        for c in Self.fixture.find {
            let found = Mentions.find(in: c.text, names: c.names)
            XCTAssertEqual(found.map { Fixture.Found(at: $0.at, end: $0.end, name: $0.name) }, c.found, c.about)
            XCTAssertEqual(found.map { units($0.name) }, c.found.map { units($0.name) }, "\(c.about): the names, unit for unit")
        }
    }

    func testASidecarHoldsTheRecordsTheMacWouldWrite() {
        XCTAssertFalse(Self.fixture.sidecar.isEmpty)
        for c in Self.fixture.sidecar {
            let out = Mentions.forSidecar(note: c.note.map(records), bodies: c.bodies, records: records(c.records), people: Self.directory)
            XCTAssertEqual(said(out), c.out, c.about)
        }
    }

    /* ---------- Said again by hand, so the fixture is not its own judge ---------- */

    func testAMentionIsAnAtAndAWholeName() {
        func said(_ text: String, _ names: [String]) -> [String] {
            let all = Array(text.utf16)
            return Mentions.find(in: text, names: names).map { String(decoding: all[$0.at..<$0.end], as: UTF16.self) }
        }
        XCTAssertEqual(said("Hi @Maya Chen, and maya@chen.io", ["maya chen", "chen"]), ["@Maya Chen"], "a mention, and an address that is none")
        XCTAssertEqual(said("@maya", ["maya chen"]), [], "half a name is no mention")
        XCTAssertEqual(said("(@Bo)", ["bo"]), ["@Bo"], "between brackets")
        XCTAssertEqual(Mentions.fold("  ÉMILE   Zola "), "émile zola", "trimmed, one space, lower case")
        // Two spellings of one name are two names, as they are to a Mac.
        let composed = "Jos\u{E9}", apart = "Jose\u{301}"
        XCTAssertEqual(Mentions.find(in: "@\(composed) and @\(apart)", names: [Mentions.fold(composed)]).map(\.at), [0])
    }

    func testANameTypedByHandMeansThePersonOnlyOneHas() {
        let people = [
            MentionPerson(id: "m-1", name: "Maya Chen"),
            MentionPerson(id: "m-2", name: "maya chen", gone: true),
            MentionPerson(id: "m-3", name: "Sam Lee"),
            MentionPerson(id: "m-4", name: "sam  lee"),
        ]
        XCTAssertEqual(Mentions.uniqueNames(people).keys.map(\.string), ["maya chen"], "somebody removed is not counted, two of a name are neither")
        let filed = Mentions.forSidecar(note: nil, bodies: ["@MAYA CHEN and @Sam Lee"], records: [], people: people)
        XCTAssertEqual(said(filed), [.init(id: "maya chen", member: "m-1")], "any case; never a guess between two")
    }

    /* ---------- A mention on screen ---------- */

    private let shownPeople = [
        MentionPerson(id: "m-1", name: "Maya Patel"),
        MentionPerson(id: "m-2", name: "Bo Li"),
        MentionPerson(id: "m-5", name: "Dana Old", gone: true),
    ]
    private var shownRecords: [PersonRecord] {
        [PersonRecord(id: "maya chen", member: "m-1"), PersonRecord(id: "dana", member: "m-5")]
    }

    func testACommentsMentionsShowTheirPeoplesNamesNow() {
        XCTAssertEqual(
            Mentions.parts(of: "ask @Maya Chen or @bo li, not @Dana.", records: shownRecords, people: shownPeople),
            [
                .text("ask "), .person(member: "m-1", name: "Maya Patel", gone: false), .text(" or "),
                .person(member: "m-2", name: "Bo Li", gone: false), .text(", not "),
                .person(member: "m-5", name: "Dana Old", gone: true), .text("."),
            ]
        )
        XCTAssertEqual(Mentions.parts(of: "no one here", records: shownRecords, people: shownPeople), [.text("no one here")])
        let unlisted = Mentions.shown("m-9", written: "New Person", people: shownPeople)
        XCTAssertEqual(unlisted.name, "New Person", "somebody not listed yet shows as written")
        XCTAssertFalse(unlisted.gone)
        XCTAssertEqual(Mentions.shown("m-1", written: "Maya Chen", people: []).name, "Maya Chen", "no directory: as written")
    }

    func testTheReaderShowsAPillWhereTheEditorWould() {
        let source = """
        # For @Maya Chen

        Ask @Maya Chen, or **@bo li**. Not `@Maya Chen`, nor [@Maya Chen](https://example.com), nor mail@maya chen.

        - {==with @Dana==}{>>#t1<<} too

        ```
        @Maya Chen
        ```
        """
        let read = Mentions.resolving(MarkdownDocument.parse(source), records: shownRecords, people: shownPeople)
        guard case .heading(_, let heading) = read.blocks[0].block, case .paragraph(let line) = read.blocks[1].block else {
            return XCTFail("the note did not read as a heading and a paragraph: \(read.blocks)")
        }
        XCTAssertEqual(heading, [.text("For "), .person(name: "Maya Patel", gone: false)])
        XCTAssertEqual(heading.plainText, "For @Maya Patel", "an outline and a search read the name shown")
        let pills = line.runs.filter(\.person)
        XCTAssertEqual(pills.map(\.text), ["@Maya Patel", "@Bo Li"], "in text and in bold; never in code, a link's words or an address")
        XCTAssertEqual(pills.map(\.bold), [false, true])
        XCTAssertTrue(line.runs.contains { $0.code && $0.text == "@Maya Chen" }, "code keeps its words")
        XCTAssertTrue(line.runs.contains { $0.link != nil && $0.text == "@Maya Chen" }, "a link keeps its words")
        guard case .list(let list) = read.blocks[2].block, case .paragraph(let item)? = list.items.first?.blocks.first?.block else {
            return XCTFail("the list did not read as one: \(read.blocks[2])")
        }
        let gone = item.runs.filter(\.person)
        XCTAssertEqual(gone.map(\.text), ["@Dana Old"])
        XCTAssertEqual(gone.map(\.gone), [true], "somebody removed keeps their pill, greyed")
        XCTAssertEqual(gone.map(\.highlighted), [true], "under a comment's highlight still")
        guard case .code = read.blocks[3].block else { return XCTFail("the code block is no longer one") }
        // With nobody to mean, the note is as it was.
        let plain = MarkdownDocument.parse(source)
        XCTAssertEqual(Mentions.resolving(plain, records: [], people: []), plain)
    }

    /* ---------- The list a field offers ---------- */

    func testTheListOffersWhoCanOpenTheNoteFirst() {
        let people = [
            MentionPerson(id: "m-1", name: "Maya Chen"),
            MentionPerson(id: "m-2", name: "Bo Li"),
            MentionPerson(id: "m-3", name: "Chen Wu"),
            MentionPerson(id: "m-4", name: "Alma Machen"),
            MentionPerson(id: "m-5", name: "Dana Old", gone: true),
        ]
        func names(_ query: String, _ readers: Set<String>?) -> [String] {
            Mentions.offered(for: query, people: people, readers: readers).map { "\($0.person.name)\($0.opens ? "" : " (can't)")" }
        }
        XCTAssertEqual(names("", nil), ["Alma Machen", "Bo Li", "Chen Wu", "Maya Chen"], "everyone can open a note in Library; nobody removed is offered")
        XCTAssertEqual(names("", ["m-2", "m-1"]), ["Bo Li", "Maya Chen", "Alma Machen (can't)", "Chen Wu (can't)"])
        XCTAssertEqual(names("chen", nil), ["Chen Wu", "Maya Chen", "Alma Machen"], "starts with it, a word starts with it, holds it")
        XCTAssertEqual(names("CHEN", ["m-4"]), ["Alma Machen", "Chen Wu (can't)", "Maya Chen (can't)"], "who can open it comes before how well the name fits")
        XCTAssertEqual(names("zzz", nil), [])
        XCTAssertEqual(Mentions.cannotOpenNotice(people[1]), "Bo Li can't open this. Share it?")
        XCTAssertEqual(
            Mentions.sameNameNotice(people[1]),
            "This already mentions another Bo Li. A mention goes by its name, so this one means them too."
        )
        XCTAssertTrue(Mentions.canOpen(people[0], readers: nil))
        XCTAssertFalse(Mentions.canOpen(people[0], readers: ["m-2"]))
    }

    func testAFieldAsksForTheListAfterAnAtItEndsWith() {
        func asked(_ text: String, from settled: Int = 0) -> String? { Mentions.asking(in: text, from: settled)?.query }
        XCTAssertEqual(asked("@"), "")
        XCTAssertEqual(asked("thanks @ma"), "ma")
        XCTAssertEqual(asked("thanks (@Maya Ch"), "Maya Ch", "a name has spaces in it")
        XCTAssertEqual(Mentions.asking(in: "🎉 @bo")?.at, 3, "counted as JavaScript counts")
        XCTAssertNil(asked("mail me at bo@li"), "inside a word it is an address")
        XCTAssertNil(asked("no at here"))
        XCTAssertNil(asked("@ later"), "a space straight after it: it was text")
        XCTAssertNil(asked("@maya\nand more"), "never past a line's end")
        XCTAssertNil(asked("@" + String(repeating: "x", count: 61)), "too long to be a name")
        // What was picked is settled: the list does not open on it again.
        let picked = "thanks @Maya Chen "
        XCTAssertNil(asked(picked, from: picked.utf16.count))
        XCTAssertEqual(asked(picked + "and @bo", from: picked.utf16.count), "bo")
    }

    /* ---------- What this iPhone writes ---------- */

    private func people(in sidecar: String?) -> [Fixture.Record] {
        said(sidecar.map { MetaFile.parse($0).people } ?? [])
    }

    func testASaveKeepsTheRecordsTheTextAndTheCommentsUse() {
        let directory = Self.directory
        let onDisk = MetaFile.serialize({
            var meta = EntityMeta()
            meta.mthreads = [MdThread(id: "t1", comments: [CommentEntry(author: "Sherin", at: 1000, body: "over to @Bo Li")])]
            meta.people = [PersonRecord(id: "bo li", member: "m-2"), PersonRecord(id: "sam lee", member: "m-3")]
            return meta
        }())
        // The text mentions Maya now, and Sam no longer: Sam's record goes
        // once the text is down, Bo's stays for the comment.
        let plan = MetaFile.withRecords(onDisk, links: [], people: [PersonRecord(id: "maya chen", member: "m-1")], directory: directory)
        XCTAssertEqual(
            people(in: plan.whileWriting),
            [.init(id: "bo li", member: "m-2"), .init(id: "maya chen", member: "m-1"), .init(id: "sam lee", member: "m-3")],
            "while the text is written, the records of both texts"
        )
        XCTAssertEqual(
            people(in: plan.then), [.init(id: "bo li", member: "m-2"), .init(id: "maya chen", member: "m-1")],
            "then the ones the new text and the comments use"
        )
        XCTAssertEqual(MetaFile.parse(plan.then ?? "").mthreads.count, 1, "everything else in it is kept")
        // A note with no sidecar gets one for its first mention, in one write.
        let first = MetaFile.withRecords(nil, links: [], people: [PersonRecord(id: "bo li", member: "m-2")], directory: directory)
        XCTAssertEqual(first.whileWriting, "{\"doklin\":\"meta\",\"v\":1}\n{\"t\":\"person\",\"id\":\"bo li\",\"member\":\"m-2\"}\n")
        XCTAssertNil(first.then)
        // The same records again: nothing is written.
        let same = MetaFile.withRecords(first.whileWriting, links: [], people: [PersonRecord(id: "bo li", member: "m-2")], directory: directory)
        XCTAssertNil(same.whileWriting)
        XCTAssertNil(same.then)
    }

    func testACommentFilesWhomItMentions() throws {
        let directory = Self.directory
        var document = DocumentComments(md: "# Plan\n\nShip the boat on Friday.\n", meta: nil, html: nil)
        try document.start(on: "Ship the boat", body: "@Bo Li and @Sam Lee, can you?", author: "Sherin", at: 5000, id: "t1")
        // Bo by the name only one person has; Sam, a name two share, by the pick.
        document.filePeople(picked: [PersonRecord(id: "sam lee", member: "m-4")], directory: directory)
        XCTAssertEqual(said(document.meta.people), [.init(id: "bo li", member: "m-2"), .init(id: "sam lee", member: "m-4")])
        XCTAssertEqual(people(in: document.metaText(fileExists: false)), [.init(id: "bo li", member: "m-2"), .init(id: "sam lee", member: "m-4")])
        // A reply that mentions nobody new leaves them as they are; a pick
        // of a name that has its record changes nothing.
        try document.reply(to: "t1", body: "thanks", author: "Sherin", at: 6000)
        document.filePeople(picked: [PersonRecord(id: "sam lee", member: "m-3")], directory: directory)
        XCTAssertEqual(said(document.meta.people), [.init(id: "bo li", member: "m-2"), .init(id: "sam lee", member: "m-4")])
        XCTAssertEqual(document.bodies, ["@Bo Li and @Sam Lee, can you?", "thanks"])
    }
}

// Which tapped links are links to a page — the ones the app follows itself
// rather than handing to a browser. What a link names is the engine's to
// read (engine/src/cloud/link.rs); these hold only its address and scheme.
//
// And links from a note to other documents, held to the cases the Mac's are
// (verify-harness/links-fixture.json, which verify-harness/doclinks.test.mjs
// checks the TypeScript against): the key a link's record is filed under,
// the path between two notes, and what a link opens and shows; the links a
// comment's words write, what a pick in a comment's field writes and
// files, and the records a sidecar holds with its comments' links; the
// documents the `@` list offers, with what it says of them; and how the
// notes that link to a document are listed (`LinkedFrom`).

import XCTest
@testable import DoklinKit

final class LinksTests: XCTestCase {
    private func url(_ text: String) throws -> URL {
        try XCTUnwrap(URL(string: text))
    }

    private struct Fixture: Decodable {
        struct Key: Decodable { let href: String; let key: String? }
        struct Target: Decodable { let key: String; let from: String; let path: String?; let drive: DriveTarget? }
        struct Between: Decodable { let from: String; let to: String; let path: String; let href: String }
        struct Record: Decodable, Equatable { let id: String; let file: String }
        struct Resolve: Decodable {
            let about: String
            let note: String
            let records: [Record]
            let href: String
            let words: String
            let by: String?
            let opens: String?
            let shown: String
        }
        struct Found: Decodable, Equatable { let at: Int; let end: Int; let words: String; let href: String }
        struct InWords: Decodable { let about: String; let text: String; let links: [Found] }
        struct Pick: Decodable { let from: String; let doc: WorkspaceDocument; let link: String; let record: Record? }
        struct From: Decodable { let path: String; let section: String? }
        struct Sidecar: Decodable {
            let about: String
            let note: [Record]?
            let bodies: [String]
            let records: [Record]
            let from: From
            let known: Bool
            let out: [Record]
        }
        struct Offered: Decodable { let about: String; let query: String; let note: String?; let recent: [String]; let paths: [String] }
        struct Share: Decodable {
            let name: String
            let alone: Bool
            let library: Bool
            var named: DocLinks.ShareNamed { DocLinks.ShareNamed(name: name, alone: alone, library: library) }
        }
        struct WhoCanOpen: Decodable { let doc: WorkspaceDocument; let workspace: String; let share: Share?; let said: String }
        struct PickNotice: Decodable { let doc: WorkspaceDocument; let from: String?; let share: Share?; let notice: String? }
        struct FolderWithin: Decodable { let path: String; let inSection: Bool; let folder: String }
        let key: [Key]
        let target: [Target]
        let relativePath: [Between]
        let documents: [WorkspaceDocument]
        let resolve: [Resolve]
        let inWords: [InWords]
        let wordsLink: [Pick]
        let sidecar: [Sidecar]
        let offered: [Offered]
        let whoCanOpen: [WhoCanOpen]
        let pickNotice: [PickNotice]
        let folderWithin: [FolderWithin]
    }

    private static let fixture: Fixture = {
        let repo = URL(fileURLWithPath: #filePath)
            .deletingLastPathComponent().deletingLastPathComponent().deletingLastPathComponent()
            .deletingLastPathComponent().deletingLastPathComponent()
        let url = repo.appendingPathComponent("verify-harness/links-fixture.json")
        guard let data = try? Data(contentsOf: url), let fixture = try? JSONDecoder().decode(Fixture.self, from: data) else {
            fatalError("\(url.path) is missing, or is not the fixture")
        }
        return fixture
    }()

    private func records(_ list: [Fixture.Record]) -> [LinkRecord] {
        list.map { LinkRecord(id: JSString($0.id), file: JSString($0.file)) }
    }

    private func said(_ list: [LinkRecord]) -> [Fixture.Record] {
        list.map { Fixture.Record(id: $0.id.string, file: $0.file.string) }
    }

    func testALinksRecordIsFiledUnderItsDestinationAsTheMacFilesIt() {
        for c in Self.fixture.key {
            XCTAssertEqual(DocLinks.key(of: c.href), c.key, c.href)
        }
        for c in Self.fixture.relativePath {
            XCTAssertEqual(DocLinks.relativePath(from: c.from, to: c.to), c.path, "\(c.from) → \(c.to)")
            XCTAssertEqual(DocLinks.keyTarget(c.path, from: c.from), c.to, "and back")
            XCTAssertEqual(DocLinks.href(of: c.path), c.href, "the destination written for \(c.path)")
            XCTAssertEqual(DocLinks.key(of: c.href), c.path, "and read back")
        }
        XCTAssertEqual(DocLinks.href(of: "naïve 😀 (a)&b+c.md"), "naïve 😀 (a)&b+c.md", "only %, # and ? are encoded")
        XCTAssertEqual(DocLinks.href(of: "#\u{20E3} keycap.md"), "%23\u{20E3} keycap.md", "by its scalars, as the Mac counts them")
    }

    /// A key leads where the Mac's does: to a path, or for a Drive file's
    /// link to the file, never to a path.
    func testAKeyLeadsWhereTheMacsDoes() {
        XCTAssertTrue(Self.fixture.target.contains { $0.drive != nil }, "the cases of a Drive link were not read")
        for c in Self.fixture.target {
            XCTAssertEqual(DocLinks.keyTarget(c.key, from: c.from), c.path, "\(c.key) from \(c.from)")
            XCTAssertEqual(DocLinks.driveTarget(c.key), c.drive, "the Drive file \(c.key) names")
        }
    }

    /// What the engine says of a Drive file's link (`cloud_link_target`).
    func testTheEnginesWordsForADriveLinkAreRead() throws {
        let said = #"{"domain":"notes.example.com","wsId":"w-0a1b2c3d4e5f","root":"/w","path":null,"drive":{"space":"","file":"d-0a1b2c3d4e5f","version":3}}"#
        let target = try JSONDecoder().decode(PageLinkTarget.self, from: Data(said.utf8))
        XCTAssertNil(target.path)
        XCTAssertEqual(target.drive, DriveTarget(space: "", file: "d-0a1b2c3d4e5f", version: 3))
        let page = #"{"domain":"notes.example.com","wsId":"w-0a1b2c3d4e5f","root":null,"path":null,"drive":null}"#
        XCTAssertNil(try JSONDecoder().decode(PageLinkTarget.self, from: Data(page.utf8)).drive)
    }

    func testALinkOpensAndShowsWhatItDoesOnTheMac() {
        let index = DocumentIndex(Self.fixture.documents)
        for c in Self.fixture.resolve {
            let resolved = DocLinks.resolve(c.href, from: c.note, records: records(c.records), in: index)
            let by: String? = switch resolved {
            case .record?: "record"
            case .path?: "path"
            case nil: nil
            }
            XCTAssertEqual(by, c.by, c.about)
            XCTAssertEqual(resolved?.document?.path, c.opens, c.about)
            XCTAssertEqual(resolved.map { DocLinks.shownWords(c.words, $0) } ?? c.words, c.shown, c.about)
        }
    }

    /// The reader shows a note with each link resolved: a renamed document's
    /// named link in its name now and leading where it is, the author's
    /// words kept, and a link whose file can't be opened closed.
    func testTheReaderShowsEachLinkWhereItsFileIsNow() {
        let index = DocumentIndex(Self.fixture.documents)
        let note = "Library/Roadmap/q1.md"
        let source = """
        See [launch-plan](../GTM/launch-plan.md#friday), [the *plan*](plan.md) and [new](new.md).

        > [!NOTE]
        > Read [launch-plan](../GTM/launch-plan.md) first.

        - [board-plan](../Board/board-plan.md)

        [Brief 5](<../Briefs/Brief 5.md#numbers>)
        """
        let filed = records([
            .init(id: "../GTM/launch-plan.md", file: "f-launch"),
            .init(id: "plan.md", file: "f-gone"),
            .init(id: "../Board/board-plan.md", file: "f-board"),
            .init(id: "../Briefs/Brief 5.md", file: "f-brief"),
        ])
        let shown = DocLinks.resolving(MarkdownDocument.parse(source), in: note, records: filed, documents: index)
        guard case .paragraph(let words)? = shown.blocks.first?.block else { return XCTFail("a paragraph") }
        XCTAssertEqual(words, [
            .text("See "),
            .link(destination: "../GTM/launch-plan-v2.md#friday", children: [.text("launch-plan-v2")]),
            .text(", "),
            .closedLink([.text("the "), .emphasis([.text("plan")])]),
            .text(" and "),
            .link(destination: "new.md", children: [.text("new")]),
            .text("."),
        ])
        XCTAssertEqual(words.runs.first { $0.closed }?.text, "the ", "a closed link's words, as saved")
        XCTAssertNil(words.runs.first { $0.closed }?.link)
        guard case .list(let list)? = shown.blocks.dropLast().last?.block, case .paragraph(let item)? = list.items.first?.blocks.first?.block else {
            return XCTFail("a list")
        }
        guard case .paragraph(let brief)? = shown.blocks.last?.block else { return XCTFail("a paragraph") }
        XCTAssertEqual(
            brief,
            [.link(destination: "../Briefs/Growth Intelligence Brief %235.md#numbers", children: [.text("Growth Intelligence Brief #5")])],
            "a # in the name it has now is written %23, and is read back as the name"
        )
        if case .link(let destination, _)? = brief.first {
            XCTAssertEqual(DocLinks.target(of: destination, from: note), .document("Library/Briefs/Growth Intelligence Brief #5.md"))
        }
        // In another section, wherever the fixture has it: two folders up from the note.
        let board = Self.fixture.documents.first { $0.fileId == "f-board" }?.path ?? ""
        XCTAssertEqual(item, [.link(destination: "../../\(board)", children: [.text("board-plan")])])
        guard case .callout(_, let inside)? = shown.blocks.dropFirst().first?.block, case .paragraph(let said)? = inside.first?.block else {
            return XCTFail("a callout")
        }
        XCTAssertEqual(said, [.text("Read "), .link(destination: "../GTM/launch-plan-v2.md", children: [.text("launch-plan-v2")]), .text(" first.")], "inside a callout too")
        let none = DocLinks.resolving(MarkdownDocument.parse(source), in: note, records: [], documents: index)
        XCTAssertEqual(none, MarkdownDocument.parse(source), "no records: the note as written")
    }

    /* ---------- Links in a comment's words ---------- */

    func testACommentsWordsWriteTheLinksTheyDoOnTheMac() {
        XCTAssertFalse(Self.fixture.inWords.isEmpty)
        for c in Self.fixture.inWords {
            let found = DocLinks.links(inWords: c.text).map { Fixture.Found(at: $0.at, end: $0.end, words: $0.words, href: $0.href) }
            XCTAssertEqual(found, c.links, c.about)
        }
    }

    func testAPickInACommentsFieldWritesAndFilesWhatItDoesOnTheMac() {
        XCTAssertFalse(Self.fixture.wordsLink.isEmpty)
        for c in Self.fixture.wordsLink {
            let link = DocLinks.wordsLink(from: c.from, to: c.doc)
            XCTAssertEqual(link, c.link, c.doc.path)
            XCTAssertEqual(DocLinks.wordsRecord(from: c.from, to: c.doc).map { said([$0]) } ?? [], c.record.map { [$0] } ?? [], c.doc.path)
            // What is written is read back as it was meant: the whole of it
            // one link, its words the document's name, its destination the
            // one the record is filed under.
            let read = DocLinks.links(inWords: link)
            XCTAssertEqual(read.count, 1, link)
            XCTAssertEqual(read.first?.at, 0, link)
            XCTAssertEqual(read.first?.end, link.utf16.count, link)
            XCTAssertEqual(read.first?.words, DocLinks.documentName(c.doc.path), link)
            if let record = c.record { XCTAssertEqual(read.first.flatMap { DocLinks.key(of: $0.href) }, record.id, link) }
        }
    }

    func testASidecarHoldsItsCommentsLinksAsTheMacs() {
        XCTAssertFalse(Self.fixture.sidecar.isEmpty)
        let index = DocumentIndex(Self.fixture.documents)
        for c in Self.fixture.sidecar {
            let out = DocLinks.forSidecar(
                note: c.note.map(records), bodies: c.bodies, records: records(c.records), from: c.from.path, section: c.from.section,
                documents: c.known ? index : nil
            )
            XCTAssertEqual(said(out), c.out, c.about)
        }
    }

    /// A comment written here files the documents it links: by the pick
    /// that made the link, else by its path where everyone who reads the
    /// note can open what is there.
    func testACommentFilesTheDocumentsItLinks() throws {
        let index = DocumentIndex(Self.fixture.documents)
        let note = "Library/Roadmap/q1.md"
        var document = DocumentComments(md: "# Plan\n\nShip the boat on Friday.\n", meta: nil, html: nil)
        try document.start(
            on: "Ship the boat", body: "see [plan](plan.md) and [todo](<../../My files/todo.md>)", author: "Sherin", at: 5000, id: "t1"
        )
        // The plan is in Library, found by its path. The list is in My
        // files, where a path may be anybody's: only the pick says whose.
        // A pick whose link the words no longer write files nothing.
        let picked = [LinkRecord(id: "../../My files/todo.md", file: "f-todo"), LinkRecord(id: "old.md", file: "f-old")]
        document.fileLinks(picked: picked, from: note, section: nil, documents: index)
        XCTAssertEqual(said(document.meta.links), [.init(id: "../../My files/todo.md", file: "f-todo"), .init(id: "plan.md", file: "f-plan")])
        XCTAssertEqual(said(MetaFile.parse(document.metaText(fileExists: false) ?? "").links), said(document.meta.links))
        // With no pick, the list alone gets no record; with none of the
        // workspace's documents known, nothing is looked up.
        var unpicked = DocumentComments(md: "# Plan\n\nShip the boat on Friday.\n", meta: nil, html: nil)
        try unpicked.start(on: "Ship the boat", body: "see [plan](plan.md) and [todo](<../../My files/todo.md>)", author: "Sherin", at: 5000, id: "t1")
        unpicked.fileLinks(picked: [], from: note, section: nil, documents: nil)
        XCTAssertEqual(said(unpicked.meta.links), [])
        unpicked.fileLinks(picked: [], from: note, section: nil, documents: index)
        XCTAssertEqual(said(unpicked.meta.links), [.init(id: "plan.md", file: "f-plan")])
        // A reply that links nothing new leaves the records as they are; a
        // pick of a destination that has a record takes its place.
        try document.reply(to: "t1", body: "thanks", author: "Sherin", at: 6000)
        document.fileLinks(picked: [], from: note, section: nil, documents: index)
        XCTAssertEqual(said(document.meta.links), [.init(id: "../../My files/todo.md", file: "f-todo"), .init(id: "plan.md", file: "f-plan")])
        try document.reply(to: "t1", body: "the new [plan](plan.md)", author: "Sherin", at: 7000)
        document.fileLinks(picked: [LinkRecord(id: "plan.md", file: "f-new")], from: note, section: nil, documents: index)
        XCTAssertEqual(said(document.meta.links), [.init(id: "../../My files/todo.md", file: "f-todo"), .init(id: "plan.md", file: "f-new")])
    }

    /* ---------- The documents the `@` list offers ---------- */

    func testTheListOffersTheDocumentsItDoesOnTheMac() {
        XCTAssertFalse(Self.fixture.offered.isEmpty)
        let index = DocumentIndex(Self.fixture.documents)
        for c in Self.fixture.offered {
            XCTAssertEqual(DocLinks.offered(for: c.query, note: c.note, in: index, recent: c.recent).map(\.path), c.paths, c.about)
        }
    }

    func testTheListSaysOfADocumentWhatItDoesOnTheMac() {
        XCTAssertTrue(Self.fixture.whoCanOpen.contains { $0.share?.library == true }, "the cases that name a private library were not read")
        for c in Self.fixture.whoCanOpen {
            XCTAssertEqual(
                DocLinks.whoCanOpen(c.doc, workspace: c.workspace, share: c.share?.named), c.said,
                "\(c.doc.path)\(c.share.map { ", in \($0.name)" } ?? "")"
            )
        }
        XCTAssertTrue(Self.fixture.pickNotice.contains { $0.share?.library == true }, "the cases that name a private library were not read")
        for c in Self.fixture.pickNotice {
            XCTAssertEqual(
                DocLinks.pickNotice(c.doc, from: c.from, share: c.share?.named), c.notice,
                "\(c.doc.path) from \(c.from ?? "Library")\(c.share.map { ", in \($0.name)" } ?? "")"
            )
        }
        XCTAssertEqual(DocLinks.sectionName("Library/GTM/launch-plan.md"), "Library")
        XCTAssertEqual(DocLinks.sectionName("My files/todo.md"), "My files")
        XCTAssertEqual(DocLinks.sectionName("Shared with me/Board/board-plan.md"), "Board")
        XCTAssertEqual(DocLinks.sectionName("Shared with me/Budget.md"), "Budget", "a document shared on its own")
        XCTAssertEqual(DocLinks.sectionName("Founders/Deals/terms.md"), "Founders", "a private library goes by its folder")
        XCTAssertFalse(Self.fixture.folderWithin.isEmpty)
        for c in Self.fixture.folderWithin {
            XCTAssertEqual(DocLinks.folderWithin(c.path, inSection: c.inSection), c.folder, "\(c.path)\(c.inSection ? ", in a section" : "")")
        }
    }

    func testALinkToAPageIsTheAppsOwn() throws {
        let sent = "https://doklin.cc/open#d=notes.example.com&w=w-0a1b2c3d4e5f&f=f-9c8b7a6d5e4f"
        XCTAssertTrue(Workspaces.isPageLink(try url(sent)))
        XCTAssertTrue(Workspaces.isPageLink(try url(sent.replacingOccurrences(of: "/open#", with: "/open/#"))))
        XCTAssertTrue(Workspaces.isPageLink(try url(sent.replacingOccurrences(of: "https://doklin.cc", with: "http://DOKLIN.cc"))))
        XCTAssertTrue(Workspaces.isPageLink(try url("doklin://open#d=notes.example.com&w=w-0a1b2c3d4e5f&f=f-9c8b7a6d5e4f")))
        // A Drive file's link, pinned or not, is the app's too: it opens in the Drive.
        let drive = "https://doklin.cc/open#d=notes.example.com&w=w-0a1b2c3d4e5f&f=d-0a1b2c3d4e5f"
        XCTAssertTrue(Workspaces.isPageLink(try url(drive)))
        XCTAssertTrue(Workspaces.isPageLink(try url(drive + "&v=3")))
        XCTAssertEqual(DocLinks.driveTarget(drive + "&v=3"), DriveTarget(space: "", file: "d-0a1b2c3d4e5f", version: 3))
        XCTAssertNil(DocLinks.driveTarget(sent), "a page's link is no Drive file's")
    }

    func testEverythingElseGoesToTheBrowser() throws {
        for text in [
            "https://doklin.cc/",
            "https://doklin.cc/#agents",
            "https://doklin.cc/open",
            "https://doklin.cc/opener#d=x",
            "https://notes.example.com/open#d=x",
            "https://notes.example.com/roadmap",
            "mailto:team@example.com",
        ] {
            XCTAssertFalse(Workspaces.isPageLink(try url(text)), text)
        }
    }

    /// *Linked from* lists the notes by name, as a person reads names, each
    /// with where it is, and only its first few when there are many.
    func testLinkedFromListsNotesByNameAndTheFirstFewOfMany() {
        let notes = LinkedFrom.notes(at: [
            "Library/zeta.md", "My files/Note 10.md", "Library/GTM/note 2.md", "My files/alpha.md", "Library/Alpha.md", "top.md",
        ])
        XCTAssertEqual(
            notes.map(\.path),
            ["Library/Alpha.md", "My files/alpha.md", "Library/GTM/note 2.md", "My files/Note 10.md", "top.md", "Library/zeta.md"]
        )
        XCTAssertEqual(notes[2].name, "note 2")
        XCTAssertEqual(notes[2].place, "Library › GTM")
        XCTAssertEqual(notes[4].place, "")
        XCTAssertEqual(LinkedFrom.count(1), "1 note")
        XCTAssertEqual(LinkedFrom.count(12), "12 notes")

        let many = LinkedFrom.notes(at: (1...11).map { "Library/n\($0).md" })
        XCTAssertEqual(LinkedFrom.listed(many, all: false).map(\.name), (1...8).map { "n\($0)" })
        XCTAssertEqual(LinkedFrom.listed(many, all: true).count, 11)
        // Show all would bring two more: they are listed as they are.
        XCTAssertEqual(LinkedFrom.listed(Array(many.prefix(10)), all: false).count, 10)
    }

    /// A save's sidecar: while its text is written, the records of both
    /// texts; once it is down, the new text's alone; the rest kept as it is.
    func testASaveWritesTheRecordsOfBothTextsFirstAndThenTheNewOnes() {
        let disk = """
        {"doklin":"meta","v":1}
        {"t":"link","id":"a.md","file":"f-a"}
        {"t":"tcols","id":"x","cols":[100]}

        """
        let note = "Library/Roadmap/q1.md"
        let widths = [TableCols(id: "x", cols: [100])]
        let (during, then) = MetaFile.withRecords(
            disk, links: [LinkRecord(id: "b.md", file: "f-b")], people: [], tables: widths, directory: [], from: note, section: nil,
            documents: nil
        )
        let first = MetaFile.parse(during ?? "")
        let last = MetaFile.parse(then ?? "")
        XCTAssertEqual(Set(first.links.map(\.id.string)), ["a.md", "b.md"])
        XCTAssertEqual(last.links.map(\.id.string), ["b.md"])
        XCTAssertTrue((then ?? "").contains(#"{"t":"tcols","id":"x","cols":[100]}"#))

        // Nothing changes: nothing is written.
        let same = MetaFile.withRecords(
            disk, links: [LinkRecord(id: "a.md", file: "f-a")], people: [], tables: widths, directory: [], from: note, section: nil,
            documents: nil
        )
        XCTAssertNil(same.whileWriting)
        XCTAssertNil(same.then)
        // No sidecar and no records: none is made.
        let none = MetaFile.withRecords(nil, links: [], people: [], tables: [], directory: [], from: note, section: nil, documents: nil)
        XCTAssertNil(none.whileWriting)
        XCTAssertNil(none.then)
    }

    /// The widths of a note's tables are the editor's to say, all of them
    /// with every save: a table whose header was renamed has another id and
    /// takes its widths along, a column fitted to what it holds has none,
    /// and a table with no width left has no record.
    func testASaveWritesTheWidthsOfTheTextsTables() {
        let disk = """
        {"doklin":"meta","v":1}
        {"t":"link","id":"a.md","file":"f-a"}
        {"t":"tcols","id":"gone","cols":[90,0]}
        {"t":"tcols","id":"x","cols":[100,0,150]}

        """
        let note = "Library/Roadmap/q1.md"
        let links = [LinkRecord(id: "a.md", file: "f-a")]
        let renamed = MetaFile.withRecords(
            disk, links: links, people: [], tables: [TableCols(id: "y", cols: [100, 0, 0])], directory: [], from: note, section: nil,
            documents: nil
        )
        XCTAssertEqual(
            Set(MetaFile.parse(renamed.whileWriting ?? "").tcols.map(\.id.string)), ["gone", "x", "y"],
            "while the text is written, the widths of both texts' tables"
        )
        XCTAssertEqual(MetaFile.parse(renamed.then ?? "").tcols, [TableCols(id: "y", cols: [100, 0, 0])])
        XCTAssertEqual(MetaFile.parse(renamed.then ?? "").links, links, "everything else in it is kept")

        // A note with no sidecar gets one for its first width, in one write.
        let first = MetaFile.withRecords(
            nil, links: [], people: [], tables: [TableCols(id: "x", cols: [240, 0])], directory: [], from: note, section: nil,
            documents: nil
        )
        XCTAssertEqual(first.whileWriting, "{\"doklin\":\"meta\",\"v\":1}\n{\"t\":\"tcols\",\"id\":\"x\",\"cols\":[240,0]}\n")
        XCTAssertNil(first.then)
    }

    /// A save of the text keeps the records its comments' links go by: the
    /// text no longer links the plan, a comment still does.
    func testASaveKeepsTheRecordsItsCommentsUse() {
        let onDisk = MetaFile.serialize({
            var meta = EntityMeta()
            meta.mthreads = [MdThread(id: "t1", comments: [CommentEntry(author: "Sherin", at: 1000, body: "as [the plan](./plan.md) says")])]
            meta.links = [LinkRecord(id: "plan.md", file: "f-renamed"), LinkRecord(id: "old.md", file: "f-old")]
            return meta
        }())
        let plan = MetaFile.withRecords(
            onDisk, links: [LinkRecord(id: "new.md", file: "f-new")], people: [], tables: [], directory: [],
            from: "Library/Roadmap/q1.md", section: nil, documents: DocumentIndex(Self.fixture.documents)
        )
        XCTAssertEqual(
            said(MetaFile.parse(plan.whileWriting ?? "").links),
            [.init(id: "new.md", file: "f-new"), .init(id: "old.md", file: "f-old"), .init(id: "plan.md", file: "f-renamed")],
            "while the text is written, the records of both texts"
        )
        XCTAssertEqual(
            said(MetaFile.parse(plan.then ?? "").links), [.init(id: "new.md", file: "f-new"), .init(id: "plan.md", file: "f-renamed")],
            "then the ones the new text and the comments use: the comment's by the record it had, not by what is at its path now"
        )
    }
}

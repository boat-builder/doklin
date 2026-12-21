// The workspace's files as the screens see them, on a folder of the test's
// own: no engine, no worker.

import XCTest
@testable import DoklinKit

final class FilesTests: XCTestCase {
    private var root: URL!
    private var files: WorkspaceFiles!

    override func setUpWithError() throws {
        root = FileManager.default.temporaryDirectory.appendingPathComponent("doklin-files-\(UUID().uuidString)")
        try FileManager.default.createDirectory(at: root, withIntermediateDirectories: true)
        files = WorkspaceFiles(root: root)
    }

    override func tearDownWithError() throws {
        try? FileManager.default.removeItem(at: root)
    }

    private func put(_ path: String, _ text: String = "x") throws {
        try FileManager.default.createDirectory(at: files.url(DocLinks.directory(of: path)), withIntermediateDirectories: true)
        try files.write(path, Data(text.utf8))
    }

    func testAFolderListsAsTheMacsSidebarDoes() throws {
        try put("Ideas.md", "# Ideas\n")
        try put("plan.md")
        try put("plan.html", "<h1>Plan</h1>")
        try put("plan.meta.jsonl", "{\"doklin\":\"meta\",\"v\":1}\n")
        try put("plan.view", "<view v=\"1\"></view>\n")
        try put("Page.html")
        try put("pic.png")
        try put(".hidden.md")
        try put("node_modules/a.js")
        try put("b Folder/note.md")
        try put("a Folder/note.md")

        let entries = try files.list("")
        XCTAssertEqual(entries.map(\.path), [
            "a Folder", "b Folder",
            "Ideas.md", "Page.html", "plan.md",
            "pic.png",
        ])
        guard case .document(let plan) = entries[4] else { return XCTFail("\(entries)") }
        XCTAssertEqual(plan.html, "plan.html")
        XCTAssertEqual(entries[4].name, "plan")
        guard case .document(let page) = entries[3] else { return XCTFail("\(entries)") }
        XCTAssertTrue(page.isHTML)
        XCTAssertNil(page.html)
    }

    func testNotesOfOneStemAreRowsOfTheirOwnAndThePagePairsWithOne() throws {
        try put("notes.md")
        try put("notes.markdown")
        try put("notes.html")
        let rows = try files.list("")
        XCTAssertEqual(rows.count, 2, "\(rows)")
        guard case .document(let md) = rows.first(where: { $0.path == "notes.md" }),
              case .document(let other) = rows.first(where: { $0.path == "notes.markdown" })
        else { return XCTFail("\(rows)") }
        XCTAssertEqual(md.html, "notes.html")
        XCTAssertNil(other.html)
    }

    func testASaveNeverMakesAGoneFolderAgain() throws {
        try put("Gone/a.md")
        try FileManager.default.removeItem(at: files.url("Gone"))
        XCTAssertThrowsError(try files.write("Gone/a.md", Data("x".utf8))) { error in
            XCTAssertEqual((error as? DoklinError)?.message, "a.md was not saved: its folder is no longer on this iPhone.")
        }
        XCTAssertFalse(files.exists("Gone"))
    }

    func testANewNoteIsUntitledUntilItIsNamed() throws {
        try put("Notes/Plan.md")
        let first = try files.createNote(in: "Notes")
        XCTAssertEqual(first, "Notes/Untitled.md")
        XCTAssertEqual(try files.text(first), "", "nothing in it: its title is its name")
        try put("Notes/untitled 2.html")
        XCTAssertEqual(try files.createNote(in: "Notes"), "Notes/Untitled 3.md", "a name another document has, its html's and in any case, is passed over")
        XCTAssertTrue(DocTitle.isUnnamed("Untitled") && DocTitle.isUnnamed("Untitled 12"))
        XCTAssertFalse(DocTitle.isUnnamed("Untitled plan") || DocTitle.isUnnamed("untitled"))
    }

    /// A note's title is its name: a new one renames the note, its comments
    /// along, and one another document has is refused in words.
    @MainActor
    func testATitleRenamesTheNote() async throws {
        let device = Workspaces(remembered: UserDefaults(suiteName: "doklin-test-\(UUID().uuidString)")!)
        let workspace = device.workspace(root.path)
        try put("Notes/Untitled.md", "")
        try put("Notes/Untitled.meta.jsonl", "{\"doklin\":\"meta\",\"v\":1}\n")
        try put("Notes/Plan.md")
        try put("Notes/Pricing.html")
        let note = DocumentModel(workspace: workspace, path: "Notes/Untitled.md")
        note.load()
        for (wanted, sentence) in [
            ("plan", "There’s already a document called “plan” here."),
            ("Pricing", "There’s already a document called “Pricing” here."),
            ("a/b", "Names can't contain /, \\ or :"),
        ] {
            do {
                try await note.rename(to: wanted)
                XCTFail("renamed to \(wanted)")
            } catch let error as DoklinError {
                XCTAssertEqual(error.message, sentence)
            }
        }
        XCTAssertEqual(note.path, "Notes/Untitled.md")

        try await note.rename(to: " Call notes ")
        XCTAssertEqual(note.path, "Notes/Call notes.md")
        XCTAssertEqual(note.title, "Call notes")
        XCTAssertTrue(files.exists("Notes/Call notes.meta.jsonl"), "its comments go with it")
        XCTAssertFalse(files.exists("Notes/Untitled.md"))
        try await note.rename(to: "call notes")
        XCTAssertEqual(note.path, "Notes/call notes.md", "a change of case alone is a rename")
        try await note.save("Typed after.\n", over: "")
        XCTAssertEqual(try files.text("Notes/call notes.md"), "Typed after.\n", "what is typed next is saved under the new name")
    }

    func testRenamingADocumentTakesItsPageCommentsAndViewAlong() throws {
        try put("Projects/plan.md", "# Plan\n")
        try put("Projects/plan.html")
        try put("Projects/plan.meta.jsonl")
        try put("Projects/plan.view")
        let entry = try XCTUnwrap(try files.list("Projects").first)
        let (path, moved) = try files.rename(entry, to: "Roadmap")
        XCTAssertEqual(path, "Projects/Roadmap.md")
        XCTAssertEqual(moved.map { "\($0.from) → \($0.to)" }, [
            "Projects/plan.md → Projects/Roadmap.md",
            "Projects/plan.html → Projects/Roadmap.html",
            "Projects/plan.meta.jsonl → Projects/Roadmap.meta.jsonl",
            "Projects/plan.view → Projects/Roadmap.view",
        ])
        XCTAssertEqual(try files.list("Projects").map(\.path), ["Projects/Roadmap.md"])
        XCTAssertTrue(files.exists("Projects/Roadmap.meta.jsonl"))
        XCTAssertTrue(files.exists("Projects/Roadmap.view"))

        // A change of case alone is a rename too.
        let renamed = try XCTUnwrap(try files.list("Projects").first)
        _ = try files.rename(renamed, to: "roadmap")
        XCTAssertEqual(try files.list("Projects").map(\.path), ["Projects/roadmap.md"])
    }

    func testAMoveRefusesToWriteOverAndAFolderCannotGoIntoItself() throws {
        try put("a.md")
        try put("Archive/a.md")
        let note = try XCTUnwrap(try files.list("").first { $0.path == "a.md" })
        XCTAssertThrowsError(try files.move(note, into: "Archive"))
        XCTAssertEqual(try files.text("a.md"), "x")

        try put("Archive/Old/b.md")
        XCTAssertThrowsError(try files.move(.folder("Archive"), into: "Archive/Old"))
        let (path, moved) = try files.move(.folder("Archive/Old"), into: "")
        XCTAssertEqual(path, "Old")
        XCTAssertEqual(moved.map { "\($0.from) → \($0.to)" }, ["Archive/Old → Old"], "a folder is one move")
        XCTAssertTrue(files.exists("Old/b.md"))
    }

    func testAFolderInLibraryMayHaveAnyName() throws {
        try put("Library/Notes/a.md")
        try put("Archive/My files/b.md")
        for name in ["Library", "my files", "Shared with me", "Private"] {
            XCTAssertEqual(try files.createFolder(in: "Library", named: name), "Library/\(name)")
        }
        XCTAssertEqual(try files.rename(.folder("Library/Notes"), to: "Restricted").path, "Library/Restricted")
        XCTAssertEqual(try files.move(.folder("Archive/My files"), into: "Library/Restricted").path, "Library/Restricted/My files")
    }

    func testACopyIsAThingOfItsOwnUnderTheFirstFreeName() throws {
        try put("Shared with me/Budget/q1.md", "Q1\n")
        try put("Shared with me/Budget/Deep/q2.md", "Q2\n")
        try put("Shared with me/Budget/.doklin/space.json", "{}")
        try put("Shared with me/Budget/Deep/.doklin/space.json", "{}")
        try put("Shared with me/Memo.md", "Memo\n")
        try put("Shared with me/Memo.html", "<p>Memo</p>")
        try put("Shared with me/Memo.meta.jsonl", "{}\n")
        try put("My files/Budget/mine.md")
        try put("My files/memo.html")

        // A folder, with all it holds but what says it is shared.
        let (folder, written) = try files.copy(.folder("Shared with me/Budget"), into: "My files")
        XCTAssertEqual(folder, "My files/Budget 2", "the name is taken")
        XCTAssertEqual(written, ["My files/Budget 2"])
        XCTAssertEqual(try files.text("My files/Budget 2/q1.md"), "Q1\n")
        XCTAssertEqual(try files.text("My files/Budget 2/Deep/q2.md"), "Q2\n")
        XCTAssertFalse(files.exists("My files/Budget 2/.doklin"), "a copy is shared with nobody")
        XCTAssertFalse(files.exists("My files/Budget 2/Deep/.doklin"))
        XCTAssertTrue(files.exists("Shared with me/Budget/q1.md"), "what was copied stays")

        // A document, with its page and its comments, under one name: a page of that name is in the way.
        let memo = try XCTUnwrap(try files.list("Shared with me").first { $0.path == "Shared with me/Memo.md" })
        let (note, files3) = try files.copy(memo, into: "My files")
        XCTAssertEqual(note, "My files/Memo 2.md")
        XCTAssertEqual(files3, ["My files/Memo 2.md", "My files/Memo 2.html", "My files/Memo 2.meta.jsonl"])
        XCTAssertEqual(try files.text("My files/Memo 2.html"), "<p>Memo</p>")
        XCTAssertEqual(try files.copy(memo, into: "My files").path, "My files/Memo 3.md")

        // Any other file keeps its extension.
        try put("Shared with me/Budget/pic.png")
        let picture = try XCTUnwrap(try files.list("Shared with me/Budget").first { $0.path.hasSuffix("pic.png") })
        XCTAssertEqual(try files.copy(picture, into: "My files").path, "My files/pic.png")
        XCTAssertEqual(try files.copy(picture, into: "My files").path, "My files/pic 2.png")
    }

    func testRemovingADocumentTakesWhatIsItsAlong() throws {
        try put("plan.md")
        try put("plan.html")
        try put("plan.meta.jsonl")
        try put("plan.view")
        try put("other.md")
        let plan = try XCTUnwrap(try files.list("").first { $0.path == "plan.md" })
        XCTAssertEqual(Set(try files.remove(plan)), ["plan.md", "plan.html", "plan.meta.jsonl", "plan.view"])
        XCTAssertEqual(try files.list("").map(\.path), ["other.md"])
    }

    func testSearchFindsLinesOfNotesOnlyInTheSections() throws {
        try put("Library/a.md", "# A\n\nThe boat is blue.\r\nAnother line.\n")
        try put("Library/b.html", "<p>the boat</p>")
        try put("Library/Deep/c.md", "nothing here\nBOATS galore\n")
        try put("My files/d.md", "My boat.\n")
        try put("stray.md", "A boat in no section.\n")
        try put("Loose/e.md", "Another boat in no section.\n")
        XCTAssertEqual(files.sectionFolders(), ["Library", "My files"])
        let found = files.search("boat", in: files.sectionFolders())
        XCTAssertEqual(found.map(\.path), ["Library/a.md", "Library/Deep/c.md", "My files/d.md"])
        XCTAssertEqual(found[0].hits, [SearchHit(line: 2, preview: "The boat is blue.")])
        XCTAssertEqual(found[1].hits.map(\.line), [1])
        XCTAssertTrue(files.search("   ", in: files.sectionFolders()).isEmpty)
    }

    func testSearchFindsADocumentByItsNameFirst() throws {
        try put("Library/aaa.md", "# First\n\nAn otter swam by.\n")
        try put("Library/otter.md", "# River\n\nNotes from the bank.\n")
        try put("Library/sea-otter-facts.md", "# Facts\n\nThe otter holds hands.\n")
        try put("Library/Otter Poster.html", "<p>Come and see.</p>")
        try put("Library/twin.md", "# Left\n")
        try put("Library/twin.html", "<p>An otter.</p>")
        try put("Library/Otter/zoo.md", "# Animals\n")
        let found = files.search("OTTER", in: ["Library"])
        // Named ones first, a page by its name alone; not a folder's name.
        XCTAssertEqual(found.map(\.path), ["Library/Otter Poster.html", "Library/otter.md", "Library/sea-otter-facts.md", "Library/aaa.md"])
        XCTAssertEqual(found.map { $0.hits.map(\.line) }, [[], [], [2], [2]])
        XCTAssertEqual(files.search("twin", in: ["Library"]).map(\.path), ["Library/twin.md"], "the page beside a note is that note")
        XCTAssertTrue(files.search(".md", in: ["Library"]).isEmpty, "the extension is not part of the name")
    }

    func testANotesCommentFileIsBesideItUnderItsStem() {
        XCTAssertEqual(DocLinks.metaFile(of: "Projects/plan.md"), "Projects/plan.meta.jsonl")
        XCTAssertEqual(DocLinks.metaFile(of: "page.html"), "page.meta.jsonl")
        XCTAssertEqual(DocLinks.viewFile(of: "Projects/plan.MD"), "Projects/plan.view")
        XCTAssertEqual(DocLinks.partSuffix(of: "a/Plan.VIEW"), ".view")
        XCTAssertEqual(DocLinks.partSuffix(of: "a/Plan.meta.jsonl"), ".meta.jsonl")
        XCTAssertNil(DocLinks.partSuffix(of: "a/.view"))
        XCTAssertNil(DocLinks.partSuffix(of: "a/plan.viewer"))
        XCTAssertEqual(DocLinks.stem(of: "notes.MARKDOWN"), "notes")
        XCTAssertEqual(DocLinks.stem(of: "photo.png"), "photo.png")
        XCTAssertEqual(DocLinks.stem(of: ".md"), ".md")
    }
}

/// What the engine says a device may do.
final class RoleTests: XCTestCase {
    func testAStatusFromBeforeTheDomainAnsweredMayEverything() throws {
        let json = """
        {"root":"/w","domain":"d","endpoint":"https://d","wsId":"w-1","name":"Notes","phase":"idle",
         "lastSyncMs":1,"error":null,"pendingDeletes":0,"pendingAdds":0,
         "usage":{"mode":"normal","cause":null,"today":0,"fleetToday":null,"cap":null,"plan":null,"resumesAt":null,"waiting":0,"liftable":false,"lifted":false},
         "me":"Ada","meId":"m-1","can":[],"workerVersion":35,
         "public":[],"tags":[],"presence":[],"leases":[],"notifications":{"unread":0,"latest":0},"push":{"on":true,"signedUp":false},"spaces":[]}
        """
        let status = try JSONDecoder().decode(CloudStatus.self, from: Data(json.utf8))
        XCTAssertTrue(status.may("people.invite"))
    }
}

/// A note saved only over what it was opened with.
@MainActor
final class DocumentTests: XCTestCase {
    func testASaveOverAChangeSyncWroteWritesNothing() async throws {
        let root = FileManager.default.temporaryDirectory.appendingPathComponent("doklin-doc-\(UUID().uuidString)")
        try FileManager.default.createDirectory(at: root, withIntermediateDirectories: true)
        defer { try? FileManager.default.removeItem(at: root) }
        let device = Workspaces(remembered: UserDefaults(suiteName: "doklin-test-\(UUID().uuidString)")!)
        let workspace = device.workspace(root.path)
        try workspace.files.write("note.md", Data("# Note\n\n- [ ] milk\n".utf8))
        let note = DocumentModel(workspace: workspace, path: "note.md")
        note.load()

        // Another device's change lands while this one is being typed.
        try workspace.files.write("note.md", Data("# Note\n\nFrom the Mac.\n\n- [ ] milk\n".utf8))
        do {
            try await note.save("# Note\n\n- [ ] milk\n- [ ] eggs\n", over: "# Note\n\n- [ ] milk\n")
            XCTFail("a save over a change sync wrote went through")
        } catch is DocumentModel.ChangedElsewhere {}
        XCTAssertEqual(try workspace.files.text("note.md"), "# Note\n\nFrom the Mac.\n\n- [ ] milk\n")

        // A box ticked on the old text reads the note again and ticks nothing.
        await note.toggleTask(line: 2)
        XCTAssertEqual(try workspace.files.text("note.md"), "# Note\n\nFrom the Mac.\n\n- [ ] milk\n")
        XCTAssertEqual(note.text, "# Note\n\nFrom the Mac.\n\n- [ ] milk\n")
        XCTAssertNotNil(note.problem)

        // On what it holds now, both go through.
        await note.toggleTask(line: 4)
        XCTAssertEqual(try workspace.files.text("note.md"), "# Note\n\nFrom the Mac.\n\n- [x] milk\n")
    }

    func testASaveFromTheEditorWritesItsLinksRecordsAndKeepsTheRestOfTheSidecar() async throws {
        let root = FileManager.default.temporaryDirectory.appendingPathComponent("doklin-doc-\(UUID().uuidString)")
        try FileManager.default.createDirectory(at: root, withIntermediateDirectories: true)
        defer { try? FileManager.default.removeItem(at: root) }
        let device = Workspaces(remembered: UserDefaults(suiteName: "doklin-test-\(UUID().uuidString)")!)
        let workspace = device.workspace(root.path)
        let thread = #"{"t":"mthread","id":"t1","comments":[{"author":"Ann","at":1,"body":"Yes"}]}"#
        try workspace.files.write("note.md", Data("# Note\n\nSee [a](a.md).\n".utf8))
        try workspace.files.write(
            "note.meta.jsonl", Data("{\"doklin\":\"meta\",\"v\":1}\n{\"t\":\"link\",\"id\":\"a.md\",\"file\":\"f-a\"}\n\(thread)\n".utf8)
        )
        let note = DocumentModel(workspace: workspace, path: "note.md")
        note.load()

        let typed = "# Note\n\nSee [b](b.md).\n"
        try await note.save(typed, links: [LinkRecord(id: "b.md", file: "f-b")], over: "# Note\n\nSee [a](a.md).\n")
        XCTAssertEqual(try workspace.files.text("note.md"), typed)
        let meta = MetaFile.parse(try workspace.files.text("note.meta.jsonl"))
        XCTAssertEqual(meta.links, [LinkRecord(id: "b.md", file: "f-b")], "the old text's record goes once the new text is down")
        XCTAssertEqual(meta.mthreads.map(\.id), ["t1"], "a comment's body stays")

        // A note with no sidecar and no links to records gets no sidecar.
        try workspace.files.write("plain.md", Data("# Plain\n".utf8))
        let plain = DocumentModel(workspace: workspace, path: "plain.md")
        plain.load()
        try await plain.save("# Plain\n\nMore.\n", links: [], over: "# Plain\n")
        XCTAssertFalse(workspace.files.exists("plain.meta.jsonl"))
    }

    func testANoteHearsItsPageComeAndGoAndAPageBecomesTheNoteThatCameBesideIt() throws {
        let root = FileManager.default.temporaryDirectory.appendingPathComponent("doklin-doc-\(UUID().uuidString)")
        try FileManager.default.createDirectory(at: root, withIntermediateDirectories: true)
        defer { try? FileManager.default.removeItem(at: root) }
        let device = Workspaces(remembered: UserDefaults(suiteName: "doklin-test-\(UUID().uuidString)")!)
        let workspace = device.workspace(root.path)

        // A note with no page hears one come, and go.
        try workspace.files.write("Plan.md", Data("# Plan\n".utf8))
        let note = DocumentModel(workspace: workspace, path: "Plan.md")
        note.load()
        XCTAssertNil(note.html)
        XCTAssertTrue(note.isAffected(by: ["plan.html"]), "a page that is not there yet is the note's to hear of")
        XCTAssertFalse(note.isAffected(by: ["other.html", "sub/plan.html", "plan.png"]))
        try workspace.files.write("Plan.html", Data("<h1>Plan</h1>".utf8))
        note.load()
        XCTAssertEqual(note.html, "<h1>Plan</h1>", "the page came")
        try FileManager.default.removeItem(at: workspace.files.url("Plan.html"))
        XCTAssertTrue(note.isAffected(by: ["plan.html"]), "a page that went is heard of too")
        note.load()
        XCTAssertNil(note.html, "the page went")

        // While the note is edited, the page alone is read again.
        try workspace.files.write("Plan.html", Data("<h1>Plan again</h1>".utf8))
        note.readPage()
        XCTAssertEqual(note.html, "<h1>Plan again</h1>")

        // A page that a note comes beside is that note's page.
        try workspace.files.write("Report.html", Data("<h1>Report</h1>".utf8))
        let page = DocumentModel(workspace: workspace, path: "Report.html")
        page.load()
        XCTAssertEqual(page.kind, .html)
        XCTAssertTrue(page.isAffected(by: ["report.md"]), "a note that is not there yet is the page's to hear of")
        try workspace.files.write("Report.md", Data("# Report\n".utf8))
        page.load()
        XCTAssertEqual(page.path, "Report.md")
        XCTAssertTrue(page.isNote)
        XCTAssertEqual(page.text, "# Report\n")
        XCTAssertEqual(page.html, "<h1>Report</h1>")
    }
}

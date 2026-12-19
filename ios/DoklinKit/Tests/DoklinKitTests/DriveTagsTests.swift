import Foundation
import XCTest

@testable import DoklinKit

/// Tags, descriptions and search on the Drive (docs/drive-plan.md, phase
/// 17): the worker's shapes as the engine passes them on, and what a
/// folder's search asks for.
final class DriveTagsTests: XCTestCase {
    private let fileJSON = """
        {"id":"d-1","space":"","folder":"g1","name":"logo.svg","size":24000,"type":"svg","kind":"vector","view":"svg",
         "version":5,"sha256":"9f2c","by":"m2","at":2000,"createdBy":"m1","createdAt":900,
         "description":"The primary mark.","thumb":{"state":"self"},"seen":5,
         "tags":[{"name":"Status","value":"Final","known":true},{"name":"Due","value":"soon","known":false},
                 {"name":"Owner","value":"Maya Chen","known":true,"person":"m2"}]}
        """

    private let list = [
        TagDef(name: "Status", values: ["Draft", "In review", "Final"]),
        TagDef(name: "Due", values: [], kind: .date),
        TagDef(name: "Owner", values: [], kind: .person),
    ]
    private let today = Day(year: 2026, month: 12, day: 18)

    func testAFileReadsItsTagsAndDescription() throws {
        let file = try JSONDecoder().decode(DriveFile.self, from: Data(fileJSON.utf8))
        XCTAssertEqual(file.description, "The primary mark.")
        XCTAssertEqual(file.tags.map(\.name), ["Status", "Due", "Owner"])
        XCTAssertEqual(file.noteTags, [
            NoteTag(name: "Status", value: "Final", known: true), NoteTag(name: "Due", value: "soon", known: false),
            NoteTag(name: "Owner", value: "Maya Chen", known: true),
        ])
        // A person tag shows its person by their name now, grey once removed.
        let people = [MentionPerson(id: "m2", name: "Maya Rao", gone: true)]
        let owner = file.person(of: file.noteTags[2], people: people)
        XCTAssertEqual(owner.id, "m2")
        XCTAssertEqual(owner.name, "Maya Rao")
        XCTAssertTrue(owner.gone)
        XCTAssertNil(file.person(of: file.noteTags[0], people: people).id)
        // It is written back as it was read.
        let again = try JSONDecoder().decode(DriveFile.self, from: JSONEncoder().encode(file))
        XCTAssertEqual(again, file)
    }

    func testAFileFromBeforeTagsHasNone() throws {
        let old = """
            {"id":"f1","space":"","folder":"","name":"a.png","size":1,"type":"png","kind":"image","view":"image",
             "version":1,"sha256":"","by":"m1","at":1,"createdBy":"m1","createdAt":1,"thumb":{"state":"none"}}
            """
        let file = try JSONDecoder().decode(DriveFile.self, from: Data(old.utf8))
        XCTAssertEqual(file.tags, [])
        XCTAssertEqual(file.description, "")
    }

    func testASearchAnswerReads() throws {
        // The file's own fields, then what the search adds to them.
        let found = String(fileJSON.trimmingCharacters(in: .whitespacesAndNewlines).dropLast())
        let answer = """
            {"done":{"files":[\(found),"trail":[{"id":"g1","name":"Brand"}],"inName":true,"line":"The primary mark."}],
             "more":12,"where":[{"name":"Status","value":"Final"},{"name":"Due","value":"2026-12-20","op":"<="},{"name":"Owner","value":null}]}}
            """
        guard case .done(let page) = try JSONDecoder().decode(DriveTold<DriveSearchAnswer>.self, from: Data(answer.utf8)) else {
            return XCTFail("an answer read as a refusal")
        }
        XCTAssertEqual(page.more, 12)
        XCTAssertEqual(page.files.count, 1)
        XCTAssertEqual(page.files[0].file.name, "logo.svg")
        XCTAssertEqual(page.files[0].id, "d-1")
        XCTAssertEqual(page.files[0].trail, [DriveCrumb(id: "g1", name: "Brand")])
        XCTAssertTrue(page.files[0].inName)
        XCTAssertEqual(page.files[0].line, "The primary mark.")
        XCTAssertEqual(page.filters, [
            TagFilter(name: "Status", value: "Final"), TagFilter(name: "Due", value: "2026-12-20", op: .notAfter),
            TagFilter(name: "Owner", value: nil),
        ])
    }

    func testATagChangeAnswersTheFileAndWhomItTold() throws {
        let answer = "{\"done\":{\"file\":\(fileJSON),\"told\":[\"m2\"]}}"
        guard case .done(let tagged) = try JSONDecoder().decode(DriveTold<DriveTagged>.self, from: Data(answer.utf8)) else {
            return XCTFail("an answer read as a refusal")
        }
        XCTAssertEqual(tagged.told, ["m2"])
        XCTAssertEqual(tagged.file.tags.count, 3)
        // What is asked: a value, a person by the id the list picked, a removal.
        XCTAssertEqual(DriveTagSet(name: "Status", value: "Final").json, .object(["name": "Status", "value": "Final"]))
        XCTAssertEqual(
            DriveTagSet(name: "Owner", value: "Maya Chen", person: "m2").json,
            .object(["name": "Owner", "value": "Maya Chen", "person": "m2"])
        )
        XCTAssertEqual(DriveTagSet(name: "Due", value: nil).json, .object(["name": "Due", "value": .null]))
    }

    func testAFilterAsksInTheDocumentsGrammar() {
        let place = DriveSearchAsk.Place(space: "", folder: "g1")
        var filter = DriveFilter()
        XCTAssertFalse(filter.isActive)
        // Where to look alone asks for nothing.
        filter.whole = true
        XCTAssertFalse(filter.isActive)
        filter.whole = false

        // The box: words, and the tokens the documents' search takes.
        filter.text = "logo status:final"
        XCTAssertTrue(filter.isActive)
        var ask = filter.ask(in: place, list: list, today: today)
        XCTAssertEqual(ask.query, "logo")
        XCTAssertEqual(ask.filters, ["Status:Final"])
        XCTAssertEqual(ask.place, place)
        XCTAssertEqual(place.written, ":g1")
        XCTAssertEqual(DriveSearchAsk.Place(space: "s1", folder: "").written, "s1:")
        XCTAssertEqual(DriveSearchAsk.Place(space: "", folder: "").written, ":", "Library's top is a place said")

        // The chips.
        filter = DriveFilter()
        filter.kind = .image
        filter.tag = DriveTagPick(name: "Due", want: .dueThisWeek)
        filter.by = .me
        filter.edited = .week
        ask = filter.ask(in: place, list: list, today: today)
        XCTAssertEqual(ask.query, "")
        XCTAssertEqual(ask.kind, .image)
        XCTAssertEqual(ask.filters, ["Due:>=2026-12-18", "Due:<=2026-12-24", "Edited by:me", "Edited:>=2026-12-12"])
        XCTAssertTrue(ask.asksSomething)

        filter = DriveFilter()
        filter.tag = DriveTagPick(name: "Owner", want: .person("Maya Chen"))
        filter.by = .named("Claude", shown: "Maya’s Claude")
        filter.edited = .today
        filter.whole = true
        ask = filter.ask(in: place, list: list, today: today)
        XCTAssertEqual(ask.filters, ["Owner:Maya Chen", "Edited by:Claude", "Edited:2026-12-18"])
        XCTAssertNil(ask.place, "the whole Drive")

        XCTAssertEqual(DriveTagPick(name: "Status", want: .anyValue).filters(today: today), ["Status"])
        XCTAssertEqual(DriveTagPick(name: "Due", want: .dueByToday).filters(today: today), ["Due:<=2026-12-18"])
        XCTAssertEqual(DriveTagPick(name: "Owner", want: .me).filters(today: today), ["Owner:me"])
        XCTAssertEqual(DriveFilter.written(TagFilter(name: "Due", value: "2026-12-20", op: .before)), "Due:<2026-12-20")
        XCTAssertEqual(DriveFilter.written(TagFilter(name: "Status", value: nil)), "Status")
    }

    func testWords() {
        XCTAssertEqual(DriveTagPick(name: "Status", want: .value("Final")).label, "Status: Final")
        XCTAssertEqual(DriveTagPick(name: "Status", want: .anyValue).label, "Status: any")
        XCTAssertEqual(DriveTagPick(name: "Owner", want: .me).label, "Owner: Me")
        XCTAssertEqual(DriveTagPick(name: "Due", want: .dueThisWeek).label, "Due: next 7 days")
        XCTAssertEqual(DriveEditor.me.label, "Edited by me")
        XCTAssertEqual(DriveEditor.named("Maya Chen", shown: "Maya Chen").label, "Edited by Maya Chen")
        XCTAssertEqual(DriveEdited.week.label, "Last 7 days")
        XCTAssertEqual(DriveWords.countLine(3, whole: false, folder: "Brand", top: false), "3 files in Brand and its folders")
        XCTAssertEqual(DriveWords.countLine(1204, whole: false, folder: "Library", top: true), "1,204 files in all of Library")
        XCTAssertEqual(DriveWords.countLine(1, whole: true, folder: "Brand", top: false), "1 file in the whole Drive")
        XCTAssertEqual(DriveWords.noMatchLine("Brand"), "Nothing in Brand or its folders has all of these.")
        XCTAssertEqual(DriveWords.noMatchLine(nil), "Nothing in the Drive has all of these.")
        XCTAssertEqual(DriveWords.foundPlace("Library / Brand", 5, 24_000), "Library / Brand · v5 · 24 KB")
        XCTAssertEqual(DriveWords.foundCount(100, more: 12), "100 files and 12 more")
        XCTAssertEqual(DriveWords.foundMore(1), "1 more Drive file matches; a longer search narrows it")
        XCTAssertEqual(DriveWords.searchSummary(3, 2), "3 documents and 2 Drive files")
        XCTAssertEqual(DriveWords.descriptionCount(1042, most: 1000), "1,042 of 1,000")
        XCTAssertEqual(DriveWords.factByVersion("Maya", 5), "by Maya · version 5")
        XCTAssertEqual(DriveWords.factBy("You"), "by you")
        XCTAssertEqual(DriveWords.toldOnce(["Maya Chen"]), "Maya Chen is told once.")
        XCTAssertEqual(DriveWords.toldOnce(["Maya", "Arjun"]), "Maya and Arjun are told once.")
        XCTAssertEqual(DriveWords.typeChip(DriveWords.kindName(.image)), "Type: Images")
        XCTAssertEqual(DriveWords.editedChip(DriveWords.editedWeek), "Edited: last 7 days")
        XCTAssertEqual(DriveWords.scopeHere("Library", top: true), "All of Library")
        XCTAssertEqual(DriveWords.searchIn("Brand"), "Search Brand")
        XCTAssertEqual(DriveWords.chipIn("Brand"), "In Brand")
        XCTAssertEqual(DriveWords.kindName(.design), "Design files")
        XCTAssertEqual(DriveWords.searchOffline, "Drive files can't be searched offline.")
        XCTAssertEqual(SearchOnly.allCases.map(\.label), ["All", "Documents", "Drive"])
    }

    func testADescriptionTooLongSaysTheMostItMayBe() throws {
        let told = """
            {"refused":{"status":400,"code":"too_long","error":"A description is at most 1,000 characters; this one has 1,042.",
             "body":{"error":"A description is at most 1,000 characters; this one has 1,042.","code":"too_long","most":1000}}}
            """
        guard case .refused(let question) = try JSONDecoder().decode(DriveTold<DriveFileAnswer>.self, from: Data(told.utf8)) else {
            return XCTFail("a refusal read as done")
        }
        XCTAssertEqual(question.refused.code, "too_long")
        XCTAssertEqual(question.refused.most, 1000, "the limit is the worker's: read from its refusal, never typed here")
        XCTAssertEqual(question.refused.message, "A description is at most 1,000 characters; this one has 1,042.")
    }

    func testARenameSaysWhenTheDriveWasNotTold() {
        let done = TagRenamed(changed: 2, failed: [], listLeft: nil, driveLeft: DriveWords.renameLeft("The domain could not be reached."))
        XCTAssertEqual(done.words, "2 notes changed to match.")
        XCTAssertEqual(done.driveLeft, "Drive files keep the old tag for now. The domain could not be reached.")
        XCTAssertNil(TagRenamed(changed: 1, failed: [], listLeft: nil).driveLeft)
    }
}

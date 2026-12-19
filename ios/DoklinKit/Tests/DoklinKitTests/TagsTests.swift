// The tag rules held to the cases the Mac's are held to:
// verify-harness/tags-fixture.json, which verify-harness/tags.test.mjs
// checks src/tags.ts against — same text in, same bytes out — and what holds
// for every case: a tag set and then cleared leaves the file as it was. The
// list's changes are the engine's, which EngineLiveTests drives.

import XCTest
@testable import DoklinKit

final class TagsTests: XCTestCase {
    private static let repo = URL(fileURLWithPath: #filePath)
        .deletingLastPathComponent().deletingLastPathComponent().deletingLastPathComponent()
        .deletingLastPathComponent().deletingLastPathComponent()

    private static let fixture: [String: Any] = {
        let url = repo.appendingPathComponent("verify-harness/tags-fixture.json")
        guard let data = try? Data(contentsOf: url),
              let value = try? JSONSerialization.jsonObject(with: data, options: [.fragmentsAllowed]) as? [String: Any]
        else { fatalError("\(url.path) is missing, or is not JSON") }
        return value
    }()

    private func cases(_ key: String) -> [[String: Any]] {
        guard let all = Self.fixture[key] as? [[String: Any]], !all.isEmpty else {
            XCTFail("the fixture has no \(key) cases")
            return []
        }
        return all
    }

    private func string(_ value: Any?) -> String? { value as? String }

    private func def(_ value: [String: Any]) -> TagDef {
        TagDef(
            name: value["name"] as! String, values: value["values"] as! [String], desc: value["desc"] as? String,
            kind: (value["kind"] as? String).map(TagKind.init(rawValue:))
        )
    }

    /// The fixture's day, which a query's words are read on.
    private var today: Day {
        let t = Self.fixture["today"] as! [String: Int]
        return Day(year: t["year"]!, month: t["month"]!, day: t["day"]!)
    }

    private func defs(_ value: Any?) -> [TagDef] { (value as? [[String: Any]] ?? []).map(def) }

    private func filters(_ value: Any?) -> [TagFilter] {
        (value as? [[String: Any]] ?? []).map {
            TagFilter(
                name: $0["name"] as! String, value: $0["value"] as? String, op: ($0["op"] as? String).map { TagCompare(rawValue: $0)! },
                person: $0["person"] as? String,
                span: ($0["span"] as? [NSNumber]).map { DaySpan(start: $0[0].int64Value, next: $0[1].int64Value) }
            )
        }
    }

    private func int(_ value: Any?) -> Int64? { (value as? NSNumber)?.int64Value }

    private func facts(_ value: Any?) -> DocFacts? {
        guard let f = value as? [String: Any] else { return nil }
        return DocFacts(created: int(f["created"]), createdBy: f["createdBy"] as? String, edited: int(f["edited"]), editedBy: f["editedBy"] as? String)
    }

    private func records(_ value: Any?) -> [PersonRecord] {
        (value as? [[String: Any]] ?? []).map { PersonRecord(id: JSString($0["id"] as! String), member: JSString($0["member"] as! String)) }
    }

    private func person(_ value: Any?) -> MentionPerson? {
        guard let p = value as? [String: Any] else { return nil }
        return MentionPerson(id: p["id"] as! String, name: p["name"] as! String, gone: p["gone"] as! Bool)
    }

    func testKeyedLines() {
        for c in cases("lines") {
            let text = string(c["text"])!
            let want = (c["lines"] as! [[String: Any]]).map { KeyedLine(key: $0["key"] as! String, value: $0["value"] as? String) }
            XCTAssertEqual(Tags.keyedLines(text), want, "lines of \(text.debugDescription)")
        }
    }

    func testMatches() {
        for c in cases("match") {
            let text = string(c["text"])!
            XCTAssertEqual(
                Tags.matches(text, filters(c["filters"]), records: records(c["records"]), facts: facts(c["facts"])), c["matches"] as? Bool,
                "match \(c["filters"] ?? "") in \(text.debugDescription)"
            )
        }
    }

    // A document's four automatic tags from its files' rows, and what a
    // filter of one finds.
    func testADocumentsFactsAndTheirFilters() {
        for c in cases("facts") {
            let files = (c["files"] as! [[String: Any]]).map {
                FileFacts(made: int($0["made"]), madeBy: $0["madeBy"] as? String, mtime: int($0["mtime"]), by: $0["by"] as? String)
            }
            XCTAssertEqual(Tags.factsOf(files), facts(c["facts"]), "facts of \(c["files"] ?? "")")
        }
        for c in cases("auto") {
            XCTAssertEqual(
                Tags.factsHold(facts(c["facts"]), filters([c["filter"]!])[0]), c["holds"] as? Bool,
                "\(c["filter"] ?? "") of \(c["facts"] ?? "nothing")"
            )
        }
        // A day's span here begins at its midnight and ends at the next.
        var calendar = Calendar(identifier: .gregorian)
        calendar.timeZone = TimeZone(identifier: "Asia/Kolkata")!
        let span = Tags.localSpan(Day(year: 2026, month: 12, day: 16), calendar: calendar)
        XCTAssertEqual(span, DaySpan(start: 1_797_359_400_000, next: 1_797_445_800_000))
        let spanned = Tags.withSpans(
            [TagFilter(name: "edited", value: "2026-12-16", op: .before), TagFilter(name: "Due", value: "2026-12-16"), TagFilter(name: "Created", value: "soon")],
            spanOf: { Tags.localSpan($0, calendar: calendar) }
        )
        XCTAssertEqual(spanned.map(\.span), [span, nil, nil])
    }

    // Whom a note's person tags name, and the mentions a save keeps their
    // records by. (Who is newly put in one is the engine's to count.)
    func testPeopleInTags() {
        for c in cases("people") {
            let text = string(c["text"])!
            let list = defs(c["list"])
            let lines = Tags.personLines(text, list: list)
            XCTAssertEqual(lines.map(\.tag), (c["lines"] as! [[String: String]]).map { $0["tag"]! }, "lines of \(text.debugDescription)")
            XCTAssertEqual(lines.map(\.name), (c["lines"] as! [[String: String]]).map { $0["name"]! }, "names in \(text.debugDescription)")
            XCTAssertEqual(Tags.personTagMentions(text, list: list), c["mentions"] as! [String], "mentions of \(text.debugDescription)")
            XCTAssertEqual(
                Tags.taggedPeople(text, list: list, records: records(c["records"])), c["tagged"] as! [String: String],
                "tagged in \(text.debugDescription)"
            )
        }
    }

    func testWhomAFilterOfAPersonAsksFor() {
        for c in cases("who") {
            let people = (c["people"] as! [Any]).compactMap(person)
            XCTAssertEqual(
                Tags.personFilters(
                    filters(c["filters"]), list: defs(c["list"]), people: people, me: person(c["me"]),
                    agents: (c["agents"] as? [Any] ?? []).compactMap(person)
                ), filters(c["out"]),
                "who \(c["filters"] ?? "") asks for"
            )
        }
    }

    func testANotesTags() {
        for c in cases("tags") {
            let text = string(c["text"])!
            let list = defs(c["list"])
            let want = (c["tags"] as! [[String: Any]]).map {
                NoteTag(name: $0["name"] as! String, value: $0["value"] as! String, known: $0["known"] as! Bool)
            }
            XCTAssertEqual(Tags.noteTags(text, list: list), want, "tags of \(text.debugDescription)")
            XCTAssertEqual(Tags.hasOtherFrontmatter(text, list: list), c["other"] as? Bool, "other frontmatter in \(text.debugDescription)")
        }
    }

    func testWritingATag() {
        for c in cases("write") {
            let text = string(c["text"])!
            let tag = (c["tag"] as? [String: Any]).map { (name: $0["name"] as! String, value: $0["value"] as! String) }
            let got = Tags.writeTag(text, at: string(c["at"])!, tag: tag)
            XCTAssertEqual(got, string(c["out"]), "write \(c["at"] ?? "") = \(String(describing: tag)) in \(text.debugDescription)")
            // The body is never touched.
            XCTAssertTrue(Frontmatter.split(got).body.hasSuffix(Frontmatter.split(text).body), "body kept: \(text.debugDescription)")
        }
    }

    func testQuoting() {
        for c in cases("quote") {
            let value = string(c["value"])!
            let line = string(c["line"])!
            XCTAssertEqual(Tags.quoteValue(value), line, "quote \(value.debugDescription)")
            // What is written reads back as the value.
            XCTAssertEqual(Tags.keyedLines("---\nk: \(line)\n---\n"), [KeyedLine(key: "k", value: value)], "read back \(line)")
        }
    }

    func testNamesAndValues() {
        for c in cases("names") {
            XCTAssertEqual(Tags.nameProblem(string(c["name"])!, list: []) == nil, c["ok"] as? Bool, "name \(c["name"] ?? "")")
        }
        for c in cases("values") {
            XCTAssertEqual(Tags.valueProblem(string(c["value"])!, others: []) == nil, c["ok"] as? Bool, "value \(c["value"] ?? "")")
        }
        // Taken, said as sentences.
        let list = [TagDef(name: "Status", values: ["Todo"])]
        XCTAssertEqual(Tags.nameProblem("status", list: list), "There's already a tag called Status.")
        XCTAssertNil(Tags.nameProblem("status", list: list, except: "STATUS"))
        XCTAssertEqual(Tags.valueProblem("todo", others: ["Todo"]), "Todo is there twice.")
    }

    func testATagAsTyped() {
        for c in cases("defs") {
            let typed = def(c["def"] as! [String: Any])
            XCTAssertEqual(Tags.tagProblem(typed, list: defs(c["list"]), except: string(c["except"])), string(c["problem"]), "def \(typed) beside \(c["list"] ?? "")")
        }
    }

    /// What a filter asks for that no note can hold, said as the domain says
    /// it to an agent (cloud-worker/src/tagList.ts reads src/tags.ts's).
    func testAFilterThatAsksForNothing() {
        let due = TagDef(name: "due", values: [], kind: .date)
        let status = TagDef(name: "status", values: ["Done"])
        XCTAssertNil(Tags.filterProblem(due, TagFilter(name: "due", value: "2026-12-20", op: .before)))
        XCTAssertEqual(Tags.filterProblem(status, TagFilter(name: "status", value: "Done", op: .before)), "status is not a date: only = and != ask for its values.")
        XCTAssertNil(Tags.filterProblem(status, TagFilter(name: "status", value: "Done", op: .other)))
        XCTAssertEqual(
            Tags.filterProblem(due, TagFilter(name: "due", value: "soon")),
            "due takes a day, as 2026-12-20, today, tomorrow, friday or \"dec 20\": \"soon\" is none."
        )
        XCTAssertEqual(Tags.filterProblem(due, TagFilter(name: "due", value: nil, op: .other)), "due!= needs a value after it.")
        // An automatic tag is every document's, listed or not.
        XCTAssertEqual(Tags.tagNamed("edited BY", list: []), TagDef(name: "Edited by", values: [], kind: .editedBy))
        XCTAssertNil(Tags.tagNamed("updated", list: []))
        XCTAssertNil(Tags.noteTag(TagDef(name: "Edited", values: [], kind: .edited), value: "yesterday"))
        // A chip says a day as the Mac's does (dates-fixture's `short`).
        let today = Day(year: 2026, month: 12, day: 16)
        XCTAssertEqual(Tags.shown(due, NoteTag(name: "due", value: "2026-12-20", known: true), today: today), "Dec 20")
        XCTAssertEqual(Tags.shown(due, NoteTag(name: "due", value: "next week", known: false), today: today), "next week")
        XCTAssertEqual(Tags.shown(status, NoteTag(name: "status", value: "2026-12-20", known: false), today: today), "2026-12-20")
        XCTAssertEqual(Dates.day(of: Dates.date(of: today)), today)
    }

    /// A list's kind is kept as the engine keeps it: one this app doesn't
    /// know reads, and writes back, as it was.
    func testAKindIsKeptAsWritten() throws {
        let read = try JSONDecoder().decode([TagDef].self, from: Data(#"[{"name":"due","values":[],"kind":"date"},{"name":"s","values":["a"]},{"name":"x","values":[],"kind":"later"}]"#.utf8))
        XCTAssertEqual(read.map(\.kind), [.date, nil, TagKind(rawValue: "later")])
        let back = try JSONSerialization.jsonObject(with: JSONEncoder().encode(read)) as! [[String: Any]]
        XCTAssertEqual(back.map { $0["kind"] as? String }, ["date", nil, "later"])
    }

    /// The limits are src/tags.ts's, which the engine reads too.
    func testTheLimitsAreTheMacs() throws {
        let source = try String(contentsOf: Self.repo.appendingPathComponent("src/tags.ts"), encoding: .utf8)
        func limit(_ name: String) -> Int? {
            guard let line = source.split(separator: "\n").first(where: { $0.hasPrefix("export const \(name) = ") }) else { return nil }
            return Int(line.dropFirst("export const \(name) = ".count).prefix { $0.isNumber })
        }
        XCTAssertEqual(limit("NAME_MAX"), Tags.nameMax)
        XCTAssertEqual(limit("VALUE_MAX"), Tags.valueMax)
    }

    func testSearchQuery() {
        for c in cases("query") {
            let q = string(c["q"])!
            let got = Tags.searchQuery(q, list: defs(c["list"]), today: today)
            XCTAssertEqual(got.text, string(c["text"]), "query text of \(q.debugDescription)")
            XCTAssertEqual(got.tags, filters(c["tags"]), "query tags of \(q.debugDescription)")
        }
    }

    /// A tag a note didn't have, set and then cleared: the file as it was.
    /// (A block that was empty goes with the tag: a block left with no lines
    /// does.)
    func testASetThenAClearLeavesTheFileAsItWas() {
        let texts = cases("lines").map { string($0["text"])! } + cases("write").map { string($0["text"])! } + ["", "Body", "Body\r\n"]
        for text in texts {
            if Tags.keyedLines(text).contains(where: { $0.key.lowercased() == "zone" }) { continue }
            let head = Frontmatter.split(text)
            if !head.head.isEmpty && head.inner.isEmpty { continue }
            let set = Tags.writeTag(text, at: "Zone", tag: (name: "Zone", value: "North: east"))
            XCTAssertEqual(
                Tags.noteTags(set, list: [TagDef(name: "zone", values: ["North: east"])]),
                [NoteTag(name: "zone", value: "North: east", known: true)],
                "set reads back in \(text.debugDescription)"
            )
            XCTAssertEqual(Tags.writeTag(set, at: "zone", tag: nil), text, "set then clear in \(text.debugDescription)")
        }
    }

    func testFrontmatterIsSplitAsTheMacSplitsIt() {
        XCTAssertEqual(Frontmatter.split("---\na: b\n---\nBody"), Frontmatter(head: "---\na: b\n---\n", inner: "a: b", body: "Body"))
        XCTAssertEqual(Frontmatter.split("---  \r\na: b\r\n--- \r\n"), Frontmatter(head: "---  \r\na: b\r\n--- \r\n", inner: "a: b", body: ""))
        XCTAssertEqual(Frontmatter.split("---\n---\nBody").inner, "")
        XCTAssertEqual(Frontmatter.split("---\na: b\n---").head, "---\na: b\n---")
        // A rule that only starts the note, and one that isn't the first line.
        XCTAssertEqual(Frontmatter.split("---\nNo end.\n").head, "")
        XCTAssertEqual(Frontmatter.split("Text\n---\na\n---\n").head, "")
    }
}

/// A note's tag on this iPhone's files (Tagging.swift), set through the
/// note's save, and the search's tags. The list is the engine's, so what
/// needs one is in EngineLiveTests.
@MainActor
final class TaggingTests: XCTestCase {
    private var root: URL!
    private var workspace: Workspace!

    override func setUp() async throws {
        root = FileManager.default.temporaryDirectory.appendingPathComponent("doklin-tags-\(UUID().uuidString)")
        for folder in ["Library", "My files", "Elsewhere"] {
            try FileManager.default.createDirectory(at: root.appendingPathComponent(folder), withIntermediateDirectories: true)
        }
        let device = Workspaces(remembered: UserDefaults(suiteName: "doklin-test-\(UUID().uuidString)")!)
        workspace = device.workspace(root.path)
    }

    override func tearDown() async throws {
        try? FileManager.default.removeItem(at: root)
    }

    private func put(_ path: String, _ text: String) throws {
        try FileManager.default.createDirectory(at: workspace.files.url(DocLinks.directory(of: path)), withIntermediateDirectories: true)
        try workspace.files.write(path, Data(text.utf8))
    }

    private func text(_ path: String) throws -> String { try workspace.files.text(path) }

    func testATagIsSetAndClearedThroughTheNotesSaveAndOnWhatSyncWroteMeanwhile() async throws {
        XCTAssertEqual(workspace.tagList, [], "no list before the engine has said")
        try put("Library/plan.md", "# Plan\n")
        let note = DocumentModel(workspace: workspace, path: "Library/plan.md")
        note.load()

        await note.setTag("status", to: "Doing")
        XCTAssertEqual(try text("Library/plan.md"), "---\nstatus: Doing\n---\n# Plan\n")

        // Another device's edit lands before the reader read it again: the
        // tag goes on what is there now.
        try put("Library/plan.md", "---\nstatus: Doing\nowner: Ada\n---\n# Plan\n\nFrom the Mac.\n")
        await note.setTag("priority", to: "p1")
        XCTAssertEqual(try text("Library/plan.md"), "---\nstatus: Doing\nowner: Ada\npriority: p1\n---\n# Plan\n\nFrom the Mac.\n")
        XCTAssertNil(note.problem)

        await note.setTag("status", to: nil)
        await note.setTag("priority", to: nil)
        XCTAssertEqual(try text("Library/plan.md"), "---\nowner: Ada\n---\n# Plan\n\nFrom the Mac.\n")
    }

    func testASearchsTagsNarrowIt() async throws {
        try put("Library/a.md", "---\nstatus: Doing\n---\nThe heron.\n")
        try put("Library/b.md", "---\nstatus: Done\n---\nThe heron.\n")
        try put("Library/heron.md", "---\nstatus: doing\n---\nNo words.\n")
        try put("Library/c.md", "The heron, untagged.\n")
        try put("Library/page.html", "<p>status: Doing</p>")
        let files = workspace.files

        let doing = [TagFilter(name: "status", value: "Doing")]
        XCTAssertEqual(files.search("", in: ["Library"], tags: doing).map(\.path), ["Library/a.md", "Library/heron.md"])
        XCTAssertTrue(files.search("", in: ["Library"], tags: doing).allSatisfy(\.hits.isEmpty))
        XCTAssertEqual(files.search("heron", in: ["Library"], tags: doing).map(\.path), ["Library/heron.md", "Library/a.md"])
        XCTAssertEqual(files.search("", in: ["Library"], tags: [TagFilter(name: "status", value: nil)]).count, 3)
        XCTAssertEqual(files.search("", in: ["Library"]), [], "no words and no tags is no search")

        let search = SearchModel(workspace: workspace)
        await search.run("owner:Ada")
        XCTAssertEqual(search.query, "owner:Ada", "a name the list doesn't have is words")
    }

    // The automatic tags narrow a search by each document's facts, a page's
    // too, and the results carry them, to be put in order by them.
    func testTheAutomaticTagsNarrowASearchAndOrderIt() throws {
        try put("Library/a.md", "---\nstatus: Doing\n---\nThe heron.\n")
        try put("Library/b.md", "The heron.\n")
        try put("Library/heron.html", "<p>A page, found by its name.</p>")
        try put("Library/old.md", "The heron.\n")
        let facts: [String: DocFacts] = [
            "Library/a.md": DocFacts(created: 1000, createdBy: "m-1", edited: 5000, editedBy: "a-2"),
            "Library/b.md": DocFacts(created: 2000, createdBy: "m-2", edited: 3000, editedBy: "m-2"),
            "Library/heron.html": DocFacts(created: 1500, createdBy: "m-1", edited: 4000, editedBy: "m-1"),
        ]
        let files = workspace.files
        let byMaya = [TagFilter(name: "Created by", value: "Maya Chen", person: "m-1")]
        XCTAssertEqual(files.search("", in: ["Library"], tags: byMaya, facts: facts).map(\.path), ["Library/a.md", "Library/heron.html"])
        let span = DaySpan(start: 2500, next: 4500)
        let editedThen = [TagFilter(name: "edited", value: "2026-12-16", span: span)]
        XCTAssertEqual(files.search("", in: ["Library"], tags: editedThen, facts: facts).map(\.path), ["Library/b.md", "Library/heron.html"])
        let both = byMaya + [TagFilter(name: "status", value: "Doing")]
        XCTAssertEqual(files.search("", in: ["Library"], tags: both, facts: facts).map(\.path), ["Library/a.md"], "a page has no lines")

        let found = files.search("heron", in: ["Library"], facts: facts)
        XCTAssertEqual(found.first { $0.path == "Library/a.md" }?.facts, facts["Library/a.md"])
        XCTAssertNil(found.first { $0.path == "Library/old.md" }?.facts)
        XCTAssertEqual(SearchOrder.editedNew.sorted(found).map(\.path), ["Library/a.md", "Library/heron.html", "Library/b.md", "Library/old.md"])
        XCTAssertEqual(SearchOrder.createdOld.sorted(found).map(\.path), ["Library/a.md", "Library/heron.html", "Library/b.md", "Library/old.md"])
        XCTAssertEqual(SearchOrder.createdNew.sorted(found).map(\.path), ["Library/b.md", "Library/heron.html", "Library/a.md", "Library/old.md"])
        XCTAssertEqual(SearchOrder.found.sorted(found), found)
    }

    // What a chip, a result and Info say of a document's facts.
    func testTheFactsInWords() {
        workspace.directory = [
            DirectoryPerson(id: "m-1", name: "Maya Chen", person: nil),
            DirectoryPerson(id: "a-2", name: "Scout", person: "m-1"),
        ]
        let now = 10 * 24 * 3600 * 1000
        let facts = DocFacts(created: 1000, createdBy: "m-1", edited: Int64(now - 3 * 3600 * 1000), editedBy: "a-2")
        XCTAssertEqual(FactWords.chip(.edited, facts, workspace: workspace, now: now), "3 h ago")
        XCTAssertEqual(FactWords.chip(.createdBy, facts, workspace: workspace, now: now), "Maya Chen")
        XCTAssertEqual(FactWords.chip(.editedBy, facts, workspace: workspace, now: now), "Maya’s Scout")
        XCTAssertEqual(FactWords.chip(.editedBy, nil, workspace: workspace, now: now), nil)
        XCTAssertEqual(FactWords.line(facts, created: false, workspace: workspace, now: now), "Edited 3 h ago by Maya’s Scout")
        XCTAssertEqual(FactWords.info(facts, created: false, workspace: workspace, now: now)?.sub, "3 h ago · by Maya’s Scout")
        let unknown = DocFacts(created: nil, createdBy: nil, edited: 5, editedBy: nil)
        XCTAssertNil(FactWords.line(unknown, created: true, workspace: workspace, now: now))
        XCTAssertEqual(FactWords.line(unknown, created: false, workspace: workspace, now: now)?.hasPrefix("Edited "), true)
        // Another year's day says its year.
        var calendar = Calendar(identifier: .gregorian)
        calendar.timeZone = TimeZone(identifier: "UTC")!
        let dec16 = 1_797_379_200_000
        XCTAssertFalse(Clock.agoOrDay(dec16 - 40 * 24 * 3600 * 1000, now: dec16, calendar: calendar).contains("2026"))
        XCTAssertTrue(Clock.agoOrDay(dec16 - 400 * 24 * 3600 * 1000, now: dec16, calendar: calendar).contains("2025"))
    }
}

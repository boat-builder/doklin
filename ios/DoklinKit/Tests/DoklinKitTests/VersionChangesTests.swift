// What a restore would change, woven into the version it would put back:
// what comes back, what goes away, and where each stands. The same cases
// the editor's own weaving is driven through (verify-harness/drive-versions.mjs).

import XCTest
@testable import DoklinKit

final class VersionChangesTests: XCTestCase {
    private func weave(_ then: String, _ now: String) throws -> VersionChanges {
        try XCTUnwrap(VersionChanges.between(MarkdownDocument.parse(then), MarkdownDocument.parse(now)))
    }

    /// The woven note as a list: each block's words, `+` before one that
    /// comes back and `-` before one that goes, and the same round words.
    private func read(_ changes: VersionChanges) -> [String] {
        func words(_ content: [Inline], _ container: String) -> String {
            let text = Array(RunMarks.text(content.runs))
            var out = ""
            var at = 0
            for mark in changes.marks.words[container] ?? [] where mark.mark != .struck {
                out += String(text[at..<mark.range.lowerBound])
                out += (mark.mark == .comesBack ? "[+" : "[-") + String(text[mark.range]) + "]"
                at = mark.range.upperBound
            }
            return (out + String(text[at...])).replacingOccurrences(of: "\u{2009}", with: "")
        }
        func sign(_ fate: VersionChanges.Fate?) -> String { fate.map { $0 == .comesBack ? "+ " : "- " } ?? "" }
        func lines(_ nodes: [BlockNode]) -> [String] {
            nodes.flatMap { node -> [String] in
                let fate = sign(changes.marks.blocks[node.id])
                switch node.block {
                case .heading(let level, let content):
                    return [fate + String(repeating: "#", count: level) + " " + words(content, Find.container(node.id))]
                case .paragraph(let content):
                    return [fate + words(content, Find.container(node.id))]
                case .list(let list):
                    return list.items.flatMap { item in lines(item.blocks).map { fate + sign(changes.marks.items[item.line]) + "* " + $0 } }
                case .blockquote(let inner), .callout(_, let inner):
                    return lines(inner).map { fate + "> " + $0 }
                case .table(let table):
                    return ([table.header] + table.rows).enumerated().map { row, cells in
                        fate + sign(changes.marks.rows[node.id]?[row - 1]) + "| " + cells.enumerated().map { column, cell in
                            words(cell, Find.container(table: node.id, row: row - 1, column: column))
                        }.joined(separator: " | ")
                    }
                default:
                    return [fate + node.plainText]
                }
            }
        }
        return lines(changes.document.blocks)
    }

    func testBlocksComeBackWhereTheyWereAndTheOnesInTheirPlaceGo() throws {
        let changes = try weave(
            "# Plan\n\nOpen on Tuesday.\n\n## Risks\n\nThe email can land in spam.\n",
            "# Plan\n\nOpen on Tuesday.\n\n## After the launch\n\nCollect feedback for a week.\n"
        )
        XCTAssertEqual(read(changes), [
            "# Plan", "Open on Tuesday.", "+ ## Risks", "+ The email can land in spam.", "- ## After the launch", "- Collect feedback for a week.",
        ])
        // What goes is struck through, and no two blocks share an id.
        let ids = changes.document.blocks.map(\.id)
        XCTAssertEqual(Set(ids).count, ids.count)
        XCTAssertEqual(changes.marks.words[Find.container(ids[4])], [.init(range: 0..<16, mark: .struck)])
        XCTAssertNil(changes.marks.words[Find.container(ids[2])])
    }

    func testAParagraphThatSaysNearlyTheSameIsOne() throws {
        let changes = try weave(
            "The beta opens on Tuesday at nine for everyone on the list.\n",
            "The beta opens on Monday at nine for everyone on the **short** list.\n"
        )
        XCTAssertEqual(read(changes), ["The beta opens on [-Monday][+Tuesday] at nine for everyone on the[- short] list."])
        // Words replaced read as words replaced, not one at a time.
        XCTAssertEqual(
            read(try weave("We meet on a cold day in the north of the city.", "We meet on one warm night in the north of the city.")),
            ["We meet on [-one warm night][+a cold day] in the north of the city."]
        )
        // The gap between the two is nobody's.
        guard case .paragraph(let content) = changes.document.blocks[0].block else { return XCTFail("no paragraph") }
        XCTAssertTrue(RunMarks.text(content.runs).contains("Monday\u{2009}Tuesday"))
    }

    func testStyleAndLinksAreWhatAWordShows() throws {
        let changes = try weave("Read **the plan** before you [start](a.md) today.", "Read the plan before you [start](b.md) today.")
        XCTAssertEqual(read(changes), ["Read [-the plan][+the plan] before you [-start][+start] today."])
        guard case .paragraph(let content) = changes.document.blocks[0].block else { return XCTFail("no paragraph") }
        XCTAssertEqual(content.runs.filter(\.bold).map(\.text), ["the plan"])
        XCTAssertEqual(content.runs.compactMap(\.link), ["b.md", "a.md"])
    }

    func testListsQuotesAndTablesAreWovenItemByItem() throws {
        XCTAssertEqual(
            read(try weave("- Open at nine\n- Watch the inbox\n- [ ] Tell Maya\n", "- Open at nine\n- [x] Tell Maya\n- Share the notes\n")),
            ["* Open at nine", "+ * Watch the inbox", "+ * Tell Maya", "- * Tell Maya", "- * Share the notes"]
        )
        XCTAssertEqual(
            read(try weave("> [!NOTE]\n> One thing stays.\n>\n> Another was here.\n", "> [!NOTE]\n> One thing stays.\n")),
            ["> One thing stays.", "+ > Another was here."].map { $0.hasPrefix("+") ? "> + Another was here." : $0 }
        )
        XCTAssertEqual(
            read(try weave(
                "| Who | When |\n|---|---|\n| Maya | Monday |\n| Omar | Friday |\n",
                "| Who | When |\n|---|---|\n| Maya | Tuesday |\n| Nitin | Sunday |\n| Omar | Friday |\n"
            )),
            ["| Who | When", "| Maya | [-Tuesday][+Monday]", "- | Nitin | Sunday", "| Omar | Friday"]
        )
    }

    func testATableOfOtherColumnsIsTheTwoWholeTables() throws {
        let changes = try weave("| A | B |\n|---|---|\n| 1 | 2 |\n", "| A | B | C |\n|---|---|---|\n| 1 | 2 | 3 |\n")
        XCTAssertEqual(read(changes), ["+ | A | B", "+ | 1 | 2", "- | A | B | C", "- | 1 | 2 | 3"])
        let now = changes.document.blocks[1].id
        XCTAssertEqual(changes.marks.words[Find.container(table: now, row: -1, column: 2)], [.init(range: 0..<1, mark: .struck)])
    }

    func testARowKeepsTheColourItHadWhereverItStands() throws {
        let changes = try weave(
            "| A | B |\n|---|---|\n| one | two |\n| three <!-- row: red --> | four |\n",
            "| A | B |\n|---|---|\n| new | row |\n| one | two |\n"
        )
        XCTAssertEqual(read(changes), ["| A | B", "- | new | row", "| one | two", "+ | three | four"])
        guard case .table(let table) = changes.document.blocks[0].block else { return XCTFail("no table") }
        XCTAssertEqual(table.colours.rows, [nil, nil, nil, .red])
    }

    func testCodeAndPicturesAreNeverWovenInside() throws {
        XCTAssertEqual(
            read(try weave("```\nlet a = 1\n```\n\n![One](one.png)\n", "```\nlet a = 2\n```\n\n![One](two.png)\n")),
            ["+ let a = 1", "+ One", "- let a = 2", "- One"]
        )
    }

    func testWhatANoteDoesntShowIsNoChange() throws {
        XCTAssertTrue(try weave("One\n\n\n\nTwo\n\n* a\n* b\n", "One\n\nTwo\n\n- a\n- b\n").isEmpty)
        XCTAssertEqual(Comparison.between("Same.", "Same.").found, .same)
        let commented = "The {==beta==}{>>#c1<<} opens.\n"
        XCTAssertEqual(Comparison.between("The beta opens.\n", commented).found, .unseen)
        // The tags over a note are part of it.
        let tagged = Comparison.between("---\ntags: [a]\n---\nThe beta opens.\n", "---\ntags: [b]\n---\nThe beta opens.\n")
        XCTAssertEqual(tagged.found, .marked)
        XCTAssertNil(tagged.changes)
        XCTAssertNotNil(tagged.head)
    }

    /// A long note holds a phone up for no time at all.
    func testALongNoteIsComparedAtOnce() throws {
        let line = { (n: Int) in "Paragraph \(n) says a few words about the thing it is about, number \(n)." }
        let then = (0..<1500).map(line).joined(separator: "\n\n")
        let now = (0..<1500).map { $0 % 3 == 0 ? line($0) + " More." : line($0) }.joined(separator: "\n\n")
        let start = Date()
        let changes = try weave(then, now)
        XCTAssertEqual(changes.marks.words.count, 500)
        XCTAssertLessThan(Date().timeIntervalSince(start), 20, "built to debug, on any machine")
    }
}

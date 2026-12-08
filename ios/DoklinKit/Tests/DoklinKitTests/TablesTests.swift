import XCTest
@testable import DoklinKit

// A table where no editor lays it out (Tables.swift): the editor's rules,
// said again in Swift.
final class TablesTests: XCTestCase {
    private let charset = "<meta charset=\"utf-8\">"

    private func table(_ source: String) -> TableBlock {
        guard case .table(let table)? = MarkdownDocument.parse(source).blocks.first?.block else {
            XCTFail("no table")
            return TableBlock(alignments: [], header: [], rows: [])
        }
        return table
    }

    /* ---------- A table of a note, by its block ---------- */

    func testATableIsFoundByItsBlockWhereverItIs() {
        let document = MarkdownDocument.parse(
            "# Sizes\n\n| A |\n| - |\n| 1 |\n\n> | B |\n> | - |\n> | 2 |\n\n- item\n\n  | C |\n  | - |\n  | 3 |\n"
        )
        var tables: [(id: Int, says: String, top: Int?)] = []
        for id in 0..<12 {
            guard let found = document.table(id) else { continue }
            XCTAssertEqual(found.node.id, id)
            XCTAssertEqual(found.node.block, .table(found.table))
            tables.append((id, found.table.header.first?.plainText ?? "", found.top))
        }
        XCTAssertEqual(tables.map(\.says), ["A", "B", "C"])
        // The first is a block of the note itself, the second of its blocks.
        XCTAssertEqual(tables.map(\.top), [1, nil, nil])
        XCTAssertEqual(document.blocks[1].id, tables[0].id)
        // A heading's id names no table.
        XCTAssertNil(document.table(document.blocks[0].id))
    }

    /* ---------- Which widths are a table's ---------- */

    /// The ids src/tableWidths.ts pins (verify-harness/tablewidths.test.mjs)
    /// and the worker checks its copy against.
    func testATableIsKnownByTheIdsTheEditorGivesIt() {
        XCTAssertEqual(TableWidths.id(columns: 3, header: ["Name", "Role", "Location"], nth: 0), "yh4epk11")
        XCTAssertEqual(TableWidths.id(columns: 3, header: ["Q3", "id", "docs"], nth: 0), "10ekmx0x")
        XCTAssertEqual(TableWidths.id(columns: 2, header: ["Name", "Role"], nth: 0), "1sv41y41")
        XCTAssertEqual(TableWidths.id(columns: 2, header: ["Name", "Role"], nth: 1), "c02mbb1j")
        XCTAssertEqual(TableWidths.id(columns: 2, header: ["R&D", "Owner"], nth: 0), "1c480k21")
        XCTAssertEqual(
            TableWidths.signature(columns: 2, header: ["  Q3\n report ", "Owner"]),
            TableWidths.signature(columns: 2, header: ["Q3 report", "Owner"])
        )
    }

    func testSavedWidthsFindTheirTables() {
        let source = """
        | Name | Role |
        | --- | --- |
        | Ada | Eng |

        Between.

        - In a list:

          | **Q3** | `id` | [docs](https://example.com) |
          | --- | --- | --- |
          | 1 | 2 | 3 |

        | Name | Role |
        | --- | --- |
        | Lin | Ops |

        | R&amp;D | Owner |
        | --- | --- |
        | x | y |

        | Never | Sized |
        | --- | --- |
        | x | y |
        """
        let document = MarkdownDocument.parse(source)
        let records = [
            TableCols(id: "c02mbb1j", cols: [0, 180]),
            TableCols(id: "1sv41y41", cols: [240, 0]),
            TableCols(id: "10ekmx0x", cols: [120, 0, 300]),
            TableCols(id: "1c480k21", cols: [90, 0]),
            TableCols(id: "nobody00", cols: [50, 50]),
        ]
        let saved = TableWidths.saved(records, in: document)
        var tables: [Int] = []
        func walk(_ nodes: [BlockNode]) {
            for node in nodes {
                switch node.block {
                case .table: tables.append(node.id)
                case .list(let list): list.items.forEach { walk($0.blocks) }
                default: break
                }
            }
        }
        walk(document.blocks)
        XCTAssertEqual(tables.count, 5)
        XCTAssertEqual(saved[tables[0]], [240, 0], "the first of two tables with one header")
        XCTAssertEqual(saved[tables[1]], [120, 0, 300], "a header is its words, whatever marks them; a table in a list counts")
        XCTAssertEqual(saved[tables[2]], [0, 180], "the second of the two")
        XCTAssertEqual(saved[tables[3]], [90, 0], "a character written as a reference is the character")
        XCTAssertNil(saved[tables[4]])
        XCTAssertEqual(saved.count, 4)
        XCTAssertEqual(TableWidths.saved([], in: document), [:])
    }

    /* ---------- How wide its columns are ---------- */

    func testAColumnIsAsWideAsItWasSetOrAsWhatItHolds() {
        let holds = [40.0, 151.2, 900, 130]
        XCTAssertEqual(
            TableFit.widths(columns: 4, saved: nil, shown: 370) { holds[$0] },
            [100, 152, 260, 130],
            "at least the least, a part of a point rounded up, at most the measure"
        )
        XCTAssertEqual(
            TableFit.widths(columns: 4, saved: [0, 60, 500], shown: 370) { holds[$0] },
            [100, 60, 370, 130],
            "a width that was set stands, but no column is wider than the screen shows"
        )
        XCTAssertEqual(TableFit.widths(columns: 1, saved: nil, shown: 40) { _ in 300 }, [100])
    }

    func testTheFirstColumnStaysWhileItLeavesHalfForTheRest() {
        XCTAssertTrue(TableFit.keepsFirst(widths: [120, 200, 200], shown: 370))
        XCTAssertFalse(TableFit.keepsFirst(widths: [200, 200, 200], shown: 370), "it would take more than half")
        XCTAssertFalse(TableFit.keepsFirst(widths: [120, 200], shown: 370), "nothing scrolls")
        XCTAssertFalse(TableFit.keepsFirst(widths: [500], shown: 370))
    }

    /// `grow`, src/tablePane.ts.
    func testAWideTableGrowsIntoBothMargins() {
        func grown(_ wide: Double, _ width: Double, _ left: Double, _ right: Double) -> [Double] {
            let growth = TableFit.growth(wide: wide, width: width, freeLeft: left, freeRight: right)
            return [growth.left, growth.right]
        }
        XCTAssertEqual(grown(300, 350, 0, 20), [0, 0], "it fits the text")
        XCTAssertEqual(grown(360, 350, 0, 20), [0, 10], "a phone: only the right has room")
        XCTAssertEqual(grown(900, 350, 0, 20), [0, 20])
        XCTAssertEqual(grown(760, 660, 150, 170), [50, 50], "evenly")
        XCTAssertEqual(grown(1100, 660, 150, 170), [150, 170])
        XCTAssertEqual(grown(960, 660, 100, 300), [100, 200], "what one side lacks the other takes")
        XCTAssertEqual(grown(960, 660, 300, 100), [200, 100])
    }

    /* ---------- A cell or a row, copied ---------- */

    func testACellCopiedIsItsWords() {
        let plan = table("| Task | Owner |\n| :-- | --: |\n| Ship the **new** page<br>by Friday | Maya |")
        XCTAssertEqual(plan.copied(row: -1, column: 0), BlockCopy(text: "Task", html: nil))
        XCTAssertEqual(plan.copied(row: 0, column: 1), BlockCopy(text: "Maya", html: nil))
        XCTAssertEqual(
            plan.copied(row: 0, column: 0),
            BlockCopy(text: "Ship the new page by Friday", html: charset + "Ship the <strong>new</strong> page<br>by Friday")
        )
        XCTAssertEqual(plan.copied(row: 0, column: 7), BlockCopy(text: "", html: nil))
    }

    func testARowCopiedIsATableOfItsOwn() {
        let plan = table("| Task | Owner |\n| :-- | --: |\n| Ship the **new** page<br>by Friday | Maya |")
        XCTAssertEqual(
            plan.copied(row: 0),
            BlockCopy(
                text: "| Ship the **new** page<br>by Friday | Maya |\n| --- | ---: |",
                html: charset
                    + "<table><tbody><tr><td>Ship the <strong>new</strong> page<br>by Friday</td>"
                    + "<td style=\"text-align: right\">Maya</td></tr></tbody></table>"
            )
        )
        XCTAssertEqual(
            plan.copied(row: -1),
            BlockCopy(
                text: "| Task | Owner |\n| --- | ---: |",
                html: charset + "<table><tbody><tr><th>Task</th><th style=\"text-align: right\">Owner</th></tr></tbody></table>"
            )
        )
    }
}

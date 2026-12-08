// A table's colours as the reader takes them from its markdown
// (TableColour.swift): the cases are verify-harness/table-colour-fixture.json,
// which the app's editor (verify-harness/drive-table-colour.mjs) and a public
// page (cloud-worker/test/run.mjs) are held to as well.

import XCTest
@testable import DoklinKit

final class TableColourTests: XCTestCase {
    private struct Case: Decodable {
        var name: String
        var markdown: String
        /// By row, the header row first: each cell's colour, `stripe`, or `-`.
        var drawn: [String]
        /// What each cell reads, where every reader shows the same.
        var text: [[String]]?
    }

    private struct Fixture: Decodable {
        var cases: [Case]
    }

    private static let cases: [Case] = {
        let repo = URL(fileURLWithPath: #filePath)
            .deletingLastPathComponent().deletingLastPathComponent().deletingLastPathComponent()
            .deletingLastPathComponent().deletingLastPathComponent()
        let url = repo.appendingPathComponent("verify-harness/table-colour-fixture.json")
        guard let data = try? Data(contentsOf: url), let fixture = try? JSONDecoder().decode(Fixture.self, from: data) else {
            fatalError("\(url.path) is missing, or is not the fixture")
        }
        return fixture.cases
    }()

    private func table(_ source: String) -> TableBlock? {
        guard case .table(let table)? = MarkdownDocument.parse(source).blocks.first?.block else { return nil }
        return table
    }

    func testEveryReaderDrawsATableTheSame() throws {
        XCTAssertFalse(Self.cases.isEmpty)
        for one in Self.cases {
            let table = try XCTUnwrap(table(one.markdown), one.name)
            let rows = [table.header] + table.rows
            let drawn = rows.indices.map { r in
                rows[r].indices.map { c in
                    table.colours.colour(row: r, column: c)?.rawValue ?? (table.colours.isStriped(row: r) ? "stripe" : "-")
                }.joined(separator: " ")
            }
            XCTAssertEqual(drawn, one.drawn, one.name)
            if let text = one.text {
                XCTAssertEqual(rows.map { $0.map(\.plainText) }, text, one.name)
            }
        }
    }

    func testAMarkerIsReadWhateverItsSpacingAndCase() {
        XCTAssertEqual(TableColours.read("<!-- row: red -->", header: false), .row(.red))
        XCTAssertEqual(TableColours.read("<!--ROW:Gray-->", header: false), .row(.grey))
        XCTAssertEqual(TableColours.read("<!--   cell :  PINK   -->", header: false), .cell(.pink))
        XCTAssertEqual(TableColours.read("<!-- column: yellow -->", header: true), .column(.yellow))
        XCTAssertEqual(TableColours.read("<!-- table: striped -->", header: true), .striped)
        XCTAssertEqual(TableColours.read("<!-- freeze: header -->", header: true), .freeze(.header))
        XCTAssertEqual(TableColours.read("<!--FREEZE:Column-->", header: true), .freeze(.column))
        // A column's and the table's are said in the header row alone.
        XCTAssertNil(TableColours.read("<!-- column: yellow -->", header: false))
        XCTAssertNil(TableColours.read("<!-- table: striped -->", header: false))
        XCTAssertNil(TableColours.read("<!-- freeze: header -->", header: false))
        // Another kind, a colour the palette has not, and what is no marker.
        XCTAssertNil(TableColours.read("<!-- note: red -->", header: true))
        XCTAssertNil(TableColours.read("<!-- row: blue -->", header: true))
        XCTAssertNil(TableColours.read("<!-- table: red -->", header: true))
        XCTAssertNil(TableColours.read("<!-- freeze: row -->", header: true))
        XCTAssertNil(TableColours.read("<!-- row red -->", header: true))
        XCTAssertNil(TableColours.read("<!-- row: red, bold -->", header: true))
        XCTAssertNil(TableColours.read("<!-- row: -->", header: true))
        XCTAssertNil(TableColours.read("<!---->", header: true))
    }

    func testMarkersAreTakenOutOfACellsSource() {
        var cell = " Billing migration <!-- row: red --> "
        XCTAssertEqual(TableColours.take(from: &cell, header: false), [.row(.red)])
        XCTAssertEqual(cell, " Billing migration ")
        // Several, in the order written; what is no marker stays.
        cell = "Task <!-- table: striped --> <!-- note --> <!-- column: teal -->"
        XCTAssertEqual(TableColours.take(from: &cell, header: true), [.striped, .column(.teal)])
        XCTAssertEqual(cell, "Task <!-- note -->")
        // What a sheet keeps in view is taken out with the rest.
        cell = "Task <!-- table: striped --> <!-- freeze: header --> <!-- freeze: column -->"
        XCTAssertEqual(TableColours.take(from: &cell, header: true), [.striped, .freeze(.header), .freeze(.column)])
        XCTAssertEqual(cell, "Task")
        // In the middle of the words, and inside what marks them.
        cell = "a <!-- cell: green --> b and **c <!-- row: pink -->**"
        XCTAssertEqual(TableColours.take(from: &cell, header: false), [.cell(.green), .row(.pink)])
        XCTAssertEqual(cell, "a b and **c**")
        // Code is code, and an escaped bracket opens nothing.
        cell = "`<!-- cell: red -->` and ``a ` <!-- row: red -->`` and \\<!-- cell: red -->"
        let before = cell
        XCTAssertEqual(TableColours.take(from: &cell, header: false), [])
        XCTAssertEqual(cell, before)
        // A backtick that opens no code leaves the rest to be read.
        cell = "one ` two <!-- cell: grey -->"
        XCTAssertEqual(TableColours.take(from: &cell, header: false), [.cell(.grey)])
        XCTAssertEqual(cell, "one ` two")
        // A comment that never ends is text.
        cell = "x <!-- row: red"
        XCTAssertEqual(TableColours.take(from: &cell, header: false), [])
        XCTAssertEqual(cell, "x <!-- row: red")
    }

    func testAColourGoesWithItsTableThroughLinksAndMentions() throws {
        let table = try XCTUnwrap(table("| A <!-- table: striped --> | B |\n| --- | --- |\n| 1 <!-- row: red --> | 2 |\n"))
        XCTAssertEqual(table.mapping { $0 }.colours, table.colours)
        XCTAssertTrue(table.colours.striped)
        XCTAssertEqual(table.colours.rows, [nil, .red])
        XCTAssertEqual(TableColours.none.colour(row: 3, column: 4), nil)
        XCTAssertFalse(TableColours.none.isStriped(row: 2))
    }
}

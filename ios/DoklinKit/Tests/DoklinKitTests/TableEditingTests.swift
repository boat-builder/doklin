// What the editor's page says of a table, read as the app reads it: the
// cases are what the page itself said (verify-harness/table-bridge-fixture.json,
// which verify-harness/drive-table-touch.mjs holds the page to).

import XCTest
@testable import DoklinKit

final class TableEditingTests: XCTestCase {
    /// The fixture as the message handler is handed it: dictionaries,
    /// arrays, numbers and strings.
    private static let fixture: [String: Any] = {
        let repo = URL(fileURLWithPath: #filePath)
            .deletingLastPathComponent().deletingLastPathComponent().deletingLastPathComponent()
            .deletingLastPathComponent().deletingLastPathComponent()
        let url = repo.appendingPathComponent("verify-harness/table-bridge-fixture.json")
        guard let data = try? Data(contentsOf: url), let fixture = try? JSONSerialization.jsonObject(with: data) as? [String: Any] else {
            fatalError("\(url.path) is missing, or is not the fixture")
        }
        return fixture
    }()

    func testWhereTheSelectionIsInATable() {
        XCTAssertEqual(EditorSaid.read(TableAt.self, from: Self.fixture["at"]), TableAt(row: 2, column: 1, rows: 4, columns: 5))
        // Outside a table the page says null.
        XCTAssertNil(EditorSaid.read(TableAt.self, from: NSNull()))
        XCTAssertNil(EditorSaid.read(TableAt.self, from: nil))
        XCTAssertNil(EditorSaid.read(TableAt.self, from: ["row": 1]))
    }

    func testAPanelIsReadAsThePageSendsIt() throws {
        let panel = try XCTUnwrap(EditorSaid.read(TablePanel.self, from: Self.fixture["panel"]))
        XCTAssertEqual(panel.shown, .column)
        XCTAssertEqual(panel.title, "Status column")
        XCTAssertEqual(panel.change.map(\.name), ["insert-left", "insert-right", "duplicate", "move-left", "move-right", "fit"])
        XCTAssertEqual(panel.change.map(\.label), ["Insert left", "Insert right", "Duplicate", "Move left", "Move right", "Fit to content"])
        // A column with no width of its own has nothing to fit.
        XCTAssertEqual(panel.change.filter { !$0.enabled }.map(\.name), ["fit"])
        XCTAssertEqual(panel.sort.map(\.label), ["Sort A to Z", "Sort Z to A"])
        XCTAssertEqual(panel.align.map(\.name), ["align-left", "align-center", "align-right"])
        XCTAssertEqual(panel.align.filter(\.chosen).map(\.label), ["Align left"])
        XCTAssertEqual(panel.copy, [])
        XCTAssertEqual(panel.remove.map(\.label), ["Clear contents", "Delete column"])
        XCTAssertEqual(panel.remove.map(\.danger), [false, true])
        // The palette, None first and chosen for a column with no colour.
        XCTAssertEqual(panel.tints.map(\.name), ["tint-none"] + TableColour.allCases.map { "tint-\($0.rawValue)" })
        XCTAssertEqual(panel.tints.map(\.tint), [nil] + TableColour.allCases.map(Optional.some))
        XCTAssertEqual(panel.tints.map(\.label), ["None", "Grey", "Red", "Orange", "Yellow", "Green", "Teal", "Purple", "Pink"])
        XCTAssertEqual(panel.tints.filter(\.chosen).map(\.name), ["tint-none"])
        // The stripes' switch is the table's part's.
        XCTAssertEqual(panel.switches, [])
        // The panel put away is null, and what is no panel is none.
        XCTAssertNil(EditorSaid.read(TablePanel.self, from: NSNull()))
        XCTAssertNil(EditorSaid.read(TablePanel.self, from: ["shown": "sheet", "title": "x"]))
        XCTAssertNil(EditorSaid.read(TablePanel.self, from: ["shown": "cell", "title": "x"]))
    }

    func testASwitchAndAColourTheAppDoesNotKnow() throws {
        var said = try XCTUnwrap(Self.fixture["panel"] as? [String: Any])
        said["shown"] = "table"
        said["tints"] = [["name": "tint-blue", "label": "Blue", "colour": "blue", "chosen": false]]
        said["switches"] = [["name": "stripes", "label": "Striped rows", "on": true]]
        let panel = try XCTUnwrap(EditorSaid.read(TablePanel.self, from: said))
        XCTAssertEqual(panel.shown, .table)
        XCTAssertEqual(panel.switches, [TablePanel.Switch(name: "stripes", label: "Striped rows", on: true)])
        // A colour a newer page names and this app has not: read, and no tint.
        XCTAssertEqual(panel.tints.map(\.tint), [nil])
        XCTAssertEqual(panel.tints.map(\.colour), ["blue"])
    }

    func testASheetIsReadAsThePageSendsIt() {
        XCTAssertEqual(
            EditorSaid.read(SheetShown.self, from: Self.fixture["sheet"]),
            SheetShown(label: "Launch tasks", size: "60 rows · 12 columns", summary: "Count 2 · Sum 5 · Average 2.5")
        )
        // One cell selected comes to nothing worth saying.
        let one: [String: Any] = ["label": "Table", "size": "3 rows · 5 columns", "summary": NSNull()]
        XCTAssertEqual(EditorSaid.read(SheetShown.self, from: one), SheetShown(label: "Table", size: "3 rows · 5 columns", summary: nil))
        // The note shown again is null.
        XCTAssertNil(EditorSaid.read(SheetShown.self, from: NSNull()))
        XCTAssertNil(EditorSaid.read(SheetShown.self, from: ["label": "Table"]))
    }

    func testTheWidthsAWriteHolds() {
        XCTAssertEqual(EditorSaid.tables(Self.fixture["tables"]), [TableCols(id: "1i5t6dl9", cols: [240, 0, 150, 0, 0])])
        XCTAssertEqual(EditorSaid.tables(nil), [])
        XCTAssertEqual(EditorSaid.tables([] as [Any]), [])
    }
}

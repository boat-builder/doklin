// The colours of a table, its stripes, and what of it a sheet keeps in
// view, as the note's markdown holds them: a hidden comment in the cell
// that says so.
//
//   | Task <!-- table: striped -->        | Status <!-- column: yellow --> |
//   | ----------------------------------- | ------------------------------ |
//   | Billing migration <!-- row: red --> | At risk                        |
//   | Help centre articles                | Done <!-- cell: green -->      |
//
// The editor's reading, said again here (src/tableColour.ts, which says
// what a marker is and what several come to: change both). A public page
// has the editor's own code. verify-harness/table-colour-fixture.json holds
// the three to the same answers, and `TableColourTests` reads it.
//
// The reader works from a cell's source, so the markers are taken out of
// that before the cell is read as text (`take`): what is left is the cell
// as the editor has it. What a sheet keeps in view (`freeze: header`,
// `freeze: column`, in the header row) is read for that alone: only a
// sheet freezes anything, and the reader draws the table as it draws any
// other.

import Foundation

/// The palette, by the names a marker says.
public enum TableColour: String, CaseIterable, Equatable, Sendable {
    case grey, red, orange, yellow, green, teal, purple, pink

    /// The colour a name says, whatever its case, and `gray` for grey; nil
    /// for any other word.
    public init?(named name: String) {
        let word = name.lowercased()
        self.init(rawValue: word == "gray" ? "grey" : word)
    }
}

/// What a table can say a sheet of it keeps in view.
public enum TableFrozen: String, CaseIterable, Equatable, Sendable {
    case header, column
}

/// What one marker says.
public enum ColourMark: Equatable, Sendable {
    case row(TableColour)
    case column(TableColour)
    case cell(TableColour)
    case striped
    case freeze(TableFrozen)
}

/// What a table's markers come to. Rows are counted with the header row,
/// which is row 0.
public struct TableColours: Equatable, Sendable {
    public var striped: Bool
    /// A column's own colour, by column.
    public var columns: [TableColour?]
    /// A row's own colour, by row.
    public var rows: [TableColour?]
    /// A cell's own colour, by row and column.
    public var cells: [[TableColour?]]

    /// A table that says nothing of colour.
    public static let none = TableColours(marks: [])

    init(striped: Bool, columns: [TableColour?], rows: [TableColour?], cells: [[TableColour?]]) {
        self.striped = striped
        self.columns = columns
        self.rows = rows
        self.cells = cells
    }

    /// A table's colours from the markers read in each of its cells:
    /// `marks[row][column]` in the order they were written. Where a row
    /// says two colours the first stands, and so for a cell and a column.
    public init(marks: [[[ColourMark]]]) {
        striped = false
        columns = Array(repeating: nil, count: marks.map(\.count).max() ?? 0)
        rows = Array(repeating: nil, count: marks.count)
        cells = marks.map { Array(repeating: nil, count: $0.count) }
        for (r, row) in marks.enumerated() {
            for (c, cell) in row.enumerated() {
                for mark in cell {
                    switch mark {
                    case .striped: striped = true
                    case .row(let colour): if rows[r] == nil { rows[r] = colour }
                    case .column(let colour): if columns[c] == nil { columns[c] = colour }
                    case .cell(let colour): if cells[r][c] == nil { cells[r][c] = colour }
                    // A sheet's to act on, and the reader has none.
                    case .freeze: break
                    }
                }
            }
        }
    }

    /// The colour a cell is drawn in: its own, else its row's, else its
    /// column's (the header cell is of its column); nil for none. Stripes
    /// are under every colour (`isStriped`).
    public func colour(row: Int, column: Int) -> TableColour? {
        if cells.indices.contains(row), cells[row].indices.contains(column), let own = cells[row][column] { return own }
        if rows.indices.contains(row), let ofRow = rows[row] { return ofRow }
        return columns.indices.contains(column) ? columns[column] : nil
    }

    /// Whether a row is one of the darker ones of a striped table: every
    /// second row under the header row, from the second.
    public func isStriped(row: Int) -> Bool {
        striped && row > 0 && row % 2 == 0
    }

    /* ---------- A marker ---------- */

    /// A comment read as a marker, `<!--` and `-->` included; nil when it
    /// is anything else. `header`: the cell is in the header row, where a
    /// column's and the table's are said, and what a sheet keeps in view.
    static func read(_ comment: Substring, header: Bool) -> ColourMark? {
        guard comment.hasPrefix("<!--"), comment.hasSuffix("-->"), comment.count >= 7 else { return nil }
        let inner = comment.dropFirst(4).dropLast(3)
        guard let colon = inner.firstIndex(of: ":") else { return nil }
        let kind = trimmed(inner[..<colon])
        let value = trimmed(inner[inner.index(after: colon)...])
        let letters: (Substring) -> Bool = { word in !word.isEmpty && word.allSatisfy { $0.isASCII && $0.isLetter } }
        guard letters(kind), letters(value) else { return nil }
        switch kind.lowercased() {
        case "table": return header && value.lowercased() == "striped" ? .striped : nil
        case "freeze": return header ? TableFrozen(rawValue: value.lowercased()).map(ColourMark.freeze) : nil
        case "row": return TableColour(named: String(value)).map(ColourMark.row)
        case "column": return header ? TableColour(named: String(value)).map(ColourMark.column) : nil
        case "cell": return TableColour(named: String(value)).map(ColourMark.cell)
        default: return nil
        }
    }

    /// Without the white space at either end, as the editor's pattern
    /// takes white space.
    private static func trimmed(_ text: Substring) -> Substring {
        let space: (Character) -> Bool = { $0.utf16.count == 1 && TableWidths.isSpace($0.utf16.first!) }
        var out = text
        while let first = out.first, space(first) { out = out.dropFirst() }
        while let last = out.last, space(last) { out = out.dropLast() }
        return out
    }

    /// The markers a cell's source holds, taken out of it, each with the
    /// white space before it. A comment in code is code, and one after a
    /// backslash is text: neither is a marker.
    static func take(from cell: inout String, header: Bool) -> [ColourMark] {
        guard cell.contains("<!--") else { return [] }
        let chars = Array(cell)
        var said: [ColourMark] = []
        var kept: [Character] = []
        var i = 0
        while i < chars.count {
            let c = chars[i]
            if c == "`" {
                // A run of backticks opens code that the same run closes.
                var run = i
                while run < chars.count, chars[run] == "`" { run += 1 }
                let fence = run - i
                var close = run
                var found: Int?
                while close < chars.count {
                    if chars[close] == "`" {
                        var end = close
                        while end < chars.count, chars[end] == "`" { end += 1 }
                        if end - close == fence {
                            found = end
                            break
                        }
                        close = end
                    } else {
                        close += 1
                    }
                }
                let to = found ?? run
                kept += chars[i..<to]
                i = to
                continue
            }
            if c == "\\", i + 1 < chars.count {
                kept += chars[i...(i + 1)]
                i += 2
                continue
            }
            if c == "<", chars[i...].starts(with: "<!--"), let end = ending(chars, from: i + 4),
               let mark = read(Substring(String(chars[i..<end])), header: header) {
                said.append(mark)
                while let last = kept.last, last == " " || last == "\t" { kept.removeLast() }
                i = end
                continue
            }
            kept.append(c)
            i += 1
        }
        if !said.isEmpty { cell = String(kept) }
        return said
    }

    /// Where the comment that opened before `from` ends, past its `-->`.
    private static func ending(_ chars: [Character], from: Int) -> Int? {
        var i = from
        while i + 2 < chars.count {
            if chars[i] == "-", chars[i + 1] == "-", chars[i + 2] == ">" { return i + 3 }
            i += 1
        }
        return nil
    }
}

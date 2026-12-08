// A table being edited in the note's editor, as its page says it
// (src/ios-editor/tableBar.ts, sheet.ts and main.ts — change both;
// verify-harness/table-bridge-fixture.json holds both sides to it). The
// app's bar over the keyboard reads where in a table the selection is, and
// its panel in the keyboard's place draws what the page sends: the page
// decides what an entry is called, whether it can be run and what running
// it does, so the phone's menus are the Mac's. The bar over a table open
// as a sheet says what the page says of it, in the Mac's words.

import Foundation

/// Where in a table the selection is: its cell, and the table's size, the
/// header row counted.
public struct TableAt: Decodable, Equatable, Sendable {
    public var row: Int
    public var column: Int
    public var rows: Int
    public var columns: Int
}

/// A table's panel as it is now: one of its four parts, what that part
/// is about in words, and what it holds, in the groups the panel draws.
/// A group the part has none of is empty.
public struct TablePanel: Decodable, Equatable, Sendable {
    public enum Part: String, Decodable, CaseIterable, Sendable {
        case column, row, cell, table

        public var title: String {
            switch self {
            case .column: return "Column"
            case .row: return "Row"
            case .cell: return "Cell"
            case .table: return "Table"
            }
        }
    }

    /// Something the part can do. `name` is what the page is asked for it by.
    public struct Entry: Decodable, Equatable, Identifiable, Sendable {
        public var name: String
        public var label: String
        public var enabled: Bool
        /// It takes something away for good: drawn as a warning.
        public var danger: Bool

        public var id: String { name }
    }

    /// One way a column's cells can be aligned; `chosen`: they are now.
    public struct Align: Decodable, Equatable, Identifiable, Sendable {
        public var name: String
        public var label: String
        public var chosen: Bool

        public var id: String { name }
    }

    /// A colour the part can take; `chosen`: it has it now. `colour` is
    /// its name in the palette, nil for none: one the app has no colour
    /// for is not drawn (`tint`).
    public struct Tint: Decodable, Equatable, Identifiable, Sendable {
        public var name: String
        public var label: String
        public var colour: String?
        public var chosen: Bool

        public var id: String { name }
        /// The colour, where it is one of the palette's.
        public var tint: TableColour? { colour.flatMap(TableColour.init(rawValue:)) }
    }

    /// Something of the table that is on or off.
    public struct Switch: Decodable, Equatable, Identifiable, Sendable {
        public var name: String
        public var label: String
        public var on: Bool

        public var id: String { name }
    }

    public var shown: Part
    public var title: String
    /// What makes, copies and moves the part's lines.
    public var change: [Entry]
    public var sort: [Entry]
    public var align: [Align]
    /// The colours a column, a row or a cell can take.
    public var tints: [Tint]
    public var switches: [Switch]
    /// Each answers the table as text, for the clipboard.
    public var copy: [Entry]
    public var remove: [Entry]
}

/// A table open as a sheet, for the bar over it: what the sheet is called
/// (the heading its table is under), how big its table is, and what the
/// selected cells come to, nil unless several are selected.
public struct SheetShown: Decodable, Equatable, Sendable {
    public var label: String
    public var size: String
    public var summary: String?
}

/// What the editor's page said, read as what it is.
public enum EditorSaid {
    /// `said` as a `type`: nil when the page said null, or something that
    /// is not one.
    public static func read<T: Decodable>(_ type: T.Type, from said: Any?) -> T? {
        guard let said, !(said is NSNull), JSONSerialization.isValidJSONObject(said),
              let data = try? JSONSerialization.data(withJSONObject: said)
        else { return nil }
        return try? JSONDecoder().decode(type, from: data)
    }

    /// The widths of a note's tables' columns, as the page lists them with
    /// what a write would hold (`tables`).
    public static func tables(_ said: Any?) -> [TableCols] {
        struct Record: Decodable {
            var id: String
            var cols: [Double]
        }
        return (read([Record].self, from: said) ?? []).map { TableCols(id: JSString($0.id), cols: $0.cols) }
    }
}

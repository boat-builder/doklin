// A table of a note where no editor lays it out: the reader. Which of the
// saved widths are a table's, how wide its columns are drawn, how far it
// may grow past the text, and what copying a cell or a row holds. Each is
// the editor's rule, said again here, and each says which file it follows.

import Foundation

/* ---------- Which widths are a table's ---------- */

/// A table is recognised by its shape: how many columns it has and what
/// its header row says (src/tableWidths.ts: change both; the worker's
/// public page has the third copy, cloud-worker/src/render.ts). The ids
/// that file's suite pins are pinned in `TablesTests` too.
public enum TableWidths {
    /// What JavaScript's `\s` takes for white space.
    static func isSpace(_ unit: UInt16) -> Bool {
        switch unit {
        case 0x09...0x0D, 0x20, 0xA0, 0x1680, 0x2000...0x200A, 0x2028, 0x2029, 0x202F, 0x205F, 0x3000, 0xFEFF: return true
        default: return false
        }
    }

    /// `normalizeHeaderText`: runs of white space are one space, none at
    /// either end.
    private static func normalized(_ text: String) -> [UInt16] {
        var out: [UInt16] = []
        var gap = false
        for unit in text.utf16 {
            if isSpace(unit) {
                gap = true
                continue
            }
            if gap, !out.isEmpty { out.append(0x20) }
            gap = false
            out.append(unit)
        }
        return out
    }

    /// `tableSignature`.
    static func signature(columns: Int, header: [String]) -> JSString {
        var units = Array(String(columns).utf16)
        for text in header {
            units.append(0x0A)
            units += normalized(text)
        }
        return JSString(units: units)
    }

    /// The id the record of a table's widths carries: `nth` is which of
    /// the note's tables with this shape it is, counted from 0.
    public static func id(columns: Int, header: [String], nth: Int) -> String {
        MetaFile.deriveId(signature(columns: columns, header: header), nth)
    }

    /// The widths saved for the tables of a note, each by its block's id.
    /// A column nobody set a width for is 0. A table with no record is not
    /// in the answer.
    public static func saved(_ records: [TableCols], in document: MarkdownDocument) -> [Int: [Double]] {
        guard !records.isEmpty else { return [:] }
        var byId: [JSString: [Double]] = [:]
        // Two records with one id: the first stands, as when they are read.
        for record in records where byId[record.id] == nil { byId[record.id] = record.cols }
        var seen: [JSString: Int] = [:]
        var out: [Int: [Double]] = [:]
        func walk(_ nodes: [BlockNode]) {
            for node in nodes {
                switch node.block {
                case .table(let table):
                    let shape = signature(columns: table.header.count, header: table.header.map(\.editorText))
                    let nth = seen[shape] ?? 0
                    seen[shape] = nth + 1
                    if let cols = byId[JSString(MetaFile.deriveId(shape, nth))], cols.contains(where: { $0 > 0 }) {
                        out[node.id] = cols
                    }
                case .blockquote(let inner), .callout(_, let inner):
                    walk(inner)
                case .list(let list):
                    for item in list.items { walk(item.blocks) }
                case .heading, .paragraph, .code, .image, .driveEmbed, .html, .thematicBreak:
                    break
                }
            }
        }
        walk(document.blocks)
        return out
    }
}

private extension Array where Element == Inline {
    /// What the editor takes a cell to say (ProseMirror's `textContent`):
    /// the words whatever marks them, a mention as `@` and its name, a line
    /// break as one, and nothing for a picture. A character written as a
    /// reference (`&amp;`) is the character, as the editor's parser reads it.
    var editorText: String {
        map { node -> String in
            switch node {
            case .text(let s): return s.entitiesDecoded
            case .code(let s): return s
            case .emphasis(let c), .strong(let c), .strikethrough(let c): return c.editorText
            case .link(_, let c), .highlight(_, let c), .closedLink(let c): return c.editorText
            case .image: return ""
            case .person(let name, _): return "@" + name
            case .lineBreak: return "\n"
            }
        }.joined()
    }
}

private extension String {
    /// `decodeEntities` of cloud-worker/src/render.ts: the references it
    /// reads, in its order.
    var entitiesDecoded: String {
        guard contains("&") else { return self }
        var out = ""
        var rest = Substring(self)
        let named: [(String, String)] = [("lt", "<"), ("gt", ">"), ("quot", "\""), ("apos", "'"), ("nbsp", " "), ("amp", "&")]
        while let amp = rest.firstIndex(of: "&") {
            out += rest[..<amp]
            let after = rest[rest.index(after: amp)...]
            guard let semi = after.firstIndex(of: ";") else {
                out += rest[amp...]
                return out
            }
            let name = after[..<semi]
            var said: String?
            if name.hasPrefix("#x") || name.hasPrefix("#X") {
                let digits = name.dropFirst(2)
                if !digits.isEmpty, digits.allSatisfy(\.isHexDigit), let code = UInt32(digits, radix: 16), let scalar = Unicode.Scalar(code) {
                    said = String(Character(scalar))
                }
            } else if name.hasPrefix("#") {
                let digits = name.dropFirst()
                if !digits.isEmpty, digits.allSatisfy({ $0.isASCII && $0.isNumber }), let code = UInt32(digits), let scalar = Unicode.Scalar(code) {
                    said = String(Character(scalar))
                }
            } else {
                said = named.first { $0.0 == name }?.1
            }
            if let said {
                out += said
                rest = after[after.index(after: semi)...]
            } else {
                out += "&"
                rest = after
            }
        }
        return out + rest
    }
}

/* ---------- How wide its columns are ---------- */

/// The widths a table's columns are drawn at where nothing lays the table
/// out: the editor's rule (src/tableFit.ts: change both).
public enum TableFit {
    /// The least a column with no width of its own is drawn (`COLUMN_MIN`).
    public static let columnMin = 100.0
    /// The most such a column is across, all of a cell counted, before
    /// what it holds wraps (`.dk-table-measure`, src/ios-editor/editor.css).
    public static let columnMost = 260.0

    /// Each column's width. One a width was saved for is that wide. One
    /// with none is as wide as the widest thing it holds (`holds`: a
    /// column's widest line of text with what a cell puts around it), at
    /// least `columnMin` and at most `columnMost`. And no column is wider
    /// than what the screen shows of the table (`shown`): a width set on a
    /// Mac may be more than a phone is across.
    public static func widths(columns: Int, saved: [Double]?, shown: Double, holds: (Int) -> Double) -> [Double] {
        let cap = max(columnMin, shown)
        return (0..<columns).map { column in
            if let saved, column < saved.count, saved[column] > 0 { return min(saved[column], cap) }
            return min(max(columnMin, min(holds(column), columnMost).rounded(.up)), cap)
        }
    }

    /// Whether the first column stays in view while the others scroll
    /// sideways: when the table is wider than what shows of it, and the
    /// column leaves at least half of that for the rest.
    public static func keepsFirst(widths: [Double], shown: Double) -> Bool {
        guard widths.count > 1, let first = widths.first else { return false }
        return widths.reduce(0, +) > shown && first <= shown / 2
    }

    /// How far a table wider than the text's column grows into the margins:
    /// evenly on both sides, and where one side has no more room, further
    /// on the other (`grow`, src/tablePane.ts: change both). `wide`: the
    /// table; `width`: the text's column; `free`: the room on each side.
    public static func growth(wide: Double, width: Double, freeLeft: Double, freeRight: Double) -> (left: Double, right: Double) {
        let more = max(0, wide - width)
        var left = min(freeLeft, more / 2)
        let right = min(freeRight, more - left)
        left = min(freeLeft, more - right)
        return (left, right)
    }
}

/* ---------- A cell or a row, copied ---------- */

public extension TableBlock {
    /// The cells of a row: `row` -1 is the header.
    func cells(_ row: Int) -> [[Inline]] {
        row < 0 ? header : rows[row]
    }

    /// One cell copied is its words, as a paragraph is (Copying.swift).
    func copied(row: Int, column: Int) -> BlockCopy {
        let all = cells(row)
        return BlockNode(id: 0, line: 0, block: .paragraph(column < all.count ? all[column] : [])).copied
    }

    /// A row copied is a table of its own, as cells selected on the Mac
    /// are (`copiedCells`, src/tableClipboard.ts): a markdown table whose
    /// header is the row, with a real table of the one row beside it.
    func copied(row: Int) -> BlockCopy {
        // The row's words alone: a colour is the table's, as a copy made in
        // the reader has always been its text.
        let one = TableBlock(alignments: alignments, header: cells(row), rows: [])
        let whole = BlockNode(id: 0, line: 0, block: .table(one)).copied
        return BlockCopy(text: whole.text, html: BlockCopy.charset + rowHTML(row))
    }
}

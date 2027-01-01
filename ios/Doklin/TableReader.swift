import CoreText
import DoklinKit
import SwiftUI
import UIKit

// A table as a note is read.
//
// The reader draws a note a block at a time in one scroller
// (MarkdownView.swift). A table is the one block that does more than lie in
// that scroller: it scrolls sideways under a first column that stays, its
// header row stays at the scroller's top while its rows go by, and it may
// have thousands of rows. So it is the one block SwiftUI does not draw:
//
// - `TableLayout` says where every column and row is before anything is
//   drawn: columns by the editor's rule (`TableFit`), rows by how many lines
//   their cells take at those widths. The engine that draws a cell's text
//   measures it, and only a cell that can wrap is laid out to be counted.
// - `TableGrid` draws rows of it in a scroller of its own, a cell a view,
//   and only the cells in view: the header row in one grid and the rows
//   under it in another, the two moved sideways as one (`mate`).
// - In a note (`TableBlockView`) the two lie one under the other. The note's
//   scroller says which rows are near what it shows, and the header's grid
//   is held at the scroller's top by the scroller's own geometry
//   (`visualEffect`): it moves with the scroll, never a frame behind it.
// - On a screen of its own (`TableScreen`) the rows' grid scrolls both ways
//   and zooms, and the header's follows it. Which table has that screen is
//   held for the whole note (`TableScreens`), never by the table's block
//   view: that is a row of a lazy stack, which drops it when the note moves
//   on under the screen, and what a row presents goes with the row.

/* ---------- What the reader says to its tables ---------- */

extension EnvironmentValues {
    /// The widths set for the columns of the note's tables, each by its
    /// table's block (`DocumentModel.tableWidths`).
    @Entry var tableWidths: [Int: [Double]] = [:]
    /// The note's name, for a table on a screen of its own.
    @Entry var readerTitle: String?
    /// The table of the note that has a screen of its own, by its block
    /// (`TableScreens`): a table's own button says so here.
    @Entry var tableOnScreen: Binding<Int?> = .constant(nil)
}

/* ---------- How a cell is set ---------- */

/// The theme's colours as UIKit draws with them.
private enum Ink {
    static let sheet = UIColor(Theme.sheet)
    static let rule = UIColor(Theme.tableRule)
    static let head = UIColor(Theme.tableHead)
    static let more = UIColor(Theme.tableMore)
    static let headShadow = UIColor(Theme.tableHeadShadow)
    static let stripe = UIColor(Theme.tableStripe)
    static let tints = Dictionary(uniqueKeysWithValues: TableColour.allCases.map { ($0, UIColor(Theme.tableTint($0))) })
    static let text1 = UIColor(Theme.text1)
    static let text2 = UIColor(Theme.text2)
    static let text3 = UIColor(Theme.text3)
    static let accent = UIColor(Theme.accent)
    static let accentWash = UIColor(Theme.accentWash)
    static let link = UIColor(Theme.link)
    static let hover = UIColor(Theme.hover)
    static let codeInlineBg = UIColor(Theme.codeInlineBg)
    static let mark = UIColor(Theme.mark)
    static let warnInk = UIColor(Theme.warnInk)
    static let errorInk = UIColor(Theme.errorInk)
    static let backTint = UIColor(Theme.backTint)
    static let backKey = UIColor(Theme.backKey)
    static let goneTint = UIColor(Theme.goneTint)
}

/// How a table's cells are set: the face and the line of their text, and
/// the room around it.
struct TableLook: Equatable {
    let font: UIFont
    /// The header row's.
    let head: UIFont
    let line: CGFloat
    let pad: CGSize

    /// The rule under a row and after a column.
    static let rule: CGFloat = 1

    /// In a note, as the editor sets a table (`.dk-table`,
    /// src/ios-editor/editor.css: change both), at the size this person
    /// reads at.
    static func note(_ size: DynamicTypeSize) -> TableLook {
        make(.callout, line: 21, pad: CGSize(width: 12, height: 8), size)
    }

    /// On a screen of its own: a size down, to show more of it.
    static func screen(_ size: DynamicTypeSize) -> TableLook {
        make(.subheadline, line: 20, pad: CGSize(width: 12, height: 7), size)
    }

    private static func make(_ style: UIFont.TextStyle, line: CGFloat, pad: CGSize, _ size: DynamicTypeSize) -> TableLook {
        let traits = UITraitCollection(preferredContentSizeCategory: UIContentSizeCategory(size))
        let font = UIFont.preferredFont(forTextStyle: style, compatibleWith: traits)
        return TableLook(
            font: font,
            head: .systemFont(ofSize: font.pointSize, weight: .semibold),
            line: UIFontMetrics(forTextStyle: style).scaledValue(for: line, compatibleWith: traits).rounded(),
            pad: pad
        )
    }

    /// What a cell's padding and its rule add to what it holds, across.
    var around: CGFloat { pad.width * 2 + TableLook.rule }

    /// A row whose tallest cell takes `lines`.
    func height(lines: Int) -> CGFloat { CGFloat(lines) * line + pad.height * 2 + TableLook.rule }

    /// Where a cell this big draws its text. A line set taller than its
    /// face stands the text on the line's foot: the box starts higher by
    /// half of what the line adds, so the text sits in the middle of it, as
    /// the editor's does.
    func room(in size: CGSize) -> CGRect {
        CGRect(x: pad.width, y: pad.height - (line - font.lineHeight) / 2, width: size.width - around, height: size.height + line)
    }

    func face(_ run: InlineRun, head isHead: Bool) -> UIFont {
        let base = isHead ? head : font
        if run.code {
            return .monospacedSystemFont(ofSize: (base.pointSize * 0.9).rounded(), weight: run.bold || isHead ? .semibold : .regular)
        }
        var traits = base.fontDescriptor.symbolicTraits
        if run.bold { traits.insert(.traitBold) }
        if run.italic { traits.insert(.traitItalic) }
        guard traits != base.fontDescriptor.symbolicTraits, let descriptor = base.fontDescriptor.withSymbolicTraits(traits) else { return base }
        return UIFont(descriptor: descriptor, size: base.pointSize)
    }
}

extension NSAttributedString.Key {
    /// Where a tap on these words leads (`NoteLink`). A cell draws a link
    /// itself, so it is not the system's `.link`, which is drawn the
    /// system's way.
    static let noteLink = NSAttributedString.Key("cc.doklin.noteLink")
}

/// A cell's text as UIKit draws it: what `InlineText.attributed` makes for
/// SwiftUI (MarkdownView.swift: change both).
///
/// A link to a Drive file is a chip, as `InlineText` draws one: washed, and
/// its file's icon before its words. `kinds` is what the note's Drive knows
/// of each file, by id; a file it doesn't know yet is a plain file's. The
/// icon is as wide as the face is tall whatever the kind, so a cell measures
/// the same before its file is known as after.
enum TableText {
    /// A paragraph of a cell: every line as tall as the look says. One that
    /// fits its column is never wrapped, whatever a part of a point says.
    static func paragraph(_ alignment: NSTextAlignment, wraps: Bool, line: CGFloat) -> NSParagraphStyle {
        let style = NSMutableParagraphStyle()
        style.alignment = alignment
        style.minimumLineHeight = line
        style.maximumLineHeight = line
        style.lineBreakMode = wraps ? .byWordWrapping : .byClipping
        return style
    }

    static func attributed(
        _ runs: [MarkedRun], look: TableLook, head: Bool, paragraph: NSParagraphStyle, kinds: [String: DriveKind] = [:]
    ) -> NSAttributedString {
        let out = NSMutableAttributedString()
        var last: String?
        for marked in runs {
            let run = marked.run
            defer { last = run.link }
            let drive = run.link.flatMap { DocLinks.driveLink($0) }
            var set: [NSAttributedString.Key: Any] = [
                .font: look.face(run, head: head),
                .foregroundColor: Ink.text1,
                .paragraphStyle: paragraph,
            ]
            if run.strike { set[.strikethroughStyle] = NSUnderlineStyle.single.rawValue }
            if run.code { set[.backgroundColor] = Ink.codeInlineBg }
            if let href = run.link, let url = NoteLink.url(href: href) {
                set[.noteLink] = url
                set[.foregroundColor] = Ink.accent
            }
            if drive != nil {
                set[.backgroundColor] = Ink.accentWash
                set[.foregroundColor] = Ink.link
            }
            if run.closed {
                set[.noteLink] = NoteLink.closed
                set[.foregroundColor] = Ink.text3
            }
            if run.highlighted {
                set[.backgroundColor] = Ink.mark
                if run.link == nil, !run.closed, let thread = run.thread, let url = NoteLink.url(thread: thread) {
                    set[.noteLink] = url
                }
            }
            if run.person {
                set[.backgroundColor] = run.gone ? Ink.hover : Ink.accentWash
                set[.foregroundColor] = run.gone ? Ink.text3 : Ink.link
            }
            switch marked.mark {
            case .found?:
                set[.backgroundColor] = Ink.mark
            case .current?:
                set[.backgroundColor] = Ink.mark
                set[.underlineStyle] = NSUnderlineStyle.single.rawValue
                set[.underlineColor] = Ink.warnInk
            case .added?:
                set[.backgroundColor] = Ink.accentWash
            case .removed?:
                set[.strikethroughStyle] = NSUnderlineStyle.single.rawValue
                set[.strikethroughColor] = Ink.text2
                set[.foregroundColor] = Ink.text2
            case .comesBack?:
                set[.backgroundColor] = Ink.backKey
            case .goesAway?, .struck?:
                // All of a row that goes is on its tint already.
                if marked.mark == .goesAway { set[.backgroundColor] = Ink.goneTint }
                set[.strikethroughStyle] = NSUnderlineStyle.single.rawValue
                set[.strikethroughColor] = Ink.errorInk
                set[.foregroundColor] = Ink.errorInk
            case nil:
                break
            }
            if let drive, run.link != last {
                out.append(chipIcon(kinds[drive.file] ?? .file, font: look.face(run, head: head), attributes: set))
            }
            out.append(NSAttributedString(string: run.text, attributes: set))
        }
        return out
    }

    /// A Drive chip's icon and the space after it, in its link's attributes,
    /// so a tap on it follows the link.
    private static func chipIcon(_ kind: DriveKind, font: UIFont, attributes: [NSAttributedString.Key: Any]) -> NSAttributedString {
        let side = font.pointSize
        let attachment = NSTextAttachment()
        if let image = UIImage(systemName: DriveLook.symbol(kind), withConfiguration: UIImage.SymbolConfiguration(font: font, scale: .small)) {
            attachment.image = image.withTintColor(Ink.link, renderingMode: .alwaysOriginal)
            let tall = image.size.width > 0 ? side * image.size.height / image.size.width : side
            attachment.bounds = CGRect(x: 0, y: (font.capHeight - tall) / 2, width: side, height: tall)
        } else {
            attachment.bounds = CGRect(x: 0, y: 0, width: side, height: 0)
        }
        let out = NSMutableAttributedString(attachment: attachment)
        out.append(NSAttributedString(string: "\u{00A0}"))
        out.addAttributes(attributes, range: NSRange(location: 0, length: out.length))
        return out
    }

    /// The Drive files a table's links lead to, by id: what its chips' icons
    /// are asked of the note's Drive by.
    static func driveRefs(_ table: TableBlock) -> [DriveDestination] {
        var refs: [DriveDestination] = []
        for row in -1..<table.rows.count {
            for cell in table.cells(row) {
                for run in cell.runs {
                    guard let href = run.link, let ref = DocLinks.driveLink(href), !refs.contains(ref) else { continue }
                    refs.append(ref)
                }
            }
        }
        return refs
    }
}

/// How wide a line of text in one face is: tables say the same things over
/// and over.
@MainActor
private enum TextWidths {
    private static var known: [UIFont: [String: CGFloat]] = [:]
    private static var kept = 0

    static func width(_ text: String, in font: UIFont) -> CGFloat {
        if text.isEmpty { return 0 }
        if let width = known[font]?[text] { return width }
        let line = CTLineCreateWithAttributedString(NSAttributedString(string: text, attributes: [.font: font]))
        let width = CGFloat(CTLineGetTypographicBounds(line, nil, nil, nil))
        if kept >= 50_000 {
            known.removeAll()
            kept = 0
        }
        known[font, default: [:]][text] = width
        kept += 1
        return width
    }
}

/* ---------- Where everything is ---------- */

/// What the cells of a table hold, measured once: how wide each would be
/// with nothing in its way, and how many lines it was written on.
@MainActor
final class TableMeasure {
    let table: TableBlock
    let look: TableLook
    let columns: Int
    /// By cell, the header row's first.
    fileprivate let widest: [CGFloat]
    fileprivate let written: [Int]

    init(_ table: TableBlock, look: TableLook) {
        self.table = table
        self.look = look
        columns = table.header.count
        var widest: [CGFloat] = []
        var written: [Int] = []
        widest.reserveCapacity((table.rows.count + 1) * columns)
        written.reserveCapacity((table.rows.count + 1) * columns)
        for row in -1..<table.rows.count {
            let cells = table.cells(row)
            for column in 0..<columns {
                let runs = column < cells.count ? cells[column].runs : []
                let (width, lines) = TableMeasure.measure(runs, look: look, head: row < 0)
                widest.append(width)
                written.append(lines)
            }
        }
        self.widest = widest
        self.written = written
    }

    func runs(row: Int, column: Int) -> [InlineRun] {
        let cells = table.cells(row)
        return column < cells.count ? cells[column].runs : []
    }

    /// A cell's widest line and how many lines it has. Text in one face is
    /// measured as text, a line at a time; anything more is laid out.
    private static func measure(_ runs: [InlineRun], look: TableLook, head: Bool) -> (CGFloat, Int) {
        if runs.isEmpty { return (0, 1) }
        if runs.allSatisfy({ !$0.bold && !$0.italic && !$0.code && $0.link.flatMap(DocLinks.driveLink) == nil }) {
            let font = head ? look.head : look.font
            var widest: CGFloat = 0
            var lines = 0
            for line in runs.map(\.text).joined().split(separator: "\n", omittingEmptySubsequences: false) {
                lines += 1
                widest = max(widest, TextWidths.width(String(line), in: font))
            }
            return (widest, lines)
        }
        let text = TableText.attributed(
            RunMarks.apply(runs, marks: []), look: look, head: head, paragraph: TableText.paragraph(.left, wraps: false, line: look.line)
        )
        let far = CGFloat.greatestFiniteMagnitude
        let box = text.boundingRect(with: CGSize(width: far, height: far), options: [.usesLineFragmentOrigin], context: nil)
        return (box.width, runs.reduce(1) { $0 + $1.text.filter { $0 == "\n" }.count })
    }

    /// How many lines a cell takes in a column that leaves it `across`.
    fileprivate func lines(row: Int, column: Int, across: CGFloat) -> Int {
        let text = TableText.attributed(
            RunMarks.apply(runs(row: row, column: column), marks: []), look: look, head: row < 0,
            paragraph: TableText.paragraph(.left, wraps: true, line: look.line)
        )
        let box = text.boundingRect(
            with: CGSize(width: across, height: .greatestFiniteMagnitude), options: [.usesLineFragmentOrigin], context: nil
        )
        return max(1, Int((box.height / look.line).rounded()))
    }
}

/// Where every column and row of a table is. `row` -1 is the header row,
/// here as everywhere (`Find.container`).
@MainActor
final class TableLayout {
    let measure: TableMeasure
    /// Each column's width (`TableFit.widths`).
    let widths: [Double]
    /// Where each column starts, and the last one ends: the table's own
    /// rule down its left is before the first.
    let lefts: [CGFloat]
    /// Where each row starts, and the last one ends, the header row first:
    /// the table's own rule along its top is over it.
    private let tops: [CGFloat]
    /// The same for the rows under the header row, from the first of them.
    let rowTops: [CGFloat]
    /// The cells that take more lines than they were written on.
    private let wrapped: Set<Int>
    private var paragraphs: [Int: NSParagraphStyle] = [:]

    var look: TableLook { measure.look }
    var table: TableBlock { measure.table }
    var columns: Int { measure.columns }
    var rows: Int { measure.table.rows.count }
    var width: CGFloat { lefts[lefts.count - 1] }
    /// The rule along the top and the header row.
    var headHeight: CGFloat { tops[1] }
    var bodyHeight: CGFloat { tops[tops.count - 1] - tops[1] }

    /// `saved`: the widths set for its columns; `most`: the most of it the
    /// screen can show at once.
    init(_ measure: TableMeasure, saved: [Double]?, most: CGFloat) {
        self.measure = measure
        let look = measure.look
        let columns = measure.columns
        let count = measure.table.rows.count + 1
        let widths = TableFit.widths(columns: columns, saved: saved, shown: Double(most)) { column in
            var widest: CGFloat = 0
            for row in 0..<count { widest = max(widest, measure.widest[row * columns + column]) }
            return Double(widest + look.around)
        }
        self.widths = widths
        var lefts = [TableLook.rule]
        for width in widths { lefts.append(lefts[lefts.count - 1] + CGFloat(width)) }
        self.lefts = lefts
        var tops = [TableLook.rule]
        var wrapped = Set<Int>()
        for row in 0..<count {
            var lines = 1
            for column in 0..<columns {
                let index = row * columns + column
                let across = CGFloat(widths[column]) - look.around
                if measure.widest[index] <= across + 0.01 {
                    lines = max(lines, measure.written[index])
                } else {
                    wrapped.insert(index)
                    lines = max(lines, measure.lines(row: row - 1, column: column, across: across))
                }
            }
            tops.append(tops[tops.count - 1] + look.height(lines: lines))
        }
        self.tops = tops
        self.wrapped = wrapped
        let head = tops[1]
        rowTops = tops.dropFirst().map { $0 - head }
    }

    /// A cell's place: the header row's in the header, another's among the
    /// rows under it.
    func frame(row: Int, column: Int) -> CGRect {
        let top = row < 0 ? tops[0] : rowTops[row]
        let bottom = row < 0 ? tops[1] : rowTops[row + 1]
        return CGRect(x: lefts[column], y: top, width: CGFloat(widths[column]), height: bottom - top)
    }

    /// What a cell is coloured with over its ground: its colour as the
    /// table's markdown says it, else the stripe of a striped table's
    /// darker rows.
    func tint(row: Int, column: Int) -> UIColor? {
        // The table's colours count the header row as the first.
        if let colour = table.colours.colour(row: row + 1, column: column) { return Ink.tints[colour] }
        return table.colours.isStriped(row: row + 1) ? Ink.stripe : nil
    }

    func text(row: Int, column: Int, marks: [(range: Range<Int>, mark: RunMark)], kinds: [String: DriveKind]) -> NSAttributedString {
        let wraps = wrapped.contains((row + 1) * columns + column)
        let side: NSTextAlignment
        switch column < table.alignments.count ? table.alignments[column] : .leading {
        case .leading: side = .left
        case .center: side = .center
        case .trailing: side = .right
        }
        let key = side.rawValue * 2 + (wraps ? 1 : 0)
        let paragraph = paragraphs[key] ?? TableText.paragraph(side, wraps: wraps, line: look.line)
        paragraphs[key] = paragraph
        return TableText.attributed(
            RunMarks.apply(measure.runs(row: row, column: column), marks: marks), look: look, head: row < 0, paragraph: paragraph,
            kinds: kinds
        )
    }

    /// The columns any part of which is between two places across the table.
    func columns(from: CGFloat, to: CGFloat) -> Range<Int> {
        TableLayout.between(lefts, from, to)
    }

    /// The rows under the header row any part of which is between two
    /// places down them.
    func rows(from: CGFloat, to: CGFloat) -> Range<Int> {
        TableLayout.between(rowTops, from, to)
    }

    /// Of the stretches that `starts` cuts a length into (each from one
    /// start to the next), the ones any part of which is between two places.
    nonisolated static func between(_ starts: [CGFloat], _ from: CGFloat, _ to: CGFloat) -> Range<Int> {
        let count = starts.count - 1
        guard count > 0, to > from else { return 0..<0 }
        // The first stretch that ends after `from`.
        var low = 0
        var high = count
        while low < high {
            let mid = (low + high) / 2
            if starts[mid + 1] > from { high = mid } else { low = mid + 1 }
        }
        let first = low
        // The first stretch that starts at `to` or after it.
        high = count
        while low < high {
            let mid = (low + high) / 2
            if starts[mid] >= to { high = mid } else { low = mid + 1 }
        }
        return first..<max(first, low)
    }

    /// The rows near what the note's scroller shows of them (`seen`, in the
    /// rows' own space): those in view and a screen above and below, so a
    /// row is drawn before it comes in. Said in eights: the scroller asks
    /// at every step of a scroll, and the answer changes at one in eight.
    nonisolated static func near(_ rowTops: [CGFloat], seen: CGRect?) -> Range<Int> {
        let count = rowTops.count - 1
        guard let seen, seen.height > 0 else { return 0..<min(count, 64) }
        let found = between(rowTops, seen.minY - seen.height, seen.maxY + seen.height)
        return (found.lowerBound / 8 * 8)..<min(count, (found.upperBound + 7) / 8 * 8)
    }
}

/// What a search found in one table's cells (`ReaderMarks.find`), and what
/// putting an old version back would change in them, by cell: asked for cell
/// by cell as cells come into view. What changed since a note was read is
/// marked on a table as a whole, by the bar beside it.
/// `kinds` is what its Drive chips' icons are drawn from (`TableText`).
struct TableMarks: Equatable {
    struct Mark: Equatable {
        let range: Range<Int>
        let mark: RunMark
    }

    private var cells: [String: [Mark]] = [:]
    /// The rows that would come back or go away whole.
    private var rows: [Int: VersionChanges.Fate] = [:]
    var kinds: [String: DriveKind] = [:]

    init() {}

    init(_ marks: ReaderMarks, table: Int) {
        let mine = "\(table)."
        for (index, found) in (marks.find?.occurrences ?? []).enumerated() where found.container.hasPrefix(mine) {
            cells[found.container, default: []].append(Mark(range: found.range, mark: index == marks.current ? .current : .found))
        }
        for (container, words) in marks.version?.words ?? [:] where container.hasPrefix(mine) {
            cells[container, default: []] += words.map { Mark(range: $0.range, mark: $0.mark) }
        }
        rows = marks.version?.rows[table] ?? [:]
    }

    /// What a row is tinted with for what becomes of it.
    func tint(row: Int) -> UIColor? {
        rows[row].map { $0 == .comesBack ? Ink.backTint : Ink.goneTint }
    }

    func marks(table: Int, row: Int, column: Int) -> [(range: Range<Int>, mark: RunMark)] {
        guard !cells.isEmpty, let marks = cells[Find.container(table: table, row: row, column: column)] else { return [] }
        return marks.map { ($0.range, $0.mark) }
    }
}

/// One table's layout and marks, kept while nothing they are made from
/// changes: a view's body is asked for far more often than that.
@MainActor
final class TableDrawing {
    private var measure: TableMeasure?
    private var layout: TableLayout?
    private var fitted: (saved: [Double]?, most: CGFloat)?
    private var marked: (from: ReaderMarks, marks: TableMarks)?
    private var linked: (table: TableBlock, refs: [DriveDestination])?

    func layout(_ table: TableBlock, saved: [Double]?, look: TableLook, most: CGFloat) -> TableLayout {
        let measure: TableMeasure
        if let known = self.measure, known.look == look, known.table == table {
            measure = known
        } else {
            measure = TableMeasure(table, look: look)
            self.measure = measure
            layout = nil
        }
        if let layout, let fitted, fitted.saved == saved, fitted.most == most { return layout }
        let made = TableLayout(measure, saved: saved, most: most)
        layout = made
        fitted = (saved, most)
        return made
    }

    /// The Drive files the table's links lead to (`TableText.driveRefs`),
    /// and the kind of each its note's Drive knows.
    func drive(_ table: TableBlock, chips: DriveChips?) -> (refs: [DriveDestination], kinds: [String: DriveKind]) {
        guard let chips else { return ([], [:]) }
        let refs: [DriveDestination]
        if let linked, linked.table == table {
            refs = linked.refs
        } else {
            refs = TableText.driveRefs(table)
            linked = (table, refs)
        }
        var kinds: [String: DriveKind] = [:]
        for ref in refs {
            if let kind = chips.drive.linked[ref.file]?.kind { kinds[ref.file] = kind }
        }
        return (refs, kinds)
    }

    func marks(_ marks: ReaderMarks, table: Int, kinds: [String: DriveKind]) -> TableMarks {
        if let marked, marked.from.find == marks.find, marked.from.current == marks.current, marked.from.version == marks.version,
           marked.marks.kinds == kinds { return marked.marks }
        var made = TableMarks(marks, table: table)
        made.kinds = kinds
        marked = (marks, made)
        return made
    }
}

/* ---------- Drawn ---------- */

/// One cell: its text, on its ground, with the rule after it and under it.
final class TableCellView: UIView {
    private(set) var row = 0
    private(set) var column = 0
    private var text = NSAttributedString()
    private var room = CGRect.zero
    private var ground = Ink.sheet
    /// What the table's markdown colours the cell with, over its ground.
    private var tint: UIColor?

    override init(frame: CGRect) {
        super.init(frame: frame)
        contentMode = .redraw
        isOpaque = true
        isAccessibilityElement = true
    }

    required init?(coder: NSCoder) { nil }

    func show(_ text: NSAttributedString, in room: CGRect, row: Int, column: Int, tint: UIColor?) {
        self.text = text
        self.room = room
        self.row = row
        self.column = column
        self.tint = tint
        ground = row < 0 ? Ink.head : Ink.sheet
        backgroundColor = ground
        accessibilityLabel = text.string
        accessibilityTraits = row < 0 ? [.staticText, .header] : .staticText
        setNeedsDisplay()
    }

    override func draw(_ rect: CGRect) {
        ground.setFill()
        UIRectFill(bounds)
        if let tint {
            // Over the ground, not in its place: a tint is mostly clear.
            tint.setFill()
            UIRectFillUsingBlendMode(bounds, .normal)
        }
        text.draw(with: room, options: [.usesLineFragmentOrigin], context: nil)
        Ink.rule.setFill()
        UIRectFill(CGRect(x: bounds.maxX - TableLook.rule, y: 0, width: TableLook.rule, height: bounds.height))
        UIRectFill(CGRect(x: 0, y: bounds.maxY - TableLook.rule, width: bounds.width, height: TableLook.rule))
    }

    /// Where a tap at a place in the cell leads, if a link is drawn there.
    func link(at point: CGPoint) -> URL? {
        var linked = false
        text.enumerateAttribute(.noteLink, in: NSRange(location: 0, length: text.length)) { value, _, stop in
            if value != nil {
                linked = true
                stop.pointee = true
            }
        }
        guard linked else { return nil }
        let storage = NSTextStorage(attributedString: text)
        let manager = NSLayoutManager()
        let container = NSTextContainer(size: CGSize(width: room.width, height: .greatestFiniteMagnitude))
        container.lineFragmentPadding = 0
        manager.addTextContainer(container)
        storage.addLayoutManager(manager)
        let at = CGPoint(x: point.x - room.minX, y: point.y - room.minY)
        let glyph = manager.glyphIndex(for: at, in: container)
        // A tap past the end of a line is on nothing.
        guard manager.boundingRect(forGlyphRange: NSRange(location: glyph, length: 1), in: container).insetBy(dx: -3, dy: -3).contains(at) else {
            return nil
        }
        return text.attribute(.noteLink, at: manager.characterIndexForGlyph(at: glyph), effectiveRange: nil) as? URL
    }
}

/// A fade along an edge inside a table, darkest at the edge: over the edge
/// more of the table lies past (`more`), or cast by a part that stays onto
/// what goes by under it (`cast`). The editor draws both
/// (`.dk-table-over`, `.dk-table-head`, src/styles/table.css).
private final class EdgeShade: UIView {
    enum Side { case left, right, top }

    /// How far each reaches from its edge.
    static let more: CGFloat = 18
    static let cast: CGFloat = 8
    /// How much of its ink a cast shadow is at its darkest: the editor's is
    /// a blurred one, pulled in under its edge.
    static let castStrength: CGFloat = 0.45

    private let ink: UIColor
    private let strength: CGFloat

    static func more(at side: Side) -> EdgeShade { EdgeShade(side, ink: Ink.more, strength: 1) }
    static func cast(from side: Side) -> EdgeShade { EdgeShade(side, ink: Ink.headShadow, strength: castStrength) }

    override class var layerClass: AnyClass { CAGradientLayer.self }

    private init(_ side: Side, ink: UIColor, strength: CGFloat) {
        self.ink = ink
        self.strength = strength
        super.init(frame: .zero)
        isUserInteractionEnabled = false
        if let fade = layer as? CAGradientLayer {
            switch side {
            case .left: (fade.startPoint, fade.endPoint) = (CGPoint(x: 0, y: 0.5), CGPoint(x: 1, y: 0.5))
            case .right: (fade.startPoint, fade.endPoint) = (CGPoint(x: 1, y: 0.5), CGPoint(x: 0, y: 0.5))
            case .top: (fade.startPoint, fade.endPoint) = (CGPoint(x: 0.5, y: 0), CGPoint(x: 0.5, y: 1))
            }
        }
        paint()
        registerForTraitChanges([UITraitUserInterfaceStyle.self]) { (shade: EdgeShade, _: UITraitCollection) in shade.paint() }
    }

    required init?(coder: NSCoder) { nil }

    private func paint() {
        let ink = self.ink.resolvedColor(with: traitCollection)
        let alpha = ink.cgColor.alpha * strength
        (layer as? CAGradientLayer)?.colors = [ink.withAlphaComponent(alpha).cgColor, ink.withAlphaComponent(0).cgColor]
    }
}

/// Rows of one table in a scroller of their own: the header row (`header`)
/// or the rows under it. It draws the cells in view and no others, keeps
/// the first column in view where that leaves room for the rest
/// (`TableFit.keepsFirst`), and moves sideways with the grid that shows the
/// table's other rows (`mate`).
final class TableGrid: UIScrollView, UIScrollViewDelegate, UIContextMenuInteractionDelegate {
    enum Part { case header, rows }

    let part: Part
    weak var mate: TableGrid?
    /// A link in a cell was tapped.
    var follow: ((URL) -> Void)?
    /// What a long press on a cell offers.
    var menu: ((_ row: Int, _ column: Int) -> UIMenu?)?
    /// Its zoom changed.
    var zoomed: (() -> Void)?
    /// It was scrolled.
    var scrolled: (() -> Void)?
    /// The table has the screen: the rows scroll in this grid, which says
    /// itself which of them are in view, and it zooms.
    var alone = false {
        didSet {
            showsVerticalScrollIndicator = alone && part == .rows
            showsHorizontalScrollIndicator = alone && part == .rows
        }
    }

    private(set) var layout: TableLayout?
    private var block = 0
    private var marks = TableMarks()
    /// In a note, the rows near what the note's scroller shows.
    private var near: Range<Int> = 0..<0
    /// Everything that scrolls, and zooms.
    private let sheet = UIView()
    /// The first column's cells while it stays in view: over the others.
    private let keptBox = UIView()
    private let keptShade = EdgeShade.cast(from: .left)
    private let moreShade = EdgeShade.more(at: .right)
    private let leftRule = UIView()
    private let topRule = UIView()
    private var live: [Int: TableCellView] = [:]
    private var spare: [TableCellView] = []
    private weak var pressed: TableCellView?
    /// How finely a cell is drawn: the screen's own, times the zoom.
    private var sharp: CGFloat = 0

    init(part: Part) {
        self.part = part
        super.init(frame: .zero)
        delegate = self
        contentInsetAdjustmentBehavior = .never
        // A tap on the status bar is the note's scroller's.
        scrollsToTop = false
        showsVerticalScrollIndicator = false
        showsHorizontalScrollIndicator = false
        isDirectionalLockEnabled = true
        backgroundColor = Ink.sheet
        accessibilityIdentifier = part == .header ? "table-header" : "table-rows"
        addSubview(sheet)
        for rule in [leftRule, topRule] {
            rule.backgroundColor = Ink.rule
            sheet.addSubview(rule)
        }
        // Its own rule down its left is what shows of it beside its cells.
        keptBox.backgroundColor = Ink.rule
        keptBox.layer.zPosition = 1
        keptBox.isHidden = true
        sheet.addSubview(keptBox)
        for shade in [keptShade, moreShade] {
            shade.layer.zPosition = 2
            shade.isHidden = true
            sheet.addSubview(shade)
        }
        let tap = UITapGestureRecognizer(target: self, action: #selector(tapped))
        tap.cancelsTouchesInView = false
        addGestureRecognizer(tap)
        addInteraction(UIContextMenuInteraction(delegate: self))
    }

    required init?(coder: NSCoder) { nil }

    /// `near`: in a note, the rows near what the note's scroller shows.
    func show(_ layout: TableLayout, block: Int, marks: TableMarks, near: Range<Int> = 0..<0) {
        let fresh = layout !== self.layout || block != self.block
        if fresh || marks != self.marks { recycle(Array(live.keys)) }
        self.layout = layout
        self.block = block
        self.marks = marks
        self.near = near
        if fresh {
            // Laid out at its own size, then zoomed as it was.
            let zoom = zoomScale
            zoomScale = 1
            let size = CGSize(width: layout.width, height: part == .header ? layout.headHeight : layout.bodyHeight)
            sheet.frame = CGRect(origin: .zero, size: size)
            contentSize = size
            if alone { zoomScale = min(max(zoom, minimumZoomScale), maximumZoomScale) }
        }
        setNeedsLayout()
    }

    private func recycle(_ keys: [Int]) {
        for key in keys {
            guard let cell = live.removeValue(forKey: key) else { continue }
            cell.removeFromSuperview()
            spare.append(cell)
        }
    }

    override func layoutSubviews() {
        super.layoutSubviews()
        guard let layout, bounds.width > 0, layout.columns > 0 else { return }
        let zoom = max(zoomScale, 0.01)
        let seen = CGRect(x: contentOffset.x / zoom, y: contentOffset.y / zoom, width: bounds.width / zoom, height: bounds.height / zoom)
        let keeps = TableFit.keepsFirst(widths: layout.widths, shown: Double(seen.width))
        let rows: Range<Int>
        switch part {
        case .header: rows = -1..<0
        case .rows: rows = alone ? layout.rows(from: seen.minY, to: seen.maxY) : near.clamped(to: 0..<layout.rows)
        }
        // A column under the one that stays is not drawn.
        let across = layout.columns(from: seen.minX + (keeps ? layout.lefts[1] : 0), to: seen.maxX)

        var wanted: [Int: (row: Int, column: Int)] = [:]
        for row in rows {
            if keeps { wanted[(row + 1) * layout.columns] = (row, 0) }
            for column in across where !(keeps && column == 0) { wanted[(row + 1) * layout.columns + column] = (row, column) }
        }
        recycle(live.keys.filter { wanted[$0] == nil })
        if sharp == 0 { sharp = traitCollection.displayScale * zoom }
        for (key, at) in wanted {
            let host = keeps && at.column == 0 ? keptBox : sheet
            if let cell = live[key] {
                // The first column's cells change hands when it starts or stops staying.
                if cell.superview !== host { host.addSubview(cell) }
                continue
            }
            let cell = spare.popLast() ?? TableCellView()
            let frame = layout.frame(row: at.row, column: at.column)
            // In its own box the first column starts where it does in the table.
            cell.frame = frame
            cell.contentScaleFactor = sharp
            cell.show(
                layout.text(
                    row: at.row, column: at.column, marks: marks.marks(table: block, row: at.row, column: at.column), kinds: marks.kinds
                ),
                in: layout.look.room(in: frame.size), row: at.row, column: at.column,
                tint: marks.tint(row: at.row) ?? layout.tint(row: at.row, column: at.column)
            )
            host.addSubview(cell)
            live[key] = cell
        }

        let height = sheet.bounds.height
        leftRule.frame = CGRect(x: 0, y: 0, width: TableLook.rule, height: height)
        topRule.frame = part == .header ? CGRect(x: 0, y: 0, width: sheet.bounds.width, height: TableLook.rule) : .zero
        keptBox.isHidden = !keeps
        // Its cells are placed as in the table, so the box starts a rule's
        // width before them; pulled past its start, the table takes it along.
        keptBox.frame = CGRect(x: max(0, seen.minX), y: 0, width: layout.lefts[1], height: height)
        // The shades are as tall as what is drawn.
        var span = (top: CGFloat(0), height: height)
        if part == .rows {
            if alone {
                span = (seen.minY, seen.height)
            } else if !rows.isEmpty {
                span = (layout.rowTops[rows.lowerBound], layout.rowTops[rows.upperBound] - layout.rowTops[rows.lowerBound])
            }
        }
        keptShade.isHidden = !(keeps && seen.minX > 0.5)
        keptShade.frame = CGRect(x: keptBox.frame.maxX, y: span.top, width: EdgeShade.cast, height: span.height)
        moreShade.isHidden = seen.maxX >= layout.width - 0.5
        moreShade.frame = CGRect(x: seen.maxX - EdgeShade.more, y: span.top, width: EdgeShade.more, height: span.height)
    }

    /* Sideways as one, and zoomed as one */

    func scrollViewDidScroll(_ scrollView: UIScrollView) {
        mate?.match(self)
        scrolled?()
    }

    func viewForZooming(in scrollView: UIScrollView) -> UIView? {
        alone ? sheet : nil
    }

    func scrollViewDidZoom(_ scrollView: UIScrollView) {
        mate?.match(self)
        zoomed?()
    }

    func scrollViewDidEndZooming(_ scrollView: UIScrollView, with view: UIView?, atScale scale: CGFloat) {
        sharpen()
        mate?.sharpen()
    }

    private func match(_ other: TableGrid) {
        if abs(zoomScale - other.zoomScale) > 0.0001 { zoomScale = other.zoomScale }
        if abs(contentOffset.x - other.contentOffset.x) > 0.01 { contentOffset.x = other.contentOffset.x }
    }

    /// Its cells drawn again as finely as the zoom shows them: zooming
    /// stretches what was drawn.
    private func sharpen() {
        sharp = traitCollection.displayScale * max(zoomScale, 0.01)
        for cell in live.values {
            cell.contentScaleFactor = sharp
            cell.setNeedsDisplay()
        }
    }

    /* A tap, and a long press */

    private func cell(at point: CGPoint) -> TableCellView? {
        let holds = { (cell: TableCellView) in cell.bounds.contains(cell.convert(point, from: self)) }
        return live.values.first { $0.superview === keptBox && holds($0) } ?? live.values.first { $0.superview !== keptBox && holds($0) }
    }

    @objc private func tapped(_ tap: UITapGestureRecognizer) {
        guard let cell = cell(at: tap.location(in: self)), let url = cell.link(at: tap.location(in: cell)) else { return }
        follow?(url)
    }

    func contextMenuInteraction(
        _ interaction: UIContextMenuInteraction, configurationForMenuAtLocation location: CGPoint
    ) -> UIContextMenuConfiguration? {
        guard let cell = cell(at: location), let menu = menu?(cell.row, cell.column) else { return nil }
        pressed = cell
        return UIContextMenuConfiguration(identifier: nil, previewProvider: nil) { _ in menu }
    }

    func contextMenuInteraction(
        _ interaction: UIContextMenuInteraction, configuration: UIContextMenuConfiguration,
        highlightPreviewForItemWithIdentifier identifier: any NSCopying
    ) -> UITargetedPreview? {
        lifted()
    }

    func contextMenuInteraction(
        _ interaction: UIContextMenuInteraction, configuration: UIContextMenuConfiguration,
        dismissalPreviewForItemWithIdentifier identifier: any NSCopying
    ) -> UITargetedPreview? {
        lifted()
    }

    /// The pressed cell, lifted off the table.
    private func lifted() -> UITargetedPreview? {
        guard let cell = pressed, cell.window != nil else { return nil }
        let look = UIPreviewParameters()
        look.visiblePath = UIBezierPath(roundedRect: cell.bounds, cornerRadius: 8)
        look.backgroundColor = cell.backgroundColor
        return UITargetedPreview(view: cell, parameters: look)
    }
}

/// A table with the screen to itself: its header row over its rows, which
/// scroll both ways and zoom, the header row with them.
final class TableScreenView: UIView {
    let header = TableGrid(part: .header)
    let rows = TableGrid(part: .rows)
    /// Under the header row while rows lie under it.
    private let headShade = EdgeShade.cast(from: .top)

    init() {
        super.init(frame: .zero)
        backgroundColor = Ink.sheet
        for grid in [rows, header] {
            grid.alone = true
            grid.maximumZoomScale = 2.5
            addSubview(grid)
        }
        addSubview(headShade)
        header.mate = rows
        rows.mate = header
        rows.zoomed = { [weak self] in self?.setNeedsLayout() }
        rows.scrolled = { [weak self] in self?.shade() }
        rows.alwaysBounceVertical = true
    }

    required init?(coder: NSCoder) { nil }

    func show(_ layout: TableLayout, block: Int, marks: TableMarks) {
        header.show(layout, block: block, marks: marks)
        rows.show(layout, block: block, marks: marks)
        setNeedsLayout()
    }

    override func safeAreaInsetsDidChange() {
        super.safeAreaInsetsDidChange()
        setNeedsLayout()
    }

    override func layoutSubviews() {
        super.layoutSubviews()
        guard let layout = rows.layout, bounds.width > 0 else { return }
        // Zoomed out as far as shows all its columns, and no further than half.
        let least = max(0.5, min(1, bounds.width / max(layout.width, 1)))
        for grid in [rows, header] where grid.minimumZoomScale != least { grid.minimumZoomScale = least }
        if rows.zoomScale < least { rows.zoomScale = least }
        // The header row is zoomed by the rows under it, never by a pinch of
        // its own: a scroller has that recogniser only once it can zoom.
        header.pinchGestureRecognizer?.isEnabled = false
        let head = layout.headHeight * rows.zoomScale
        header.frame = CGRect(x: 0, y: 0, width: bounds.width, height: head)
        rows.frame = CGRect(x: 0, y: head, width: bounds.width, height: max(0, bounds.height - head))
        // The rows run to the screen's foot, and their last one clears what the system draws there.
        rows.contentInset.bottom = safeAreaInsets.bottom
        rows.verticalScrollIndicatorInsets.bottom = safeAreaInsets.bottom
        headShade.frame = CGRect(x: 0, y: head, width: bounds.width, height: EdgeShade.cast)
        shade()
    }

    private func shade() {
        headShade.isHidden = rows.contentOffset.y <= 0.5
    }
}

/* ---------- In SwiftUI ---------- */

/// The two grids of one table in a note, for each to find the other.
@MainActor
private final class TablePair {
    private weak var header: TableGrid?
    private weak var rows: TableGrid?

    func join(_ grid: TableGrid) {
        switch grid.part {
        case .header: header = grid
        case .rows: rows = grid
        }
        header?.mate = rows
        rows?.mate = header
        // A grid made after the other was moved starts where the other is.
        if let other = grid.mate { grid.contentOffset.x = other.contentOffset.x }
    }
}

/// What a tap or a long press in a table can do.
private struct TableTouch {
    var follow: (URL) -> Void
    var menu: (_ row: Int, _ column: Int) -> UIMenu?
}

/// What a long press on a cell of a note's table offers: the copies, and
/// for a table that is a block of the note itself, Comment and Edit.
struct TableCellMenu {
    private let table: TableBlock
    /// The whole table, copied.
    private let copied: () -> BlockCopy
    private let comment: (() -> Void)?
    private let edit: (() -> Void)?

    /// `top`: which of the note's own blocks the table is, when it is one
    /// and not a block inside another.
    init(_ table: TableBlock, of node: BlockNode, top: Int?, actions: MarkdownActions) {
        self.table = table
        copied = { node.copied }
        comment = top == nil ? nil : actions.comment.map { comment in { comment(node.line) } }
        edit = top.flatMap { index in actions.edit.map { edit in { edit(index) } } }
    }

    /// `leaving`: on the table's own screen, what closes it before an entry
    /// that works on the note.
    func menu(row: Int, column: Int, leaving: (() -> Void)? = nil) -> UIMenu? {
        let copies = [
            UIAction(title: "Copy cell", image: UIImage(systemName: "doc.on.doc")) { _ in
                UIPasteboard.general.hold(table.copied(row: row, column: column))
            },
            UIAction(title: "Copy row", image: UIImage(systemName: "rectangle.split.3x1")) { _ in
                UIPasteboard.general.hold(table.copied(row: row))
            },
            UIAction(title: "Copy table", image: UIImage(systemName: "tablecells")) { _ in
                UIPasteboard.general.hold(copied())
            },
        ]
        var others: [UIAction] = []
        if let comment {
            others.append(UIAction(title: "Comment", image: UIImage(systemName: "bubble.left")) { _ in
                leaving?()
                comment()
            })
        }
        if let edit {
            others.append(UIAction(title: "Edit", image: UIImage(systemName: "pencil")) { _ in
                leaving?()
                edit()
            })
        }
        return UIMenu(children: [UIMenu(options: .displayInline, children: copies), UIMenu(options: .displayInline, children: others)])
    }
}

/// One grid of a table in a note.
private struct TableStrip: UIViewRepresentable {
    let part: TableGrid.Part
    let layout: TableLayout
    let block: Int
    let marks: TableMarks
    var near: Range<Int> = 0..<0
    let pair: TablePair
    let touch: TableTouch

    func makeUIView(context: Context) -> TableGrid {
        let grid = TableGrid(part: part)
        pair.join(grid)
        return grid
    }

    func updateUIView(_ grid: TableGrid, context: Context) {
        grid.follow = touch.follow
        grid.menu = touch.menu
        grid.show(layout, block: block, marks: marks, near: near)
    }
}

/// A table with the screen to itself.
private struct TableScreenGrid: UIViewRepresentable {
    let layout: TableLayout
    let block: Int
    let marks: TableMarks
    let touch: TableTouch

    func makeUIView(context: Context) -> TableScreenView { TableScreenView() }

    func updateUIView(_ view: TableScreenView, context: Context) {
        for grid in [view.header, view.rows] {
            grid.follow = touch.follow
            grid.menu = touch.menu
        }
        view.show(layout, block: block, marks: marks)
    }
}

/// The line around a table, and the shape it is cut to. On the edge the
/// table runs past (`open`) it has no line and its corners are square.
private struct TableOutline: Shape {
    var open: Edge?
    static let corner: CGFloat = 8

    func path(in rect: CGRect) -> Path {
        // A box that runs on past the open edge: what shows of it is the rest.
        var box = rect.insetBy(dx: 0.5, dy: 0.5)
        let past = TableOutline.corner + 1
        switch open {
        case .trailing?: box.size.width += past
        case .bottom?: box.size.height += past
        default: break
        }
        return Path(roundedRect: box, cornerRadius: TableOutline.corner)
    }

    var cut: UnevenRoundedRectangle {
        let round = TableOutline.corner
        return UnevenRoundedRectangle(
            topLeadingRadius: round, bottomLeadingRadius: open == .bottom ? 0 : round,
            bottomTrailingRadius: open == nil ? round : 0, topTrailingRadius: open == .trailing ? 0 : round
        )
    }
}

extension View {
    /// Drawn as a table is: its line around it, cut to its corners.
    fileprivate func tableOutline(open: Edge?) -> some View {
        let outline = TableOutline(open: open)
        return overlay { outline.stroke(Theme.tableRule, lineWidth: 1).allowsHitTesting(false) }
            .clipShape(outline.cut)
    }
}

/// A table of a note, read.
struct TableBlockView: View {
    let table: TableBlock
    /// Its block's id: what its cells' marks and its saved widths go by.
    let id: Int
    /// A block of the note itself. Only such a table grows past the text
    /// into the margins, as in the editor (src/tablePane.ts): one in a
    /// list, a quote or a callout keeps to what it is in.
    var grows = false
    /// What a long press on a cell offers.
    let cells: TableCellMenu

    @Environment(\.readerMarks) private var marks
    @Environment(\.tableWidths) private var saved
    @Environment(\.readerRoom) private var room
    @Environment(\.readerColumn) private var column
    @Environment(\.tableOnScreen) private var onScreen
    @Environment(\.dynamicTypeSize) private var typeSize
    @Environment(\.openURL) private var openURL
    @Environment(\.driveChips) private var chips
    @State private var drawing = TableDrawing()
    @State private var pair = TablePair()
    @State private var near: Range<Int>?

    /// How close to the scroller's left edge a grown table comes: where a
    /// note's text starts on a phone (`--dk-table-clear-left`,
    /// src/ios-editor/editor.css: change both). On the right it runs to the
    /// edge.
    private static let clearLeft: CGFloat = 20

    var body: some View {
        let drive = drawing.drive(table, chips: chips)
        // Its Drive chips' files are asked for once, when it first shows,
        // as a paragraph's are (`InlineText`).
        drawn(kinds: drive.kinds)
            .task(id: drive.refs) {
                let ours = drive.refs.filter { $0.workspace == chips?.wsId }
                if !ours.isEmpty { await chips?.drive.know(ours) }
            }
    }

    @ViewBuilder
    private func drawn(kinds: [String: DriveKind]) -> some View {
        // In a room with no width for text there is nothing to fit to.
        if column > 0 {
            let side = grows ? max(0, (room.width - column) / 2) : 0
            let free = (left: max(0, side - TableBlockView.clearLeft), right: side)
            let layout = drawing.layout(table, saved: saved[id], look: .note(typeSize), most: column + free.left + free.right)
            let grown = TableFit.growth(
                wide: Double(layout.width), width: Double(column), freeLeft: Double(free.left), freeRight: Double(free.right)
            )
            let shown = min(layout.width, column + CGFloat(grown.left + grown.right))
            if grows {
                // In the text's column for everything around it, and drawn
                // as far into the margins as it grows.
                grids(layout, shown: shown, kinds: kinds)
                    .frame(width: shown)
                    .offset(x: -CGFloat(grown.left))
                    .frame(width: column, alignment: .leading)
            } else {
                grids(layout, shown: nil, kinds: kinds)
                    .frame(maxWidth: layout.width, alignment: .leading)
            }
        }
    }

    /// The header row over the rows. `shown`: how much of the table shows
    /// across, where that is known before it is laid out.
    private func grids(_ layout: TableLayout, shown: CGFloat?, kinds: [String: DriveKind]) -> some View {
        let marks = drawing.marks(self.marks, table: id, kinds: kinds)
        let rowTops = layout.rowTops
        let limit = layout.bodyHeight
        let runsOff = shown.map { layout.width > $0 + 0.5 } ?? false
        let touch = TableTouch(follow: { openURL($0) }, menu: { cells.menu(row: $0, column: $1) })
        return VStack(alignment: .leading, spacing: 0) {
            TableStrip(part: .header, layout: layout, block: id, marks: marks, pair: pair, touch: touch)
                .frame(height: layout.headHeight)
                .overlay {
                    // Under the header row while it is held: its shadow on
                    // the rows that go by. As big as the header row, so that
                    // it is held by the same measure.
                    Color.clear
                        .overlay(alignment: .bottom) { TableBlockView.headShadow.offset(y: TableBlockView.shadowReach) }
                        .allowsHitTesting(false)
                        .visualEffect { shade, proxy in
                            shade.opacity(TableBlockView.held(proxy, limit: limit) > 0.5 ? 1 : 0)
                        }
                }
                .overlay(alignment: .trailing) {
                    if runsOff || layout.headHeight + layout.bodyHeight > room.height {
                        screenButton.padding(.trailing, 2)
                    }
                }
                .visualEffect { header, proxy in
                    header.offset(y: TableBlockView.held(proxy, limit: limit))
                }
                .zIndex(1)
            TableStrip(
                part: .rows, layout: layout, block: id, marks: marks, near: near ?? TableLayout.near(rowTops, seen: nil), pair: pair,
                touch: touch
            )
            .frame(height: layout.bodyHeight)
            .onGeometryChange(for: Range<Int>.self) { proxy in
                TableLayout.near(rowTops, seen: proxy.bounds(of: .scrollView(axis: .vertical)))
            } action: { near = $0 }
        }
        .tableOutline(open: runsOff ? .trailing : nil)
    }

    /// How far below its own place the header row is drawn: none while its
    /// place shows; as far as keeps it at the scroller's top while the
    /// table's rows go by; never past the table's last row. The scroller's
    /// own measure starts under the bars over it.
    private nonisolated static func held(_ proxy: GeometryProxy, limit: CGFloat) -> CGFloat {
        min(max(0, -proxy.frame(in: .scrollView(axis: .vertical)).minY), max(0, limit))
    }

    /// How far under the header row its shadow reaches, and the shadow: as
    /// a part that stays casts it in a grid (`EdgeShade.cast`).
    private static let shadowReach: CGFloat = 8
    private static var headShadow: some View {
        LinearGradient(
            colors: [Theme.tableHeadShadow.opacity(0.45), Theme.tableHeadShadow.opacity(0)], startPoint: .top, endPoint: .bottom
        )
        .frame(height: shadowReach)
    }

    private var screenButton: some View {
        Button {
            onScreen.wrappedValue = id
        } label: {
            Image(systemName: "arrow.up.left.and.arrow.down.right")
                .font(.system(size: 12, weight: .semibold))
                .foregroundStyle(Theme.text1)
                .frame(width: 30, height: 30)
                .background(Theme.sheet, in: Circle())
                .overlay(Circle().strokeBorder(Theme.border, lineWidth: 1))
                .shadow(color: .black.opacity(0.12), radius: 1.5, y: 1)
                // A button is small; what a thumb has to hit is not.
                .frame(width: 44, height: 44)
                .contentShape(Rectangle())
        }
        .buttonStyle(.plain)
        .accessibilityLabel("Open full screen")
        .accessibilityIdentifier("table-full-screen")
    }
}

/// Which table of a note has a screen of its own, held for the note's block
/// list and shown over it. The table is whatever its block is now: the note
/// may change under the screen.
struct TableScreens: ViewModifier {
    let document: MarkdownDocument
    let actions: MarkdownActions

    @Environment(\.readerMarks) private var marks
    @Environment(\.tableWidths) private var saved
    @Environment(\.readerTitle) private var title
    @Environment(\.openURL) private var openURL
    /// The table's block.
    @State private var onScreen: Int?

    func body(content: Content) -> some View {
        let shown = onScreen.flatMap { document.table($0) }
        content
            .environment(\.tableOnScreen, $onScreen)
            .fullScreenCover(isPresented: Binding(get: { shown != nil }, set: { if !$0 { onScreen = nil } })) {
                if let shown {
                    TableScreen(
                        table: shown.table, id: shown.node.id, saved: saved[shown.node.id], title: title, marks: marks,
                        touch: TableTouch(
                            follow: { url in
                                onScreen = nil
                                openURL(url)
                            },
                            menu: { row, column in
                                TableCellMenu(shown.table, of: shown.node, top: shown.top, actions: actions)
                                    .menu(row: row, column: column, leaving: { onScreen = nil })
                            }
                        )
                    )
                }
            }
            // A block that is no table any more has no screen, now or when
            // it is one again.
            .onChange(of: onScreen != nil && shown == nil) { _, gone in
                if gone { onScreen = nil }
            }
    }
}

/// A table on a screen of its own: all of the screen for it, its header
/// row and first column in view whichever way it is scrolled, a pinch to
/// zoom. Close goes back to the note where it was.
private struct TableScreen: View {
    let table: TableBlock
    let id: Int
    let saved: [Double]?
    let title: String?
    let marks: ReaderMarks
    let touch: TableTouch

    @Environment(\.dismiss) private var dismiss
    @Environment(\.dynamicTypeSize) private var typeSize
    @Environment(\.driveChips) private var chips
    @State private var drawing = TableDrawing()
    @State private var width: CGFloat = 0

    var body: some View {
        VStack(spacing: 0) {
            HStack(spacing: 4) {
                Button {
                    dismiss()
                } label: {
                    Image(systemName: "xmark")
                        .font(.system(size: 12, weight: .semibold))
                        .foregroundStyle(Theme.text1)
                        .frame(width: 30, height: 30)
                        .background(Theme.tableHead, in: Circle())
                        .frame(width: 44, height: 44)
                        .contentShape(Rectangle())
                }
                .buttonStyle(.plain)
                .accessibilityLabel("Close")
                .accessibilityIdentifier("table-close")
                if let title {
                    Text(title)
                        .font(.subheadline.weight(.semibold))
                        .foregroundStyle(Theme.text1)
                        .lineLimit(1)
                }
                Spacer(minLength: 0)
            }
            .frame(height: 48)
            .padding(.horizontal, 6)
            Group {
                if width > 0 {
                    TableScreenGrid(
                        layout: drawing.layout(table, saved: saved, look: .screen(typeSize), most: width), block: id,
                        marks: drawing.marks(marks, table: id, kinds: drawing.drive(table, chips: chips).kinds), touch: touch
                    )
                } else {
                    Color.clear
                }
            }
            .frame(maxWidth: .infinity, maxHeight: .infinity)
            .onGeometryChange(for: CGFloat.self) { $0.size.width } action: { width = $0 }
            // To the screen's foot: the rows go on under what the system draws there.
            .tableOutline(open: .bottom)
            .ignoresSafeArea(.container, edges: .bottom)
        }
        .background(Theme.sheet)
    }
}

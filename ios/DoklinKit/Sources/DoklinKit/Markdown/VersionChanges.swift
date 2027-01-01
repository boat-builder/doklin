// What putting an old version back would change, shown in the version itself
// (`VersionReader.compare`): the version as it was, with the blocks and the
// words that would come back marked, and in their places the ones of the
// note as it is now that would go away.
//
// It is one note to read, woven of both: every block of the old version in
// its order, and after the ones a run of today's replaced, that run. So a
// diagram, a table or a picture that would go is drawn as it is now. A
// paragraph that says nearly the same on both sides is one paragraph, its
// words woven the same way; a list, a quote or a table is woven item by
// item. Nothing of it is ever written: a restore puts the version's own text
// back.
//
// The Mac and the browser mark a version the same way, in their editor
// (src/versionChanges.ts): change both.

import Foundation

public struct VersionChanges: Equatable, Sendable {
    /// What becomes of a part of the woven note: of the old version alone,
    /// so a restore brings it back, or of the note now alone, so it goes.
    public enum Fate: Equatable, Sendable { case comesBack, goesAway }

    public struct Mark: Equatable, Sendable {
        public let range: Range<Int>
        public let mark: RunMark
    }

    /// The version, with what differs from the note now woven into it.
    public let document: MarkdownDocument
    public fileprivate(set) var marks = Marks()

    /// Both say the same, as far as a note shows it.
    public var isEmpty: Bool { marks.blocks.isEmpty && marks.items.isEmpty && marks.rows.isEmpty && marks.words.isEmpty }

    public struct Marks: Equatable, Sendable {
        /// Whole blocks, by id.
        public fileprivate(set) var blocks: [Int: Fate] = [:]
        /// Whole items of a list, by their line.
        public fileprivate(set) var items: [Int: Fate] = [:]
        /// Whole rows of a table, by its id: a row is counted as a cell's
        /// is (`Find.container(table:row:column:)`).
        public fileprivate(set) var rows: [Int: [Int: Fate]] = [:]
        /// Words in a container (`Find.container`), and all of what a part
        /// that goes away says.
        public fileprivate(set) var words: [String: [Mark]] = [:]

        fileprivate mutating func add(_ other: Marks) {
            blocks.merge(other.blocks) { $1 }
            items.merge(other.items) { $1 }
            rows.merge(other.rows) { $1 }
            words.merge(other.words) { $1 }
        }

        fileprivate mutating func put(_ node: BlockNode, _ fate: Fate) {
            blocks[node.id] = fate
            if fate == .goesAway { strike([node]) }
        }

        /// Everything these say, struck through.
        fileprivate mutating func strike(_ nodes: [BlockNode]) {
            func all(_ container: String, _ text: String) {
                if !text.isEmpty { words[container] = [Mark(range: 0..<text.count, mark: .struck)] }
            }
            for node in nodes {
                switch node.block {
                case .heading(_, let content), .paragraph(let content):
                    all(Find.container(node.id), RunMarks.text(content.runs))
                case .code(_, let text):
                    all(Find.container(node.id), text)
                case .blockquote(let inner), .callout(_, let inner):
                    strike(inner)
                case .list(let list):
                    list.items.forEach { strike($0.blocks) }
                case .table(let table):
                    for (row, cells) in ([table.header] + table.rows).enumerated() {
                        for (column, cell) in cells.enumerated() {
                            all(Find.container(table: node.id, row: row - 1, column: column), RunMarks.text(cell.runs))
                        }
                    }
                case .image, .driveEmbed, .html, .thematicBreak:
                    break
                }
            }
        }
    }

    /// The version `then` with what differs from `now` woven into it, both
    /// without their comments; nil when the two are too far apart to compare.
    public static func between(_ then: MarkdownDocument, _ now: MarkdownDocument) -> VersionChanges? {
        // What is of the note now keeps clear of the version's own ids.
        let last = span(then.blocks)
        guard let (blocks, marks) = weave(then.blocks, now.blocks.map { $0.moved(ids: last.id + 1, lines: last.line + 1) }) else { return nil }
        return VersionChanges(document: MarkdownDocument(frontmatter: then.frontmatter, blocks: blocks), marks: marks)
    }

    /// The highest id and line of these blocks.
    private static func span(_ nodes: [BlockNode]) -> (id: Int, line: Int) {
        var most = (id: -1, line: -1)
        func walk(_ nodes: [BlockNode]) {
            for node in nodes {
                most = (max(most.id, node.id), max(most.line, node.line))
                switch node.block {
                case .blockquote(let inner), .callout(_, let inner): walk(inner)
                case .list(let list):
                    for item in list.items {
                        most.line = max(most.line, item.line)
                        walk(item.blocks)
                    }
                default: break
                }
            }
        }
        walk(nodes)
        return most
    }

    /* ---------- One list of things and another ---------- */

    /// How alike two things must be to be one that changed: the share of
    /// their words both have.
    private static let alike = 0.5
    /// A run of this many against that many is not searched for pairs.
    private static let mostPairs = 400
    /// The table a search for what two lists share may fill.
    private static let mostCompared = 4_000_000

    /// One thing of a weaving: whole, of one side alone (`fate`), or the
    /// two sides' as one, with what changed inside it.
    private struct Piece<Thing, Inside> {
        let thing: Thing
        var fate: Fate?
        var inside: Inside?
    }

    /// A run of one list another replaced: `len` of the first's from `at`,
    /// by `put` of the other's from `from`.
    private struct Hunk {
        var at: Int
        var len: Int
        var from: Int
        var put: Int
    }

    /// How `b` differs from `a`; nil when they are too far apart to compare.
    private static func hunks(_ a: [String], _ b: [String]) -> [Hunk]? {
        var head = 0
        while head < a.count, head < b.count, a[head] == b[head] { head += 1 }
        var tail = 0
        while tail < a.count - head, tail < b.count - head, a[a.count - 1 - tail] == b[b.count - 1 - tail] { tail += 1 }
        let mine = Array(a[head..<(a.count - tail)]), theirs = Array(b[head..<(b.count - tail)])
        guard mine.count * theirs.count <= mostCompared else { return nil }
        var out: [Hunk] = []
        var i = 0, j = 0
        for (x, y) in ChangeMarks.lcs(mine, theirs) + [(mine.count, theirs.count)] {
            if x > i || y > j { out.append(Hunk(at: head + i, len: x - i, from: head + j, put: y - j)) }
            i = x + 1
            j = y + 1
        }
        return out
    }

    /// Which of `b` each of `a` turned into, in order, so that together
    /// they are the most alike.
    private static func pairs<Thing>(_ a: [Thing], _ b: [Thing], _ likeness: (Thing, Thing) -> Double) -> [Int?] {
        var out = [Int?](repeating: nil, count: a.count)
        guard !a.isEmpty, !b.isEmpty, a.count * b.count <= mostPairs else { return out }
        let score = a.map { x in b.map { likeness(x, $0) } }
        var best = [[Double]](repeating: [Double](repeating: 0, count: b.count + 1), count: a.count + 1)
        for i in a.indices.reversed() {
            for j in b.indices.reversed() {
                let pair = score[i][j] >= alike ? score[i][j] + best[i + 1][j + 1] : 0
                best[i][j] = max(pair, best[i + 1][j], best[i][j + 1])
            }
        }
        var i = 0, j = 0
        while i < a.count, j < b.count {
            if score[i][j] >= alike, best[i][j] == score[i][j] + best[i + 1][j + 1] {
                out[i] = j
                i += 1
                j += 1
            } else if best[i][j] == best[i + 1][j] {
                i += 1
            } else {
                j += 1
            }
        }
        return out
    }

    /// Two lists as one: what is in both, and where they differ what comes
    /// back, then what goes.
    private static func weave<Thing, Inside>(
        _ a: [Thing], _ b: [Thing], key: (Thing) -> String, likeness: (Thing, Thing) -> Double,
        one: (Thing, Thing) -> (Thing, Inside)?
    ) -> [Piece<Thing, Inside>]? {
        guard let hunks = hunks(a.map(key), b.map(key)) else { return nil }
        var out: [Piece<Thing, Inside>] = []
        var i = 0
        for hunk in hunks {
            out += a[i..<hunk.at].map { Piece(thing: $0) }
            let mine = Array(a[hunk.at..<(hunk.at + hunk.len)]), theirs = Array(b[hunk.from..<(hunk.from + hunk.put)])
            let became = pairs(mine, theirs, likeness)
            var next = 0
            for (n, thing) in mine.enumerated() {
                guard let j = became[n] else {
                    out.append(Piece(thing: thing, fate: .comesBack))
                    continue
                }
                out += theirs[next..<j].map { Piece(thing: $0, fate: .goesAway) }
                if let (both, inside) = one(thing, theirs[j]) {
                    out.append(Piece(thing: both, inside: inside))
                } else {
                    out.append(Piece(thing: thing, fate: .comesBack))
                    out.append(Piece(thing: theirs[j], fate: .goesAway))
                }
                next = j + 1
            }
            out += theirs[next...].map { Piece(thing: $0, fate: .goesAway) }
            i = hunk.at + hunk.len
        }
        return out + a[i...].map { Piece(thing: $0) }
    }

    /// The share of their words two texts both have: 0 to 1.
    private static func shared(_ a: String, _ b: String) -> Double {
        let words = { (text: String) in text.split { !$0.isLetter && !$0.isNumber } }
        let mine = words(a), theirs = words(b)
        guard !mine.isEmpty || !theirs.isEmpty else { return 0 }
        var left: [Substring: Int] = [:]
        for word in mine { left[word, default: 0] += 1 }
        var both = 0
        for word in theirs {
            guard let n = left[word], n > 0 else { continue }
            both += 1
            left[word] = n - 1
        }
        return Double(2 * both) / Double(mine.count + theirs.count)
    }

    /* ---------- Blocks ---------- */

    private static func weave(_ then: [BlockNode], _ now: [BlockNode]) -> ([BlockNode], Marks)? {
        guard let woven = weave(then, now, key: \.shows, likeness: { mayBeOne($0.block, $1.block) ? shared($0.plainText, $1.plainText) : 0 }, one: weave) else {
            return nil
        }
        var marks = Marks()
        for piece in woven {
            if let fate = piece.fate { marks.put(piece.thing, fate) }
            if let inside = piece.inside { marks.add(inside) }
        }
        return (woven.map(\.thing), marks)
    }

    /// Two blocks of one kind, which differ in nothing but what is in them.
    private static func mayBeOne(_ a: Block, _ b: Block) -> Bool {
        switch (a, b) {
        case (.heading(let x, _), .heading(let y, _)): return x == y
        case (.paragraph, .paragraph), (.blockquote, .blockquote): return true
        case (.callout(let x, _), .callout(let y, _)): return x == y
        case (.list(let x), .list(let y)): return x.ordered == y.ordered && x.start == y.start
        case (.table(let x), .table(let y)):
            return x.alignments == y.alignments && x.colours.striped == y.colours.striped && x.colours.columns == y.colours.columns
        default: return false
        }
    }

    /// Two versions of one block: as one, with what changed inside it
    /// marked; nil when it has to be the two whole blocks.
    private static func weave(_ then: BlockNode, _ now: BlockNode) -> (BlockNode, Marks)? {
        var marks = Marks()
        let block: Block
        switch (then.block, now.block) {
        case (.heading(let level, let a), .heading(_, let b)):
            guard let (content, words) = weave(a, b) else { return nil }
            if !words.isEmpty { marks.words[Find.container(then.id)] = words }
            block = .heading(level: level, content: content)
        case (.paragraph(let a), .paragraph(let b)):
            guard let (content, words) = weave(a, b) else { return nil }
            if !words.isEmpty { marks.words[Find.container(then.id)] = words }
            block = .paragraph(content)
        case (.blockquote(let a), .blockquote(let b)):
            guard let (blocks, inside) = weave(a, b) else { return nil }
            marks = inside
            block = .blockquote(blocks)
        case (.callout(let kind, let a), .callout(_, let b)):
            guard let (blocks, inside) = weave(a, b) else { return nil }
            marks = inside
            block = .callout(kind: kind, blocks: blocks)
        case (.list(let a), .list(let b)):
            guard let (items, inside) = weave(a.items, b.items) else { return nil }
            marks = inside
            block = .list(ListBlock(ordered: a.ordered, start: a.start, tight: a.tight, items: items))
        case (.table(let a), .table(let b)):
            guard let (table, inside) = weave(a, b, id: then.id) else { return nil }
            marks = inside
            block = .table(table)
        default:
            return nil
        }
        return (BlockNode(id: then.id, line: then.line, block: block), marks)
    }

    /* ---------- The items of a list ---------- */

    private static func weave(_ then: [ListItem], _ now: [ListItem]) -> ([ListItem], Marks)? {
        let says = { (item: ListItem) in item.blocks.map(\.plainText).joined(separator: "\n") }
        let woven = weave(
            then, now, key: \.shows, likeness: { $0.task == $1.task ? shared(says($0), says($1)) : 0 },
            one: { a, b in weave(a.blocks, b.blocks).map { (ListItem(line: a.line, task: a.task, blocks: $0.0), $0.1) } }
        )
        guard let woven else { return nil }
        var marks = Marks()
        for piece in woven {
            if let fate = piece.fate {
                marks.items[piece.thing.line] = fate
                if fate == .goesAway { marks.strike(piece.thing.blocks) }
            }
            if let inside = piece.inside { marks.add(inside) }
        }
        return (woven.map(\.thing), marks)
    }

    /* ---------- The rows of a table ---------- */

    /// A row as it is compared: its cells, and the colours it carries.
    private struct Row {
        var cells: [[Inline]]
        let colour: TableColour?
        let tints: [TableColour?]

        init(_ table: TableBlock, _ row: Int) {
            cells = row == 0 ? table.header : table.rows[row - 1]
            colour = table.colours.rows.indices.contains(row) ? table.colours.rows[row] : nil
            let known = table.colours.cells.indices.contains(row) ? table.colours.cells[row] : []
            tints = cells.indices.map { known.indices.contains($0) ? known[$0] : nil }
        }

        var shows: String { "\(colour as Any) \(tints) " + cells.map(\.shows).joined(separator: "\u{1}") }
        var says: String { cells.map { RunMarks.text($0.runs) }.joined(separator: "\n") }
    }

    private static func weave(_ then: TableBlock, _ now: TableBlock, id: Int) -> (TableBlock, Marks)? {
        // Each cell with the one in its place, however little the two are alike.
        let one = { (a: Row, b: Row) -> (Row, [Int: [Mark]])? in
            guard a.cells.count == b.cells.count else { return nil }
            var row = a
            var marks: [Int: [Mark]] = [:]
            for column in a.cells.indices {
                guard let (content, words) = weave(a.cells[column], b.cells[column]) else { return nil }
                row.cells[column] = content
                if !words.isEmpty { marks[column] = words }
            }
            return (row, marks)
        }
        let likeness = { (a: Row, b: Row) -> Double in a.colour == b.colour && a.tints == b.tints ? shared(a.says, b.says) : 0 }
        // A table has one header row, so the two have to be one.
        let heads = (Row(then, 0), Row(now, 0))
        guard heads.0.shows == heads.1.shows || likeness(heads.0, heads.1) >= alike, let head = one(heads.0, heads.1) else { return nil }
        let rows = { (table: TableBlock) in table.rows.indices.map { Row(table, $0 + 1) } }
        guard let under = weave(rows(then), rows(now), key: \.shows, likeness: likeness, one: one) else { return nil }
        // A table's rows are all as long as each other.
        guard under.allSatisfy({ $0.thing.cells.count == head.0.cells.count }) else { return nil }

        var marks = Marks()
        for (row, piece) in ([Piece(thing: head.0, inside: head.1)] + under).enumerated() {
            if let fate = piece.fate {
                marks.rows[id, default: [:]][row - 1] = fate
                guard fate == .goesAway else { continue }
                for (column, cell) in piece.thing.cells.enumerated() {
                    let says = RunMarks.text(cell.runs)
                    guard !says.isEmpty else { continue }
                    marks.words[Find.container(table: id, row: row - 1, column: column)] = [Mark(range: 0..<says.count, mark: .struck)]
                }
            }
            for (column, words) in piece.inside ?? [:] {
                marks.words[Find.container(table: id, row: row - 1, column: column)] = words
            }
        }
        let all = [head.0] + under.map(\.thing)
        let colours = TableColours(
            striped: then.colours.striped, columns: then.colours.columns, rows: all.map(\.colour), cells: all.map(\.tints)
        )
        return (TableBlock(alignments: then.alignments, header: head.0.cells, rows: under.map(\.thing.cells), colours: colours), marks)
    }

    /* ---------- Words ---------- */

    /// Text cut into words, spaces and signs, each with its style: what a
    /// change is counted in. A mention is one thing.
    private static func pieces(_ content: [Inline]) -> [InlineRun] {
        var out: [InlineRun] = []
        for run in content.runs {
            guard !run.person else {
                out.append(run)
                continue
            }
            enum Kind { case word, space, sign }
            let kind = { (c: Character) -> Kind in c.isWhitespace ? .space : c.isLetter || c.isNumber ? .word : .sign }
            var last: Kind?
            for character in run.text {
                let now = kind(character)
                if now == last, now != .sign {
                    out[out.count - 1].text.append(character)
                } else {
                    var piece = run
                    piece.text = String(character)
                    out.append(piece)
                }
                last = now
            }
        }
        return out
    }

    /// Two versions of one text, woven: what goes, then what comes back in
    /// its place. Changes with nothing but a space between them are one
    /// change, which reads as words replaced and not as a word at a time.
    private static func weave(_ then: [Inline], _ now: [Inline]) -> ([Inline], [Mark])? {
        let a = pieces(then), b = pieces(now)
        guard let found = hunks(a.map(\.shows), b.map(\.shows)) else { return nil }
        let isSpace = { (run: InlineRun) in run.text.allSatisfy(\.isWhitespace) }
        var changes: [Hunk] = []
        for hunk in found {
            if let last = changes.last, a[(last.at + last.len)..<hunk.at].allSatisfy(isSpace) {
                changes[changes.count - 1].len = hunk.at + hunk.len - last.at
                changes[changes.count - 1].put = hunk.from + hunk.put - last.from
                // One change made of two can take in what both sides end with.
                while let last = changes.last, last.len > 0, last.put > 0,
                      a[last.at + last.len - 1].shows == b[last.from + last.put - 1].shows {
                    changes[changes.count - 1].len -= 1
                    changes[changes.count - 1].put -= 1
                }
            } else {
                changes.append(hunk)
            }
        }
        var out: [InlineRun] = []
        var marks: [Mark] = []
        var at = 0
        func put(_ runs: ArraySlice<InlineRun>, _ mark: RunMark? = nil) {
            let length = runs.reduce(0) { $0 + $1.text.count }
            if let mark, length > 0 { marks.append(Mark(range: at..<(at + length), mark: mark)) }
            out += runs
            at += length
        }
        var i = 0
        for hunk in changes {
            put(a[i..<hunk.at])
            put(b[hunk.from..<(hunk.from + hunk.put)], .goesAway)
            // What took a word's place stands beside it, not against it.
            if hunk.put > 0, hunk.len > 0 { put([InlineRun("\u{2009}")]) }
            i = hunk.at + hunk.len
            put(a[hunk.at..<i], .comesBack)
        }
        put(a[i...])
        return (out.map(\.inline), marks)
    }
}

/* ---------- What a part shows ---------- */

// As one string each: two that show the same are the same, whatever line and
// block of their note they are, and however their Markdown spells them.

extension InlineRun {
    fileprivate var shows: String {
        let style = [bold, italic, code, strike, closed, person, gone].map { $0 ? "1" : "0" }.joined()
        return "\(style)\(link ?? "")\u{2}\(text)"
    }

    /// The run as what a note is made of.
    fileprivate var inline: Inline {
        var node: Inline = person ? .person(name: String(text.dropFirst()), gone: gone) : code ? .code(text) : .text(text)
        if strike { node = .strikethrough([node]) }
        if italic { node = .emphasis([node]) }
        if bold { node = .strong([node]) }
        if let link { node = .link(destination: link, children: [node]) }
        if closed { node = .closedLink([node]) }
        return highlighted ? .highlight(thread: thread, children: [node]) : node
    }
}

extension Array where Element == Inline {
    fileprivate var shows: String { runs.map(\.shows).joined(separator: "\u{3}") }
}

extension ListItem {
    fileprivate var shows: String { "\(task as Any) " + blocks.map(\.shows).joined(separator: "\u{4}") }

    fileprivate func moved(ids: Int, lines: Int) -> ListItem {
        ListItem(line: line + lines, task: task, blocks: blocks.map { $0.moved(ids: ids, lines: lines) })
    }
}

extension BlockNode {
    var shows: String {
        switch block {
        case .heading(let level, let content): return "h\(level) " + content.shows
        case .paragraph(let content): return "p " + content.shows
        case .blockquote(let inner): return "quote[" + inner.map(\.shows).joined(separator: "\u{4}") + "]"
        case .callout(let kind, let inner): return "\(kind.rawValue)[" + inner.map(\.shows).joined(separator: "\u{4}") + "]"
        case .list(let list):
            return "list \(list.ordered) \(list.start)[" + list.items.map(\.shows).joined(separator: "\u{5}") + "]"
        case .table(let table):
            let rows = ([table.header] + table.rows).map { $0.map(\.shows).joined(separator: "\u{1}") }
            return "table \(table.alignments) \(table.colours)[" + rows.joined(separator: "\u{5}") + "]"
        case .code(let language, let text): return "code \(language ?? "")\u{2}\(text)"
        case .image(let source, let alt): return "image \(source)\u{2}\(alt)"
        case .driveEmbed(let embed): return "drive \(embed.href)\u{2}\(embed.name)\u{2}\(embed.ratio)"
        case .html(let text): return "html " + text
        case .thematicBreak: return "rule"
        }
    }

    /// The same block further on: as it would be numbered after another note.
    fileprivate func moved(ids: Int, lines: Int) -> BlockNode {
        let inside = { (nodes: [BlockNode]) in nodes.map { $0.moved(ids: ids, lines: lines) } }
        var moved = block
        switch block {
        case .blockquote(let inner): moved = .blockquote(inside(inner))
        case .callout(let kind, let inner): moved = .callout(kind: kind, blocks: inside(inner))
        case .list(let list):
            moved = .list(ListBlock(
                ordered: list.ordered, start: list.start, tight: list.tight, items: list.items.map { $0.moved(ids: ids, lines: lines) }
            ))
        default: break
        }
        return BlockNode(id: id + ids, line: line + lines, block: moved)
    }
}

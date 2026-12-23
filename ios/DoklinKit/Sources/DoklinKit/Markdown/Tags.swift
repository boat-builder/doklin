// Tags: a note's tags, as lines of its frontmatter, and the rules of the
// workspace's one list of them — the Mac's (src/tags.ts), ported.
//
// A note's tag is an unindented `key: value` line in its frontmatter block,
// `status: Doing`. The list says which keys are tags, what each takes and
// what it means. A choice tag takes one of its values; a date tag takes a
// day, written as YAML writes one, `due: 2026-12-20`; a person tag takes a
// person of the workspace, by name, `owner: Maya Chen`. Four more are every
// document's without anybody writing them (`TagKind.automatic`): when it
// was made and by whom, and when its text last changed and by whom. They
// come from the file list, never from a note's lines, and are found by
// their names whether or not the list holds them. It is Library's file list's, with nothing
// in anyone's folder: the app reads it from the engine's status
// (`CloudStatus.tags`) and changes it through the engine (Tagging.swift),
// which refuses a change the worker would, in the same words — the limits
// on how many values a tag has and how long what they mean is are its alone.
//
// The writers hold a note to the list: the picker is the only way a person
// sets a tag. Readers are lenient: a value that isn't in the list is still
// the note's, shown marked and never dropped. Matching is case-insensitive
// everywhere, and what shows is the list's spelling.
//
// Held to verify-harness/tags-fixture.json with src/tags.ts and the sync
// engine (engine/src/cloud/tags.rs), which the Mac's search reads notes
// with: change all three. The text is worked on as
// unicode scalars, which is what the TypeScript counts a character as where
// it counts them, and never splits `\r\n`.

import Foundation

/// What a tag holds, beside a choice tag's values (no kind): a day, a
/// person, or one of the four automatic ones. Any word a list holds is kept
/// as it is (the engine keeps it so too); only these mean something here.
public struct TagKind: RawRepresentable, Codable, Equatable, Hashable, Sendable {
    public let rawValue: String
    public init(rawValue: String) { self.rawValue = rawValue }
    public init(from decoder: Decoder) throws { rawValue = try decoder.singleValueContainer().decode(String.self) }
    public func encode(to encoder: Encoder) throws {
        var c = encoder.singleValueContainer()
        try c.encode(rawValue)
    }

    public static let date = TagKind(rawValue: "date")
    public static let person = TagKind(rawValue: "person")
    public static let created = TagKind(rawValue: "created")
    public static let createdBy = TagKind(rawValue: "createdBy")
    public static let edited = TagKind(rawValue: "edited")
    public static let editedBy = TagKind(rawValue: "editedBy")

    /// The four tags every document has, each with its only name, one no
    /// other tag can take (src/tags.ts `AUTO_NAMES`), and what it shows.
    public static let automatic: [(kind: TagKind, name: String, says: String)] = [
        (.created, "Created", "when a document was made"),
        (.createdBy, "Created by", "who made a document"),
        (.edited, "Edited", "when a document last changed"),
        (.editedBy, "Edited by", "who last changed a document"),
    ]

    /// Whether it is one of the four every document has, never a line.
    public var isAutomatic: Bool { Self.automatic.contains { $0.kind == self } }
    /// Its own name, for one of the four.
    public var autoName: String? { Self.automatic.first { $0.kind == self }?.name }
}

/// A tag of the list: its name, what a note can hold for it, and what that
/// means, for the people and agents who set it. A choice tag's `values`, in
/// order; any other kind has none.
public struct TagDef: Codable, Equatable, Hashable, Sendable {
    public var name: String
    public var values: [String]
    public var desc: String?
    public var kind: TagKind?

    public init(name: String, values: [String], desc: String? = nil, kind: TagKind? = nil) {
        self.name = name
        self.values = values
        self.desc = desc
        self.kind = kind
    }

    /// Whether it takes one of its values: a tag with no kind.
    public var isChoice: Bool { kind == nil }
    /// Whether a note holds a day for it rather than one of its values.
    public var isDate: Bool { kind == .date }
    /// Whether it is one of the four every document has, never a line.
    public var isAutomatic: Bool { kind?.isAutomatic ?? false }
    /// Whether a filter of it compares days: a date tag's, and the two
    /// automatic times'.
    public var comparesDays: Bool { kind == .date || kind == .created || kind == .edited }
}

/// An unindented `key: …` line of a block. `value` is nil when the line
/// isn't a pair: an empty value, a list or map, a block scalar, or a line
/// an indented run belongs to.
public struct KeyedLine: Equatable, Sendable {
    public let key: String
    public let value: String?
}

/// A note's tag, spelled as the list spells it. `known`: the value is one of
/// the tag's, or a date tag's a day that exists; a value that isn't shows
/// marked.
public struct NoteTag: Equatable, Hashable, Sendable {
    public let name: String
    public let value: String
    public let known: Bool
}

/// How a filter compares: a day before or after (a date tag's, or an
/// automatic time's), or `!=`, a value other than its own.
public enum TagCompare: String, Equatable, Hashable, Sendable, CaseIterable {
    case before = "<"
    case notAfter = "<="
    case after = ">"
    case notBefore = ">="
    case other = "!="
}

/// When a day begins and the next one does where whoever asks is, in ms:
/// what a time is compared with for a filter of Created or Edited.
public struct DaySpan: Equatable, Hashable, Sendable {
    public let start: Int64
    public let next: Int64

    public init(start: Int64, next: Int64) {
        self.start = start
        self.next = next
    }
}

/// A search's tag token: notes whose tag holds `value`, or (nil) that have
/// the tag at all. With `op`: `!=`, notes whose tag holds another value;
/// else a date tag's, notes whose day is before or after `value`, a day
/// written "2026-12-20". `person`: a person tag's, or Created by's or
/// Edited by's, the member id of whom `value` names (`Tags.personFilters`),
/// held to whom a note's line names. `span`: Created's or Edited's, the day
/// `value` is where the asker is (`Tags.withSpans`): a time is compared
/// with that whole day.
public struct TagFilter: Equatable, Hashable, Sendable {
    public let name: String
    public let value: String?
    public let op: TagCompare?
    public let person: String?
    public let span: DaySpan?

    public init(name: String, value: String?, op: TagCompare? = nil, person: String? = nil, span: DaySpan? = nil) {
        self.name = name
        self.value = value
        self.op = op
        self.person = person
        self.span = span
    }
}

/// When a document was made and last changed, and by whom (member ids or
/// agents'). Nil where nothing says: a file made before the domain kept
/// its making. The engine's `DocFacts` (`cloud_facts`).
public struct DocFacts: Codable, Equatable, Hashable, Sendable {
    public let created: Int64?
    public let createdBy: String?
    public let edited: Int64?
    public let editedBy: String?

    public init(created: Int64?, createdBy: String?, edited: Int64?, editedBy: String?) {
        self.created = created
        self.createdBy = createdBy
        self.edited = edited
        self.editedBy = editedBy
    }
}

/// One file of a document, as the file list's row says.
public struct FileFacts: Equatable, Sendable {
    public let made: Int64?
    public let madeBy: String?
    public let mtime: Int64?
    public let by: String?

    public init(made: Int64?, madeBy: String?, mtime: Int64?, by: String?) {
        self.made = made
        self.madeBy = madeBy
        self.mtime = mtime
        self.by = by
    }
}

/// A note's frontmatter: the block at its very top, between two `---`
/// lines (src/frontmatter.ts). A file has one only when its first line is
/// `---` (trailing whitespace tolerated) and a later line is `---`.
public struct Frontmatter: Equatable, Sendable {
    /// The block, both fences and its final newline included — "" for none.
    public let head: String
    /// The lines between the fences, as the file has them.
    public let inner: String
    /// Everything after the block.
    public let body: String

    public static func split(_ text: String) -> Frontmatter {
        let s = Scalars(text)
        let none = Frontmatter(head: "", inner: "", body: text)
        guard let first = s.find("\n"), isFence(s.string(0, first)) else { return none }
        var at = first + 1
        while at <= s.count {
            let end = s.find("\n", from: at)
            let line = s.string(at, end ?? s.count)
            if isFence(line) {
                let close = end.map { $0 + 1 } ?? s.count
                // The lines without the newline before the closing fence.
                var innerEnd = at
                if innerEnd > first + 1, s[innerEnd - 1] == "\n" {
                    innerEnd -= 1
                    if innerEnd > first + 1, s[innerEnd - 1] == "\r" { innerEnd -= 1 }
                }
                return Frontmatter(head: s.string(0, close), inner: s.string(first + 1, innerEnd), body: s.string(close))
            }
            guard let end else { return none }
            at = end + 1
        }
        return none
    }

    private static func isFence(_ line: String) -> Bool {
        var scalars = Array(line.unicodeScalars)
        while let last = scalars.last, last == " " || last == "\t" || last == "\r" { scalars.removeLast() }
        return scalars == ["-", "-", "-"]
    }
}

public enum Tags {
    /// src/tags.ts's `NAME_MAX` and `VALUE_MAX`, which TagsTests holds these to.
    public static let nameMax = 40
    public static let valueMax = 60

    static func same(_ a: String, _ b: String) -> Bool { a.lowercased() == b.lowercased() }

    /// The automatic tag a name means, in any case, or nil.
    public static func autoKind(named name: String) -> TagKind? {
        let name = jsTrim(name)
        return TagKind.automatic.first { same($0.name, name) }?.kind
    }

    /// The tag `name` means: the list's, else an automatic one's, which
    /// every document has whether or not the list shows it.
    public static func tagNamed(_ name: String, list: [TagDef]) -> TagDef? {
        if let listed = list.first(where: { same($0.name, name) }) { return listed }
        guard let kind = autoKind(named: name), let own = kind.autoName else { return nil }
        return TagDef(name: own, values: [], kind: kind)
    }

    /* ---------- The block, line by line ---------- */

    private struct Entry {
        let key: String
        let value: String?
        /// Where the line starts, and where its run ends (after its
        /// newline): what a write replaces.
        let from: Int
        let end: Int
    }

    private struct Line {
        let from: Int
        let end: Int
        let text: String
    }

    private struct Block {
        /// Where the lines inside the fences start, and where the closing
        /// fence does.
        let start: Int
        let close: Int
        /// Where the block ends: the body starts here.
        let headEnd: Int
        /// The block's own line ending: its first line's.
        let eol: String
        let entries: [Entry]
        let lines: [Line]
    }

    private static func blockOf(_ s: Scalars) -> Block? {
        let head = Scalars(Frontmatter.split(s.text).head)
        guard head.count > 0, let firstNl = head.find("\n") else { return nil }
        let start = firstNl + 1
        let last = head.last == "\n" ? head.count - 1 : head.count
        let close = (head.findBackward("\n", through: last - 1) ?? -1) + 1
        let eol = firstNl > 0 && head[firstNl - 1] == "\r" ? "\r\n" : "\n"
        var lines: [Line] = []
        var at = start
        while at < close {
            let nl = s.find("\n", from: at) ?? s.count
            let textEnd = nl > at && s[nl - 1] == "\r" ? nl - 1 : nl
            lines.append(Line(from: at, end: nl + 1, text: s.string(at, textEnd)))
            at = nl + 1
        }
        let indented = { (t: String) in t.hasPrefix(" ") || t.hasPrefix("\t") }
        let blank = { (t: String) in jsTrim(t).isEmpty }
        var entries: [Entry] = []
        var i = 0
        while i < lines.count {
            defer { i += 1 }
            guard let keyed = keyedLine(lines[i].text) else { continue }
            // The run that belongs to it: the indented lines after it, with
            // any blank lines between them, up to the last indented one.
            var runEnd = i
            var j = i + 1
            while j < lines.count {
                if indented(lines[j].text) && !blank(lines[j].text) {
                    runEnd = j
                } else if !blank(lines[j].text) {
                    break
                }
                j += 1
            }
            entries.append(Entry(
                key: keyed.key, value: runEnd > i ? nil : keyed.value, from: lines[i].from, end: lines[runEnd].end
            ))
            i = runEnd
        }
        return Block(start: start, close: close, headEnd: head.count, eol: eol, entries: entries, lines: lines)
    }

    /// A line's key and value: the text before the first `:` that a space,
    /// a tab or the line's end follows, and the scalar after it.
    private static func keyedLine(_ line: String) -> KeyedLine? {
        let s = Scalars(line)
        guard let first = s.first, !isSpace(first), first != "#", first != "-" else { return nil }
        var at = 0
        while let colon = s.find(":", from: at) {
            let next = colon + 1 < s.count ? s[colon + 1] : nil
            if next == nil || next == " " || next == "\t" {
                let key = jsTrimEnd(s.string(0, colon))
                guard !key.isEmpty else { return nil }
                return KeyedLine(key: key, value: scalarOf(jsTrim(s.string(colon + 1))))
            }
            at = colon + 1
        }
        return nil
    }

    /// What may follow a quoted value: nothing, or a comment.
    private static func trailerOk(_ rest: String) -> Bool {
        if jsTrim(rest).isEmpty { return true }
        let s = Scalars(rest)
        var i = 0
        while i < s.count, isSpace(s[i]) { i += 1 }
        return i > 0 && i < s.count && s[i] == "#"
    }

    /// A double-quoted value at the start of `s`, with where it ends. Its
    /// escapes are `\"` and `\\`; any other makes it not a value.
    private static func doubleQuoted(_ s: Scalars, from: Int) -> (value: String, end: Int)? {
        var value = String.UnicodeScalarView()
        var i = from + 1
        while i < s.count {
            let c = s[i]
            if c == "\"" { return (String(value), i + 1) }
            if c == "\\" {
                guard i + 1 < s.count, s[i + 1] == "\"" || s[i + 1] == "\\" else { return nil }
                value.append(s[i + 1])
                i += 2
            } else {
                value.append(c)
                i += 1
            }
        }
        return nil
    }

    /// A single-quoted value at the start of `s`: `''` is a quote.
    private static func singleQuoted(_ s: Scalars, from: Int) -> (value: String, end: Int)? {
        var value = String.UnicodeScalarView()
        var i = from + 1
        while i < s.count {
            if s[i] != "'" {
                value.append(s[i])
                i += 1
            } else if i + 1 < s.count, s[i + 1] == "'" {
                value.append("'")
                i += 2
            } else {
                return (String(value), i + 1)
            }
        }
        return nil
    }

    private static func quoted(_ s: Scalars, from: Int) -> (value: String, end: Int)? {
        s[from] == "\"" ? doubleQuoted(s, from: from) : singleQuoted(s, from: from)
    }

    /// One scalar, or nil: empty, a list or map, a block scalar, or YAML's
    /// anchors, aliases, tags and reserved marks. A bare value ends at a `#`
    /// that a space comes before, as a YAML comment does.
    private static func scalarOf(_ rest: String) -> String? {
        let s = Scalars(rest)
        guard let first = s.first else { return nil }
        if first == "\"" || first == "'" {
            guard let q = quoted(s, from: 0), trailerOk(s.string(q.end)) else { return nil }
            return q.value
        }
        if "[{|>&*!%@`".unicodeScalars.contains(first) { return nil }
        // The comment: from the run of spaces and tabs before the first `#`
        // that one comes before.
        var cut = s.count
        var i = 1
        while i < s.count {
            if s[i] == "#", s[i - 1] == " " || s[i - 1] == "\t" {
                var from = i - 1
                while from > 0, s[from - 1] == " " || s[from - 1] == "\t" { from -= 1 }
                cut = from
                break
            }
            i += 1
        }
        let bare = jsTrimEnd(s.string(0, cut))
        return bare.isEmpty ? nil : bare
    }

    /// The unindented `key: …` lines of a note's block, in order. A note with
    /// no block has none.
    public static func keyedLines(_ text: String) -> [KeyedLine] {
        (blockOf(Scalars(text))?.entries ?? []).map { KeyedLine(key: $0.key, value: $0.value) }
    }

    /* ---------- A note's tags ---------- */

    /// A note's tag from the value its line holds, spelled as the list
    /// spells it; nil for an automatic tag, which no line holds.
    public static func noteTag(_ def: TagDef, value: String) -> NoteTag? {
        if def.isAutomatic { return nil }
        if def.kind == .person { return NoteTag(name: def.name, value: value, known: true) }
        if def.kind == .date { return NoteTag(name: def.name, value: value, known: Dates.day(iso: value) != nil) }
        let known = def.values.first { same($0, value) }
        return NoteTag(name: def.name, value: known ?? value, known: known != nil)
    }

    /// What a chip says for a note's tag of `def`: a date tag's day as
    /// "Dec 20" (`Dates.short`, on the day `today`), anything else as its
    /// line holds it.
    public static func shown(_ def: TagDef?, _ tag: NoteTag, today: Day) -> String {
        guard def?.kind == .date, let day = Dates.day(iso: tag.value) else { return tag.value }
        return Dates.short(day, today: today)
    }

    /// The note's tags, in the list's order. A tag's line is the first line
    /// keyed by its name; one that isn't a pair gives the note no value.
    public static func noteTags(_ text: String, list: [TagDef]) -> [NoteTag] {
        let lines = keyedLines(text)
        return list.compactMap { def in
            guard let line = lines.first(where: { same($0.key, def.name) }), let value = line.value else { return nil }
            return noteTag(def, value: value)
        }
    }

    /// Whether the block holds anything besides the note's tags: what the
    /// *Frontmatter* disclosure is shown for.
    public static func hasOtherFrontmatter(_ text: String, list: [TagDef]) -> Bool {
        guard let block = blockOf(Scalars(text)) else { return false }
        var tagLines = Set<Int>()
        for def in list where !def.isAutomatic {
            if let entry = block.entries.first(where: { same($0.key, def.name) }), entry.value != nil { tagLines.insert(entry.from) }
        }
        return block.lines.contains { !tagLines.contains($0.from) && !jsTrim($0.text).isEmpty }
    }

    /// A value as a line holds it: bare, unless YAML would read it otherwise
    /// (Obsidian and other tools read the same text Doklin does).
    public static func quoteValue(_ value: String) -> String {
        let scalars = Array(value.unicodeScalars)
        let special = ":#,[]{}\"'".unicodeScalars
        let leading = "-?!&*|>%@` ".unicodeScalars
        let words: Set<String> = ["true", "false", "yes", "no", "null", "~"]
        let plain = !scalars.contains { special.contains($0) }
            && !(scalars.first.map { leading.contains($0) } ?? false)
            && !words.contains(value.lowercased())
        if plain { return value }
        return "\"" + value.replacingOccurrences(of: "\\", with: "\\\\").replacingOccurrences(of: "\"", with: "\\\"") + "\""
    }

    /// Put `line` where the line keyed `at` is (its indented run with it), or
    /// after the line keyed `after`, or at the end of the block, or in a new
    /// block at the top; nil removes the line, and a block left with no
    /// lines goes, fences and all. Nothing else in the file changes.
    private static func writeLine(_ text: String, at: String, line: String?, after: String? = nil) -> String {
        let s = Scalars(text)
        guard let block = blockOf(s) else {
            guard let line else { return text }
            let firstNl = s.find("\n")
            let eol = firstNl.map { $0 > 0 && s[$0 - 1] == "\r" } == true ? "\r\n" : "\n"
            return "---" + eol + line + eol + "---" + eol + text
        }
        if let found = block.entries.first(where: { same($0.key, at) }) {
            if let line { return s.string(0, found.from) + line + block.eol + s.string(found.end) }
            // The block goes when this was its last line, unless the body
            // would then read as a block of its own (a rule at its top, and
            // another).
            let emptied = found.from == block.start && found.end == block.close
            let body = s.string(block.headEnd)
            if emptied && Frontmatter.split(body).head.isEmpty { return body }
            return s.string(0, found.from) + s.string(found.end)
        }
        guard let line else { return text }
        let anchor = after.flatMap { name in block.entries.first { same($0.key, name) } }
        let place = anchor?.end ?? block.close
        return s.string(0, place) + line + block.eol + s.string(place)
    }

    /// Set a note's tag: the line keyed `at` (the tag's name, or its old name
    /// in a rename) becomes `tag`, spelled as the caller gives it. Nil clears
    /// it. A set followed by a clear gives back the original bytes.
    public static func writeTag(_ text: String, at: String, tag: (name: String, value: String)?) -> String {
        writeLine(text, at: at, line: tag.map { "\($0.name): \(quoteValue($0.value))" })
    }

    /* ---------- Names and values ---------- */

    private static func letterOrDigit(_ c: Unicode.Scalar) -> Bool {
        switch c.properties.generalCategory {
        case .uppercaseLetter, .lowercaseLetter, .titlecaseLetter, .modifierLetter, .otherLetter,
             .decimalNumber, .letterNumber, .otherNumber:
            return true
        default:
            return false
        }
    }

    /// Why `name` can't be a tag's name in `list` (a sentence), or nil.
    /// `except` is the tag being renamed, whose own name doesn't count. The
    /// automatic tags' names are theirs alone.
    public static func nameProblem(_ name: String, list: [TagDef], except: String? = nil) -> String? {
        let s = Array(name.unicodeScalars)
        if s.isEmpty { return "A tag needs a name." }
        if s.count > nameMax { return "A tag's name can be \(nameMax) characters at most." }
        let shaped = letterOrDigit(s[0]) && s.allSatisfy { letterOrDigit($0) || $0 == " " || $0 == "_" || $0 == "-" } && s.last != " "
        if !shaped {
            return "A tag's name holds letters, digits, spaces, _ and -, and starts and ends with a letter or a digit."
        }
        if let auto = TagKind.automatic.first(where: { same($0.name, jsTrim(name)) }) {
            return "\(auto.name) is the tag that shows \(auto.says): give this one another name."
        }
        let renamed = { (def: TagDef) in except.map { same(def.name, $0) } ?? false }
        if let taken = list.first(where: { same($0.name, name) && !renamed($0) }) {
            return "There's already a tag called \(taken.name)."
        }
        return nil
    }

    /// Why `value` can't be a value beside `others` (a sentence), or nil.
    public static func valueProblem(_ value: String, others: [String]) -> String? {
        let s = Array(value.unicodeScalars)
        if s.isEmpty { return "A value can't be empty." }
        if s.count > valueMax { return "A value can be \(valueMax) characters at most." }
        if s.contains(where: { $0.value <= 0x1F || $0.value == 0x7F }) { return "A value is one line of text." }
        if value != jsTrim(value) { return "A value can't start or end with a space." }
        if let twin = others.first(where: { same($0, value) }) { return "\(twin) is there twice." }
        return nil
    }

    /// Why `def` can't be a tag beside the others of `list` (a sentence), or
    /// nil: its name and its values. `except` is the tag being renamed, whose
    /// own name doesn't count. How many values it has and how long what they
    /// mean is are the engine's to refuse.
    public static func tagProblem(_ def: TagDef, list: [TagDef], except: String? = nil) -> String? {
        if let kind = def.kind, kind != .date, kind != .person, !kind.isAutomatic {
            return "A tag takes one of its values, a date or a person."
        }
        if let auto = TagKind.automatic.first(where: { $0.kind == def.kind }) {
            if def.name != auto.name { return "The tag that shows \(auto.says) is called \(auto.name)." }
            let renamed = { (d: TagDef) in except.map { same(d.name, $0) } ?? false }
            if list.contains(where: { same($0.name, auto.name) && !renamed($0) }) { return "\(auto.name) is already shown." }
        } else if let named = nameProblem(def.name, list: list, except: except) {
            return named
        }
        if def.kind == nil && def.values.isEmpty { return "A tag needs at least one value." }
        if def.kind == .date && !def.values.isEmpty { return "A date tag has no values: a note holds a day." }
        if def.kind == .person && !def.values.isEmpty { return "A person tag has no values: a note holds a person." }
        if def.isAutomatic && !def.values.isEmpty { return "\(def.name) has no values." }
        for i in def.values.indices {
            if let wrong = valueProblem(def.values[i], others: Array(def.values[..<i])) { return wrong }
        }
        return nil
    }

    /* ---------- Search ---------- */

    /// A filter of a tag that compares days (`comparesDays`) from what
    /// follows its name: a day, or `<`, `<=`, `>`, `>=` or `!=` and a day, in
    /// any words `Dates.named` reads ("today", "friday", "dec 20",
    /// "2026-12-20"), on the day `today`. The day is written "2026-12-20";
    /// words that name none are kept as typed, and find nothing.
    public static func dayFilter(name: String, typed: String, today: Day) -> TagFilter {
        let (op, rest) = compared(typed, among: TagCompare.allCases)
        let value = Dates.named(rest, today: today).map(Dates.iso) ?? rest
        return TagFilter(name: name, value: value, op: op)
    }

    /// A filter of `def` from what follows its name, `=` gone: a day for one
    /// that compares days (`dayFilter`), else a value — spelled as the list
    /// spells it — with `!=` before it for any other. Another comparison is
    /// part of the value.
    public static func tagFilter(_ def: TagDef, typed: String, today: Day) -> TagFilter {
        if def.comparesDays { return dayFilter(name: def.name, typed: typed, today: today) }
        let (op, rest) = compared(typed, among: [.other])
        return TagFilter(name: def.name, value: def.values.first { same($0, rest) } ?? rest, op: op)
    }

    /// The comparison `typed` starts with, of `ops`, longest first, and what
    /// follows it, its spaces gone: `/^(<=|>=|!=|<|>)?\s*(.*)$/s`.
    private static func compared(_ typed: String, among ops: [TagCompare]) -> (TagCompare?, String) {
        let t = jsTrim(typed)
        let op = ops.sorted { $0.rawValue.count > $1.rawValue.count }.first { t.hasPrefix($0.rawValue) }
        guard let op else { return (nil, t) }
        let rest = Array(t.unicodeScalars.dropFirst(op.rawValue.unicodeScalars.count))
        let from = rest.firstIndex { !isSpace($0) } ?? rest.count
        return (op, String(String.UnicodeScalarView(rest[from...])))
    }

    /// Whether the day `held` (a line's value) is `op` the day `asked`: both
    /// must be days written "2026-12-20", which compare as text.
    public static func dayHolds(_ held: String, _ op: TagCompare, _ asked: String) -> Bool {
        guard Dates.day(iso: held) != nil, Dates.day(iso: asked) != nil else { return false }
        switch op {
        case .other: return held != asked
        case .before: return held < asked
        case .notAfter: return held <= asked
        case .after: return held > asked
        case .notBefore: return held >= asked
        }
    }

    /// Whether a note's value for a tag (nil: it has none) holds a filter.
    /// `!=` asks for another value, so a note with none holds no filter.
    /// `member`: whom the value names, when it is a person tag's that a
    /// person record holds; a filter for a person then compares people.
    public static func valueHolds(_ held: String?, _ f: TagFilter, member: String? = nil) -> Bool {
        guard let held else { return false }
        guard let value = f.value else { return f.op == nil }
        if let person = f.person, let member { return (member == person) != (f.op == .other) }
        switch f.op {
        case nil: return same(held, value)
        case .other: return !same(held, value)
        case let op?: return dayHolds(held, op, value)
        }
    }

    /// Why a filter of `def` asks for nothing a note can hold (a sentence),
    /// or nil. Only a tag that compares days takes `<`, `<=`, `>` and `>=`,
    /// and its value must then be a day written "2026-12-20".
    public static func filterProblem(_ def: TagDef, _ f: TagFilter) -> String? {
        if let op = f.op, f.value == nil { return "\(def.name)\(op.rawValue) needs a value after it." }
        if let op = f.op, op != .other, !def.comparesDays {
            return "\(def.name) is not a date: only = and != ask for its values."
        }
        if def.comparesDays, let value = f.value, Dates.day(iso: value) == nil {
            return "\(def.name) takes a day, as 2026-12-20, today, tomorrow, friday or \"dec 20\": \"\(value)\" is none."
        }
        return nil
    }

    /// A search box's text, split into the words a search looks for and its
    /// tag tokens: `name:value`, either side in double quotes when it holds
    /// a space (`status:"In progress"`). Only a listed tag's name, or an
    /// automatic one's, makes a token; any other `x:y` is text. `!=` before
    /// a value asks for the notes with another (`status:!=Done`). Values are
    /// spelled as the list spells them; a date's is a day, with `<`, `<=`,
    /// `>` or `>=` before it to ask for the days before or after
    /// (`due:<today`, `due:>="dec 20"`), read on the day `today`
    /// (`tagFilter`). With no token, the text is the query as typed.
    public static func searchQuery(_ q: String, list: [TagDef], today: Day) -> (text: String, tags: [TagFilter]) {
        let s = Scalars(q)
        var words: [String] = []
        var i = 0
        while i < s.count {
            if isSpace(s[i]) {
                i += 1
                continue
            }
            var j = i
            while j < s.count, !isSpace(s[j]) {
                if s[j] == "\"" {
                    j = s.find("\"", from: j + 1).map { $0 + 1 } ?? s.count
                } else {
                    j += 1
                }
            }
            words.append(s.string(i, j))
            i = j
        }
        var tags: [TagFilter] = []
        var text: [String] = []
        for word in words {
            guard let found = token(word), let def = tagNamed(found.name, list: list) else {
                text.append(word)
                continue
            }
            tags.append(tagFilter(def, typed: (found.op?.rawValue ?? "") + jsTrim(found.value), today: today))
        }
        return tags.isEmpty ? (jsTrim(q), tags) : (text.joined(separator: " "), tags)
    }

    /// A word that is `name:value`, either side in double quotes, a
    /// comparison before the value:
    /// `/^(?:"([^"]+)"|([^\s:"]+)):(<=|>=|!=|<|>)?(?:"([^"]+)"|([^\s"]+))$/`.
    private static func token(_ word: String) -> (name: String, op: TagCompare?, value: String)? {
        let s = Scalars(word)
        var at: Int
        let name: String
        if s.first == "\"" {
            guard let close = s.find("\"", from: 1), close > 1 else { return nil }
            name = s.string(1, close)
            at = close + 1
        } else {
            at = 0
            while at < s.count, !isSpace(s[at]), s[at] != ":", s[at] != "\"" { at += 1 }
            guard at > 0 else { return nil }
            name = s.string(0, at)
        }
        guard at < s.count, s[at] == ":" else { return nil }
        at += 1
        // The comparison, longest first; the regex gives it back when the
        // value after it can't match without it (`status:<` is no token).
        let rest = s.string(at)
        let ops = TagCompare.allCases.sorted { $0.rawValue.count > $1.rawValue.count }.filter { rest.hasPrefix($0.rawValue) }
        for op in ops + [nil] {
            if let value = tokenValue(s, from: at + (op?.rawValue.unicodeScalars.count ?? 0)) { return (name, op, value) }
        }
        return nil
    }

    /// The value of a token from `at` to its end: one in double quotes, or
    /// a run of anything but spaces and quotes.
    private static func tokenValue(_ s: Scalars, from at: Int) -> String? {
        if at < s.count, s[at] == "\"" {
            guard let close = s.find("\"", from: at + 1), close > at + 1, close == s.count - 1 else { return nil }
            return s.string(at + 1, close)
        }
        guard at < s.count, !(at..<s.count).contains(where: { isSpace(s[$0]) || s[$0] == "\"" }) else { return nil }
        return s.string(at)
    }

    /// Whether a document has the tags a search asks for: its text's lines
    /// (none for a document with no markdown), and for the four automatic
    /// tags its `facts`, which a document whose making nobody recorded has
    /// none of. `records`: the person records of its sidecar, which a filter
    /// of a person reads.
    public static func matches(_ text: String, _ filters: [TagFilter], records: [PersonRecord] = [], facts: DocFacts? = nil) -> Bool {
        if filters.isEmpty { return true }
        let lines = keyedLines(text)
        let filed = filedPeople(records)
        return filters.allSatisfy { filter in
            if autoKind(named: filter.name) != nil { return factsHold(facts, filter) }
            let held = lines.first(where: { same($0.key, filter.name) })?.value
            return valueHolds(held, filter, member: held.flatMap { filed[Mentions.fold($0)] })
        }
    }

    /* ---------- The automatic tags ----------
       Every document's four, from the file list: never a line, never
       written. A file's row says when it was made and by whom (`made`,
       `madeBy`, kept by the domain from its first write) and when its text
       last changed and by whom (`mtime`, `by`; a rename or a move is no
       change). A document is its markdown and its html: made when the first
       of them was, changed when the last was. Held to
       verify-harness/tags-fixture.json with src/tags.ts and the engine:
       change all three. */

    /// A document's facts from its files: made by whoever made the first of
    /// them, changed by whoever changed the last; of two at once, the first.
    public static func factsOf(_ files: [FileFacts]) -> DocFacts {
        var made: FileFacts?
        var changed: FileFacts?
        for f in files {
            if let at = f.made, made.map({ at < $0.made! }) ?? true { made = f }
            if let at = f.mtime, changed.map({ at > $0.mtime! }) ?? true { changed = f }
        }
        return DocFacts(created: made?.made, createdBy: made?.madeBy, edited: changed?.mtime, editedBy: changed?.by)
    }

    /// Whether a document's facts hold a filter of an automatic tag. Created
    /// and Edited compare a time with the whole day the filter names, where
    /// its asker is (`span`); Created by and Edited by are a person, held as
    /// a filter of a person tag holds a line.
    public static func factsHold(_ facts: DocFacts?, _ f: TagFilter) -> Bool {
        guard let kind = autoKind(named: f.name), let facts else { return false }
        if kind == .createdBy || kind == .editedBy {
            let by = kind == .createdBy ? facts.createdBy : facts.editedBy
            return valueHolds(by, f, member: by)
        }
        guard let at = kind == .created ? facts.created : facts.edited else { return false }
        guard f.value != nil else { return f.op == nil }
        guard let span = f.span else { return false }
        switch f.op {
        case nil: return at >= span.start && at < span.next
        case .other: return at < span.start || at >= span.next
        case .before: return at < span.start
        case .notAfter: return at < span.next
        case .after: return at >= span.next
        case .notBefore: return at >= span.start
        }
    }

    /// The filters with the span of each day Created or Edited is compared
    /// with: `spanOf` says when a day begins and the next does where the
    /// asker is. A value that is no day gets none, and finds nothing.
    public static func withSpans(_ filters: [TagFilter], spanOf: (Day) -> DaySpan) -> [TagFilter] {
        filters.map { f in
            let kind = autoKind(named: f.name)
            guard kind == .created || kind == .edited, let value = f.value, let day = Dates.day(iso: value) else { return f }
            return TagFilter(name: f.name, value: value, op: f.op, person: f.person, span: spanOf(day))
        }
    }

    /// When a day begins and the next does on this device's clock, in ms.
    public static func localSpan(_ day: Day, calendar: Calendar = .current) -> DaySpan {
        let start = calendar.date(from: DateComponents(year: day.year, month: day.month, day: day.day)) ?? .distantPast
        let next = calendar.date(byAdding: .day, value: 1, to: start) ?? start
        let ms = { (d: Date) in Int64((d.timeIntervalSince1970 * 1000).rounded()) }
        return DaySpan(start: ms(start), next: ms(next))
    }

    /* ---------- People in tags ----------
       A person tag's line holds a name and nothing else, `owner: Maya Chen`:
       who it means is the note's person record for that name, the one a
       mention of them has (Mentions.swift). A save keeps the record as it
       keeps a mention's (`personTagMentions`). Held to
       verify-harness/tags-fixture.json with src/tags.ts: change both. */

    /// The note's person tags that hold a name, in the list's order: the
    /// tag, as the list spells its name, and the name.
    public static func personLines(_ text: String, list: [TagDef]) -> [(tag: String, name: String)] {
        noteTags(text, list: list.filter { $0.kind == .person }).map { ($0.name, $0.value) }
    }

    /// What a save hands `Mentions.forSidecar` beside a document's
    /// comments: each person tag's name, as a mention of it, so the sidecar
    /// keeps the record that name is filed under, or makes one for a name
    /// exactly one person here has.
    public static func personTagMentions(_ text: String, list: [TagDef]) -> [String] {
        personLines(text, list: list).map { "@\($0.name)" }
    }

    /// Records by the name they are filed under; of two for one name, the
    /// first.
    static func filedPeople(_ records: [PersonRecord]) -> [String: String] {
        var filed: [String: String] = [:]
        for r in records where filed[r.id.string] == nil { filed[r.id.string] = r.member.string }
        return filed
    }

    /// Whom a note's person tags name: each tag, as the list spells it, to
    /// the member id of the record its name is filed under. A name no
    /// record holds names nobody.
    public static func taggedPeople(_ text: String, list: [TagDef], records: [PersonRecord]) -> [String: String] {
        let filed = filedPeople(records)
        var out: [String: String] = [:]
        for line in personLines(text, list: list) {
            if let member = filed[Mentions.fold(line.name)] { out[line.tag] = member }
        }
        return out
    }

    /// The filters with whom each of a person tag asks for: `me`, whatever
    /// its case, is the asker (`me`, nil when there is none); a name is the
    /// person who has it, when exactly one person here does, somebody
    /// removed counted, since their name still filters. The value is then
    /// spelled as that person's name is. Any other is left to be held to
    /// its words. Created by and Edited by are asked the same, and can also
    /// name one of `bots`, the agents and the integrations, which make and
    /// change documents and are put in no tag.
    public static func personFilters(
        _ filters: [TagFilter], list: [TagDef], people: [MentionPerson], me: MentionPerson?, bots: [MentionPerson] = []
    ) -> [TagFilter] {
        filters.map { f in
            guard let value = f.value, let kind = tagNamed(f.name, list: list)?.kind,
                  kind == .person || kind == .createdBy || kind == .editedBy
            else { return f }
            let key = Mentions.fold(value)
            let among = kind == .person ? people : people + bots
            let named: [MentionPerson]
            if key == "me", let me { named = [me] } else { named = among.filter { Mentions.fold($0.name) == key } }
            guard named.count == 1 else { return f }
            return TagFilter(name: f.name, value: named[0].name, op: f.op, person: named[0].id, span: f.span)
        }
    }
}

/* ---------- JavaScript's whitespace, and text as scalars ---------- */

/// What JavaScript's `\s` and `trim` take for a space.
private func isSpace(_ c: Unicode.Scalar) -> Bool {
    c == "\u{FEFF}" || (c.properties.isWhitespace && c != "\u{85}")
}

private func jsTrimEnd(_ s: String) -> String {
    let scalars = Array(s.unicodeScalars)
    var end = scalars.count
    while end > 0, isSpace(scalars[end - 1]) { end -= 1 }
    return end == scalars.count ? s : String(String.UnicodeScalarView(scalars[..<end]))
}

private func jsTrim(_ s: String) -> String {
    let scalars = Array(s.unicodeScalars)
    var start = 0
    var end = scalars.count
    while start < end, isSpace(scalars[start]) { start += 1 }
    while end > start, isSpace(scalars[end - 1]) { end -= 1 }
    return start == 0 && end == scalars.count ? s : String(String.UnicodeScalarView(scalars[start..<end]))
}

/// A text as its unicode scalars, read and cut by offset.
private struct Scalars {
    let text: String
    private let scalars: [Unicode.Scalar]

    init(_ text: String) {
        self.text = text
        scalars = Array(text.unicodeScalars)
    }

    var count: Int { scalars.count }
    var first: Unicode.Scalar? { scalars.first }
    var last: Unicode.Scalar? { scalars.last }
    subscript(_ i: Int) -> Unicode.Scalar { scalars[i] }

    func find(_ c: Unicode.Scalar, from: Int = 0) -> Int? {
        var i = from
        while i < scalars.count {
            if scalars[i] == c { return i }
            i += 1
        }
        return nil
    }

    /// The last `c` at or before `through`.
    func findBackward(_ c: Unicode.Scalar, through: Int) -> Int? {
        var i = min(through, scalars.count - 1)
        while i >= 0 {
            if scalars[i] == c { return i }
            i -= 1
        }
        return nil
    }

    func string(_ from: Int, _ to: Int? = nil) -> String {
        let end = min(to ?? scalars.count, scalars.count)
        guard from < end else { return "" }
        return String(String.UnicodeScalarView(scalars[from..<end]))
    }
}

// People mentioned in a document, as the reader shows them and as this
// iPhone files them for the comments it writes.
//
// A mention is an `@` and a person's name, in a note's text or in a comment
// on it: `@Maya Chen`. Whom it means is a `person` record in the document's
// sidecar (MetaFile.swift), filed under the name the text says, folded: the
// text says it, and the record only finds the person again after a rename,
// or when a second person takes the name. No member id is ever in the text.
//
// A port of src/docPeople.ts (`foldName`, `uniqueNames`, `standsApart`,
// `mentionsIn`, `peopleForSidecar`, `namesMeant`, `shownPerson`,
// `mentionParts`, `peopleFor` and the two notices): change both;
// verify-harness/people-fixture.json holds them to it. What a save of a
// note's text writes (`peopleToSave`) is the editor's page's alone
// (src/ios-editor/), so it has no port here.

import Foundation

/// A person of the workspace, as its directory lists them. `gone`: removed,
/// still the name on what they wrote, offered nowhere. An agent is one of
/// these only where it is asked for as an agent (Comments/DocAgents.swift).
public struct MentionPerson: Equatable, Hashable, Identifiable, Sendable {
    public let id: String
    public let name: String
    public let gone: Bool

    public init(id: String, name: String, gone: Bool = false) {
        self.id = id
        self.name = name
        self.gone = gone
    }
}

/// A mention found in text: where its `@` is and where its name ends, in
/// UTF-16 units as JavaScript counts them, and the name it says, folded.
public struct FoundMention: Equatable, Sendable {
    public let at: Int
    public let end: Int
    public let name: String
}

/// A run of text as its mentions show: the text between them, each mention
/// with its person's name now, and in a comment each tag of an agent of the
/// reader's own.
public enum MentionPart: Equatable, Sendable {
    case text(String)
    case person(member: String, name: String, gone: Bool)
    case agent(id: String, name: String)
}

public enum Mentions {
    /* ---------- Names ---------- */

    private static func isSpace(_ scalar: Unicode.Scalar) -> Bool {
        scalar.value <= 0xFFFF && JSText.isSpace(UInt16(scalar.value))
    }

    /// A name as a record is filed under it, and as two names are compared:
    /// its ends trimmed, each run of spaces one space, and each character
    /// in lower case on its own, never by its neighbours.
    public static func fold(_ name: String) -> String {
        var out = String.UnicodeScalarView()
        var spaced = false
        for scalar in name.unicodeScalars {
            if isSpace(scalar) {
                spaced = !out.isEmpty
                continue
            }
            if spaced {
                out.append(" ")
                spaced = false
            }
            out.append(contentsOf: scalar.properties.lowercaseMapping.unicodeScalars)
        }
        return String(out)
    }

    /// Names with what each means, in the order they were first given, told
    /// apart as JavaScript tells strings apart: by their code units.
    struct Names {
        private(set) var keys: [JSString] = []
        private var held: [JSString: String] = [:]

        subscript(key: JSString) -> String? { held[key] }
        func has(_ key: JSString) -> Bool { held[key] != nil }

        /// `Map.set`: a new name goes last, one there already keeps its place.
        mutating func set(_ key: JSString, _ member: String) {
            if held[key] == nil { keys.append(key) }
            held[key] = member
        }

        var records: [PersonRecord] { keys.map { PersonRecord(id: $0, member: JSString(held[$0] ?? "")) } }
    }

    /// The people a name typed by hand can mean: each folded name exactly
    /// one person here has, nobody removed counted.
    static func uniqueNames(_ people: [MentionPerson]) -> Names {
        var order: [JSString] = []
        var found: [JSString: MentionPerson?] = [:]
        for person in people where !person.gone {
            let key = JSString(fold(person.name))
            if key.isEmpty { continue }
            if found[key] == nil {
                order.append(key)
                found[key] = .some(person)
            } else {
                found[key] = .some(nil)
            }
        }
        var out = Names()
        for key in order {
            if let person = found[key] ?? nil { out.set(key, person.id) }
        }
        return out
    }

    /* ---------- Finding mentions in text ---------- */

    private static func category(_ scalar: Unicode.Scalar, _ wanted: Set<Unicode.GeneralCategory>) -> Bool {
        wanted.contains(scalar.properties.generalCategory)
    }

    private static let punctuationAndSymbols: Set<Unicode.GeneralCategory> = [
        .connectorPunctuation, .dashPunctuation, .openPunctuation, .closePunctuation, .initialPunctuation, .finalPunctuation,
        .otherPunctuation, .mathSymbol, .currencySymbol, .modifierSymbol, .otherSymbol,
    ]
    private static let lettersAndNumbers: Set<Unicode.GeneralCategory> = [
        .uppercaseLetter, .lowercaseLetter, .titlecaseLetter, .modifierLetter, .otherLetter, .decimalNumber, .letterNumber, .otherNumber,
    ]

    /// What an `@` may follow: a space, punctuation or a symbol.
    private static func opens(_ scalar: Unicode.Scalar) -> Bool { isSpace(scalar) || category(scalar, punctuationAndSymbols) }
    /// What a name may not run into: a letter or a digit.
    private static func word(_ scalar: Unicode.Scalar) -> Bool { category(scalar, lettersAndNumbers) }
    /// A space inside a name, as text may write it. Never a line's end.
    private static func gap(_ scalar: Unicode.Scalar) -> Bool { scalar == " " || scalar == "\t" || scalar == "\u{A0}" }
    /// What a backslash escapes in markdown: ASCII punctuation.
    private static func escapable(_ scalar: Unicode.Scalar) -> Bool {
        switch scalar.value {
        case 0x21...0x2F, 0x3A...0x40, 0x5B...0x60, 0x7B...0x7E: return true
        default: return false
        }
    }

    /// Whether an `@` at `at` of `text`, in UTF-16 units, stands apart from
    /// what is before it: at the start, or after a space, punctuation or a
    /// symbol, never inside a word (an email address stays one). The
    /// character before is read whole, both halves of a pair. The `@` list
    /// opens by this rule too (`AtList.opens`).
    public static func standsApart(_ text: String, at: Int) -> Bool {
        guard at > 0 else { return true }
        let units = Array(text.utf16)
        guard at <= units.count else { return false }
        let low = units[at - 1]
        if UTF16.isTrailSurrogate(low), at > 1, UTF16.isLeadSurrogate(units[at - 2]) {
            let value = 0x10000 + ((UInt32(units[at - 2]) - 0xD800) << 10) + (UInt32(low) - 0xDC00)
            return Unicode.Scalar(value).map(opens) ?? false
        }
        return Unicode.Scalar(low).map(opens) ?? false
    }

    /// Whether an `@` at `at` can start a mention: one that stands apart. A
    /// backslash before it is its escape.
    private static func opensAfter(_ text: [Unicode.Scalar], _ at: Int) -> Bool {
        var before = at - 1
        if before >= 0, text[before] == "\\" { before -= 1 }
        return before < 0 || opens(text[before])
    }

    /// Where the folded `name` ends when the text says it from `from`; nil
    /// when it does not, or runs on into a letter or a digit.
    private static func nameEnd(_ text: [Unicode.Scalar], _ from: Int, _ name: [Unicode.Scalar]) -> Int? {
        var i = from
        var j = 0
        while j < name.count {
            if name[j] == " " {
                var k = i
                while k < text.count, gap(text[k]) { k += 1 }
                if k == i { return nil }
                i = k
                j += 1
                continue
            }
            if i + 1 < text.count, text[i] == "\\", escapable(text[i + 1]) { i += 1 }
            guard i < text.count else { return nil }
            let low = Array(text[i].properties.lowercaseMapping.unicodeScalars)
            guard j + low.count <= name.count, Array(name[j..<(j + low.count)]) == low else { return nil }
            i += 1
            j += low.count
        }
        return i < text.count && word(text[i]) ? nil : i
    }

    /// The mentions `text` makes of `names` (folded): an `@` at the start
    /// or after a space or punctuation, then one of the names in any case,
    /// then the end or anything but a letter or a digit. Where two names
    /// fit, the longer is the one meant. A backslash before punctuation is
    /// markdown's escape and is read past, so a name is found as a note's
    /// file writes it.
    public static func find(in text: String, names: [String]) -> [FoundMention] {
        find(in: text, names: names.map { JSString($0) }).map { FoundMention(at: $0.at, end: $0.end, name: $0.name.string) }
    }

    static func find(in text: String, names: [JSString]) -> [(at: Int, end: Int, name: JSString)] {
        var seen = Set<JSString>()
        let longestFirst = names.filter { !$0.isEmpty && seen.insert($0).inserted }.sorted { a, b in
            a.units.count != b.units.count ? a.units.count > b.units.count : JSText.less(a.units, b.units)
        }
        guard !longestFirst.isEmpty, text.unicodeScalars.contains("@") else { return [] }
        let scalars = Array(text.unicodeScalars)
        // Where each scalar starts, in UTF-16 units.
        var offsets = [0]
        offsets.reserveCapacity(scalars.count + 1)
        for scalar in scalars { offsets.append(offsets[offsets.count - 1] + scalar.utf16.count) }
        let wanted = longestFirst.map { (name: $0, scalars: Array($0.string.unicodeScalars)) }
        var out: [(at: Int, end: Int, name: JSString)] = []
        var i = 0
        while i < scalars.count {
            guard scalars[i] == "@" else {
                i += 1
                continue
            }
            let at = i
            i += 1
            guard opensAfter(scalars, at) else { continue }
            for candidate in wanted {
                guard let end = nameEnd(scalars, at + 1, candidate.scalars) else { continue }
                out.append((offsets[at], offsets[end], candidate.name))
                i = end
                break
            }
        }
        return out
    }

    /* ---------- The records a sidecar holds ---------- */

    /// The person records a document's sidecar is to hold: the ones its
    /// text uses (`note`, as its editor said them) and one for each name a
    /// comment on it mentions (`bodies`), found by the record there is
    /// (`records`), else by a name exactly one person here has. A comment
    /// keeps the words it was written with, so its record stays under them
    /// through a rename.
    ///
    /// `note` nil is a write that is not of the text (a comment alone
    /// changed): every record there is stays, since nothing here says which
    /// the text uses.
    public static func forSidecar(note: [PersonRecord]?, bodies: [String], records: [PersonRecord], people: [MentionPerson]) -> [PersonRecord] {
        var kept = Names()
        for record in note ?? records where !kept.has(record.id) { kept.set(record.id, record.member.string) }
        var filed = Names()
        for record in records { filed.set(record.id, record.member.string) }
        let unique = uniqueNames(people)
        let names = kept.keys + filed.keys + unique.keys
        for body in bodies {
            for found in find(in: body, names: names) where !kept.has(found.name) {
                if let member = filed[found.name] ?? unique[found.name] { kept.set(found.name, member) }
            }
        }
        return kept.records.sorted { JSText.less($0.id.units, $1.id.units) }
    }

    /* ---------- A mention on screen ---------- */

    /// The names a document's mentions are found by, each with whom it
    /// means: its records, then every name exactly one person here has.
    static func namesMeant(_ records: [PersonRecord], _ people: [MentionPerson]) -> Names {
        var out = Names()
        for record in records { out.set(record.id, record.member.string) }
        let unique = uniqueNames(people)
        for key in unique.keys where !out.has(key) { out.set(key, unique[key] ?? "") }
        return out
    }

    /// What a mention of `member`, written as `name`, shows: the person's
    /// name now, and whether they were removed (their pill is grey).
    /// Somebody the directory does not list yet shows as written.
    public static func shown(_ member: String, written name: String, people: [MentionPerson]) -> (name: String, gone: Bool) {
        let person = people.first { $0.id == member }
        return (person.map(\.name).flatMap { $0.isEmpty ? nil : $0 } ?? name, person?.gone == true)
    }

    /// A run of text as its mentions show: what a comment's body, and a
    /// run of a note's text, is drawn from. `agents`: the reader's own that
    /// a tag in it calls; a name a person has too is the person's.
    public static func parts(
        of text: String, records: [PersonRecord], people: [MentionPerson], agents: [MentionPerson] = []
    ) -> [MentionPart] {
        parts(of: text, meant: namesMeant(records, people), people: people, agents: agents)
    }

    private static func parts(of text: String, meant: Names, people: [MentionPerson], agents: [MentionPerson] = []) -> [MentionPart] {
        let units = Array(text.utf16)
        func slice(_ from: Int, _ to: Int) -> String { String(decoding: units[from..<to], as: UTF16.self) }
        let called = Dictionary(agents.map { (JSString(fold($0.name)), $0) }) { _, last in last }
        var parts: [MentionPart] = []
        var from = 0
        for found in find(in: text, names: meant.keys + Array(called.keys)) {
            if found.at > from { parts.append(.text(slice(from, found.at))) }
            if let member = meant[found.name] {
                let now = shown(member, written: slice(found.at + 1, found.end), people: people)
                parts.append(.person(member: member, name: now.name, gone: now.gone))
            } else if let agent = called[found.name] {
                parts.append(.agent(id: agent.id, name: agent.name))
            }
            from = found.end
        }
        if from < units.count { parts.append(.text(slice(from, units.count))) }
        return parts
    }

    /// The note as the reader shows it: each run of its text that mentions
    /// somebody split around a pill for them. Never in code, or in a link's
    /// words, where the editor reads none either (`readPeople`,
    /// src/personNode.ts).
    public static func resolving(_ document: MarkdownDocument, records: [PersonRecord], people: [MentionPerson]) -> MarkdownDocument {
        let meant = namesMeant(records, people)
        guard !meant.keys.isEmpty else { return document }
        func inline(_ nodes: [Inline]) -> [Inline] {
            nodes.flatMap { node -> [Inline] in
                switch node {
                case .text(let text):
                    guard text.unicodeScalars.contains("@") else { return [node] }
                    return parts(of: text, meant: meant, people: people).map { part in
                        switch part {
                        case .text(let words): return .text(words)
                        case .person(_, let name, let gone): return .person(name: name, gone: gone)
                        // A note's text tags no agent, so it is handed none.
                        case .agent(_, let name): return .text("@" + name)
                        }
                    }
                case .emphasis(let c): return [.emphasis(inline(c))]
                case .strong(let c): return [.strong(inline(c))]
                case .strikethrough(let c): return [.strikethrough(inline(c))]
                case .highlight(let thread, let c): return [.highlight(thread: thread, children: inline(c))]
                case .code, .link, .closedLink, .image, .person, .lineBreak: return [node]
                }
            }
        }
        func blocks(_ nodes: [BlockNode]) -> [BlockNode] {
            nodes.map { node in
                let block: Block
                switch node.block {
                case .heading(let level, let content): block = .heading(level: level, content: inline(content))
                case .paragraph(let content): block = .paragraph(inline(content))
                case .blockquote(let inner): block = .blockquote(blocks(inner))
                case .callout(let kind, let inner): block = .callout(kind: kind, blocks: blocks(inner))
                case .list(let list):
                    block = .list(ListBlock(
                        ordered: list.ordered, start: list.start, tight: list.tight,
                        items: list.items.map { ListItem(line: $0.line, task: $0.task, blocks: blocks($0.blocks)) }
                    ))
                case .table(let table):
                    block = .table(table.mapping(inline))
                case .code, .image, .driveEmbed, .html, .thematicBreak:
                    return node
                }
                return BlockNode(id: node.id, line: node.line, block: block)
            }
        }
        return MarkdownDocument(frontmatter: document.frontmatter, blocks: blocks(document.blocks))
    }

    /* ---------- The list `@` opens ---------- */

    /// Whether `person` can open a note whose readers are `readers`: their
    /// member ids, nil when everyone in the workspace can (Library).
    public static func canOpen(_ person: MentionPerson, readers: Set<String>?) -> Bool {
        readers?.contains(person.id) ?? true
    }

    private static let wordBreaks = Set(Array("-_.,;:()[]".unicodeScalars))

    /// The people the list offers for `query`: those who can open the note
    /// first, then everyone else; within each, names that start with it,
    /// then a word of the name that does, then names that hold it, in the
    /// order of the alphabet. Never somebody removed.
    public static func offered(for query: String, people: [MentionPerson], readers: Set<String>?) -> [(person: MentionPerson, opens: Bool)] {
        let q = Array(fold(query).utf16)
        func starts(_ name: [UInt16]) -> Bool { name.count >= q.count && Array(name[0..<q.count]) == q }
        func holds(_ name: [UInt16]) -> Bool {
            guard !q.isEmpty, name.count >= q.count else { return q.isEmpty }
            return (0...(name.count - q.count)).contains { Array(name[$0..<($0 + q.count)]) == q }
        }
        func tier(_ folded: String) -> Int {
            let name = Array(folded.utf16)
            if q.isEmpty || starts(name) { return 0 }
            let words = folded.unicodeScalars.split { isSpace($0) || wordBreaks.contains($0) }
            if words.contains(where: { starts(Array(String(String.UnicodeScalarView($0)).utf16)) }) { return 1 }
            return holds(name) ? 2 : -1
        }
        return people
            .filter { !$0.gone }
            .map { (person: $0, opens: canOpen($0, readers: readers), n: fold($0.name)) }
            .map { (person: $0.person, opens: $0.opens, n: Array($0.n.utf16), t: tier($0.n)) }
            .filter { !$0.n.isEmpty && $0.t >= 0 }
            .sorted { a, b in
                if a.opens != b.opens { return a.opens }
                if a.t != b.t { return a.t < b.t }
                if a.n != b.n { return JSText.less(a.n, b.n) }
                return JSText.less(Array(a.person.id.utf16), Array(b.person.id.utf16))
            }
            .map { (person: $0.person, opens: $0.opens) }
    }

    /// What picking somebody who cannot open the note tells the author. The
    /// mention is written either way; until the note is shared with them
    /// they are told nothing.
    public static func cannotOpenNotice(_ person: MentionPerson) -> String { "\(person.name) can't open this. Share it?" }

    /// What picking a second person of a name the document already mentions
    /// tells the author: a document tells one person of a name.
    public static func sameNameNotice(_ person: MentionPerson) -> String {
        "This already mentions another \(person.name). A mention goes by its name, so this one means them too."
    }
}

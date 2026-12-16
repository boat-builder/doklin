// A document's meta file, `<stem>.meta.jsonl`, beside its markdown and its
// html: a header line, then one record per line —
//
//   {"t":"mthread","id",…,"comments"}            a markdown thread's entries;
//                                                its marker is in the markdown
//   {"t":"hthread","id","anchor","comments"}     an html thread, wholly here
//   {"t":"tcols","id","cols"}                    a table's column widths
//   {"t":"link","id","file"}                     the file a link to another
//                                                document means, by the
//                                                link's destination
//   {"t":"person","id","member"}                 the person a mention means,
//                                                by the name it says, folded
//   anything else                                kept as it is
//
// One record a line, sorted, keys in a fixed order: two devices holding the
// same records write the same bytes, and sync merges the file by its
// records (engine/src/sidecar.rs) — which is why what a record says is kept
// as `JSString`s. A port of src/metaFile.ts — change both;
// verify-harness/comments-fixture.json holds them to it.

import Foundation

public struct MdThread: Equatable, Sendable {
    public var id: JSString
    public var comments: [CommentEntry]
}

/// Where an html thread is (`HtmlAnchor`, src/htmlComments.ts). `path`,
/// `tag` and `text` are its part: a path of selectors from the top (a hint
/// only), the part's tag, and the start of what it says — a picture's alt
/// text, else its file name.
public struct HtmlAnchor: Equatable, Sendable {
    public var path: JSString
    public var tag: JSString
    public var text: JSString
    /// The ids of the part and of everything around it, nearest first.
    public var ids: [JSString] = []
    /// A thread on words has them here, and its part is then the smallest
    /// one holding all of them. Empty is a thread on the part.
    public var quote: JSString = ""
    /// The text either side of the words.
    public var prefix: JSString = ""
    public var suffix: JSString = ""
}

public struct HtmlThread: Equatable, Sendable {
    public var id: JSString
    public var anchor: HtmlAnchor
    public var comments: [CommentEntry]
}

/// The widths of a table's columns, in points, a column at a place: 0 is a
/// column with no width of its own, as wide as what it holds. `id` says
/// which table of the note they are (`TableWidths.id`).
public struct TableCols: Equatable, Sendable {
    public var id: JSString
    public var cols: [Double]

    public init(id: JSString, cols: [Double]) {
        self.id = id
        self.cols = cols
    }
}

/// The file a link to another document means: `id` is the link's
/// destination as the note writes it (`DocLinks.key`), `file` the file's id.
public struct LinkRecord: Equatable, Sendable {
    public var id: JSString
    public var file: JSString

    public init(id: JSString, file: JSString) {
        self.id = id
        self.file = file
    }
}

/// Whom a mention means: `id` is the name the document says after an `@`,
/// folded, `member` that person's member id.
public struct PersonRecord: Equatable, Sendable {
    public var id: JSString
    public var member: JSString

    public init(id: JSString, member: JSString) {
        self.id = id
        self.member = member
    }
}

/// A record of a kind this version does not know, kept line for line.
struct ForeignRecord: Equatable, Sendable {
    var t: JSString
    var sortId: JSString
    var raw: String
}

public struct EntityMeta: Equatable, Sendable {
    public var mthreads: [MdThread] = []
    public var hthreads: [HtmlThread] = []
    public var tcols: [TableCols] = []
    public var links: [LinkRecord] = []
    public var people: [PersonRecord] = []
    var foreign: [ForeignRecord] = []

    public init() {}

    /// What every comment on the document says, a markdown thread's first:
    /// where its mentions and its links are read (`Mentions.forSidecar`,
    /// `DocLinks.forSidecar`).
    public var bodies: [String] {
        (mthreads.flatMap(\.comments) + hthreads.flatMap(\.comments)).map(\.body.string)
    }

    /// Nothing worth a file.
    public var isEmpty: Bool {
        mthreads.isEmpty && hthreads.isEmpty && tcols.isEmpty && links.isEmpty && people.isEmpty && foreign.isEmpty
    }
}

public enum MetaFile {
    static let header = "{\"doklin\":\"meta\",\"v\":1}"

    private static let markdownExtension = try! NSRegularExpression(pattern: "\\.(md|markdown|mdown|mkd)\\z", options: .caseInsensitive)
    private static let htmlExtension = try! NSRegularExpression(pattern: "\\.html\\z", options: .caseInsensitive)

    /// A document's path without its markdown extension, then without its
    /// html one: the stem its files share, and its meta file's name
    /// (`DocLinks.metaFile`).
    static func stem(of path: String) -> String {
        func strip(_ pattern: NSRegularExpression, _ text: String) -> String {
            pattern.stringByReplacingMatches(in: text, range: NSRange(location: 0, length: (text as NSString).length), withTemplate: "")
        }
        return strip(htmlExtension, strip(markdownExtension, path))
    }

    /* ---------- Reading and writing ---------- */

    private static func entry(_ value: JSValue) -> CommentEntry? {
        guard case .object = value, let author = value["author"]?.string, let at = value["at"]?.number, let body = value["body"]?.string
        else { return nil }
        return CommentEntry(author: author, at: at, body: body)
    }

    private static func entries(_ value: JSValue?) -> [CommentEntry]? {
        guard let items = value?.array else { return nil }
        let read = items.compactMap(entry)
        return read.count == items.count ? read : nil
    }

    /// An anchor as it is stored, from anything that claims to be one: `ids`
    /// only when it is a list of strings with some in it, the words only
    /// when there are some, and then the text either side or nothing. Nil
    /// for what is no anchor at all. A port of `storedAnchor`
    /// (src/htmlComments.ts); the engine reads one the same way
    /// (engine/src/sidecar.rs `anchor`) — change all three.
    static func anchor(_ value: JSValue?) -> HtmlAnchor? {
        guard let value, case .object = value,
              let path = value["path"]?.string, let tag = value["tag"]?.string, let text = value["text"]?.string
        else { return nil }
        var out = HtmlAnchor(path: path, tag: tag, text: text)
        if let items = value["ids"]?.array {
            let ids = items.compactMap(\.string)
            if ids.count == items.count { out.ids = ids }
        }
        if let quote = value["quote"]?.string, !quote.isEmpty {
            out.quote = quote
            out.prefix = value["prefix"]?.string ?? ""
            out.suffix = value["suffix"]?.string ?? ""
        }
        return out
    }

    /// Every record the file holds. A line that is not one — a conflict
    /// marker, a hand edit — is passed over, never the end of the rest; a
    /// record given twice is the first valid one.
    public static func parse(_ raw: String) -> EntityMeta {
        var meta = EntityMeta()
        var seen = Set<JSString>()
        for line in JSText.lines(raw) {
            let trimmed = JSText.trim(line)
            guard !trimmed.isEmpty, let value = JSValue.parse(trimmed), value.isObjectLike else { continue }
            if value["doklin"]?.string != nil { continue }
            guard let t = value["t"]?.string, !t.isEmpty else { continue }
            let id = value["id"]?.string ?? ""
            let key = t + " " + id
            if seen.contains(key) { continue }
            switch t.string {
            case "mthread":
                guard !id.isEmpty, let comments = entries(value["comments"]) else { continue }
                seen.insert(key)
                meta.mthreads.append(MdThread(id: id, comments: comments))
            case "hthread":
                guard !id.isEmpty, let anchor = anchor(value["anchor"]), let comments = entries(value["comments"]) else { continue }
                seen.insert(key)
                meta.hthreads.append(HtmlThread(id: id, anchor: anchor, comments: comments))
            case "tcols":
                guard !id.isEmpty, let items = value["cols"]?.array, !items.isEmpty else { continue }
                let cols = items.compactMap(\.number).filter { $0.isFinite && $0 >= 0 }
                guard cols.count == items.count else { continue }
                seen.insert(key)
                meta.tcols.append(TableCols(id: id, cols: cols.map { $0.rounded(.toNearestOrAwayFromZero) }))
            case "link":
                guard !id.isEmpty, let file = value["file"]?.string, !file.isEmpty else { continue }
                seen.insert(key)
                meta.links.append(LinkRecord(id: id, file: file))
            case "person":
                guard !id.isEmpty, let member = value["member"]?.string, !member.isEmpty else { continue }
                seen.insert(key)
                meta.people.append(PersonRecord(id: id, member: member))
            default:
                seen.insert(key)
                meta.foreign.append(ForeignRecord(t: t, sortId: id, raw: trimmed))
            }
        }
        return meta
    }

    private static func json(_ entry: CommentEntry) -> JSValue {
        .object([("author", .string(entry.author)), ("at", .number(entry.at)), ("body", .string(entry.body))])
    }

    /// An anchor's keys in the order every device writes them: `ids` only
    /// when there are some, and the words only when there are some.
    private static func json(_ anchor: HtmlAnchor) -> JSValue {
        var fields: [(JSString, JSValue)] = [("path", .string(anchor.path)), ("tag", .string(anchor.tag)), ("text", .string(anchor.text))]
        if !anchor.ids.isEmpty { fields.append(("ids", .array(anchor.ids.map(JSValue.string)))) }
        if !anchor.quote.isEmpty {
            fields += [("quote", .string(anchor.quote)), ("prefix", .string(anchor.prefix)), ("suffix", .string(anchor.suffix))]
        }
        return .object(fields)
    }

    /// The file's bytes for these records: the same records, in any order,
    /// always the same bytes.
    public static func serialize(_ meta: EntityMeta) -> String {
        var rows: [(key: JSString, line: String)] = []
        for thread in meta.hthreads {
            let line = JSValue.object([
                ("t", .string("hthread")), ("id", .string(thread.id)), ("anchor", json(thread.anchor)), ("comments", .array(thread.comments.map(json))),
            ]).json
            rows.append(("hthread " + thread.id, line))
        }
        for thread in meta.mthreads {
            let line = JSValue.object([("t", .string("mthread")), ("id", .string(thread.id)), ("comments", .array(thread.comments.map(json)))]).json
            rows.append(("mthread " + thread.id, line))
        }
        for table in meta.tcols {
            let line = JSValue.object([("t", .string("tcols")), ("id", .string(table.id)), ("cols", .array(table.cols.map(JSValue.number)))]).json
            rows.append(("tcols " + table.id, line))
        }
        for link in meta.links {
            let line = JSValue.object([("t", .string("link")), ("id", .string(link.id)), ("file", .string(link.file))]).json
            rows.append(("link " + link.id, line))
        }
        for person in meta.people {
            let line = JSValue.object([("t", .string("person")), ("id", .string(person.id)), ("member", .string(person.member))]).json
            rows.append(("person " + person.id, line))
        }
        for record in meta.foreign {
            rows.append((record.t + " " + record.sortId + " " + JSString(record.raw), record.raw))
        }
        let sorted = rows.enumerated().sorted { a, b in
            if JSText.less(a.element.key.units, b.element.key.units) { return true }
            if JSText.less(b.element.key.units, a.element.key.units) { return false }
            return a.offset < b.offset
        }
        return ([header] + sorted.map(\.element.line)).joined(separator: "\n") + "\n"
    }

    /* ---------- The markdown and its records ---------- */

    private static func union(_ a: [CommentEntry], _ b: [CommentEntry]) -> [CommentEntry] {
        let have = Set(a.map(\.identity))
        let extra = b.enumerated().filter { !have.contains($0.element.identity) }
            .sorted { $0.element.at == $1.element.at ? $0.offset < $1.offset : $0.element.at < $1.element.at }
            .map(\.element)
        return a + extra
    }

    /// FNV-1a over UTF-16 code units, 32 bits.
    private static func fnv1a(_ units: [UInt16], seed: UInt32) -> UInt32 {
        var hash = seed
        for unit in units {
            hash ^= UInt32(unit)
            hash = hash &* 0x0100_0193
        }
        return hash
    }

    /// An id made from what a thread is, so two devices give the same
    /// thread the same id; `index` keeps two identical threads apart.
    public static func deriveId(_ material: JSString, _ index: Int) -> String {
        let units = Array("\(index) ".utf16) + material.units
        let id = String(fnv1a(units, seed: 0x811C_9DC5), radix: 36) + String(fnv1a(units, seed: 0x0123_4567), radix: 36)
        return String((id + "000000").prefix(8))
    }

    /// The markdown as the Mac's editor reads it: each thread's entries put
    /// back on the first run of its words. A marker whose id has no record
    /// stays as it is; a record with no marker is an orphan, kept.
    public static func expand(_ md: JSString, _ mthreads: [MdThread]) -> (md: JSString, orphanIds: [JSString]) {
        var bodies: [JSString: [CommentEntry]] = [:]
        // `new Map(…)`: a later record of one id replaces an earlier one.
        for thread in mthreads { bodies[thread.id] = thread.comments }
        var rooted = Set<JSString>()
        let out = CriticMarkup.replacingBlocks(in: md) { block in
            switch CriticMarkup.parseSpans(block.spans) {
            case .ref(let id):
                let key = JSString(id)
                if !rooted.contains(key), let meta = bodies[key], !meta.isEmpty {
                    rooted.insert(key)
                    return "{==" + block.anchor + "==}" + CriticMarkup.formatThreadSpans(id: id, comments: meta)
                }
                return block.whole
            case .thread(let id?, let comments):
                let key = JSString(id)
                if rooted.contains(key) { return block.whole }
                rooted.insert(key)
                if let meta = bodies[key], !meta.isEmpty {
                    return "{==" + block.anchor + "==}" + CriticMarkup.formatThreadSpans(id: id, comments: union(comments, meta))
                }
                return block.whole
            case .thread(nil, _):
                return block.whole
            }
        }
        return (out, mthreads.filter { !rooted.contains($0.id) }.map(\.id))
    }

    /// Every thread id a marker in the markdown names.
    public static func markerIds(_ md: JSString) -> Set<String> {
        Set(CriticMarkup.blocks(in: md).compactMap { CriticMarkup.parseSpans($0.spans).id })
    }

    /// The markdown as it goes on disk: every marker bare, each thread's
    /// entries out into a record — the first run's, when a thread's words
    /// span blocks. A thread with no id gets one made from what it is.
    public static func extract(_ fullMd: JSString) -> (md: JSString, mthreads: [MdThread]) {
        var reserved = markerIds(fullMd)
        var records: [MdThread] = []
        var seen = Set<String>()
        var made = 0
        let md = CriticMarkup.replacingBlocks(in: fullMd) { block in
            let parsed = CriticMarkup.parseSpans(block.spans)
            guard case .thread(let named, let comments) = parsed else { return block.whole }
            var id = named ?? ""
            if named == nil {
                repeat {
                    id = deriveId(block.anchor + " " + block.spans, made)
                    made += 1
                } while reserved.contains(id)
                reserved.insert(id)
            }
            if !seen.contains(id) {
                seen.insert(id)
                if !comments.isEmpty { records.append(MdThread(id: JSString(id), comments: comments)) }
            }
            return "{==" + block.anchor + JSString("==}{>>#\(id)<<}")
        }
        return (md, records)
    }

    /// A document's files as the Mac's opening (`expand`) and saving
    /// (`extract`) leave them: bare markers in the markdown, every entry in
    /// a record, and the records whose markers are gone kept. Running it
    /// again changes nothing. `md` nil is a page with no markdown, whose
    /// records are left alone.
    /// What a save that changes a note's links and its mentions writes to
    /// its sidecar, as it is on disk (`onDisk`, nil: it has none): first
    /// what it holds while the text is written (the new records and the old
    /// ones the new drop), then, once the text is down, the new records
    /// alone. Everything else in it is kept as it is. Nil where nothing is
    /// to be written. The Mac's save does the same (`sidecarWhileWriting`,
    /// src/metaFile.ts).
    ///
    /// `links` and `people` are the records the text uses; the sidecar
    /// keeps those and the ones its comments use: a link's found by the
    /// record it has, else by its path from the note at `path`, in
    /// `section`, among `documents` (`DocLinks.forSidecar`); a person's by
    /// the record it has, else by a name exactly one person of `directory`
    /// has (`Mentions.forSidecar`). A record nothing uses goes with the
    /// second write. `named` are the text's person tags, each as a mention
    /// of its name (`Tags.personTagMentions`): their records are kept as a
    /// comment's are.
    ///
    /// `tables` are the widths of the columns of the text's tables, every
    /// table that has any: the editor says all of them with every change,
    /// so a table whose header was renamed takes its widths along and one
    /// that is gone leaves none behind.
    public static func withRecords(
        _ onDisk: String?, links: [LinkRecord], people: [PersonRecord], named: [String] = [], tables: [TableCols],
        directory: [MentionPerson], from path: String, section: String?, documents: DocumentIndex?
    ) -> (whileWriting: String?, then: String?) {
        let meta = onDisk.map(parse) ?? EntityMeta()
        if onDisk == nil, links.isEmpty, people.isEmpty, named.isEmpty, tables.isEmpty { return (nil, nil) }
        var next = meta
        next.links = DocLinks.forSidecar(note: links, bodies: meta.bodies, records: meta.links, from: path, section: section, documents: documents)
        next.people = Mentions.forSidecar(note: people, bodies: meta.bodies + named, records: meta.people, people: directory)
        next.tcols = tables
        var both = next
        let kept = Set(next.links.map(\.id))
        both.links += meta.links.filter { !kept.contains($0.id) }
        let named = Set(next.people.map(\.id))
        both.people += meta.people.filter { !named.contains($0.id) }
        let sized = Set(next.tcols.map(\.id))
        both.tcols += meta.tcols.filter { !sized.contains($0.id) }
        let during = serialize(both)
        let after = serialize(next)
        return (during == onDisk ? nil : during, after == during ? nil : after)
    }

    /// What a save that is not the editor's (a tag set, a task ticked)
    /// writes to a note's sidecar (`onDisk`, nil: it has none) for its
    /// person tags, `named` as in `withRecords`, before the text: every
    /// record there is stays, since nothing here says which the text's
    /// mentions use; somebody picked for a tag (`picked`) gets theirs
    /// unless the name has one, as a comment's pick does; and a name a tag
    /// holds that exactly one person of `directory` has gets one. Nil
    /// where nothing is to be written.
    public static func withTagged(_ onDisk: String?, named: [String], picked: [PersonRecord], directory: [MentionPerson]) -> String? {
        var meta = onDisk.map(parse) ?? EntityMeta()
        var records = meta.people
        for record in picked where !records.contains(where: { $0.id == record.id }) { records.append(record) }
        meta.people = Mentions.forSidecar(note: nil, bodies: named, records: records, people: directory)
        if onDisk == nil, meta.people.isEmpty { return nil }
        let after = serialize(meta)
        return after == onDisk ? nil : after
    }

    static func roundTrip(md: JSString?, meta: EntityMeta) -> (md: JSString?, meta: EntityMeta) {
        guard let md else { return (nil, meta) }
        let expanded = expand(md, meta.mthreads)
        let extracted = extract(expanded.md)
        let orphans = Set(expanded.orphanIds)
        var out = meta
        out.mthreads = extracted.mthreads + meta.mthreads.filter { orphans.contains($0.id) }
        return (extracted.md, out)
    }
}

extension CommentEntry {
    /// Which entry this is, whatever its body says now: who wrote it and
    /// when — the same entry in two copies of a thread, and in two readings
    /// of one file.
    var identity: [UInt16] { author.units + Array("|\(JSText.number(at))".utf16) }
}

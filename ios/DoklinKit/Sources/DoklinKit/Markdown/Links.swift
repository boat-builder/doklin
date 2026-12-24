// Links from a note to other documents of the workspace, as the reader shows
// them. A note's sidecar files the id of the file each such link means (a
// `link` record, MetaFile.swift), so the link opens that file wherever it is
// now, and a link whose words are its destination's file name shows the
// file's name now. One whose file this person can't open is shown greyed,
// with its words as they were saved.
//
// A comment links a document the way a note does, `[words](destination)`
// in its words, with its record in the same sidecar; and the `@` list of a
// comment's field offers documents as the note's does.
//
// A port of src/docLinks.ts: its resolving (`linkKey`, `keyTarget`,
// `resolveLink`, `shownWords`), a Drive file's link as a note's
// destination writes it (`driveDestinationOf`, src/pageLink.ts), the
// destination a path is written as (`hrefOf`), the links in a comment's words (`linksInWords`, `wordsLink`, `wordsRecord`,
// `linksForSidecar`) and the `@` list's
// documents (`documentsFor`, `sectionName`, `whoCanOpen`, `opensForReaders`,
// `pickNotice`): change both; verify-harness/links-fixture.json holds them
// to it.

import Foundation

/// The workspace's documents as links look them up: by file id and by path.
/// An id in two sections (a move between them half done) is the shared
/// section's, else the one in the lowest section id, as every device
/// answers (`indexDocuments`).
public struct DocumentIndex: Equatable, Sendable {
    public let documents: [WorkspaceDocument]
    private let byId: [String: WorkspaceDocument]
    private let byPath: [String: WorkspaceDocument]

    public init(_ documents: [WorkspaceDocument]) {
        self.documents = documents
        var byId: [String: WorkspaceDocument] = [:]
        var byPath: [String: WorkspaceDocument] = [:]
        for document in documents {
            byPath[document.path.lowercased()] = document
            guard let id = document.fileId else { continue }
            if let held = byId[id], (held.section ?? "") <= (document.section ?? "") { continue }
            byId[id] = document
        }
        self.byId = byId
        self.byPath = byPath
    }

    public func document(id: String) -> WorkspaceDocument? { byId[id] }
    public func document(at path: String) -> WorkspaceDocument? { byPath[path.lowercased()] }

    public static func == (a: DocumentIndex, b: DocumentIndex) -> Bool { a.documents == b.documents }
}

/// What a link opens. `record`: the note files it under one, and the id
/// decides, never its path; no document is a link that opens nothing here.
/// `path`: it has none and goes by its path, as every link did before.
public enum ResolvedLink: Equatable, Sendable {
    case record(key: String, document: WorkspaceDocument?)
    case path(key: String, path: String?, document: WorkspaceDocument?)

    public var key: String {
        switch self {
        case .record(let key, _), .path(let key, _, _): return key
        }
    }

    public var document: WorkspaceDocument? {
        switch self {
        case .record(_, let document), .path(_, _, let document): return document
        }
    }
}

/// A Drive file's *Copy link* in a note: what it names (`DriveDestination`,
/// src/pageLink.ts ⇄ `DriveLink`, engine/src/links/rule.rs).
public struct DriveDestination: Equatable, Sendable {
    /// Lower-cased.
    public let domain: String
    public let workspace: String
    /// "" for Library.
    public let space: String
    public let file: String
    /// The version it pins; nil opens the newest.
    public let version: Int?

    /// The link as Copy link writes it: the key a note's sidecar files it
    /// under (`driveDestinationUrl`).
    public var key: String {
        let link = DocLinks.pageLink(domain: domain, workspace: workspace, space: space, file: file)
        return version.map { "\(link)&v=\($0)" } ?? link
    }
}

/// Where a Drive link's key leads (`keyTarget`'s `drive`): the file's section
/// as the link says it ("" for Library; the file is looked for in every
/// section, this one first), its id, and the version it pins (nil: the
/// newest). Never a path. Also what `cloud_link_target` says of a Drive
/// file's link (`PageLinkTarget.drive`).
public struct DriveTarget: Decodable, Equatable, Hashable, Sendable {
    public let space: String
    public let file: String
    public let version: Int?

    public init(space: String, file: String, version: Int?) {
        self.space = space
        self.file = file
        self.version = version
    }
}

/* ---------- A page's link ---------- */

public extension DocLinks {
    /// *Copy link* of the page, or the Drive file, `file` names: in the
    /// section `space`, "" for Library (`pageLinkUrl`, src/pageLink.ts).
    static func pageLink(domain: String, workspace: String, space: String, file: String) -> String {
        let head = "https://doklin.cc/open#d=\(domain.replacingOccurrences(of: ":", with: "%3A"))&w=\(workspace)"
        return "\(head)\(space.isEmpty ? "" : "&s=\(space)")&f=\(file)"
    }
}

/* ---------- A Drive file's link ---------- */

public extension DocLinks {
    /// What a Drive file's id starts with, and nothing else's (link.rs
    /// `DRIVE_PREFIX`).
    static let drivePrefix = "d-"

    /// The addresses a link has before its `#`: as it is sent, and as the
    /// page hands it to the app (link.rs `PAGE`, `SCHEME`).
    private static let driveHeads: Set<String> = ["https://doklin.cc/open", "http://doklin.cc/open", "doklin://open"]

    /// ASCII letters lower-cased, nothing else.
    private static func asciiLower(_ text: String) -> String {
        var out = String.UnicodeScalarView()
        for scalar in text.unicodeScalars {
            out.append((65...90).contains(scalar.value) ? Unicode.Scalar(scalar.value + 32)! : scalar)
        }
        return String(out)
    }

    private static func all(_ text: String, _ allowed: (UInt8) -> Bool) -> Bool {
        text.utf8.allSatisfy(allowed)
    }

    private static func isLowerHex(_ b: UInt8) -> Bool { (0x30...0x39).contains(b) || (0x61...0x66).contains(b) }

    /// A host, with a port when it has one (`is_domain`, link.rs).
    private static func isDomain(_ s: String) -> Bool {
        var host = s
        var port: String?
        if let colon = s.lastIndex(of: ":") {
            host = String(s[..<colon])
            port = String(s[s.index(after: colon)...])
        }
        let labels = host.split(separator: ".", omittingEmptySubsequences: false).map(String.init)
        let labelsOK = labels.allSatisfy { label in
            !label.isEmpty && label.utf8.count <= 63 && !label.hasPrefix("-") && !label.hasSuffix("-")
                && all(label) { (0x30...0x39).contains($0) || (0x41...0x5A).contains($0) || (0x61...0x7A).contains($0) || $0 == 0x2D }
        }
        let portOK = port.map { !$0.isEmpty && $0.utf8.count <= 5 && all($0) { (0x30...0x39).contains($0) } } ?? true
        return !host.isEmpty && host.utf8.count <= 253 && labelsOK && portOK
    }

    /// A workspace's id (`is_id`, link.rs).
    private static func isId(_ s: String) -> Bool {
        let bytes = Array(s.utf8)
        let lowerOrDigit: (UInt8) -> Bool = { (0x30...0x39).contains($0) || (0x61...0x7A).contains($0) }
        return (3...64).contains(bytes.count) && lowerOrDigit(bytes[0]) && bytes.allSatisfy { lowerOrDigit($0) || $0 == 0x5F || $0 == 0x2D }
    }

    /// A space's id (`is_space_id`, link.rs).
    private static func isSpaceId(_ s: String) -> Bool {
        let bytes = Array(s.utf8)
        return bytes.count == 10 && (bytes[0] == 0x73 || bytes[0] == 0x70) && bytes[1] == 0x2D && bytes[2...].allSatisfy(isLowerHex)
    }

    /// A Drive file's id: `d-` and 12 hex (`is_drive_file`, link.rs).
    static func isDriveFile(_ s: String) -> Bool {
        guard s.hasPrefix(drivePrefix) else { return false }
        let hex = Array(s.utf8.dropFirst(2))
        return hex.count == 12 && hex.allSatisfy(isLowerHex)
    }

    /// A version's number as `v` says it: 1 and up, in digits, no leading
    /// zero, at most nine of them (`versionOf`, src/pageLink.ts).
    private static func version(of s: String) -> Int? {
        let bytes = Array(s.utf8)
        guard (1...9).contains(bytes.count), bytes[0] != 0x30, bytes.allSatisfy({ (0x30...0x39).contains($0) }) else { return nil }
        return Int(s)
    }

    /// The Drive file's link `href` is, by one grammar so that every port
    /// files it under one key (`driveDestinationOf`, src/pageLink.ts ⇄
    /// `drive_link`, engine/src/links/rule.rs: change all three): trimmed;
    /// before its `#`, in any case, one of the addresses a link has, a `/`
    /// after it allowed; after it, `&` pairs, the first of each key
    /// counting, its value with `+` a space and percent-decoded (a malformed
    /// escape: no link). `d` a domain (lower-cased), `w` an id, `f` a Drive
    /// file's id, `s` absent or empty (Library) or a space's id, `v` absent
    /// or a version's number. Nil for anything else.
    static func driveLink(_ href: String) -> DriveDestination? {
        let raw = JSText.trim(href)
        guard let hash = raw.firstIndex(of: "#") else { return nil }
        var head = asciiLower(String(raw[..<hash]))
        if head.hasSuffix("/") { head.removeLast() }
        guard driveHeads.contains(head) else { return nil }
        var said: [String: String] = [:]
        for pair in raw[raw.index(after: hash)...].split(separator: "&", omittingEmptySubsequences: true) {
            let key: String
            let value: String
            if let eq = pair.firstIndex(of: "=") {
                key = String(pair[..<eq])
                value = String(pair[pair.index(after: eq)...])
            } else {
                key = String(pair)
                value = ""
            }
            guard ["d", "w", "s", "f", "v"].contains(key), said[key] == nil else { continue }
            let spaced = value.replacingOccurrences(of: "+", with: " ")
            let decoded: String? = spaced.isEmpty ? "" : spaced.removingPercentEncoding
            guard let decoded else { return nil }
            said[key] = decoded
        }
        let domain = asciiLower(said["d"] ?? "")
        let workspace = said["w"] ?? ""
        let file = said["f"] ?? ""
        let space = said["s"] ?? ""
        var pinned: Int?
        if let v = said["v"] {
            guard let number = version(of: v) else { return nil }
            pinned = number
        }
        guard isDomain(domain), isId(workspace), isDriveFile(file), space.isEmpty || isSpaceId(space) else { return nil }
        return DriveDestination(domain: domain, workspace: workspace, space: space, file: file, version: pinned)
    }

    /// The Drive file a key names (`keyTarget`'s `drive`); nil for any
    /// other key.
    static func driveTarget(_ key: String) -> DriveTarget? {
        driveLink(key).map { DriveTarget(space: $0.space, file: $0.file, version: $0.version) }
    }
}

public extension DocLinks {
    private static let documentExtensions = [".markdown", ".mdown", ".mkd", ".md", ".html"]
    private static let scheme = try! NSRegularExpression(pattern: "^[a-z][a-z0-9+.-]*:", options: .caseInsensitive)

    /// Whether a path names a document: markdown or html.
    static func isDocument(_ path: String) -> Bool {
        let lower = path.lowercased()
        return documentExtensions.contains { lower.hasSuffix($0) }
    }

    /// A document's name as a link to it says it: its file name without
    /// the extension.
    static func documentName(_ path: String) -> String {
        let name = name(of: path)
        let lower = name.lowercased()
        for ext in documentExtensions where lower.hasSuffix(ext) {
            return String(name.dropLast(ext.count))
        }
        return name
    }

    /// `.` and `..` folded out of a relative path; a `..` with nothing left
    /// to climb out of is kept.
    internal static func fold(_ path: String) -> String {
        var out: [Substring] = []
        for segment in path.split(separator: "/", omittingEmptySubsequences: true) {
            if segment == "." { continue }
            if segment == ".." {
                if let last = out.last, last != ".." { out.removeLast() } else { out.append(segment) }
                continue
            }
            out.append(segment)
        }
        return out.joined(separator: "/")
    }

    /// The key a link's record is filed under: its destination's path,
    /// decoded, with `.` and `..` folded; for a Drive file's *Copy link*,
    /// the link as Copy link writes it (`DriveDestination.key`). Nil for a link
    /// that is not to a document of the workspace or a Drive file: another
    /// with a scheme, a `#heading`, a path from a disk's root, or a file
    /// that is not a document.
    static func key(of href: String) -> String? {
        if let drive = driveLink(href) { return drive.key }
        let raw = href.trimmingCharacters(in: .whitespacesAndNewlines)
        let whole = NSRange(location: 0, length: (raw as NSString).length)
        if raw.hasPrefix("//") || scheme.firstMatch(in: raw, range: whole) != nil { return nil }
        var path = String(raw.prefix { $0 != "#" && $0 != "?" })
        guard !path.isEmpty, !path.hasPrefix("/") else { return nil }
        path = path.removingPercentEncoding ?? path
        let key = fold(path)
        return !key.isEmpty && isDocument(key) ? key : nil
    }

    /// Where a key leads from the note at `file`; nil when it climbs out of
    /// the workspace, and for a Drive link's key, which leads to the Drive
    /// file (`driveTarget`) and never to a path.
    static func keyTarget(_ key: String, from file: String) -> String? {
        if driveLink(key) != nil { return nil }
        let folder = directory(of: file)
        let path = fold(folder.isEmpty ? key : "\(folder)/\(key)")
        return path.isEmpty || path == ".." || path.hasPrefix("../") ? nil : path
    }

    /// The path from the note at `from` to the document at `to`, between
    /// their folders: the key a link from one to the other is filed under,
    /// and the destination the note writes for it as `href(of:)` says it.
    static func relativePath(from: String, to: String) -> String {
        let mine = directory(of: from).split(separator: "/").map(String.init)
        let theirs = to.split(separator: "/", omittingEmptySubsequences: false).map(String.init)
        var same = 0
        while same < mine.count, same < theirs.count - 1, mine[same] == theirs[same] { same += 1 }
        return (Array(repeating: "..", count: mine.count - same) + theirs[same...]).joined(separator: "/")
    }

    /// A path as a link's destination says it (`hrefOf`): `%`, `#` and `?`
    /// percent-encoded, since in a destination `#` begins a heading, `?` a
    /// query and `%` an escape, and a name may hold any of them. So `key(of:)`
    /// reads the path back whatever it holds. Nothing else is encoded: a
    /// space is markdown's to write (`markdownDestination`).
    static func href(of path: String) -> String {
        var out = String.UnicodeScalarView()
        for scalar in path.unicodeScalars {
            switch scalar {
            case "%": out.append(contentsOf: "%25".unicodeScalars)
            case "#": out.append(contentsOf: "%23".unicodeScalars)
            case "?": out.append(contentsOf: "%3F".unicodeScalars)
            default: out.append(scalar)
            }
        }
        return String(out)
    }

    /// What the link `href` in the note at `file` opens; nil for a link that
    /// is not to a document, which goes as it always did, and for a Drive
    /// file's link, which the app opens in the Drive.
    static func resolve(_ href: String, from file: String, records: [LinkRecord], in documents: DocumentIndex) -> ResolvedLink? {
        guard let key = key(of: href), driveLink(key) == nil else { return nil }
        if let record = records.first(where: { $0.id.string == key }) {
            return .record(key: key, document: documents.document(id: record.file.string))
        }
        let path = keyTarget(key, from: file)
        return .path(key: key, path: path, document: path.flatMap { documents.document(at: $0) })
    }

    /// The words a link shows: a named link's are its document's name now,
    /// any other words are the author's.
    static func shownWords(_ words: String, _ resolved: ResolvedLink) -> String {
        guard let document = resolved.document, words == documentName(resolved.key) else { return words }
        return documentName(document.path)
    }

    /// The note at `file` as the reader shows it: each link with a record
    /// points where its file is now, a named one in its name now, and one
    /// whose file this person can't open is a closed link.
    static func resolving(_ document: MarkdownDocument, in file: String, records: [LinkRecord], documents: DocumentIndex) -> MarkdownDocument {
        guard !records.isEmpty else { return document }
        func inline(_ nodes: [Inline]) -> [Inline] {
            nodes.map { node in
                switch node {
                case .emphasis(let c): return .emphasis(inline(c))
                case .strong(let c): return .strong(inline(c))
                case .strikethrough(let c): return .strikethrough(inline(c))
                case .highlight(let thread, let c): return .highlight(thread: thread, children: inline(c))
                case .link(let destination, let children):
                    guard case .record(let key, let target)? = resolve(destination, from: file, records: records, in: documents) else {
                        return node
                    }
                    guard let target else { return .closedLink(children) }
                    let rest = destination.drop { $0 != "#" && $0 != "?" }
                    let words = shownWords(children.plainText, .record(key: key, document: target))
                    let shown = words == children.plainText ? children : [.text(words)]
                    return .link(destination: href(of: relativePath(from: file, to: target.path)) + rest, children: shown)
                default:
                    return node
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
}

/// What following a link that opens nothing tells the person, wherever it
/// was tapped: the reader, a version, a comment.
public enum LinkProblem {
    /// A link whose file this person can't open: the engine's sentence for
    /// one that finds nothing (`Follow`, engine/src/cloud/engine.rs). A
    /// deleted page and one in a folder this person is not in are never
    /// told apart.
    public static func closed(in workspace: String) -> String {
        "That page isn't one you can open in \(workspace): it may have been deleted, or moved where you can't see it."
    }

    /// A path with no file at it here.
    public static func notHere(_ path: String) -> String { "\(DocLinks.name(of: path)) is not in this workspace." }

    /// A path that climbs out of the workspace.
    public static let outside = "That link leads outside this workspace."
}

/// A link found in a comment's words: where its `[` is and where it ends,
/// in UTF-16 units as JavaScript counts them, and its words and destination
/// with markdown's backslashes read.
public struct FoundLink: Equatable, Sendable {
    public let at: Int
    public let end: Int
    public let words: String
    public let href: String
}

/* ---------- Links in a comment's words ---------- */

public extension DocLinks {
    /// What a backslash escapes in markdown: ASCII punctuation.
    private static func escapable(_ unit: UInt16) -> Bool {
        switch unit {
        case 0x21...0x2F, 0x3A...0x40, 0x5B...0x60, 0x7B...0x7E: return true
        default: return false
        }
    }

    private static func blank(_ unit: UInt16) -> Bool { unit == 0x20 || unit == 0x09 }

    /// The links `text` writes, in order: `[words](destination)` on one
    /// line. The words may hold brackets in pairs; the destination is one
    /// run with no space in it (brackets in pairs), or anything inside
    /// `<…>`; spaces may stand either side of it. A backslash before
    /// punctuation is read past, in both. No title, and words that are
    /// blank are no link.
    static func links(inWords text: String) -> [FoundLink] {
        let units = Array(text.utf16)
        var found: [FoundLink] = []
        var i = 0
        while i < units.count {
            if units[i] == 0x5C {
                i += 2
                continue
            }
            if units[i] == 0x5B, let link = link(at: i, in: units) {
                found.append(link)
                i = link.end
            } else {
                i += 1
            }
        }
        return found
    }

    /// The link whose `[` is at `at`, when `text` writes one there.
    private static func link(at: Int, in text: [UInt16]) -> FoundLink? {
        // The words: to the `]` that closes the first `[`.
        var words: [UInt16] = []
        var depth = 1
        var i = at + 1
        while i < text.count {
            let unit = text[i]
            if unit == 0x0A { return nil }
            if unit == 0x5C, i + 1 < text.count, escapable(text[i + 1]) {
                words.append(text[i + 1])
                i += 2
                continue
            }
            if unit == 0x5B {
                depth += 1
            } else if unit == 0x5D {
                depth -= 1
                if depth == 0 { break }
            }
            words.append(unit)
            i += 1
        }
        guard i + 1 < text.count, text[i + 1] == 0x28, !JSText.trim(JSString(units: words)).isEmpty else { return nil }
        i += 2
        while i < text.count, blank(text[i]) { i += 1 }
        // The destination.
        var href: [UInt16] = []
        if i < text.count, text[i] == 0x3C {
            i += 1
            while true {
                guard i < text.count else { return nil }
                let unit = text[i]
                if unit == 0x0A || unit == 0x3C { return nil }
                if unit == 0x3E { break }
                if unit == 0x5C, i + 1 < text.count, escapable(text[i + 1]) {
                    href.append(text[i + 1])
                    i += 2
                } else {
                    href.append(unit)
                    i += 1
                }
            }
            i += 1
        } else {
            var open = 0
            while i < text.count {
                let unit = text[i]
                // A space or a control character ends it, as in markdown.
                if unit <= 0x20 || (unit == 0x29 && open == 0) { break }
                if unit == 0x5C, i + 1 < text.count, escapable(text[i + 1]) {
                    href.append(text[i + 1])
                    i += 2
                    continue
                }
                if unit == 0x28 { open += 1 } else if unit == 0x29 { open -= 1 }
                href.append(unit)
                i += 1
            }
            if open != 0 { return nil }
        }
        while i < text.count, blank(text[i]) { i += 1 }
        guard !href.isEmpty, i < text.count, text[i] == 0x29 else { return nil }
        return FoundLink(at: at, end: i + 1, words: String(decoding: words, as: UTF16.self), href: String(decoding: href, as: UTF16.self))
    }

    /// A destination as markdown writes it: inside `<…>` when it holds a
    /// space or anything else that would end it there.
    static func markdownDestination(_ href: String) -> String {
        let units = Array(href.utf16)
        guard units.contains(where: { JSText.isSpace($0) || $0 == 0x28 || $0 == 0x29 || $0 == 0x3C || $0 == 0x3E }) else { return href }
        var out: [UInt16] = [0x3C]
        for unit in units {
            if unit == 0x5C || unit == 0x3C || unit == 0x3E { out.append(0x5C) }
            out.append(unit)
        }
        out.append(0x3E)
        return String(decoding: out, as: UTF16.self)
    }

    /// A link to `document` as a comment on the document at `from` writes
    /// it: its name as the words, the path between the two as the
    /// destination.
    static func wordsLink(from: String, to document: WorkspaceDocument) -> String {
        var words: [UInt16] = []
        for unit in documentName(document.path).utf16 {
            if unit == 0x5C || unit == 0x5B || unit == 0x5D { words.append(0x5C) }
            words.append(unit)
        }
        return "[\(String(decoding: words, as: UTF16.self))](\(markdownDestination(href(of: relativePath(from: from, to: document.path)))))"
    }

    /// The record a document picked in a comment's field files, so that the
    /// link `wordsLink` writes is to that file whatever is at its path
    /// later; nil for a document with no file id yet (never synced), which
    /// a path finds.
    static func wordsRecord(from: String, to document: WorkspaceDocument) -> LinkRecord? {
        guard let id = key(of: href(of: relativePath(from: from, to: document.path))), let file = document.fileId, !file.isEmpty else { return nil }
        return LinkRecord(id: JSString(id), file: JSString(file))
    }

    /// Whether a link from a document in section `from` to `document` opens
    /// for everyone who reads it: `document` is in Library, or in that
    /// same section.
    static func opensForReaders(_ document: WorkspaceDocument, from section: String?) -> Bool {
        document.section == nil || document.section == section
    }

    /// The link records a document's sidecar is to hold: the ones its text
    /// uses (`note`, as its editor said them) and one for each document a
    /// comment on it links (`bodies`), found by the record there is
    /// (`records`), else by its path where that is the same file for
    /// everyone who reads it: in the document's own section (`section`, nil
    /// for Library) or in Library. A comment keeps the words it was written
    /// with, so its record stays under the destination it says, through a
    /// rename or a move. A Drive file's link files the file it names.
    ///
    /// `note` nil is a write that is not of the text (a comment alone
    /// changed): every record there is stays, since nothing here says which
    /// the text uses. `documents` nil: the workspace's are not known yet,
    /// and no path is looked up.
    static func forSidecar(
        note: [LinkRecord]?, bodies: [String], records: [LinkRecord], from path: String, section: String?, documents: DocumentIndex?
    ) -> [LinkRecord] {
        var order: [JSString] = []
        var kept: [JSString: JSString] = [:]
        for record in note ?? records where kept[record.id] == nil {
            order.append(record.id)
            kept[record.id] = record.file
        }
        // `new Map(…)`: a later record of one destination replaces an earlier one.
        var filed: [JSString: JSString] = [:]
        for record in records { filed[record.id] = record.file }
        for body in bodies {
            for link in links(inWords: body) {
                guard let key = key(of: link.href) else { continue }
                let id = JSString(key)
                if kept[id] != nil { continue }
                // A Drive file's link names its file itself.
                var file = driveTarget(key).map { JSString($0.file) } ?? filed[id]
                if file == nil, let target = keyTarget(key, from: path), let document = documents?.document(at: target),
                   let fileId = document.fileId, !fileId.isEmpty, opensForReaders(document, from: section) {
                    file = JSString(fileId)
                }
                guard let file else { continue }
                order.append(id)
                kept[id] = file
            }
        }
        return order
            .compactMap { id in kept[id].map { LinkRecord(id: id, file: $0) } }
            .sorted { JSText.less($0.id.units, $1.id.units) }
    }
}

/* ---------- The list `@` opens ---------- */

public extension DocLinks {
    /// Where a document is, as a person calls it: "Library", "My files", a
    /// private library's name, or, for what somebody shared with them, its
    /// own name.
    static func sectionName(_ path: String) -> String {
        let parts = path.split(separator: "/", maxSplits: 2, omittingEmptySubsequences: false)
        let top = parts.first.map(String.init) ?? ""
        if top == TreeModel.sharedFolder, parts.count > 1, !parts[1].isEmpty { return documentName(String(parts[1])) }
        return top
    }

    /// A document's folder below its section's folder at the top of the
    /// workspace: "GTM" for `Library/GTM/launch-plan.md`, "Finance" for
    /// `Shared with me/Finance/budget.md`, "Deals" for
    /// `Founders/Deals/terms.md` in the private library Founders. A private
    /// library's folder goes by the library's name, which no path says, so
    /// the caller says when the document is in a section (`inSection`): only
    /// the three fixed folders are known by their names (`folderWithin`,
    /// src/docLinks.ts: change both).
    static func folderWithin(_ path: String, inSection: Bool = false) -> String {
        var folders = path.split(separator: "/", omittingEmptySubsequences: false).dropLast()
        if let top = folders.first,
           inSection || [TreeModel.libraryFolder, TreeModel.myFilesFolder, TreeModel.sharedFolder].contains(String(top)) {
            folders = folders.dropFirst()
        }
        return folders.joined(separator: "/")
    }

    /// A share or a private library as far as a sentence about it goes:
    /// what it is called, whether this person alone can open it, and
    /// whether it is a private library — which has people in it, where a
    /// share is shared with them (`ShareNamed`, src/docLinks.ts: change
    /// both).
    struct ShareNamed: Equatable, Sendable {
        public let name: String
        public let alone: Bool
        public let library: Bool

        public init(name: String, alone: Bool, library: Bool = false) {
            self.name = name
            self.alone = alone
            self.library = library
        }
    }

    /// Who can open a document, as a sentence: `share` is the share or the
    /// private library it is in, when the app knows (`Sections.named`). The
    /// Mac says it in the same words (`whoCanOpen`, src/docLinks.ts, which
    /// the note's own `@` list on this iPhone runs): change both.
    static func whoCanOpen(_ document: WorkspaceDocument, workspace: String, share: ShareNamed? = nil) -> String {
        guard let section = document.section else { return "Everyone in \(workspace) can open it." }
        if section.hasPrefix("p-") || share?.alone == true { return "Only you can open it, on any device of yours." }
        guard let share else { return "Only the people it is shared with can open it." }
        return share.library ? "Only the people in “\(share.name)” can open it." : "Only the people “\(share.name)” is shared with can open it."
    }

    /// What picking `document` for a document in section `from` tells the
    /// author, when the people who read that are not all people who can
    /// open it: its name and its folder are in the words for all of them to
    /// see. `share` is the share or the private library `document` is in,
    /// when the app knows (`pickNotice`, src/docLinks.ts: change both).
    static func pickNotice(_ document: WorkspaceDocument, from section: String?, share: ShareNamed? = nil) -> String? {
        // Nobody but its owner reads what is in their My files.
        guard let theirs = document.section, theirs != section, section?.hasPrefix("p-") != true else { return nil }
        let name = documentName(document.path)
        if theirs.hasPrefix("p-") { return "Everyone who can read this note can see “\(name)”, but only you can open it." }
        if let share, share.library {
            return "Everyone who can read this note can see “\(name)”, but only the people in “\(share.name)” can open it."
        }
        return "Everyone who can read this note can see “\(name)”, but only the people it is shared with can open it."
    }

    private static let wordBreaks = Set("-_.,;:()[]".utf16)

    /// Whether `text` holds `wanted` somewhere, unit for unit.
    private static func holds(_ text: [UInt16], _ wanted: [UInt16]) -> Bool {
        guard !wanted.isEmpty else { return true }
        guard text.count >= wanted.count else { return false }
        return (0...(text.count - wanted.count)).contains { text[$0...].starts(with: wanted) }
    }

    /// The documents the `@` list offers the document at `note` for
    /// `query`, best first. With nothing typed: the document's own folder,
    /// then what changed lately (`recent`, workspace-relative paths, latest
    /// first), then the rest. With a query: names that start with it, then
    /// a word of the name that does, then names that hold it, then folders
    /// that do; within each, what changed lately first. The document itself
    /// is never offered.
    static func offered(for query: String, note: String?, in documents: DocumentIndex, recent: [String]) -> [WorkspaceDocument] {
        struct Ranked {
            let document: WorkspaceDocument
            let tier: Int
            let lateness: Int
            let name: [UInt16]
            let path: [UInt16]
        }
        let q = Array(JSText.trim(query).lowercased().utf16)
        var late: [String: Int] = [:]
        for (index, path) in recent.enumerated() { late[path.lowercased()] = index }
        let own = note.map { directory(of: $0).lowercased() }
        let itself = note?.lowercased()
        func fit(_ path: String, _ name: [UInt16]) -> Int {
            let folder = directory(of: path).lowercased()
            if q.isEmpty { return own == folder ? 0 : 1 }
            if name.starts(with: q) { return 0 }
            let words = name.split { JSText.isSpace($0) || wordBreaks.contains($0) }
            if words.contains(where: { $0.starts(with: q) }) { return 1 }
            if holds(name, q) { return 2 }
            return holds(Array(folder.utf16), q) ? 3 : -1
        }
        var ranked: [Ranked] = []
        for document in documents.documents {
            let lower = document.path.lowercased()
            if lower == itself { continue }
            let name = Array(documentName(document.path).lowercased().utf16)
            let tier = fit(document.path, name)
            if tier < 0 { continue }
            ranked.append(Ranked(
                document: document, tier: tier, lateness: late[lower] ?? Int.max, name: name, path: Array(document.path.utf16)
            ))
        }
        return ranked
            .sorted { a, b in
                if a.tier != b.tier { return a.tier < b.tier }
                if a.lateness != b.lateness { return a.lateness < b.lateness }
                if a.name != b.name { return JSText.less(a.name, b.name) }
                return JSText.less(a.path, b.path)
            }
            .map(\.document)
    }
}

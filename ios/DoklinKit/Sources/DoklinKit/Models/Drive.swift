// The Drive on this iPhone (docs/drive.md): the store for files that
// are not documents, beside the documents and never inside them.
//
// The shapes are the worker's (`DriveFile`…, cloud-worker/src/wire.ts), as
// the engine passes them on (engine/src/cloud/drive.rs), the Mac and a
// browser read them (src/drive.ts) and the CLI (cli/src/drive.rs): change
// all. A file's `kind`, its `view` and a refusal's words are the worker's
// (rule 8): nothing here holds the file-type table or a limit.
//
// Every call goes through the engine's `cloud_drive_*` commands, with the
// Mac's arguments (src/mac/backend.ts ⇄ `DriveClient`, change both). Each
// answers `{done}` or `{refused: {status, code, error, body}}`: a refusal
// is thrown as `DriveRefused` and told by its `code`, never by its words.

import Foundation

/* ---------- The shapes ---------- */

/// The icon a Drive file is shown by (`DriveKind`). A kind this build does
/// not know is `file`.
public enum DriveKind: String, Codable, Sendable, CaseIterable {
    case image, vector, pdf, video, audio, design, text, sheet, slides, archive, font, file

    public init(from decoder: Decoder) throws {
        self = DriveKind(rawValue: try decoder.singleValueContainer().decode(String.self)) ?? .file
    }
}

/// How the viewer shows a Drive file (`DriveView`): `preview` by its larger
/// thumbnail, `audio` played in place, `html` as its page, in a sandboxed
/// frame, `none` by its thumbnail or icon. One this build does not know is
/// `none`.
public enum DriveViewKind: String, Codable, Sendable {
    case image, preview, svg, pdf, video, audio, html, none

    public init(from decoder: Decoder) throws {
        self = DriveViewKind(rawValue: try decoder.singleValueContainer().decode(String.self)) ?? .none
    }
}

/// A version's thumbnail. `state`: `none`, `self` (an SVG the app draws),
/// `pending`, `made`, `failed`, `later`. `small` is a base64 WebP; `w` and
/// `h` the picture's own size when Cloudflare said it.
public struct DriveThumb: Codable, Equatable, Hashable, Sendable {
    public let state: String
    public let small: String?
    public let w: Int?
    public let h: Int?

    public init(state: String, small: String? = nil, w: Int? = nil, h: Int? = nil) {
        self.state = state
        self.small = small
        self.w = w
        self.h = h
    }

    /// The small picture's bytes, when there is one.
    public var smallData: Data? { small.flatMap { Data(base64Encoded: $0) } }
}

/// A Drive folder. `parent` is "" at its section's top.
public struct DriveFolder: Codable, Equatable, Hashable, Sendable, Identifiable {
    public let id: String
    public let parent: String
    public let name: String
    public let by: String
    public let at: Int
    public let deletedAt: Int?
    public let deletedBy: String?
}

/// One tag of a Drive file (`DriveTag`): `name` as the workspace's
/// list spells it, `value` as the file's row holds it, `known` whether the
/// list has that value (a date tag's: whether it is a day), `person` the
/// member id a person tag's row names. The automatic four are never among
/// them: they are the file's `createdAt`, `createdBy`, `at` and `by`.
public struct DriveTag: Codable, Equatable, Hashable, Sendable {
    public let name: String
    public let value: String
    public let known: Bool
    public let person: String?

    public init(name: String, value: String, known: Bool = true, person: String? = nil) {
        self.name = name
        self.value = value
        self.known = known
        self.person = person
    }

    public init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        name = try c.decode(String.self, forKey: .name)
        value = try c.decode(String.self, forKey: .value)
        known = try c.decodeIfPresent(Bool.self, forKey: .known) ?? true
        person = try c.decodeIfPresent(String.self, forKey: .person)
    }

    /// As the documents' chips take a tag (`TagsRow`).
    public var note: NoteTag { NoteTag(name: name, value: value, known: known) }
}

/// A Drive file, as its current version is. `space` is "" for Library;
/// `type` its name's extension; `seen` the newest version this person
/// opened or uploaded (null: none; absent for an agent); `description` what
/// people wrote of it ("" none) and `tags` its tags, in the list's order —
/// neither is an edit: no version, `at` and `by` unchanged.
public struct DriveFile: Codable, Equatable, Hashable, Sendable, Identifiable {
    public let id: String
    public let space: String
    public let folder: String
    public let name: String
    public let size: Int
    public let type: String
    public let kind: DriveKind
    public let view: DriveViewKind
    public let version: Int
    public let sha256: String
    public let by: String
    public let at: Int
    public let createdBy: String
    public let createdAt: Int
    public let description: String
    public let tags: [DriveTag]
    public let thumb: DriveThumb
    /// Whether the answer said `seen` at all, and what: an agent's has none.
    public let seen: Int??
    /// Its comment threads that are not resolved; nil when none is.
    public let threads: Int?
    public let deletedAt: Int?
    public let deletedBy: String?

    enum CodingKeys: String, CodingKey {
        case id, space, folder, name, size, type, kind, view, version, sha256, by, at, createdBy, createdAt, description, tags, thumb, seen,
            threads, deletedAt, deletedBy
    }

    public init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        id = try c.decode(String.self, forKey: .id)
        space = try c.decode(String.self, forKey: .space)
        folder = try c.decode(String.self, forKey: .folder)
        name = try c.decode(String.self, forKey: .name)
        size = try c.decode(Int.self, forKey: .size)
        type = try c.decode(String.self, forKey: .type)
        kind = try c.decode(DriveKind.self, forKey: .kind)
        view = try c.decode(DriveViewKind.self, forKey: .view)
        version = try c.decode(Int.self, forKey: .version)
        sha256 = try c.decode(String.self, forKey: .sha256)
        by = try c.decode(String.self, forKey: .by)
        at = try c.decode(Int.self, forKey: .at)
        createdBy = try c.decode(String.self, forKey: .createdBy)
        createdAt = try c.decode(Int.self, forKey: .createdAt)
        description = try c.decodeIfPresent(String.self, forKey: .description) ?? ""
        tags = try c.decodeIfPresent([DriveTag].self, forKey: .tags) ?? []
        thumb = try c.decode(DriveThumb.self, forKey: .thumb)
        seen = c.contains(.seen) ? .some(try c.decodeIfPresent(Int.self, forKey: .seen)) : .none
        threads = try c.decodeIfPresent(Int.self, forKey: .threads)
        deletedAt = try c.decodeIfPresent(Int.self, forKey: .deletedAt)
        deletedBy = try c.decodeIfPresent(String.self, forKey: .deletedBy)
    }

    public func encode(to encoder: Encoder) throws {
        var c = encoder.container(keyedBy: CodingKeys.self)
        try c.encode(id, forKey: .id)
        try c.encode(space, forKey: .space)
        try c.encode(folder, forKey: .folder)
        try c.encode(name, forKey: .name)
        try c.encode(size, forKey: .size)
        try c.encode(type, forKey: .type)
        try c.encode(kind, forKey: .kind)
        try c.encode(view, forKey: .view)
        try c.encode(version, forKey: .version)
        try c.encode(sha256, forKey: .sha256)
        try c.encode(by, forKey: .by)
        try c.encode(at, forKey: .at)
        try c.encode(createdBy, forKey: .createdBy)
        try c.encode(createdAt, forKey: .createdAt)
        try c.encode(description, forKey: .description)
        try c.encode(tags, forKey: .tags)
        try c.encode(thumb, forKey: .thumb)
        if case .some(let seen) = seen { try c.encode(seen, forKey: .seen) }
        try c.encodeIfPresent(threads, forKey: .threads)
        try c.encodeIfPresent(deletedAt, forKey: .deletedAt)
        try c.encodeIfPresent(deletedBy, forKey: .deletedBy)
    }

    /// The dot (*What the apps show*): a current version past what this
    /// person opened. An agent's upload shows it to its person too, so only
    /// "I uploaded it" (`seen` at it) clears it (`unseen`, src/drive.ts).
    public var unseen: Bool {
        guard case .some(let seen) = seen else { return false }
        return (seen ?? 0) < version
    }

    /// The extension as a tile shows it under the icon: "SVG".
    public var extLabel: String { type.uppercased() }

    /// Whether the picture can be see-through, for the viewer's Backdrop
    /// (`seeThrough`, src/drive.ts).
    public var seeThrough: Bool { view == .svg || ["png", "webp", "gif", "avif"].contains(type.lowercased()) }

    /// This file at another version, as a version's row says it.
    public func at(version: Int) -> DriveAt { DriveAt(space: space, file: id, version: version, name: name) }

    /// Its current version.
    public var current: DriveAt { at(version: version) }
}

/// One version of a Drive file: `version` is the number people see, `id`
/// what the bucket and the cache are keyed by, `madeFrom` the number Make
/// current took it from.
public struct DriveVersion: Codable, Equatable, Hashable, Sendable, Identifiable {
    public let id: String
    public let version: Int
    public let size: Int
    public let sha256: String
    public let by: String
    public let at: Int
    public let madeFrom: Int?
    public let thumb: DriveThumb
}

/// A link for another tool, or a `view` link for the app's own player:
/// `url` is told once, by the answer that makes it.
public struct DriveLink: Codable, Equatable, Hashable, Sendable, Identifiable {
    public let id: String
    public let kind: String
    public let file: String
    public let version: Int
    public let by: String
    public let at: Int
    public let until: Int
    public let url: String?
}

/// What a restore left in Recently deleted: the deleted folder the restored
/// thing was taken with, and how many files stay in it.
public struct DriveRest: Codable, Equatable, Sendable {
    public let folder: String
    public let files: Int
}

/// How many folders and files a folder's delete took, or its restore
/// brought back.
public struct DriveCounts: Codable, Equatable, Sendable {
    public let folders: Int
    public let files: Int
}

/// One folder of the way down to something.
public struct DriveCrumb: Codable, Equatable, Hashable, Sendable, Identifiable {
    public let id: String
    public let name: String

    public init(id: String, name: String) {
        self.id = id
        self.name = name
    }
}

/// A document that links to a Drive file.
public struct DriveUse: Codable, Equatable, Hashable, Sendable {
    public let space: String
    public let file: String
    public let path: String
}

/// What a Drive share shares.
public enum DriveShareKind: String, Codable, Sendable {
    case folder, file
}

/// A Drive share, where it sits or in Shared with me: `by` who made it,
/// `owner` whose My files it is in at the end ("" in a private library),
/// `people` the member ids it is shared with, and for a shared file its row.
public struct DriveShare: Codable, Equatable, Hashable, Sendable, Identifiable {
    public let id: String
    public let kind: DriveShareKind
    public let name: String
    public let by: String
    public let owner: String
    public let people: [String]
    public let file: DriveFile?
    /// In a section's Recently deleted: when it was deleted.
    public let deletedAt: Int?
    /// In Shared with me (`DrivePlaces.shared`): its path, as a section has
    /// its own (`DrivePlace.path`).
    public let path: String?
}

/// A Drive share in a section's Recently deleted (`DriveDeletedPage.shares`):
/// the share, and the folder of the section it sat in ("" the top).
public struct DriveDeletedShare: Decodable, Equatable, Hashable, Sendable, Identifiable {
    public let share: DriveShare
    public let folder: String

    public var id: String { share.id }

    enum CodingKeys: String, CodingKey { case folder }

    public init(from decoder: Decoder) throws {
        share = try DriveShare(from: decoder)
        folder = try decoder.container(keyedBy: CodingKeys.self).decode(String.self, forKey: .folder)
    }
}

/// A section with a Drive, as the Drive lists its places: `kind` `library`
/// (Library), `team` (a private library, with its `people`), `private`
/// (this person's My files). `path` is what *Copy path* starts with for what
/// is in it, as an agent's `doklin drive` names it (`drive:Library`); absent
/// from a worker from before the paths.
public struct DrivePlace: Codable, Equatable, Hashable, Sendable, Identifiable {
    public let space: String
    public let kind: String
    public let name: String
    public let people: [String]
    public let path: String?

    public var id: String { space }
}

/// `GET /api/drive/places`: the sections with a Drive this person can
/// open, and what others shared with them that they open through no section.
public struct DrivePlaces: Codable, Equatable, Sendable {
    public let sections: [DrivePlace]
    public let shared: [DriveShare]
}

/// A page's cursor, as the worker says it: a string or a number, handed
/// back as it came.
public enum DriveCursor: Codable, Equatable, Hashable, Sendable {
    case string(String)
    case number(Int)

    public init(from decoder: Decoder) throws {
        let c = try decoder.singleValueContainer()
        if let n = try? c.decode(Int.self) {
            self = .number(n)
        } else {
            self = .string(try c.decode(String.self))
        }
    }

    public func encode(to encoder: Encoder) throws {
        var c = encoder.singleValueContainer()
        switch self {
        case .string(let s): try c.encode(s)
        case .number(let n): try c.encode(n)
        }
    }

    var json: JSONValue {
        switch self {
        case .string(let s): .string(s)
        case .number(let n): .int(n)
        }
    }
}

/// The folder a listing is of, with its way down from the section's top.
public struct DriveHere: Codable, Equatable, Sendable {
    public let id: String
    public let name: String
    public let trail: [DriveCrumb]

    /// The way down to it, itself the last: none at a section's top.
    public var way: [DriveCrumb] { id.isEmpty ? [] : trail + [DriveCrumb(id: id, name: name)] }

    public init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        id = try c.decode(String.self, forKey: .id)
        name = try c.decode(String.self, forKey: .name)
        trail = try c.decodeIfPresent([DriveCrumb].self, forKey: .trail) ?? []
    }
}

/// `GET D/list`: what is directly in a folder, one page of its files.
/// `next` asks for the page after; `folders` and `shares` ride the first
/// alone.
public struct DriveListing: Codable, Equatable, Sendable {
    public let folder: DriveHere
    public let folders: [DriveFolder]
    public let files: [DriveFile]
    public let shares: [DriveShare]
    public let next: DriveCursor?

    public init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        folder = try c.decode(DriveHere.self, forKey: .folder)
        folders = try c.decodeIfPresent([DriveFolder].self, forKey: .folders) ?? []
        files = try c.decodeIfPresent([DriveFile].self, forKey: .files) ?? []
        shares = try c.decodeIfPresent([DriveShare].self, forKey: .shares) ?? []
        next = try c.decodeIfPresent(DriveCursor.self, forKey: .next)
    }
}

/// `GET D/deleted`: Recently deleted, newest first, and where each was: its
/// folder's id ("" the top) → the way down to it.
public struct DriveDeletedPage: Decodable, Equatable, Sendable {
    public let folders: [DriveFolder]
    public let files: [DriveFile]
    public let trails: [String: [DriveCrumb]]
    /// The Drive shares deleted from the section (its first page alone),
    /// each restored whole (`shareRestore`).
    public let shares: [DriveDeletedShare]
    public let next: DriveCursor?

    enum CodingKeys: String, CodingKey { case folders, files, trails, shares, next }

    public init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        folders = try c.decodeIfPresent([DriveFolder].self, forKey: .folders) ?? []
        files = try c.decodeIfPresent([DriveFile].self, forKey: .files) ?? []
        trails = try c.decodeIfPresent([String: [DriveCrumb]].self, forKey: .trails) ?? [:]
        shares = try c.decodeIfPresent([DriveDeletedShare].self, forKey: .shares) ?? []
        next = try c.decodeIfPresent(DriveCursor.self, forKey: .next)
    }
}

/// `GET D/files/<id>`.
public struct DriveFileInfo: Codable, Equatable, Sendable {
    public let file: DriveFile
    public let trail: [DriveCrumb]
    public let usedIn: [DriveUse]
    public let usedInMore: Bool?
    public let links: [DriveLink]

    public init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        file = try c.decode(DriveFile.self, forKey: .file)
        trail = try c.decodeIfPresent([DriveCrumb].self, forKey: .trail) ?? []
        usedIn = try c.decodeIfPresent([DriveUse].self, forKey: .usedIn) ?? []
        usedInMore = try c.decodeIfPresent(Bool.self, forKey: .usedInMore)
        links = try c.decodeIfPresent([DriveLink].self, forKey: .links) ?? []
    }
}

/// `GET D/files/<id>/versions`: newest first.
public struct DriveVersionsPage: Codable, Equatable, Sendable {
    public let versions: [DriveVersion]
    public let next: DriveCursor?
}

/// What a change of one folder answers.
public struct DriveFolderAnswer: Codable, Equatable, Sendable {
    public let folder: DriveFolder
    public let restored: DriveCounts?
    public let rest: DriveRest?
}

/// What a change of one file answers. `links` rides a rename: the first
/// round of the rewrite of the links that showed the old name.
public struct DriveFileAnswer: Codable, Equatable, Sendable {
    public let file: DriveFile
    public let rest: DriveRest?
    public let links: DriveLinksAnswer?
}

/* ---------- Tags, descriptions and search ---------- */

/// One tag to set on a file, or (`value` nil) to remove from it
/// (`DriveTagSet`): `person` the member id the app's list picked for a
/// person tag.
public struct DriveTagSet: Equatable, Sendable {
    public let name: String
    public let value: String?
    public let person: String?

    public init(name: String, value: String?, person: String? = nil) {
        self.name = name
        self.value = value
        self.person = person
    }

    var json: JSONValue {
        var fields: [String: JSONValue] = ["name": .string(name), "value": .optional(value)]
        if let person { fields["person"] = .string(person) }
        return .object(fields)
    }
}

/// What a change of a file's tags answers (`DriveTagged`): the file as it
/// is after, and the member ids of whom it newly told.
public struct DriveTagged: Codable, Equatable, Sendable {
    public let file: DriveFile
    public let told: [String]?
}

/// A file a search found (`DriveFound`): the file, the folders down to it
/// in its own section (`trail`), whether its name holds the words, and the
/// first line of its description that does.
public struct DriveFound: Decodable, Equatable, Hashable, Sendable, Identifiable {
    public let file: DriveFile
    public let trail: [DriveCrumb]
    public let inName: Bool
    public let line: String?

    public var id: String { file.id }

    enum CodingKeys: String, CodingKey { case trail, inName, line }

    public init(from decoder: Decoder) throws {
        file = try DriveFile(from: decoder)
        let c = try decoder.container(keyedBy: CodingKeys.self)
        trail = try c.decodeIfPresent([DriveCrumb].self, forKey: .trail) ?? []
        inName = try c.decodeIfPresent(Bool.self, forKey: .inName) ?? false
        line = try c.decodeIfPresent(String.self, forKey: .line)
    }
}

/// `GET /api/drive/search` (`DriveSearchAnswer`): a page of what was found,
/// in order; `more` how many matched past it; `where` the filters as the
/// worker read them, spelled as the list spells them.
public struct DriveSearchAnswer: Decodable, Equatable, Sendable {
    public let files: [DriveFound]
    public let more: Int
    public let filters: [TagFilter]

    enum CodingKeys: String, CodingKey { case files, more, filters = "where" }

    private struct Said: Decodable {
        let name: String
        let value: String?
        let op: String?
        let person: String?
    }

    public init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        files = try c.decodeIfPresent([DriveFound].self, forKey: .files) ?? []
        more = try c.decodeIfPresent(Int.self, forKey: .more) ?? 0
        filters = (try c.decodeIfPresent([Said].self, forKey: .filters) ?? []).map {
            TagFilter(name: $0.name, value: $0.value, op: $0.op.flatMap(TagCompare.init(rawValue:)), person: $0.person)
        }
    }
}

/// What a search of the Drive asks for: words found in a name or a
/// description, the documents' `where` filters as they are typed
/// (`status:Final`, `due:<=today`, a name alone), a kind, an extension, and
/// where to look — a section's folder and everything beneath it, or (nil)
/// every section this person opens.
public struct DriveSearchAsk: Equatable, Sendable {
    /// A folder to look in and beneath: `folder` "" is its section's top.
    public struct Place: Equatable, Hashable, Sendable {
        public let space: String
        public let folder: String

        public init(space: String, folder: String) {
            self.space = space
            self.folder = folder
        }

        /// As the engine's `within` and the route's `in` write it,
        /// `<space>:<folder>`: never empty, so Library's top (":") is still
        /// a place said.
        public var written: String { "\(space):\(folder)" }
    }

    public var query: String
    public var filters: [String]
    public var kind: DriveKind?
    public var type: String?
    public var place: Place?

    public init(query: String = "", filters: [String] = [], kind: DriveKind? = nil, type: String? = nil, place: Place? = nil) {
        self.query = query
        self.filters = filters
        self.kind = kind
        self.type = type
        self.place = place
    }

    /// Whether it names anything to look for: the worker refuses a search
    /// of every section that names nothing ("Say what to search for.").
    public var asksSomething: Bool {
        !query.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty || !filters.isEmpty || kind != nil || type != nil
    }
}

/// One round of rewriting the words of the links to a renamed file
/// (`LinksAnswer`, cloud-worker/src/wire.ts: change both): how many notes
/// this round wrote, how many are left (null: nobody can say), and where the
/// next round starts while any are.
public struct DriveLinksAnswer: Codable, Equatable, Sendable {
    public let rewritten: Int
    public let left: Int?
    public let next: String?
    public let skipped: Int?
}

/* ---------- Comments (*Comments*) ---------- */

/// Whom a comment's `@` name means: `name` as the `@` list folds it, `id` a
/// member's. A comment written says whom the `@` list picked, by the name
/// written for each.
public struct DrivePerson: Codable, Equatable, Hashable, Sendable {
    public let name: String
    public let id: String

    public init(name: String, id: String) {
        self.name = name
        self.id = id
    }
}

/// One comment on a Drive file (`DriveComment`, cloud-worker/src/wire.ts:
/// change all): `by` a person's id or an agent's, `body` as written, with
/// mentions as `@` and a name, `people` whom those names mean (nil: none).
public struct DriveComment: Codable, Equatable, Hashable, Sendable, Identifiable {
    public let id: String
    public let by: String
    public let at: Int
    public let body: String
    public let people: [DrivePerson]?
}

/// Who marked a thread done, and when.
public struct DriveResolved: Codable, Equatable, Hashable, Sendable {
    public let by: String
    public let at: Int
}

/// A thread of comments on a Drive file, by the id of the comment that
/// began it: `version` the file's version then, its comments oldest first.
public struct DriveThread: Codable, Equatable, Hashable, Sendable, Identifiable {
    public let id: String
    public let version: Int
    public let resolved: DriveResolved?
    public let comments: [DriveComment]
}

/// A name a comment said that mentions nobody, and why.
public struct DriveNotMention: Codable, Equatable, Sendable {
    public let name: String
    public let why: String
}

/// A comment written (`DriveCommented`): its thread, its id, the version it
/// is on, and whom it mentions and newly told.
public struct DriveCommented: Codable, Equatable, Sendable {
    public let thread: String
    public let comment: String
    public let version: Int
    public let mentions: [String]?
    public let newMentions: [String]?
    public let notMentions: [DriveNotMention]?
}

/// The version a refusal to replace a file names: the one that is current.
public struct DriveCurrent: Codable, Equatable, Sendable {
    public let version: Int
    public let by: String
    public let byName: String
    public let at: Int
    public let size: Int
}

/// A commit's answer: the file as it is now and, unless nothing changed,
/// the version the upload became.
public struct DriveCommitted: Codable, Equatable, Sendable {
    public let file: DriveFile
    public let version: DriveVersion?
    public let created: Bool
    public let unchanged: Bool?
    public let keptBoth: Bool?
    public let restored: Bool?
    public let usedIn: [DriveUse]

    public init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        file = try c.decode(DriveFile.self, forKey: .file)
        version = try c.decodeIfPresent(DriveVersion.self, forKey: .version)
        created = try c.decodeIfPresent(Bool.self, forKey: .created) ?? false
        unchanged = try c.decodeIfPresent(Bool.self, forKey: .unchanged)
        keptBoth = try c.decodeIfPresent(Bool.self, forKey: .keptBoth)
        restored = try c.decodeIfPresent(Bool.self, forKey: .restored)
        usedIn = try c.decodeIfPresent([DriveUse].self, forKey: .usedIn) ?? []
    }
}

/// What the Drive takes: the largest file, what every section's Drive may
/// hold together, and an upload's part (`DriveLimits`, wire.ts).
public struct DriveLimits: Codable, Equatable, Sendable {
    public let maxFileBytes: Int
    public let capBytes: Int
    public let partBytes: Int
}

/// `cloud_drive_state`: whether the workspace has a Drive to show.
/// `needsWorker`: its worker is from before the Drive, and the Drive tab
/// says to update it (rule 7).
public struct DriveState: Codable, Equatable, Sendable {
    public enum Ready: String, Codable, Sendable {
        case unknown
        case needsWorker = "needs-worker"
        case ready
    }

    public let state: Ready
    public let limits: DriveLimits?
}

/// The storage view (`GET /api/drive/storage`, the superadmin's).
public struct DriveStorage: Decodable, Equatable, Sendable {
    public struct States: Decodable, Equatable, Sendable {
        public let current: Int
        public let older: Int
        public let deleted: Int
    }

    public struct Section: Decodable, Equatable, Sendable {
        public let space: String
        public let kind: String
        public let name: String
        public let bytes: Int
        public let files: Int
    }

    public struct Sum: Decodable, Equatable, Sendable {
        public let bytes: Int
        public let files: Int?
    }

    public struct Person: Decodable, Equatable, Sendable {
        public let id: String
        public let bytes: Int
    }

    public let used: Int
    public let capBytes: Int
    public let states: States
    public let sections: [Section]
    public let myFiles: Sum
    public let hidden: Sum
    public let people: [Person]
}

/// A version of a file, as the viewer and Download name it.
public struct DriveAt: Equatable, Hashable, Sendable {
    public let space: String
    public let file: String
    public let version: Int
    public let name: String

    public init(space: String, file: String, version: Int, name: String) {
        self.space = space
        self.file = file
        self.version = version
        self.name = name
    }
}

/// A version on this device: where its cached copy is. Read-only: it is
/// the engine's (`<file id>-<n>/<name>`, drive_cache.rs).
public struct DriveOpened: Decodable, Equatable, Sendable {
    public let path: String
    public let version: Int

    public var url: URL { URL(fileURLWithPath: path) }
}

/// What the Drive's cache holds on this device, and the most it holds.
public struct DriveCacheUsage: Decodable, Equatable, Sendable {
    public let bytes: Int
    public let capBytes: Int
}

/* ---------- Refusals ---------- */

/// A refusal the worker gave a `code`: a question for the person (`exists`,
/// `deleted`, `unseen`), or something the app says in its own words
/// (`too_large`, `full`, `shared`, `moved_on`, `upload_gone`). `message` is
/// the worker's sentence; `body` its whole answer, from which `file` and
/// `current` are read. Every other failure is a `DoklinError`.
public struct DriveRefused: Error, LocalizedError, Equatable, Sendable {
    public let status: Int
    public let code: String
    public let message: String
    /// The answer's JSON.
    public let body: Data

    public init(status: Int, code: String, message: String, body: Data) {
        self.status = status
        self.code = code
        self.message = message
        self.body = body
    }

    public var errorDescription: String? { message }

    private struct Named: Decodable {
        let file: DriveFile?
        let current: DriveCurrent?
        let most: Int?
    }

    /// The file a question is about, when the answer names one.
    public var file: DriveFile? { (try? JSONDecoder().decode(Named.self, from: body))?.file }
    /// The most a refusal says something may be: a description's characters
    /// (`too_long`). The limit is the worker's, never a number typed here.
    public var most: Int? { (try? JSONDecoder().decode(Named.self, from: body))?.most }
    /// The version that is current, for `unseen` and `moved_on`.
    public var current: DriveCurrent? { (try? JSONDecoder().decode(Named.self, from: body))?.current }
}

/// A refusal as the engine keeps it: on an upload that stopped at it, or in
/// a command's answer.
public struct DriveQuestion: Codable, Equatable, Sendable {
    public let status: Int
    public let code: String
    public let error: String
    public let body: DriveQuestionBody

    public var refused: DriveRefused {
        DriveRefused(status: status, code: code, message: error, body: body.data)
    }
}

/// A refusal's whole answer, kept as its JSON.
public struct DriveQuestionBody: Codable, Equatable, Sendable {
    public let data: Data

    public init(from decoder: Decoder) throws {
        data = try (try? decoder.singleValueContainer().decode(AnyJSON.self)).map { try JSONEncoder().encode($0) } ?? Data("{}".utf8)
    }

    public func encode(to encoder: Encoder) throws {
        var c = encoder.singleValueContainer()
        try c.encode(try JSONDecoder().decode(AnyJSON.self, from: data))
    }
}

/// Any JSON, read and written as it is.
indirect enum AnyJSON: Codable, Equatable, Sendable {
    case null
    case bool(Bool)
    case number(Double)
    case string(String)
    case array([AnyJSON])
    case object([String: AnyJSON])

    init(from decoder: Decoder) throws {
        let c = try decoder.singleValueContainer()
        if c.decodeNil() {
            self = .null
        } else if let b = try? c.decode(Bool.self) {
            self = .bool(b)
        } else if let n = try? c.decode(Double.self) {
            self = .number(n)
        } else if let s = try? c.decode(String.self) {
            self = .string(s)
        } else if let a = try? c.decode([AnyJSON].self) {
            self = .array(a)
        } else {
            self = .object(try c.decode([String: AnyJSON].self))
        }
    }

    func encode(to encoder: Encoder) throws {
        var c = encoder.singleValueContainer()
        switch self {
        case .null: try c.encodeNil()
        case .bool(let b): try c.encode(b)
        case .number(let n):
            if n == n.rounded(), abs(n) < 9e15 { try c.encode(Int64(n)) } else { try c.encode(n) }
        case .string(let s): try c.encode(s)
        case .array(let a): try c.encode(a)
        case .object(let o): try c.encode(o)
        }
    }
}

/// A Drive command's answer: what was asked for, or the worker's refusal.
enum DriveTold<T: Decodable>: Decodable {
    case done(T)
    case refused(DriveQuestion)

    enum CodingKeys: String, CodingKey { case done, refused }

    init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        if let refused = try c.decodeIfPresent(DriveQuestion.self, forKey: .refused) {
            self = .refused(refused)
        } else {
            self = .done(try c.decode(T.self, forKey: .done))
        }
    }
}

/// An answer whose contents nobody reads.
public struct DriveNothing: Decodable, Sendable {
    public init(from decoder: Decoder) throws {}
}

/* ---------- Uploads ---------- */

/// Why an upload is not moving.
public enum DriveStall: String, Codable, Sendable {
    case offline
    case bulkWaits = "bulk-waits"
}

/// One upload on this device (`UploadJob`, engine/src/cloud/drive_uploads.rs
/// ⇄ `DriveUploadJob`, src/drive.ts: change all). `path` is the copy this
/// app handed the engine (`DriveStaging`).
public struct DriveUploadJob: Codable, Equatable, Hashable, Sendable, Identifiable {
    public enum State: String, Codable, Sendable {
        case waiting, uploading, paused, asking, failed
    }

    public let id: String
    public let space: String
    public let file: String?
    public let folder: String?
    public let name: String
    public let path: String
    public let size: Int
    public let ifRev: Int?
    public let keepBoth: Bool
    public let restore: Bool
    /// The id the new file is to have, once the domain answered the start
    /// (*Files in notes*): what a note links to while it uploads.
    public let reserved: String?
    public let state: State
    /// Bytes the domain holds, and those on their way.
    public let sent: Int
    public let stalled: DriveStall?
    public let question: DriveQuestion?
    public let error: String?

    public static func == (a: Self, b: Self) -> Bool {
        a.id == b.id && a.state == b.state && a.sent == b.sent && a.stalled == b.stalled && a.question == b.question
            && a.error == b.error && a.name == b.name && a.file == b.file && a.folder == b.folder && a.reserved == b.reserved
    }

    public func hash(into hasher: inout Hasher) { hasher.combine(id) }

    /// How far it is, 0 to 1.
    public var fraction: Double { size > 0 ? min(1, Double(sent) / Double(size)) : 0 }
}

/// Where an upload is aimed, and the answers its person already gave
/// (*Replacing a file*): `file` a new version of that file, else a file
/// called `name` (the source's own name when none is said) in `folder` (""
/// the top).
public struct DriveAim: Equatable, Sendable {
    public var space: String
    public var file: String?
    public var folder: String?
    public var name: String?
    public var ifRev: Int?
    public var keepBoth: Bool
    public var restore: Bool

    public init(
        space: String, file: String? = nil, folder: String? = nil, name: String? = nil, ifRev: Int? = nil, keepBoth: Bool = false,
        restore: Bool = false
    ) {
        self.space = space
        self.file = file
        self.folder = folder
        self.name = name
        self.ifRev = ifRev
        self.keepBoth = keepBoth
        self.restore = restore
    }

    /// Into a folder ("" the top).
    public static func folder(_ folder: String, in space: String) -> DriveAim { DriveAim(space: space, folder: folder) }
    /// A new version of a file, written over the one its person last saw.
    public static func version(of file: DriveFile) -> DriveAim { DriveAim(space: file.space, file: file.id, ifRev: file.version) }
}

/// An answer to the question an upload stopped at: `file` is *Replace*,
/// `ifRev` *Make yours the newest*, `keepBoth` and `restore` their own. An
/// empty answer tries it again as it is (*Try again*).
public struct DriveAnswer: Equatable, Sendable {
    public var file: String?
    public var ifRev: Int?
    public var keepBoth: Bool
    public var restore: Bool

    public init(file: String? = nil, ifRev: Int? = nil, keepBoth: Bool = false, restore: Bool = false) {
        self.file = file
        self.ifRev = ifRev
        self.keepBoth = keepBoth
        self.restore = restore
    }

    public static let again = DriveAnswer()
}

/// `cloud-drive-uploads`: the whole list of a workspace's uploads.
public struct DriveUploadsEvent: Decodable, Sendable {
    public let root: String
    public let uploads: [DriveUploadJob]
}

/// `cloud-drive-uploaded`: an upload landed — the job as it was, and the
/// commit's answer.
public struct DriveUploaded: Codable, Sendable {
    public let root: String
    public let job: DriveUploadJob
    public let committed: DriveCommitted
}

/// `cloud-drive-loading`: a version arriving, bytes so far of `total`.
public struct DriveLoading: Decodable, Equatable, Sendable {
    public let root: String
    public let file: String
    public let version: Int
    public let done: Int
    public let total: Int?
}

/// The engine's Drive events by name (`EV_DRIVE_*`, engine/src/cloud/status.rs).
public enum DriveEvent: Sendable {
    case uploads(DriveUploadsEvent)
    case uploaded(DriveUploaded)
    case loading(DriveLoading)

    public init?(_ event: EngineEvent) {
        switch event.name {
        case "cloud-drive-uploads": guard let e = event.decode(DriveUploadsEvent.self) else { return nil }; self = .uploads(e)
        case "cloud-drive-uploaded": guard let e = event.decode(DriveUploaded.self) else { return nil }; self = .uploaded(e)
        case "cloud-drive-loading": guard let e = event.decode(DriveLoading.self) else { return nil }; self = .loading(e)
        default: return nil
        }
    }

    public var root: String {
        switch self {
        case .uploads(let e): e.root
        case .uploaded(let e): e.root
        case .loading(let e): e.root
        }
    }
}

/* ---------- The calls ---------- */

/// A workspace's Drive, asked through the engine. `space` is the section
/// whose Drive is meant: "" Library, else a private library's, a My files'
/// or a Drive share's id.
public struct DriveClient: Sendable {
    public let root: String

    public init(root: String) {
        self.root = root
    }

    private func told<T: Decodable>(_ command: String, _ args: [String: JSONValue], as: T.Type = T.self) async throws -> T {
        var args = args
        args["root"] = .string(root)
        switch try await Engine.shared.call(command, args, as: DriveTold<T>.self) {
        case .done(let value): return value
        case .refused(let refusal): throw refusal.refused
        }
    }

    private func plain(_ command: String, _ args: [String: JSONValue] = [:]) async throws {
        var args = args
        args["root"] = .string(root)
        try await Engine.shared.run(command, args)
    }

    private static func cursor(_ after: DriveCursor?) -> JSONValue { after?.json ?? .null }
    private static func number(_ n: Int?) -> JSONValue { n.map(JSONValue.int) ?? .null }
    private static func flag(_ b: Bool) -> JSONValue { b ? .bool(true) : .null }

    /* Reading. */

    public func state() async throws -> DriveState {
        try await Engine.shared.call("cloud_drive_state", ["root": .string(root)])
    }

    public func places() async throws -> DrivePlaces {
        try await told("cloud_drive_places", [:])
    }

    public func folders(in space: String) async throws -> [DriveFolder] {
        struct Folders: Decodable { let folders: [DriveFolder] }
        return try await told("cloud_drive_folders", ["space": .string(space)], as: Folders.self).folders
    }

    public func list(space: String, folder: String, after: DriveCursor? = nil) async throws -> DriveListing {
        try await told("cloud_drive_list", ["space": .string(space), "folder": .string(folder), "after": Self.cursor(after)])
    }

    public func deleted(space: String, after: DriveCursor? = nil) async throws -> DriveDeletedPage {
        try await told("cloud_drive_deleted", ["space": .string(space), "after": Self.cursor(after)])
    }

    public func file(space: String, id: String) async throws -> DriveFileInfo {
        try await told("cloud_drive_file", ["space": .string(space), "id": .string(id)])
    }

    public func versions(space: String, id: String, after: DriveCursor? = nil) async throws -> DriveVersionsPage {
        try await told("cloud_drive_versions", ["space": .string(space), "id": .string(id), "after": Self.cursor(after)])
    }

    /* Folders. */

    public func newFolder(space: String, parent: String, name: String) async throws -> DriveFolder {
        try await told("cloud_drive_folder_new", ["space": .string(space), "parent": .string(parent), "name": .string(name)], as: DriveFolderAnswer.self)
            .folder
    }

    public func renameFolder(space: String, id: String, name: String) async throws -> DriveFolder {
        try await told(
            "cloud_drive_folder_change", ["space": .string(space), "id": .string(id), "name": .string(name), "parent": .null],
            as: DriveFolderAnswer.self
        ).folder
    }

    /// Move a folder within its section, or to another (`toSpace`).
    public func moveFolder(space: String, id: String, toSpace: String, toFolder: String) async throws -> DriveFolder {
        if toSpace == space {
            return try await told(
                "cloud_drive_folder_change", ["space": .string(space), "id": .string(id), "name": .null, "parent": .string(toFolder)],
                as: DriveFolderAnswer.self
            ).folder
        }
        return try await told(
            "cloud_drive_folder_move",
            ["space": .string(space), "id": .string(id), "toSpace": .string(toSpace), "toFolder": .string(toFolder)],
            as: DriveFolderAnswer.self
        ).folder
    }

    public func deleteFolder(space: String, id: String) async throws -> DriveCounts {
        struct Deleted: Decodable { let deleted: DriveCounts }
        return try await told("cloud_drive_folder_delete", ["space": .string(space), "id": .string(id)], as: Deleted.self).deleted
    }

    public func restoreFolder(space: String, id: String) async throws -> DriveFolderAnswer {
        try await told("cloud_drive_folder_restore", ["space": .string(space), "id": .string(id)])
    }

    /* Files. */

    /// Rename a file. The answer's `links` is the first round of the
    /// rewrite of the links that showed its old name (`linksWords` goes on).
    public func renameFile(space: String, id: String, name: String) async throws -> DriveFileAnswer {
        try await told(
            "cloud_drive_file_change", ["space": .string(space), "id": .string(id), "name": .string(name), "folder": .null]
        )
    }

    /// The next round of a rename's rewrite (`POST D/links/words`): the
    /// links to `file` whose words were `from` say `to`. `after` is the
    /// round before's `next`.
    public func linksWords(space: String, file: String, from: String, to: String, after: String?) async throws -> DriveLinksAnswer {
        try await told(
            "cloud_drive_links_words",
            ["space": .string(space), "file": .string(file), "from": .string(from), "to": .string(to), "after": .optional(after)]
        )
    }

    /// Go on with a rename's rounds while the answer names a next one
    /// (*Links*, a rename). `first` is the rename's own `links`.
    public func finishRename(space: String, file: String, from: String, to: String, first: DriveLinksAnswer?) async throws {
        var next = first?.next
        // A round that names the place it started at would never end.
        var seen: Set<String> = []
        while let after = next, seen.insert(after).inserted {
            next = try await linksWords(space: space, file: file, from: from, to: to, after: after).next
        }
    }

    /// A file's Copy link, as a note links to it (*Links*): to its newest
    /// version, or `pinned` to the version `at` names.
    public func copyLink(_ at: DriveAt, pinned: Bool) async throws -> String {
        struct Made: Decodable { let url: String }
        return try await told(
            "cloud_drive_copy_link",
            ["space": .string(at.space), "id": .string(at.file), "version": pinned ? .int(at.version) : .null],
            as: Made.self
        ).url
    }

    /* Tags, descriptions and search. */

    /// Say what a file is, in its person's words ("" clears it). Past the
    /// worker's limit is its refusal, `too_long`, in its sentence.
    public func describe(space: String, id: String, description: String) async throws -> DriveFile {
        try await told(
            "cloud_drive_file_change",
            ["space": .string(space), "id": .string(id), "name": .null, "folder": .null, "description": .string(description)],
            as: DriveFileAnswer.self
        ).file
    }

    /// Set tags on a file, or remove them, in one change. `today` is the
    /// day here, which a date tag's words are read on.
    public func setTags(space: String, id: String, set: [DriveTagSet], today: Day = Dates.today()) async throws -> DriveTagged {
        try await told(
            "cloud_drive_tags",
            ["space": .string(space), "id": .string(id), "set": .array(set.map(\.json)), "today": .string(Dates.iso(today))]
        )
    }

    /// Search the Drive. `after` is how many files the pages before
    /// carried. Days are read on this device's day, in its time zone.
    public func search(_ ask: DriveSearchAsk, after: Int = 0, today: Day = Dates.today(), zone: TimeZone = .current) async throws
        -> DriveSearchAnswer
    {
        let query = ask.query.trimmingCharacters(in: .whitespacesAndNewlines)
        return try await told(
            "cloud_drive_search",
            [
                "q": query.isEmpty ? .null : .string(query),
                "where": ask.filters.isEmpty ? .null : .strings(ask.filters),
                "kind": .optional(ask.kind?.rawValue), "type": .optional(ask.type),
                "within": .optional(ask.place?.written),
                "after": after > 0 ? .int(after) : .null,
                "today": .string(Dates.iso(today)), "zone": .string(zone.identifier),
            ]
        )
    }

    /// A tag was renamed in the list (`from` → `to`), or one of its values
    /// (`value` → `toValue`, with `to` the tag's name as it is): the Drive
    /// files' rows say the same, in every section (`POST
    /// /api/drive/tags/rename`).
    public func renameTag(from: String, to: String, value: String? = nil, toValue: String? = nil) async throws {
        _ = try await told(
            "cloud_drive_rename_tag",
            ["from": .string(from), "to": .string(to), "value": .optional(value), "toValue": .optional(toValue)],
            as: DriveNothing.self
        )
    }

    /// Move a file within its section, or to another (`toSpace`).
    public func moveFile(space: String, id: String, toSpace: String, toFolder: String) async throws -> DriveFile {
        if toSpace == space {
            return try await told(
                "cloud_drive_file_change", ["space": .string(space), "id": .string(id), "name": .null, "folder": .string(toFolder)],
                as: DriveFileAnswer.self
            ).file
        }
        return try await told(
            "cloud_drive_file_move",
            ["space": .string(space), "id": .string(id), "toSpace": .string(toSpace), "toFolder": .string(toFolder)],
            as: DriveFileAnswer.self
        ).file
    }

    public func deleteFile(space: String, id: String) async throws -> DriveFile {
        try await told("cloud_drive_file_delete", ["space": .string(space), "id": .string(id)], as: DriveFileAnswer.self).file
    }

    public func restoreFile(space: String, id: String) async throws -> DriveFileAnswer {
        try await told("cloud_drive_file_restore", ["space": .string(space), "id": .string(id)])
    }

    /// Make an older version the newest: a copy of it, written over `ifRev`.
    public func makeCurrent(space: String, id: String, version: Int, ifRev: Int) async throws -> DriveFile {
        try await told(
            "cloud_drive_make_current", ["space": .string(space), "id": .string(id), "version": .int(version), "ifRev": .int(ifRev)],
            as: DriveFileAnswer.self
        ).file
    }

    /// This person opened `version`: the dot goes.
    public func seen(space: String, file: String, version: Int) async throws {
        _ = try await told("cloud_drive_seen", ["space": .string(space), "file": .string(file), "version": .int(version)], as: DriveNothing.self)
    }

    /* Comments (*Comments*). */

    /// A file's comment threads, oldest first.
    public func comments(space: String, file: String) async throws -> [DriveThread] {
        struct Threads: Decodable { let threads: [DriveThread] }
        return try await told("cloud_drive_comments", ["space": .string(space), "file": .string(file)], as: Threads.self).threads
    }

    /// Write a comment on a file: a new thread, or a reply to `thread`.
    /// `people` is whom the `@` list picked, by the name written for each.
    public func comment(space: String, file: String, body: String, thread: String? = nil, people: [DrivePerson] = []) async throws
        -> DriveCommented
    {
        let picked: JSONValue =
            people.isEmpty ? .null : .array(people.map { JSONValue.object(["name": .string($0.name), "id": .string($0.id)]) })
        return try await told(
            "cloud_drive_comment",
            ["space": .string(space), "file": .string(file), "body": .string(body), "thread": .optional(thread), "people": picked]
        )
    }

    /// Mark a thread resolved, or open it again. Answers it as it is now.
    public func resolve(space: String, thread: String, resolved: Bool) async throws -> DriveThread {
        struct Answer: Decodable { let thread: DriveThread }
        return try await told(
            "cloud_drive_resolve", ["space": .string(space), "thread": .string(thread), "resolved": .bool(resolved)], as: Answer.self
        ).thread
    }

    /// Remove a thread and every comment of it.
    public func removeThread(space: String, thread: String) async throws {
        _ = try await told("cloud_drive_remove_thread", ["space": .string(space), "thread": .string(thread)], as: DriveNothing.self)
    }

    /// A link for the app's own player (`kind: "view"`, *Links for other
    /// tools*): never shown, never handed to anyone.
    public func viewLink(_ at: DriveAt) async throws -> URL {
        struct Made: Decodable { let link: DriveLink }
        let made = try await told(
            "cloud_drive_link_new",
            ["space": .string(at.space), "id": .string(at.file), "kind": "view", "version": .int(at.version), "hours": .null],
            as: Made.self
        )
        guard let text = made.link.url, let url = URL(string: text) else {
            throw DoklinError("The domain gave no address to play \(at.name) from. Try again.")
        }
        return url
    }

    /* Limits: the superadmin's. */

    public func storage() async throws -> DriveStorage {
        try await told("cloud_drive_storage", [:])
    }

    /// Set either limit, or both, in bytes. Answers them as they are now.
    public func setLimits(maxFileBytes: Int?, capBytes: Int?) async throws -> DriveLimits {
        try await told("cloud_drive_set_limits", ["maxFileBytes": Self.number(maxFileBytes), "capBytes": Self.number(capBytes)])
    }

    /* Sharing (*Sharing a folder or a file*). */

    /// Share a folder or a file of the section `parent` with `members`.
    public func share(parent: String, folder: String?, file: String?, members: [String]) async throws {
        _ = try await told(
            "cloud_drive_share",
            ["parent": .string(parent), "folder": .optional(folder), "file": .optional(file), "members": .strings(members)],
            as: DriveNothing.self
        )
    }

    public func shareMember(id: String, memberId: String, add: Bool) async throws {
        _ = try await told("cloud_drive_share_member", ["id": .string(id), "memberId": .string(memberId), "add": .bool(add)], as: DriveNothing.self)
    }

    public func shareRename(id: String, name: String) async throws {
        _ = try await told("cloud_drive_share_rename", ["id": .string(id), "name": .string(name)], as: DriveNothing.self)
    }

    public func shareDelete(id: String) async throws {
        _ = try await told("cloud_drive_share_delete", ["id": .string(id)], as: DriveNothing.self)
    }

    /// Put a Drive share in a folder (`folder` "" the top) of a section it
    /// may sit in: its own, or a My files, a private library or a shared
    /// Drive folder (`space`). The people of the section it sits in move it.
    public func sharePlace(id: String, space: String, folder: String) async throws {
        _ = try await told(
            "cloud_drive_share_place", ["id": .string(id), "folder": .string(folder), "parent": .string(space)], as: DriveNothing.self
        )
    }

    public func shareRestore(id: String) async throws {
        _ = try await told("cloud_drive_share_restore", ["id": .string(id)], as: DriveNothing.self)
    }

    /* Uploads: the engine's list, which outlives the app. */

    public func uploads() async throws -> [DriveUploadJob] {
        try await Engine.shared.call("cloud_drive_uploads", ["root": .string(root)])
    }

    /// Add an upload of the file at `path` (a copy `DriveStaging` made).
    /// `reserve`: a file put into a note, started with the domain before
    /// the answer, which then says the id the new file will have
    /// (`reserved`); a refusal of the start is thrown (`DriveRefused`).
    public func upload(path: URL, aim: DriveAim, reserve: Bool = false) async throws -> DriveUploadJob {
        try await told(
            "cloud_drive_upload",
            [
                "space": .string(aim.space), "path": .string(path.path),
                "file": .optional(aim.file), "folder": aim.file == nil ? .string(aim.folder ?? "") : .null,
                "name": .optional(aim.name), "ifRev": Self.number(aim.ifRev),
                "keepBoth": Self.flag(aim.keepBoth), "restore": Self.flag(aim.restore), "reserve": Self.flag(reserve),
            ]
        )
    }

    public func pause(_ id: String, _ paused: Bool) async throws {
        try await plain("cloud_drive_upload_pause", ["id": .string(id), "paused": .bool(paused)])
    }

    public func cancel(_ id: String) async throws {
        try await plain("cloud_drive_upload_cancel", ["id": .string(id)])
    }

    public func answer(_ id: String, _ answer: DriveAnswer) async throws {
        try await plain(
            "cloud_drive_upload_answer",
            [
                "id": .string(id), "file": .optional(answer.file), "ifRev": Self.number(answer.ifRev),
                "keepBoth": Self.flag(answer.keepBoth), "restore": Self.flag(answer.restore),
            ]
        )
    }

    /* Bytes. */

    /// A version on this device: its cached copy, downloaded first when it
    /// is not held (`cloud-drive-loading` tells how far).
    public func open(_ at: DriveAt) async throws -> DriveOpened {
        try await told(
            "cloud_drive_open", ["space": .string(at.space), "id": .string(at.file), "version": .int(at.version), "name": .string(at.name)]
        )
    }

    /// A version's larger thumbnail on this device, when it has one.
    public func preview(space: String, id: String, version: Int) async throws -> URL? {
        let path: String? = try await Engine.shared.call(
            "cloud_drive_preview", ["root": .string(root), "space": .string(space), "id": .string(id), "version": .int(version)]
        )
        return path.map { URL(fileURLWithPath: $0) }
    }

    public func cache() async throws -> DriveCacheUsage {
        try await Engine.shared.call("cloud_drive_cache", ["root": .string(root)])
    }

    public func clearCache() async throws -> DriveCacheUsage {
        try await Engine.shared.call("cloud_drive_cache_clear", ["root": .string(root)])
    }
}

/* ---------- Files handed to the engine ---------- */

/// What this iPhone hands the engine to upload. The engine keeps an upload's
/// path until it lands, across launches (`uploads.json`), so a file picked
/// from Photos or Files — which iOS hands over as a copy it takes back — is
/// copied here first, one folder each: `<Application Support>/Doklin/
/// drive-uploads/<random>/<name>`. That folder goes when its upload leaves
/// the list, landed or cancelled; `sweep` takes any that no upload names.
public enum DriveStaging {
    /// The folder the copies are kept in, beside the engine's own files
    /// (none of it is in a backup: `EngineSetup.onThisPhone`).
    public static func folder(in dataDirectory: URL) -> URL {
        dataDirectory.appendingPathComponent("drive-uploads", isDirectory: true)
    }

    /// Copy (or move, when the file is already this app's to take) `source`
    /// in, under `name`. Answers the copy.
    public static func take(_ source: URL, name: String, in dataDirectory: URL, move: Bool = false) throws -> URL {
        let files = FileManager.default
        let dir = folder(in: dataDirectory).appendingPathComponent(UUID().uuidString, isDirectory: true)
        try files.createDirectory(at: dir, withIntermediateDirectories: true)
        let copy = dir.appendingPathComponent(safeName(name))
        do {
            if move { try files.moveItem(at: source, to: copy) } else { try files.copyItem(at: source, to: copy) }
        } catch {
            try? files.removeItem(at: dir)
            throw DoklinError("Doklin couldn’t read \(name) to upload it.")
        }
        return copy
    }

    /// Write `data` in under `name`: a picture Photos hands over as bytes.
    public static func take(_ data: Data, name: String, in dataDirectory: URL) throws -> URL {
        let files = FileManager.default
        let dir = folder(in: dataDirectory).appendingPathComponent(UUID().uuidString, isDirectory: true)
        try files.createDirectory(at: dir, withIntermediateDirectories: true)
        let copy = dir.appendingPathComponent(safeName(name))
        do {
            try data.write(to: copy)
        } catch {
            try? files.removeItem(at: dir)
            throw DoklinError("Doklin couldn’t keep \(name) to upload it.")
        }
        return copy
    }

    /// Whether `path` is a copy kept here: a file in a folder of its own,
    /// directly under the copies' folder.
    public static func holds(_ path: String, in dataDirectory: URL) -> Bool {
        let dir = URL(fileURLWithPath: path).standardizedFileURL.deletingLastPathComponent()
        return dir.deletingLastPathComponent().path == folder(in: dataDirectory).standardizedFileURL.path
    }

    /// Let go of a copy: its upload left the list.
    public static func release(_ path: String, in dataDirectory: URL) {
        guard holds(path, in: dataDirectory) else { return }
        try? FileManager.default.removeItem(at: URL(fileURLWithPath: path).standardizedFileURL.deletingLastPathComponent())
    }

    /// Take every copy no upload of any workspace names: `kept` is every
    /// listed upload's path.
    public static func sweep(keeping kept: [String], in dataDirectory: URL) {
        let files = FileManager.default
        let root = folder(in: dataDirectory)
        let keep = Set(kept.map { URL(fileURLWithPath: $0).deletingLastPathComponent().standardizedFileURL.resolvingSymlinksInPath().path })
        guard let dirs = try? files.contentsOfDirectory(at: root, includingPropertiesForKeys: nil) else { return }
        for dir in dirs where !keep.contains(dir.standardizedFileURL.resolvingSymlinksInPath().path) {
            try? files.removeItem(at: dir)
        }
    }

    /// A name as one path segment: what the worker would take (`validItemName`).
    static func safeName(_ name: String) -> String {
        let cleaned = name.replacingOccurrences(of: "/", with: "-").replacingOccurrences(of: "\0", with: "")
        return cleaned.isEmpty || cleaned == "." || cleaned == ".." ? "file" : cleaned
    }
}

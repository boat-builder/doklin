// Drive files in notes on this iPhone (docs/drive-plan.md, *Files in
// notes*): what the note editor's page and the app say to each other about
// the Drive, without either reaching a domain.
//
// The page (src/ios-editor/drive.ts) asks the Drive's questions over the
// editor's bridge and the app answers them through `DriveClient`, in the
// worker's own shapes (`DriveBridge`). Bytes never cross the bridge to be
// drawn: a version this iPhone holds is served to the page's `<img>`,
// `<video>` and `<audio>` from the app's own scheme, at the addresses here
// (`DriveServed` ⇄ src/ios-editor/drive.ts, change both), by ranges where
// a player asks for them (`ByteRange`).

import Foundation

/* ---------- What the page is served ---------- */

/// A Drive file's bytes as the editor's page may load them, under
/// `doklin-editor://app/drive/`. Only what the app answered a question
/// with is served: the page cannot name a file into being.
public enum DriveServed: Equatable, Hashable, Sendable {
    /// A version from the engine's cache: `/drive/v/<file>/<version>/<name>`.
    case version(file: String, version: Int)
    /// Its larger thumbnail: `/drive/p/<file>/<version>`.
    case preview(file: String, version: Int)
    /// The file an upload is sending, from the app's own copy:
    /// `/drive/u/<upload id>`.
    case upload(String)

    public static let root = "/drive/"

    /// The address the page is given. `name` ends a version's, so a player
    /// reads the file's type off it.
    public func path(name: String = "") -> String {
        func segment(_ text: String) -> String {
            var allowed = CharacterSet.urlPathAllowed
            allowed.remove(charactersIn: "/?#%")
            return text.addingPercentEncoding(withAllowedCharacters: allowed) ?? text
        }
        switch self {
        case .version(let file, let version):
            return "\(Self.root)v/\(segment(file))/\(version)/\(segment(name.isEmpty ? "file" : name))"
        case .preview(let file, let version):
            return "\(Self.root)p/\(segment(file))/\(version)"
        case .upload(let id):
            return "\(Self.root)u/\(segment(id))"
        }
    }

    /// What a path the page asked for names; nil for any other. `path` is
    /// as the scheme's handler reads it, percent-decoded.
    public init?(path: String) {
        guard path.hasPrefix(Self.root) else { return nil }
        let parts = path.dropFirst(Self.root.count).split(separator: "/", omittingEmptySubsequences: false).map(String.init)
        guard let kind = parts.first else { return nil }
        switch kind {
        case "v":
            guard parts.count >= 4, !parts[1].isEmpty, let version = Int(parts[2]), version > 0 else { return nil }
            self = .version(file: parts[1], version: version)
        case "p":
            guard parts.count == 3, !parts[1].isEmpty, let version = Int(parts[2]), version > 0 else { return nil }
            self = .preview(file: parts[1], version: version)
        case "u":
            guard parts.count == 2, !parts[1].isEmpty else { return nil }
            self = .upload(parts[1])
        default:
            return nil
        }
    }
}

/// The part of a file a request asks for (`Range: bytes=…`): what a
/// `<video>` and an `<audio>` read a file by.
public enum ByteRange: Equatable, Sendable {
    /// No range was asked for: the whole file.
    case whole
    /// These bytes, `lowerBound` to `upperBound` exclusive.
    case part(Range<Int>)
    /// A range the file does not have.
    case none

    /// Read a `Range` header against a file of `size` bytes. Only one
    /// range is read; a header that is no byte range is taken as none.
    public static func parse(_ header: String?, size: Int) -> ByteRange {
        guard let header = header?.trimmingCharacters(in: .whitespaces), !header.isEmpty else { return .whole }
        guard header.lowercased().hasPrefix("bytes=") else { return .whole }
        let said = header.dropFirst("bytes=".count).split(separator: ",").first.map { $0.trimmingCharacters(in: .whitespaces) } ?? ""
        guard let dash = said.firstIndex(of: "-") else { return .none }
        let from = String(said[said.startIndex..<dash])
        let to = String(said[said.index(after: dash)...])
        if from.isEmpty {
            // The last n bytes.
            guard let last = Int(to), last > 0, size > 0 else { return .none }
            return .part(max(0, size - last)..<size)
        }
        guard let start = Int(from), start >= 0, start < size else { return .none }
        if to.isEmpty { return .part(start..<size) }
        guard let end = Int(to), end >= start else { return .none }
        return .part(start..<min(size, end + 1))
    }
}

/* ---------- What the page is answered ---------- */

/// A Drive answer as the page reads it: the worker's shapes, as the Mac's
/// page gets them from the engine. A value this iPhone decoded is encoded
/// again, an absent field staying absent (the page tells `undefined` from
/// `null`, as `deletedAt` and `reserved` are told).
public enum DriveBridge {
    /// `value` as what a message to the page may hold.
    public static func json<T: Encodable>(_ value: T) throws -> Any {
        try JSONSerialization.jsonObject(with: JSONEncoder().encode(value), options: [.fragmentsAllowed])
    }

    /// A refusal as the page throws it (`DriveRefused`, src/drive.ts): its
    /// status, its code, the worker's sentence and its whole answer.
    public static func refusal(_ refused: DriveRefused) -> [String: Any] {
        let body = (try? JSONSerialization.jsonObject(with: refused.body)) as? [String: Any] ?? [:]
        return ["status": refused.status, "code": refused.code, "error": refused.message, "body": body]
    }
}

/* ---------- Recent ---------- */

/// The Drive files this iPhone put into a note or opened in the viewer
/// lately, newest first: the picker's Recent (*Files in notes*; the Mac's
/// is `driveLinks.recent`, src/driveLinks.ts). This device's own list, one
/// per workspace; only ids are kept, and what each file is now is asked of
/// the domain when the picker shows.
public enum DriveRecent {
    /// How many are kept (`RECENT_MOST`).
    public static let most = 12

    static func key(_ wsId: String) -> String { "drive-recent:\(wsId)" }

    public static func list(_ wsId: String, in defaults: UserDefaults = .standard) -> [DriveTarget] {
        let kept = defaults.array(forKey: key(wsId)) as? [[String: String]] ?? []
        return kept.compactMap { row in
            guard let space = row["space"], let file = row["file"], !file.isEmpty else { return nil }
            return DriveTarget(space: space, file: file, version: nil)
        }
    }

    /// This iPhone used a file: it leads the list.
    public static func used(space: String, file: String, wsId: String, in defaults: UserDefaults = .standard) {
        let kept = list(wsId, in: defaults)
        // Already the first: nothing to write.
        if let first = kept.first, first.file == file, first.space == space { return }
        var next = [["space": space, "file": file]]
        for row in kept where row.file != file { next.append(["space": row.space, "file": row.file]) }
        defaults.set(Array(next.prefix(most)), forKey: key(wsId))
    }

    /// The workspace left this iPhone.
    public static func forget(_ wsId: String, in defaults: UserDefaults = .standard) {
        defaults.removeObject(forKey: key(wsId))
    }
}

// *Linked from*: the notes that link to a document, listed at its end.
// Which notes those are is the engine's to say (`cloud_linkers`,
// engine/src/links/mod.rs), read off this iPhone's copy of every section. How
// they are listed is the Mac's (src/LinkedFrom.tsx): change both.

import Foundation

/// A note that links to the document on screen.
public struct LinkedNote: Identifiable, Equatable, Sendable {
    /// Where it is in the workspace: `Library/GTM/launch-plan.md`.
    public let path: String

    public init(path: String) {
        self.path = path
    }

    public var id: String { path }
    /// Its name, which is its title.
    public var name: String { DocLinks.documentName(path) }
    /// The folders it is in, as a search result says them: "Library › GTM".
    public var place: String { DocLinks.directory(of: path).replacingOccurrences(of: "/", with: " › ") }
}

public enum LinkedFrom {
    /// How many notes are listed before the rest wait behind *Show all*…
    public static let shown = 8
    /// …which is not offered for fewer than this many more.
    public static let spare = 3

    /// The notes at `paths` by name, as a person reads names: case and
    /// accents aside, "Note 2" before "Note 10". Two of one name go by
    /// their paths.
    public static func notes(at paths: [String]) -> [LinkedNote] {
        paths.map(LinkedNote.init(path:)).sorted { a, b in
            switch a.name.compare(b.name, options: [.caseInsensitive, .diacriticInsensitive, .numeric]) {
            case .orderedAscending: return true
            case .orderedDescending: return false
            case .orderedSame: return a.path < b.path
            }
        }
    }

    /// The notes listed at once: every one when `all` were asked for, or
    /// when *Show all* would bring only a few more.
    public static func listed(_ notes: [LinkedNote], all: Bool) -> [LinkedNote] {
        !all && notes.count >= shown + spare ? Array(notes.prefix(shown)) : notes
    }

    /// How many there are, in words: "1 note", "12 notes".
    public static func count(_ notes: Int) -> String {
        notes == 1 ? "1 note" : "\(notes) notes"
    }
}

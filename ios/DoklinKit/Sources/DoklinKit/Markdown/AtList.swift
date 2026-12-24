// What the `@` list offers a comment's field, as it offers a note's text.
//
// An `@` opens the list where it stands apart: at the start, or after a
// space or punctuation; never inside a word (an email address stays one).
// What is typed after it filters the list's groups: **Date**
// (`Dates.offers`), **People** (`Mentions.offered`: those who can open the
// document, a line, then everyone else), in a comment on a note **Your
// agents** (`Agents.taggable`) and **Documents** (`DocLinks.offered`). A
// space when nothing matches ends the list and leaves the text as typed,
// unless a date is being typed, which has a space in it. A pick writes plain
// words: a date as it is said, `@Name`, or a link (`DocLinks.wordsLink`).
//
// A port of src/atList.ts (`atOpens`, `atHolds`, `atRows`, `atEnded`,
// `atNone`, `AT_GROUP`) and of what a document's row says
// (`AtListView.show`, src/atListView.ts): change both;
// verify-harness/at-fixture.json holds them to it. The note's own list is
// that code itself, in the editor's page (src/ios-editor/), so only a
// comment's fields ask here.

import Foundation

/// One thing the list offers.
public enum AtRow: Equatable, Sendable {
    case date(DateOffer)
    /// `opens`: whether they can open the document.
    case person(MentionPerson, opens: Bool)
    case agent(MentionPerson)
    case document(WorkspaceDocument)

    /// What its group of rows is called.
    public var group: String {
        switch self {
        case .date: return "Date"
        case .person: return "People"
        case .agent: return "Your agents"
        case .document: return "Documents"
        }
    }
}

/// What the list has to offer from, where it opened.
public struct AtSource: Sendable {
    /// The documents a link can go to: `index` nil while they are being
    /// found, `from` the document the link is written on, `recent` what
    /// changed lately, latest first.
    public struct Documents: Sendable {
        public var index: DocumentIndex?
        public var from: String?
        public var recent: [String]

        public init(index: DocumentIndex?, from: String?, recent: [String]) {
            self.index = index
            self.from = from
            self.recent = recent
        }
    }

    /// The people who can be mentioned; nil where nobody can be (a document
    /// in no section, a directory not heard yet).
    public var people: [MentionPerson]?
    /// Who can open the document, by member id; nil when everyone can.
    public var readers: Set<String>?
    /// The person's own agents a tag here calls: none where a tag calls
    /// nobody, as in a file's comments.
    public var agents: [MentionPerson]
    /// Nil where a link has no place.
    public var documents: Documents?

    public init(people: [MentionPerson]?, readers: Set<String>?, agents: [MentionPerson] = [], documents: Documents?) {
        self.people = people
        self.readers = readers
        self.agents = agents
        self.documents = documents
    }
}

public enum AtList {
    /// How many people, how many agents and how many documents the list shows.
    static let peopleRows = 5
    static let agentRows = 5
    static let documentRows = 6
    /// Past this many units after the `@`, it was not a pick.
    static let longest = 60

    /// Whether an `@` typed at `at` of `text`, in UTF-16 units, opens the list.
    public static func opens(_ text: String, at: Int) -> Bool { Mentions.standsApart(text, at: at) }

    /// Whether `query`, what is between the `@` and the end of what was
    /// typed, can still be the start of a pick: not too long, on one line,
    /// no space straight after the `@`.
    public static func holds(_ query: String) -> Bool {
        let units = query.utf16
        return units.count <= longest && !units.contains(0x0A) && units.first != 0x20
    }

    /// What the list offers for `query` on the day `today`: dates, then
    /// people, then the person's own agents, then documents.
    public static func rows(for query: String, from source: AtSource, today: Day) -> [AtRow] {
        var rows: [AtRow] = Dates.offers(for: query, today: today).map { AtRow.date($0) }
        if let people = source.people {
            for found in Mentions.offered(for: query, people: people, readers: source.readers).prefix(peopleRows) {
                rows.append(AtRow.person(found.person, opens: found.opens))
            }
        }
        for found in Mentions.offered(for: query, people: source.agents, readers: nil).prefix(agentRows) {
            rows.append(AtRow.agent(found.person))
        }
        if let documents = source.documents, let index = documents.index {
            for document in DocLinks.offered(for: query, note: documents.from, in: index, recent: documents.recent).prefix(documentRows) {
                rows.append(AtRow.document(document))
            }
        }
        return rows
    }

    /// Whether the list has ended: `rows`, what it offers for `query`, is
    /// nothing, after a space. It was text after all. A date being typed
    /// keeps it open through its space.
    public static func ended(_ query: String, rows: [AtRow]) -> Bool {
        rows.isEmpty && query.utf16.last == 0x20 && !Dates.begun(query)
    }

    /// What the list says when it offers nothing for `query`; nil when it
    /// has nothing to say, and does not show.
    public static func none(for query: String, from source: AtSource) -> String? {
        if Dates.begun(query) { return Dates.hint }
        if let documents = source.documents {
            if documents.index == nil { return "Finding documents…" }
            return source.people != nil ? "No person or document is called that." : "No document is called that."
        }
        return source.people != nil ? "No person is called that." : nil
    }

    /* ---------- A field that takes picks ---------- */

    /// What a field's text is asking the list for: where its `@` is, in
    /// UTF-16 units, what was typed after it, what the list offers for
    /// that, and what it says when it offers nothing.
    public struct Asking: Equatable, Sendable {
        public let at: Int
        public let query: String
        public let rows: [AtRow]
        public let none: String?
    }

    /// What a field's text is asking the list for, or nil when the list is
    /// not up. A field here writes at its end, so the last `@` is the one
    /// being typed: the list is up from the moment it is typed, where it
    /// stands apart, and narrows with each character after it, until a pick,
    /// or a space with nothing left to offer. Once it has ended it stays
    /// down, whatever is typed next. `settled`: where what was picked
    /// already ends, in UTF-16 units; an `@` before it asks for nothing.
    public static func asking(in text: String, from settled: Int = 0, source: AtSource, today: Day) -> Asking? {
        let units = Array(text.utf16)
        guard let at = units.lastIndex(of: 0x40), at >= settled, opens(text, at: at) else { return nil }
        let typed = units[(at + 1)...]
        let query = String(decoding: typed, as: UTF16.self)
        guard holds(query) else { return nil }
        // It ended at a space already typed: what follows is text.
        for end in typed.indices where typed[end] == 0x20 && end + 1 < units.count {
            let before = String(decoding: units[(at + 1)...end], as: UTF16.self)
            if ended(before, rows: rows(for: before, from: source, today: today)) { return nil }
        }
        let offered = rows(for: query, from: source, today: today)
        if ended(query, rows: offered) { return nil }
        let said = offered.isEmpty ? none(for: query, from: source) : nil
        return offered.isEmpty && said == nil ? nil : Asking(at: at, query: query, rows: offered, none: said)
    }

    /* ---------- A document's row ---------- */

    /// What a document's row says of where it is: its name, its folder
    /// below the one at the top of the workspace, and, for one in another
    /// section than the document the `@` was typed on, that section's name
    /// and who can open it.
    public struct DocumentWords: Equatable, Sendable {
        public let name: String
        public let folder: String
        public let section: String?
        public let who: String?
    }

    /// What the row of `document` says, for a field on a document in
    /// `section` (nil: Library) of the workspace called `workspace`.
    /// `shares` names the share or the private library a document is in
    /// (`Sections.named`), for the sentence that says who can open it.
    public static func words(
        of document: WorkspaceDocument, among section: String?, workspace: String, shares: [String: DocLinks.ShareNamed] = [:]
    ) -> DocumentWords {
        let elsewhere = document.section != section
        return DocumentWords(
            name: DocLinks.documentName(document.path),
            // In a space, its first folder is its section's: a private library's too.
            folder: DocLinks.folderWithin(document.path, inSection: document.section != nil),
            section: elsewhere ? DocLinks.sectionName(document.path) : nil,
            who: elsewhere
                ? document.section.map { DocLinks.whoCanOpen(document, workspace: workspace, share: shares[$0]) }
                : nil
        )
    }
}

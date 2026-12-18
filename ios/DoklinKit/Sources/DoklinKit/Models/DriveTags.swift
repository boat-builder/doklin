// Tags, descriptions and search on the Drive (docs/drive-plan.md, *Tags,
// descriptions and search*): a Drive file takes the workspace's tags
// exactly as a document does — the same list, kinds, values and `where`
// grammar (Markdown/Tags.swift) — and differs in one thing: a note's tags
// are lines of its text, a file's are rows the worker keeps. So nothing
// here decides what a tag may hold: a change is asked of the worker, whose
// refusals are the documents' own sentences.
//
// What is here is what a folder's search asks for: the words typed, with
// the tokens the documents' search takes split off them, and what the
// chips picked, written as `where` filters. The worker reads the days
// (`today`, `zone`) and whom a name means.

import Foundation

/// When a file was last edited, as the Edited chip asks.
public enum DriveEdited: String, CaseIterable, Hashable, Sendable {
    case today
    case week
    case month

    /// How many days back it reaches, today among them.
    var days: Int {
        switch self {
        case .today: 1
        case .week: 7
        case .month: 30
        }
    }

    public var label: String {
        switch self {
        case .today: DriveWords.editedToday
        case .week: DriveWords.editedWeek
        case .month: DriveWords.editedMonth
        }
    }
}

/// What the Tag chip asks of one tag: any value of it, one value, a person
/// tag's person (`me`, or a name one person here has), or a date tag's
/// days.
public enum DriveTagWant: Hashable, Sendable {
    case anyValue
    case value(String)
    case me
    case person(String)
    /// A date tag's day is today or before.
    case dueByToday
    /// A date tag's day is today or one of the six after.
    case dueThisWeek
}

/// The tag the Tag chip picked, and what of it.
public struct DriveTagPick: Hashable, Sendable {
    public let name: String
    public let want: DriveTagWant

    public init(name: String, want: DriveTagWant) {
        self.name = name
        self.want = want
    }

    /// As the `where` grammar writes it: `Status:Final`, `Owner:me`, a name
    /// alone for any value, a date tag's days as comparisons.
    func filters(today: Day) -> [String] {
        switch want {
        case .anyValue: [name]
        case .value(let value): ["\(name):\(value)"]
        case .me: ["\(name):me"]
        case .person(let person): ["\(name):\(person)"]
        case .dueByToday: ["\(name):<=\(Dates.iso(today))"]
        case .dueThisWeek: ["\(name):>=\(Dates.iso(today))", "\(name):<=\(Dates.iso(Dates.plus(today, 6)))"]
        }
    }

    /// The chip, once picked: "Status: Final", "Status: any", "Owner: Me".
    public var label: String {
        switch want {
        case .anyValue: DriveWords.tagChip(name, nil)
        case .value(let value): DriveWords.tagChip(name, value)
        case .me: DriveWords.tagChip(name, DriveWords.filterMe)
        case .person(let person): DriveWords.tagChip(name, person)
        case .dueByToday: DriveWords.tagChip(name, DriveWords.dayTodayOrBefore.lowercased())
        case .dueThisWeek: DriveWords.tagChip(name, DriveWords.dayNext7.lowercased())
        }
    }
}

/// Who last edited a file, as the Person chip asks: this person, or
/// somebody by the name the directory has for them (`named`), shown as the
/// app says who (`shown`: "Maya", "Maya’s Research agent").
public enum DriveEditor: Hashable, Sendable {
    case me
    case named(String, shown: String)

    var filter: String {
        switch self {
        case .me: "\(DriveFilter.editedByName):me"
        case .named(let name, _): "\(DriveFilter.editedByName):\(name)"
        }
    }

    public var label: String {
        switch self {
        case .me: DriveWords.personChip(DriveWords.filterMe)
        case .named(_, let shown): DriveWords.personChip(shown)
        }
    }
}

/// What a folder of the Drive is searched for: the words in its box, and
/// its chips — Type, Tag, Person (who last edited), Edited (when). `whole`
/// widens it from the folder and everything beneath to the whole Drive.
/// Nothing of it is kept: leaving the folder clears it.
public struct DriveFilter: Equatable, Sendable {
    /// The automatic tags a chip filters by, by their only names
    /// (`TagKind.automatic`).
    static var editedName: String { TagKind.edited.autoName ?? "Edited" }
    static var editedByName: String { TagKind.editedBy.autoName ?? "Edited by" }

    public var text = ""
    public var kind: DriveKind?
    public var tag: DriveTagPick?
    public var by: DriveEditor?
    public var edited: DriveEdited?
    public var whole = false

    public init() {}

    /// Whether it asks for anything: where to look alone asks for nothing,
    /// and the folder shows as it is.
    public var isActive: Bool {
        !text.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty || kind != nil || tag != nil || by != nil || edited != nil
    }

    /// What is asked of the worker, looking in `place` and beneath unless
    /// `whole`: the box's words with their tag tokens split off as the
    /// documents' search splits them (`Tags.searchQuery`), then the chips.
    public func ask(in place: DriveSearchAsk.Place, list: [TagDef], today: Day = Dates.today()) -> DriveSearchAsk {
        let typed = Tags.searchQuery(text, list: list, today: today)
        var filters = typed.tags.map(Self.written)
        if let tag { filters += tag.filters(today: today) }
        if let by { filters.append(by.filter) }
        if let edited {
            let from = Dates.plus(today, 1 - edited.days)
            filters.append(edited == .today ? "\(Self.editedName):\(Dates.iso(today))" : "\(Self.editedName):>=\(Dates.iso(from))")
        }
        return DriveSearchAsk(
            query: typed.text.trimmingCharacters(in: .whitespacesAndNewlines), filters: filters, kind: kind, place: whole ? nil : place
        )
    }

    /// A search's tag token as the `where` grammar writes it: `status:Doing`,
    /// `due:<=2026-12-20`, a name alone for any value.
    public static func written(_ filter: TagFilter) -> String {
        guard let value = filter.value else { return filter.name }
        return "\(filter.name):\(filter.op?.rawValue ?? "")\(value)"
    }
}

extension DriveFile {
    /// Its tags as the documents' chips take them (`TagsRow`), in the
    /// list's order.
    public var noteTags: [NoteTag] { tags.map(\.note) }

    /// Whom a person tag of it means, as its chip shows them: the member
    /// its row names, by their name now, grey once removed; a row that names
    /// nobody shows as written.
    public func person(of tag: NoteTag, people: [MentionPerson]) -> (id: String?, name: String, gone: Bool) {
        guard let member = tags.first(where: { $0.name == tag.name })?.person else { return (nil, tag.value, false) }
        let now = Mentions.shown(member, written: tag.value, people: people)
        return (member, now.name, now.gone)
    }
}

import DoklinKit
import SwiftUI

/// What the tag controls can ask for. Nil where the note can't be changed
/// here: another device holds it, this person may not work, or it is a
/// version.
struct TagActions {
    /// Give the note a value for a tag, both spelled as the list spells
    /// them, or (nil) clear it.
    var set: (String, String?) -> Void
    /// *Pick a day…*, for a date tag: the calendar, on the note's day.
    var pickDay: (String) -> Void
    /// A person tag set to somebody: the person picked, whose record the
    /// note files.
    var setPerson: (String, MentionPerson) -> Void
    /// *Pick a person…*, for a person tag: the people, to find one.
    var pickPerson: (String) -> Void
    /// The person at this iPhone, whom *Me* sets a person tag to; nil
    /// where they are no person of the workspace.
    var me: MentionPerson?
    /// *New tag…*, from a note: the note gets one of its values.
    var newTag: () -> Void
    /// *Edit Status…*: the tag's sheet.
    var edit: (String) -> Void
}

/// A note's tags, right below its title, as the Mac shows them
/// (src/TagsRow.tsx): a chip per tag in the list's order, the automatic
/// ones the list shows among them (nobody sets those: no menu), then *Tag*. A
/// chip's menu sets the value (a date tag's: today, tomorrow, or a day from
/// the calendar; a person tag's: me, or a person found in a list), removes
/// the tag or edits it; *Tag* offers the tags the note lacks, and *New
/// tag…*. A value the list lacks, or a date tag's line that isn't a day,
/// shows dashed; a day shows as "Dec 20"; a person as their name now, grey
/// once removed. A note with no chips has no row: *Add tag* is in its
/// More menu.
///
/// A Drive file's Details show the same row for the file's tags
/// (`DriveDetails`), which has nowhere else to add the first from: there
/// *Add tag* stands alone until the file has one (`addWhenEmpty`).
struct TagsRow: View {
    let tags: [NoteTag]
    let list: [TagDef]
    var actions: TagActions?
    /// An automatic tag's value for the note (`FactWords.chip`), nil when
    /// its facts don't say.
    var auto: (TagDef) -> String? = { _ in nil }
    /// Whom a person tag names, by their name now (`DocumentModel.person`).
    var person: (NoteTag) -> (name: String, gone: Bool)? = { _ in nil }
    /// Show *Add tag* where there is no chip yet: a Drive file's row.
    var addWhenEmpty = false

    private enum Chip: Identifiable {
        case tag(NoteTag, TagDef)
        case auto(TagDef, String)

        var id: String {
            switch self {
            case .tag(let tag, _): return tag.name
            case .auto(let def, _): return def.name
            }
        }
    }

    /// In the list's order: the note's tags, and the automatic ones the
    /// list shows that its facts say.
    private var chips: [Chip] {
        list.compactMap { (def: TagDef) -> Chip? in
            if def.isAutomatic { return self.auto(def).map { Chip.auto(def, $0) } }
            return tags.first { $0.name == def.name }.map { Chip.tag($0, def) }
        }
    }

    var body: some View {
        let shown = chips
        if !shown.isEmpty || (addWhenEmpty && actions != nil) {
            ChipFlow {
                ForEach(shown) { chip in
                    switch chip {
                    case .auto(let def, let value):
                        AutoChip(name: def.name, value: value)
                            .accessibilityIdentifier("tag-\(def.name)")
                    case .tag(let tag, let def):
                        if let actions {
                            Menu {
                                TagMenus.values(of: def, current: tag, actions: actions)
                            } label: {
                                TagChip(tag: tag, def: def, person: person(tag))
                            }
                            .accessibilityIdentifier("tag-\(tag.name)")
                        } else {
                            TagChip(tag: tag, def: def, person: person(tag))
                                .accessibilityIdentifier("tag-\(tag.name)")
                        }
                    }
                }
                if let actions {
                    Menu {
                        TagMenus.add(list.filter { def in !def.isAutomatic && !tags.contains { $0.name == def.name } }, actions: actions)
                    } label: {
                        Label(shown.isEmpty ? "Add tag" : "Tag", systemImage: "plus")
                            .font(.subheadline)
                            .foregroundStyle(Theme.text2)
                            .padding(.horizontal, 10)
                            .padding(.vertical, 5)
                            .overlay { Capsule().strokeBorder(Theme.border) }
                    }
                    .accessibilityLabel("Add a tag")
                    .accessibilityIdentifier("tag-add")
                }
            }
        }
    }
}

/// One tag, as a chip: its name muted, then its value — a date tag's day
/// as "Dec 20", a person tag's person by their name now, grey once they
/// were removed.
struct TagChip: View {
    let tag: NoteTag
    let def: TagDef?
    var person: (name: String, gone: Bool)?

    private var value: String { person?.name ?? Tags.shown(def, tag, today: Dates.today()) }
    private var why: String { def?.isDate == true ? "not a day" : "not one of its values" }

    var body: some View {
        HStack(spacing: 5) {
            Text(tag.name).foregroundStyle(Theme.text3)
            Text(value).foregroundStyle(person?.gone == true ? Theme.text3 : Theme.text1)
        }
        .font(.subheadline)
        .lineLimit(1)
        .padding(.horizontal, 10)
        .padding(.vertical, 5)
        .background(Theme.sunken, in: Capsule())
        .overlay {
            if !tag.known {
                Capsule().strokeBorder(Theme.text3, style: StrokeStyle(lineWidth: 1, dash: [3, 2]))
            }
        }
        .accessibilityElement(children: .ignore)
        .accessibilityLabel(tag.known ? "\(tag.name), \(value)" : "\(tag.name), \(value), \(why)")
    }
}

/// An automatic tag, as a chip nobody sets: outlined, with no menu.
struct AutoChip: View {
    let name: String
    let value: String

    var body: some View {
        HStack(spacing: 5) {
            Text(name).foregroundStyle(Theme.text3)
            Text(value).foregroundStyle(Theme.text1)
        }
        .font(.subheadline)
        .lineLimit(1)
        .padding(.horizontal, 10)
        .padding(.vertical, 5)
        .overlay { Capsule().strokeBorder(Theme.border) }
        .accessibilityElement(children: .ignore)
        .accessibilityLabel("\(name), \(value)")
        .accessibilityHint("Every document has it, and nobody sets it.")
    }
}

/// The tag menus' items, for a chip, for *Tag*, and for the More menu's
/// *Add tag*.
enum TagMenus {
    /// A chip's: the tag's values with the note's checked (a date tag's
    /// day, and the days it can take), *Remove*, and *Edit*.
    @ViewBuilder static func values(of def: TagDef, current: NoteTag, actions: TagActions) -> some View {
        if !current.known {
            Button {} label: {
                Label("\(current.value) — \(def.isDate ? "not a day" : "not one of its values")", systemImage: "checkmark")
            }
            .disabled(true)
        }
        if def.isDate {
            days(of: def, actions: actions)
        } else if def.kind == .person {
            people(of: def, actions: actions)
        } else {
            Picker(def.name, selection: Binding<String?>(
                get: { current.known ? current.value : nil },
                set: { if let value = $0 { actions.set(def.name, value) } }
            )) {
                ForEach(def.values, id: \.self) { value in
                    Text(value).tag(Optional(value))
                }
            }
            .pickerStyle(.inline)
        }
        Divider()
        Button(role: .destructive) {
            actions.set(def.name, nil)
        } label: {
            Label("Remove", systemImage: "minus.circle")
        }
        Button {
            actions.edit(def.name)
        } label: {
            Label("Edit \(def.name)…", systemImage: "pencil")
        }
    }

    /// *Tag*'s, and *Add tag*'s: the tags the note lacks, each opening its
    /// values, then *New tag…*.
    @ViewBuilder static func add(_ missing: [TagDef], actions: TagActions) -> some View {
        ForEach(missing, id: \.name) { def in
            Menu(def.name) {
                if def.isDate {
                    days(of: def, actions: actions)
                } else if def.kind == .person {
                    people(of: def, actions: actions)
                } else {
                    ForEach(def.values, id: \.self) { value in
                        Button(value) { actions.set(def.name, value) }
                    }
                }
            }
        }
        if !missing.isEmpty { Divider() }
        Button {
            actions.newTag()
        } label: {
            Label("New tag…", systemImage: "plus")
        }
    }
}

extension TagMenus {
    /// A date tag's days: today, tomorrow, or one from the calendar.
    @ViewBuilder static func days(of def: TagDef, actions: TagActions) -> some View {
        let today = Dates.today()
        Button("Today") { actions.set(def.name, Dates.iso(today)) }
        if let tomorrow = Dates.named("tomorrow", today: today) {
            Button("Tomorrow") { actions.set(def.name, Dates.iso(tomorrow)) }
        }
        Button {
            actions.pickDay(def.name)
        } label: {
            Label("Pick a day…", systemImage: "calendar")
        }
    }
}

extension TagMenus {
    /// A person tag's people: me, or one found in the list.
    @ViewBuilder static func people(of def: TagDef, actions: TagActions) -> some View {
        if let me = actions.me {
            Button("Me") { actions.setPerson(def.name, me) }
        }
        Button {
            actions.pickPerson(def.name)
        } label: {
            Label("Pick a person…", systemImage: "person")
        }
    }
}

/// *Pick a person…* asked for a person tag: its name, and whom the note's
/// line names now.
struct PersonPick: Identifiable {
    let name: String
    let current: String?
    var id: String { name }
}

/// A person tag's people, over a note, to find one in: those who can open
/// the note first. A name two people have says so, and so does somebody who
/// can't open the note.
struct PersonSheet: View {
    let name: String
    let current: String?
    let people: [MentionPerson]
    let readers: Set<String>?
    let pick: (MentionPerson) -> Void

    @State private var query = ""
    @Environment(\.dismiss) private var dismiss

    private var twice: [String: Int] {
        var seen: [String: Int] = [:]
        for p in people where !p.gone { seen[Mentions.fold(p.name), default: 0] += 1 }
        return seen
    }

    var body: some View {
        NavigationStack {
            List(Mentions.offered(for: query, people: people, readers: readers), id: \.person.id) { offer in
                Button {
                    pick(offer.person)
                    dismiss()
                } label: {
                    HStack {
                        VStack(alignment: .leading, spacing: 2) {
                            Text(offer.person.name).foregroundStyle(Theme.text1)
                            if (twice[Mentions.fold(offer.person.name)] ?? 0) > 1 {
                                Text("Two people have this name").font(.footnote).foregroundStyle(Theme.text3)
                            } else if !offer.opens {
                                Text("Can't open this note").font(.footnote).foregroundStyle(Theme.text3)
                            }
                        }
                        Spacer()
                        if offer.person.id == current {
                            Image(systemName: "checkmark").foregroundStyle(Theme.text2)
                        }
                    }
                }
                .accessibilityIdentifier("tag-person-\(offer.person.name)")
            }
            .overlay {
                if Mentions.offered(for: query, people: people, readers: readers).isEmpty {
                    ContentUnavailableView.search(text: query)
                }
            }
            .searchable(text: $query, placement: .navigationBarDrawer(displayMode: .always), prompt: "Find a person")
            .navigationTitle(name)
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .cancellationAction) {
                    Button("Cancel") { dismiss() }
                }
            }
        }
        .presentationDetents([.medium, .large])
    }
}

/// *Pick a day…* asked for a date tag: its name, and the note's day.
struct DayPick: Identifiable {
    let name: String
    let held: String?
    var id: String { name }
}

/// A date tag's calendar, over a note: the note's day picked, or today.
/// *Done* gives the day as a date tag's line holds it, 2026-12-20.
struct DaySheet: View {
    let name: String
    let held: String?
    let pick: (String) -> Void

    @State private var date: Date
    @Environment(\.dismiss) private var dismiss

    init(name: String, held: String?, pick: @escaping (String) -> Void) {
        self.name = name
        self.held = held
        self.pick = pick
        _date = State(initialValue: Dates.date(of: held.flatMap { Dates.day(iso: $0) } ?? Dates.today()))
    }

    var body: some View {
        NavigationStack {
            DatePicker(name, selection: $date, displayedComponents: .date)
                .datePickerStyle(.graphical)
                .padding(.horizontal)
                .accessibilityIdentifier("tag-day-picker")
                .navigationTitle(name)
                .navigationBarTitleDisplayMode(.inline)
                .toolbar {
                    ToolbarItem(placement: .cancellationAction) {
                        Button("Cancel") { dismiss() }
                    }
                    ToolbarItem(placement: .confirmationAction) {
                        Button("Done") {
                            pick(Dates.iso(Dates.day(of: date)))
                            dismiss()
                        }
                        .fontWeight(.semibold)
                        .accessibilityIdentifier("tag-day-done")
                    }
                }
        }
        .presentationDetents([.medium, .large])
    }
}

/// Chips in rows that wrap: as many to a row as fit.
struct ChipFlow: Layout {
    var spacing: CGFloat = 6

    func sizeThatFits(proposal: ProposedViewSize, subviews: Subviews, cache: inout ()) -> CGSize {
        let rows = self.rows(subviews, width: proposal.width ?? .infinity)
        let height = rows.map(\.height).reduce(0, +) + spacing * CGFloat(max(0, rows.count - 1))
        let widest = rows.map(\.width).max() ?? 0
        return CGSize(width: proposal.width ?? widest, height: height)
    }

    func placeSubviews(in bounds: CGRect, proposal: ProposedViewSize, subviews: Subviews, cache: inout ()) {
        var y = bounds.minY
        for row in rows(subviews, width: bounds.width) {
            var x = bounds.minX
            for index in row.items {
                let size = subviews[index].sizeThatFits(.unspecified)
                let width = min(size.width, bounds.width)
                subviews[index].place(at: CGPoint(x: x, y: y + (row.height - size.height) / 2), proposal: ProposedViewSize(width: width, height: size.height))
                x += width + spacing
            }
            y += row.height + spacing
        }
    }

    private struct Row {
        var items: [Int] = []
        var width: CGFloat = 0
        var height: CGFloat = 0
    }

    private func rows(_ subviews: Subviews, width: CGFloat) -> [Row] {
        var rows: [Row] = []
        var row = Row()
        for index in subviews.indices {
            let size = subviews[index].sizeThatFits(.unspecified)
            let needed = row.items.isEmpty ? size.width : row.width + spacing + size.width
            if !row.items.isEmpty, needed > width {
                rows.append(row)
                row = Row()
            }
            row.width = row.items.isEmpty ? min(size.width, width) : row.width + spacing + size.width
            row.height = max(row.height, size.height)
            row.items.append(index)
        }
        if !row.items.isEmpty { rows.append(row) }
        return rows
    }
}

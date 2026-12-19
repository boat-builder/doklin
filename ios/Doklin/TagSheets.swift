import DoklinKit
import SwiftUI

/// Which tag sheet is up, over a note or Settings' *Tags*.
enum TagSheet: Identifiable {
    /// *New tag*; from a note, that note gets one of its values.
    case new(note: String?)
    /// *Edit*, of the tag as it was when it was opened.
    case edit(TagDef)

    var id: String {
        switch self {
        case .new(let note): return "new-\(note ?? "")"
        case .edit(let def): return "edit-\(def.name)"
        }
    }
}

/// A tag sheet, saved through the workspace. A rename's notes are changed
/// once the sheet is down, counted in a notice as it goes.
struct TagSheetView: View {
    let sheet: TagSheet
    let workspace: Workspace
    let toaster: Toaster

    var body: some View {
        switch sheet {
        case .new(let note):
            NewTagSheet(
                list: workspace.tagList, forNote: note != nil,
                people: note.map { Mentions.offered(for: "", people: workspace.mentionable, readers: workspace.readers(of: $0)) } ?? []
            ) { def, value, person in
                await workspace.createTag(def, value: value, on: note, person: person)
            }
        case .edit(let def):
            EditTagSheet(def: def, list: workspace.tagList) { edit in
                if let failed = await workspace.saveTagEdit(edit) { return failed }
                if edit.rewritesNotes { renameInNotes(edit) }
                return nil
            } delete: {
                await workspace.deleteTag(def.name)
            }
        }
    }

    /// The rest of a rename: every note on this iPhone that has the tag,
    /// then the Drive's files, which the domain renames.
    private func renameInNotes(_ edit: TagEdit) {
        let (workspace, toaster) = (self.workspace, self.toaster)
        Task {
            toaster.show("Changing notes…", tone: .info)
            let done = await workspace.renameInNotes(edit) { count in
                toaster.show("Changing notes: \(count) so far…", tone: .info)
            }
            let ok = done.failed.isEmpty && done.listLeft == nil && done.driveLeft == nil
            toaster.show([done.words, done.driveLeft, done.listLeft].compactMap { $0 }.joined(separator: " "), tone: ok ? .done : .error)
        }
    }
}

/// What a tag's values mean, for both sheets: people see it in Settings'
/// *Tags*, and agents read it with the tags.
private struct DescField: View {
    @Binding var desc: String
    let busy: Bool
    var kind: TagKind?

    var body: some View {
        Section {
            TextField(
                kind == .date
                    ? "The day it must be done by."
                    : kind == .person ? "Who answers for it." : "Todo: nobody has started. Doing: somebody is on it. Done: finished.",
                text: $desc,
                axis: .vertical
            )
            .lineLimit(2...)
            .disabled(busy)
            .accessibilityIdentifier("tag-desc")
        } header: {
            Text(kind == .date ? "What its day means" : kind == .person ? "What the person is for" : "What the values mean")
        } footer: {
            Text("People see it in Settings, and agents read it with the tags.")
        }
    }
}

/// A tag as typed: its name and values trimmed, and what they mean, unless
/// that is blank.
private func typed(_ name: String, _ values: [String], _ desc: String, _ kind: TagKind? = nil) -> TagDef {
    let meaning = desc.trimmingCharacters(in: .whitespacesAndNewlines)
    return TagDef(name: name.trimmingCharacters(in: .whitespaces), values: values, desc: meaning.isEmpty ? nil : meaning, kind: kind)
}

/// What a date tag holds, said in both sheets.
private let takesADay = "A note holds one day for it, written in the note as 2026-12-20. Search finds the days before or after one: due:<today."

/// What a person tag holds, said in both sheets.
private let takesAPerson =
    "A note holds one person of the workspace for it, written in the note as their name. Search finds a person's notes: owner:me."

/// *New tag*: a name, what it takes — values, one per line, a day, or a
/// person — what they mean, and (from a note) which value, day or person
/// the note gets — as the Mac asks (src/TagDialogs.tsx). The sheet only
/// asks and says what's wrong with what was typed; `create` writes, with
/// the person picked for a person tag, and answers why it couldn't in a
/// sentence. `choiceOnly`: a tag for a board's columns, which a day or a
/// person makes none of.
struct NewTagSheet: View {
    let list: [TagDef]
    let forNote: Bool
    var choiceOnly = false
    /// Whom a person tag made from a note can give it, those who can open
    /// it first.
    var people: [(person: MentionPerson, opens: Bool)] = []
    let create: (TagDef, String?, MentionPerson?) async -> String?

    @State private var name = ""
    @State private var kind: TagKind?
    /// A date tag made from a note: the day the note gets.
    @State private var day = Date()
    @State private var valuesText = ""
    @State private var desc = ""
    @State private var chosen: String?
    /// A person tag made from a note: whom the note gets, by id ("" nobody).
    @State private var whom = ""
    @State private var tried = false
    @State private var failure: String?
    @State private var busy = false
    @Environment(\.dismiss) private var dismiss

    private var values: [String] {
        valuesText.split(whereSeparator: \.isNewline).map { $0.trimmingCharacters(in: .whitespaces) }.filter { !$0.isEmpty }
    }

    private var def: TagDef { typed(name, kind == nil ? values : [], desc, kind) }
    private var problem: String? { Tags.tagProblem(def, list: list) }
    private var person: MentionPerson? { kind == .person ? people.first { $0.person.id == whom }?.person : nil }
    /// The note gets the first value until another is picked; a date tag's,
    /// the day picked; a person tag's, the person picked, if any.
    private var gets: String? {
        if kind == .date { return Dates.iso(Dates.day(of: day)) }
        if kind == .person { return person?.name }
        return chosen.flatMap { values.contains($0) ? $0 : nil } ?? values.first
    }

    var body: some View {
        NavigationStack {
            Form {
                Section {
                } header: {
                    Intro("A tag is a name and what a note can have for it: one of its values, a day, or a person. Everyone in the workspace sees the same tags.")
                }
                Section("Name") {
                    TextField("Status", text: $name)
                        .autocorrectionDisabled()
                        .disabled(busy)
                        .accessibilityIdentifier("tag-name")
                }
                if !choiceOnly {
                    Section("It takes") {
                        Picker("It takes", selection: $kind) {
                            Text("Values").tag(TagKind?.none)
                            Text("A day").tag(TagKind?.some(.date))
                            Text("A person").tag(TagKind?.some(.person))
                        }
                        .pickerStyle(.segmented)
                        .disabled(busy)
                        .accessibilityIdentifier("tag-kind")
                    }
                }
                if kind == nil {
                    Section("Values, one per line") {
                        TextField("Todo\nDoing\nDone", text: $valuesText, axis: .vertical)
                            .lineLimit(3...)
                            .autocorrectionDisabled()
                            .disabled(busy)
                            .accessibilityIdentifier("tag-values")
                    }
                } else {
                    Section {
                    } footer: {
                        Text(kind == .person ? takesAPerson : takesADay)
                    }
                }
                DescField(desc: $desc, busy: busy, kind: kind)
                if forNote, kind == .date {
                    Section {
                        DatePicker("This note gets", selection: $day, displayedComponents: .date)
                            .disabled(busy)
                            .accessibilityIdentifier("tag-gets-day")
                    }
                }
                if forNote, kind == .person {
                    Section {
                        Picker("This note gets", selection: $whom) {
                            Text("Nobody yet").tag("")
                            ForEach(people, id: \.person.id) { offer in
                                Text(offer.opens ? offer.person.name : "\(offer.person.name) (can't open this note)").tag(offer.person.id)
                            }
                        }
                        .disabled(busy)
                        .accessibilityIdentifier("tag-gets-person")
                    }
                }
                if forNote, kind == nil, !values.isEmpty {
                    Section {
                        Picker("This note gets", selection: Binding(get: { gets ?? "" }, set: { chosen = $0 })) {
                            ForEach(values, id: \.self) { Text($0).tag($0) }
                        }
                        .disabled(busy)
                        .accessibilityIdentifier("tag-gets")
                    }
                }
                Section {
                    Button {
                        submit()
                    } label: {
                        HStack {
                            Text(busy ? "Making it…" : "Create")
                            if busy {
                                Spacer()
                                ProgressView()
                            }
                        }
                    }
                    .disabled(busy)
                    .accessibilityIdentifier("tag-create")
                } footer: {
                    if let shown = failure ?? (tried ? problem : nil) {
                        Text(shown).foregroundStyle(Theme.errorInk)
                    }
                }
            }
            .navigationTitle("New tag")
            .navigationBarTitleDisplayMode(.inline)
            .interactiveDismissDisabled(busy)
            .toolbar {
                ToolbarItem(placement: .cancellationAction) {
                    Button("Cancel") { dismiss() }
                        .disabled(busy)
                }
            }
        }
    }

    private func submit() {
        tried = true
        guard problem == nil, !busy else { return }
        busy = true
        failure = nil
        let def = self.def
        let value = forNote ? gets : nil
        let person = forNote ? person : nil
        Task {
            let failed = await create(def, value, person)
            busy = false
            if let failed { failure = failed } else { dismiss() }
        }
    }
}

/// *Edit Status*: rename the tag; rename, add, remove and reorder its
/// values; say what they mean; or delete it. A rename changes every note on this iPhone that
/// has it, once the sheet is down: `save` writes the list and answers why
/// it couldn't in a sentence; the notes are its caller's.
struct EditTagSheet: View {
    let def: TagDef
    let list: [TagDef]
    let save: (TagEdit) async -> String?
    let delete: () async -> String?

    /// A value as the sheet holds it: what it was (nil for one added here)
    /// and what it is now.
    private struct Row: Identifiable {
        let id = UUID()
        let from: String?
        var value: String
    }

    @State private var name: String
    @State private var rows: [Row]
    @State private var desc: String
    @State private var adding = ""
    @State private var deleting = false
    @State private var tried = false
    @State private var failure: String?
    @State private var busy = false
    @Environment(\.dismiss) private var dismiss

    init(def: TagDef, list: [TagDef], save: @escaping (TagEdit) async -> String?, delete: @escaping () async -> String?) {
        self.def = def
        self.list = list
        self.save = save
        self.delete = delete
        _name = State(initialValue: def.name)
        _rows = State(initialValue: def.values.map { Row(from: $0, value: $0) })
        _desc = State(initialValue: def.desc ?? "")
    }

    private var trimmedName: String { name.trimmingCharacters(in: .whitespaces) }
    private var values: [String] { rows.map { $0.value.trimmingCharacters(in: .whitespaces) } }
    private var next: TagDef { typed(name, values, desc, def.kind) }
    private var problem: String? { Tags.tagProblem(next, list: list, except: def.name) }
    private var renames: [TagEdit.Rename] {
        rows.compactMap { row in
            let now = row.value.trimmingCharacters(in: .whitespaces)
            guard let from = row.from, from != now else { return nil }
            return TagEdit.Rename(from: from, to: now)
        }
    }
    private var renamesTag: Bool { trimmedName != def.name }
    private var removed: [String] { def.values.filter { value in !rows.contains { $0.from == value } } }

    var body: some View {
        NavigationStack {
            Form {
                Section("Name") {
                    TextField(def.name, text: $name)
                        .autocorrectionDisabled()
                        .disabled(busy)
                        .accessibilityIdentifier("tag-edit-name")
                }
                if def.isChoice {
                    Section {
                        ForEach($rows) { $row in
                            TextField("Value", text: $row.value)
                                .autocorrectionDisabled()
                                .disabled(busy)
                                .accessibilityIdentifier("tag-value-\(rows.firstIndex { $0.id == row.id } ?? 0)")
                        }
                        .onMove { rows.move(fromOffsets: $0, toOffset: $1) }
                        .onDelete { rows.remove(atOffsets: $0) }
                        TextField("Add a value", text: $adding)
                            .autocorrectionDisabled()
                            .submitLabel(.done)
                            .onSubmit(add)
                            .disabled(busy)
                            .accessibilityIdentifier("tag-add-value")
                    } header: {
                        Text("Values")
                    } footer: {
                        VStack(alignment: .leading, spacing: 6) {
                            if renamesTag || !renames.isEmpty {
                                Text("Every note you can open with \(renamesTag ? "a \(def.name) tag" : renames.map(\.from).joined(separator: " or ")) is changed to match.")
                                    .accessibilityIdentifier("tag-edit-effect")
                            }
                            if !removed.isEmpty {
                                Text("Notes that have \(removed.joined(separator: " or ")) keep it, shown as a value that isn't one of \(trimmedName.isEmpty ? def.name : trimmedName)’s.")
                            }
                            if let shown = failure ?? (tried ? problem : nil) {
                                Text(shown).foregroundStyle(Theme.errorInk)
                            }
                        }
                    }
                } else {
                    Section {
                    } footer: {
                        VStack(alignment: .leading, spacing: 6) {
                            Text(def.kind == .person ? takesAPerson : takesADay)
                            if renamesTag {
                                Text("Every note you can open with a \(def.name) tag is changed to match.")
                                    .accessibilityIdentifier("tag-edit-effect")
                            }
                            if let shown = failure ?? (tried ? problem : nil) {
                                Text(shown).foregroundStyle(Theme.errorInk)
                            }
                        }
                    }
                }
                DescField(desc: $desc, busy: busy, kind: def.kind)
                Section {
                    Button(role: .destructive) {
                        deleting = true
                    } label: {
                        Text("Delete \(def.name)")
                    }
                    .disabled(busy)
                    .accessibilityIdentifier("tag-delete")
                }
            }
            .environment(\.editMode, .constant(.active))
            .navigationTitle("Edit \(def.name)")
            .navigationBarTitleDisplayMode(.inline)
            .interactiveDismissDisabled(busy)
            .toolbar {
                ToolbarItem(placement: .cancellationAction) {
                    Button("Cancel") { dismiss() }
                        .disabled(busy)
                }
                ToolbarItem(placement: .confirmationAction) {
                    Button(busy ? "Saving…" : "Save") { submit() }
                        .fontWeight(.semibold)
                        .disabled(busy)
                        .accessibilityIdentifier("tag-save")
                }
            }
            .confirmationDialog("Delete \(def.name)?", isPresented: $deleting, titleVisibility: .visible) {
                Button("Delete \(def.name)", role: .destructive) { remove() }
            } message: {
                Text("\(def.name) leaves the list. Notes keep their \(def.name) line, which becomes plain frontmatter.")
            }
        }
    }

    private func add() {
        let value = adding.trimmingCharacters(in: .whitespaces)
        guard !value.isEmpty else { return }
        rows.append(Row(from: nil, value: value))
        adding = ""
    }

    private func submit() {
        add()
        tried = true
        guard problem == nil, !busy else { return }
        busy = true
        failure = nil
        let edit = TagEdit(from: def.name, def: next, renames: renames)
        Task {
            let failed = await save(edit)
            busy = false
            if let failed { failure = failed } else { dismiss() }
        }
    }

    private func remove() {
        busy = true
        failure = nil
        Task {
            let failed = await delete()
            busy = false
            if let failed { failure = failed } else { dismiss() }
        }
    }
}

/// *Show as Board…* on a folder: the tag its notes are grouped by, as the
/// Mac asks (`ShowAsBoardDialog`, src/TagDialogs.tsx). With no tags yet,
/// *New tag…* makes one, and the board is grouped by it. When notes in the
/// folder have no value for the tag, it asks before they get its first.
/// `shown` hears that the board was made, to open it, and what its notes
/// still lack when some couldn't be written.
struct ShowAsBoardSheet: View {
    let workspace: Workspace
    let dir: String
    let shown: (String?) -> Void

    @State private var failure: String?
    @State private var busy = false
    @State private var making = false
    /// The tag picked has notes with no value for it: asked first.
    @State private var filling: BoardFill?
    /// The same, for a tag made a moment ago: asked once its sheet is gone.
    @State private var fillingNext: BoardFill?
    @Environment(\.dismiss) private var dismiss

    private var folder: String { DocLinks.name(of: dir) }

    var body: some View {
        // A board's columns are a tag's values: a date tag has none.
        let tags = workspace.tagList.filter(\.isChoice)
        NavigationStack {
            List {
                Section {
                    ForEach(tags, id: \.name) { tag in
                        Button {
                            pick(tag)
                        } label: {
                            VStack(alignment: .leading, spacing: 2) {
                                Text(tag.name).foregroundStyle(Theme.text1)
                                Text(tag.values.joined(separator: ", "))
                                    .font(.caption)
                                    .foregroundStyle(Theme.text3)
                                    .lineLimit(1)
                            }
                        }
                        .disabled(busy)
                        .accessibilityIdentifier("board-tag-\(tag.name)")
                    }
                    Button {
                        making = true
                    } label: {
                        Label("New tag…", systemImage: "plus")
                    }
                    .disabled(busy)
                    .accessibilityIdentifier("board-new-tag")
                } header: {
                    Intro(
                        tags.isEmpty
                            ? "A board’s columns are a tag’s values. Make a tag, and \(folder) shows its notes by it."
                            : "Its columns are the values of the tag you pick, and each note in \(folder) sits in the column of its value. Everyone who can open the folder sees the board."
                    )
                } footer: {
                    if let failure { Text(failure).foregroundStyle(Theme.errorInk) }
                }
            }
            .navigationTitle("Show as Board")
            .navigationBarTitleDisplayMode(.inline)
            .interactiveDismissDisabled(busy)
            .toolbar {
                ToolbarItem(placement: .cancellationAction) {
                    Button("Cancel") { dismiss() }
                        .disabled(busy)
                }
            }
            .sheet(isPresented: $making) {
                filling = fillingNext
                fillingNext = nil
            } content: {
                NewTagSheet(list: workspace.tagList, forNote: false, choiceOnly: true) { def, _, _ in
                    if let failed = await workspace.createTag(def, value: nil, on: nil) { return failed }
                    fillingNext = await workspace.fill(dir, by: def)
                    return fillingNext == nil ? await made(def.name, filling: nil) : nil
                }
            }
            .alert("Show as Board", isPresented: fillingShown, presenting: filling) { fill in
                Button("Show as Board") { Task { failure = await made(fill.tag.name, filling: fill) } }
                Button("Cancel", role: .cancel) {}
            } message: { fill in
                Text(fill.question)
            }
        }
    }

    private var fillingShown: Binding<Bool> {
        Binding(get: { filling != nil }, set: { if !$0 { filling = nil } })
    }

    private func pick(_ tag: TagDef) {
        guard !busy else { return }
        Task {
            busy = true
            let fill = await workspace.fill(dir, by: tag)
            busy = false
            if let fill { filling = fill } else { failure = await made(tag.name, filling: nil) }
        }
    }

    /// The board, grouped by `tag`, the notes of `fill` given its first
    /// value before: nil when it was made, else why not.
    private func made(_ tag: String, filling fill: BoardFill?) async -> String? {
        busy = true
        failure = nil
        let left = await workspace.fillFirst(fill)
        let failed = await workspace.showAsBoard(dir, by: tag)
        busy = false
        if failed == nil { shown(left) }
        return failed
    }
}

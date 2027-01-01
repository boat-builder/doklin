import DoklinKit
import SwiftUI

/// A folder of the Drive, searched (docs/drive.md, *Tags, descriptions
/// and search*): the words in the folder's search box and what its chips
/// picked, asked of the domain — the folder and everything beneath it, or
/// the whole Drive — and what was found, flat, each file with its place.
/// Only the newest ask is shown. Nothing is kept: the screen's own state,
/// gone with it.
@MainActor
@Observable
final class DriveFindModel {
    let drive: DriveModel
    let place: DriveSearchAsk.Place

    var filter = DriveFilter()
    private(set) var found: [DriveFound] = []
    /// How many matched past the files read so far.
    private(set) var more = 0
    /// The newest ask was answered.
    private(set) var loaded = false
    private(set) var problem: String?
    @ObservationIgnored private var turn = 0
    @ObservationIgnored private var asked: DriveSearchAsk?
    @ObservationIgnored private var readingMore = false

    init(drive: DriveModel, space: String, folder: String) {
        self.drive = drive
        place = DriveSearchAsk.Place(space: space, folder: folder)
    }

    /// Every file that matched, read or not.
    var count: Int { found.count + more }

    /// Ask for what the filter says now; with nothing to ask, nothing is
    /// held. `offline`: the engine says the domain is out of reach.
    func run(list: [TagDef], offline: Bool) async {
        turn += 1
        let mine = turn
        guard filter.isActive else {
            found = []
            more = 0
            loaded = false
            problem = nil
            asked = nil
            return
        }
        let ask = filter.ask(in: place, list: list)
        if ask != asked {
            loaded = false
            asked = ask
        }
        guard !offline else {
            found = []
            more = 0
            problem = DriveWords.searchOffline
            return
        }
        do {
            let page = try await drive.client.search(ask)
            guard mine == turn else { return }
            found = page.files
            more = page.more
            loaded = true
            problem = nil
        } catch {
            guard mine == turn else { return }
            found = []
            more = 0
            problem = DriveModel.words(error)
        }
    }

    /// The page after. A failure is thrown for the screen to say.
    func readMore() async throws {
        guard let ask = asked, more > 0, !readingMore else { return }
        readingMore = true
        defer { readingMore = false }
        let mine = turn
        let page = try await drive.client.search(ask, after: found.count)
        guard mine == turn else { return }
        let held = Set(found.map(\.id))
        found += page.files.filter { !held.contains($0.id) }
        more = page.more
    }

    func clear() {
        filter = DriveFilter()
    }
}

/// Which chip's sheet is up.
enum DriveFilterAsk: String, Identifiable {
    case scope, kind, tag, person, edited

    var id: String { rawValue }
}

/// The chips under a folder's search box, in one row that scrolls: where
/// to look (In Brand), Type, Tag, Person, Edited. Each opens its sheet; one
/// that holds a pick says it, filled.
struct DriveFilterChips: View {
    let filter: DriveFilter
    /// The folder's name, for the first chip.
    let folder: String
    let open: (DriveFilterAsk) -> Void

    var body: some View {
        ScrollView(.horizontal, showsIndicators: false) {
            HStack(spacing: 8) {
                chip(.scope, filter.whole ? DriveWords.wholeDrive : DriveWords.chipIn(folder), on: filter.whole, spoken: nil)
                chip(.kind, filter.kind.map(DriveWords.kindName) ?? DriveWords.filterType, on: filter.kind != nil, spoken: filter.kind.map { DriveWords.typeChip(DriveWords.kindName($0)) })
                chip(.tag, filter.tag?.label ?? DriveWords.filterTag, on: filter.tag != nil, spoken: nil)
                chip(.person, filter.by?.label ?? DriveWords.filterPerson, on: filter.by != nil, spoken: nil)
                chip(.edited, filter.edited?.label ?? DriveWords.filterEdited, on: filter.edited != nil, spoken: filter.edited.map { DriveWords.editedChip($0.label) })
            }
            .padding(.horizontal, 16)
        }
        .accessibilityElement(children: .contain)
        .accessibilityLabel(DriveWords.filterLabel)
    }

    private func chip(_ ask: DriveFilterAsk, _ label: String, on: Bool, spoken: String?) -> some View {
        Button {
            open(ask)
        } label: {
            HStack(spacing: 4) {
                Text(label)
                    .lineLimit(1)
                Image(systemName: "chevron.down")
                    .font(.caption2.weight(.semibold))
                    .accessibilityHidden(true)
            }
            .font(.subheadline.weight(.medium))
            .padding(.horizontal, 14)
            .padding(.vertical, 7)
            .foregroundStyle(on ? Theme.sheet : Theme.text1)
            .background(on ? Theme.text1 : Theme.sunken, in: Capsule())
            // The chip is 44 points to the finger, whatever it looks.
            .frame(minHeight: 44)
            .contentShape(Rectangle())
        }
        .buttonStyle(.plain)
        // A chip that shows its pick alone is read with what it is a pick
        // of: "Type: Images", "Edited: last 7 days".
        .accessibilityLabel(spoken ?? label)
        .accessibilityAddTraits(on ? .isSelected : [])
        .accessibilityIdentifier("drive-filter-\(ask.rawValue)")
    }
}

/// A chip's sheet: what it can be, the pick checked. A pick is made at
/// once and the sheet goes; the Tag chip's is two steps, a tag and then
/// what of it.
struct DriveFilterSheet: View {
    let ask: DriveFilterAsk
    @Binding var filter: DriveFilter
    let workspace: Workspace
    /// The folder's name, and whether it is its section's top.
    let folder: String
    let top: Bool

    @Environment(\.dismiss) private var dismiss

    var body: some View {
        NavigationStack {
            List {
                switch ask {
                case .scope: scope
                case .kind: kinds
                case .tag: tags
                case .person: people
                case .edited: edited
                }
            }
            .navigationTitle(title)
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .confirmationAction) {
                    Button(DriveWords.done) { dismiss() }
                        .fontWeight(.semibold)
                        .accessibilityIdentifier("drive-filter-done")
                }
            }
        }
        .presentationDetents([.medium, .large])
        // Whoever edits files here is among them, one invited a minute ago too.
        .task { if ask == .person || ask == .tag { await workspace.loadDirectory() } }
    }

    private var title: String {
        switch ask {
        case .scope: DriveWords.scopeLabel
        case .kind: DriveWords.filterType
        case .tag: DriveWords.filterTag
        case .person: DriveWords.lastEditedBy
        case .edited: DriveWords.lastEdited
        }
    }

    /// One thing a sheet offers: its words, a hint after them, a check
    /// when it is the pick.
    private func row(_ words: String, hint: String? = nil, on: Bool, pick: @escaping () -> Void) -> some View {
        Button {
            pick()
            dismiss()
        } label: {
            HStack(spacing: 8) {
                Text(words)
                    .foregroundStyle(Theme.text1)
                    .multilineTextAlignment(.leading)
                Spacer(minLength: 8)
                if let hint {
                    Text(hint)
                        .foregroundStyle(Theme.text3)
                }
                Image(systemName: "checkmark")
                    .font(.body.weight(.semibold))
                    .foregroundStyle(Theme.accent)
                    .opacity(on ? 1 : 0)
                    .accessibilityHidden(true)
            }
            .contentShape(Rectangle())
        }
        .buttonStyle(.plain)
        .accessibilityAddTraits(on ? .isSelected : [])
        .accessibilityIdentifier("drive-filter-pick-\(words)")
    }

    /* ---------- Where to look ---------- */

    @ViewBuilder private var scope: some View {
        row(DriveWords.scopeHere(folder, top: top), on: !filter.whole) { filter.whole = false }
        row(DriveWords.wholeDrive, on: filter.whole) { filter.whole = true }
    }

    /* ---------- Type ---------- */

    @ViewBuilder private var kinds: some View {
        Section {
            row(DriveWords.anyType, on: filter.kind == nil) { filter.kind = nil }
        }
        Section {
            ForEach(DriveKind.allCases, id: \.self) { kind in
                row(DriveWords.kindName(kind), on: filter.kind == kind) { filter.kind = kind }
            }
        }
    }

    /* ---------- Tag ---------- */

    /// The tags a file can hold: the list's, never the automatic four,
    /// which Person and Edited ask for.
    private var listed: [TagDef] { workspace.tagList.filter { !$0.isAutomatic } }

    @ViewBuilder private var tags: some View {
        Section {
            row(DriveWords.anyTags, on: filter.tag == nil) { filter.tag = nil }
        }
        Section {
            ForEach(listed, id: \.name) { def in
                NavigationLink {
                    List { wants(of: def) }
                        .navigationTitle(def.name)
                        .navigationBarTitleDisplayMode(.inline)
                        .toolbar {
                            ToolbarItem(placement: .confirmationAction) {
                                Button(DriveWords.done) { dismiss() }
                                    .fontWeight(.semibold)
                            }
                        }
                } label: {
                    HStack {
                        Text(def.name)
                            .foregroundStyle(Theme.text1)
                        Spacer(minLength: 8)
                        if filter.tag?.name == def.name {
                            Image(systemName: "checkmark")
                                .font(.body.weight(.semibold))
                                .foregroundStyle(Theme.accent)
                                .accessibilityHidden(true)
                        }
                    }
                }
                .accessibilityAddTraits(filter.tag?.name == def.name ? .isSelected : [])
                .accessibilityIdentifier("drive-filter-tag-\(def.name)")
            }
        }
    }

    /// What can be asked of one tag: any value, then its values — a date
    /// tag's days, a person tag's people.
    @ViewBuilder private func wants(of def: TagDef) -> some View {
        let held = filter.tag?.name == def.name ? filter.tag?.want : nil
        let pick = { (want: DriveTagWant) in filter.tag = DriveTagPick(name: def.name, want: want) }
        Section {
            row(def.isDate ? DriveWords.anyDay : def.kind == .person ? DriveWords.anyone : DriveWords.anyValue, on: held == .anyValue) { pick(.anyValue) }
        }
        Section {
            if def.isDate {
                row(DriveWords.dayTodayOrBefore, on: held == .dueByToday) { pick(.dueByToday) }
                row(DriveWords.dayNext7, on: held == .dueThisWeek) { pick(.dueThisWeek) }
            } else if def.kind == .person {
                if me != nil {
                    row(DriveWords.filterMe, on: held == .me) { pick(.me) }
                }
                ForEach(others, id: \.id) { person in
                    row(person.name, on: held == .person(person.name)) { pick(.person(person.name)) }
                }
            } else {
                ForEach(def.values, id: \.self) { value in
                    row(value, on: held == .value(value)) { pick(.value(value)) }
                }
            }
        }
    }

    /* ---------- Person: who last edited ---------- */

    private var me: MentionPerson? { workspace.mentionable.first { $0.id == workspace.status?.meId && !$0.gone } }

    /// The workspace's people but this one, by name: a filter names a
    /// person by the name exactly one person has.
    private var others: [MentionPerson] {
        workspace.mentionable.filter { !$0.gone && $0.id != workspace.status?.meId }.sorted { DriveLook.byName($0.name, $1.name) }
    }

    @ViewBuilder private var people: some View {
        Section {
            row(DriveWords.anyone, on: filter.by == nil) { filter.by = nil }
        }
        Section {
            if me != nil {
                row(DriveWords.filterMe, on: filter.by == .me) { filter.by = .me }
            }
            ForEach(others, id: \.id) { person in
                let by = DriveEditor.named(person.name, shown: person.name)
                row(person.name, on: filter.by == by) { filter.by = by }
            }
        }
        // Agents upload too: each by the name the directory has for it,
        // shown as the app says whose it is.
        let agents = workspace.agents.filter { !$0.gone }
        if !agents.isEmpty {
            Section(DriveWords.filterAgents) {
                ForEach(agents, id: \.id) { agent in
                    let by = DriveEditor.named(agent.name, shown: workspace.whoWords(agent.id, sentence: false))
                    row(workspace.whoWords(agent.id), on: filter.by == by) { filter.by = by }
                }
            }
        }
    }

    /* ---------- Edited: when ---------- */

    @ViewBuilder private var edited: some View {
        Section {
            row(DriveWords.anyTime, on: filter.edited == nil) { filter.edited = nil }
        }
        Section {
            ForEach(DriveEdited.allCases, id: \.self) { when in
                row(when.label, on: filter.edited == when) { filter.edited = when }
            }
        }
    }
}

/// Where a found file is, in words: its section — or Shared with me and
/// what was shared — then the folders down to it, "Library / Brand / Logos".
@MainActor
enum DrivePlaceWords {
    static func of(_ found: DriveFound, workspace: Workspace, desk: DriveDesk?) -> String {
        let drive = workspace.drive
        let space = found.file.space
        var steps: [String] = []
        if let section = drive.place(space) {
            steps.append(section.name)
        } else if let share = drive.shared(space) {
            steps.append(DriveWords.sharedWithMe)
            // A shared file is its share: the share's name is its own.
            if share.kind == .folder { steps.append(share.name) }
        } else {
            // A Drive share sitting in a folder this person opens.
            let name = desk?.spaceName(space, in: drive) ?? ""
            if !name.isEmpty { steps.append(name) }
        }
        return (steps + found.trail.map(\.name)).joined(separator: " / ")
    }

    /// A found file's line: "Library / Brand · v5 · 24 KB".
    static func line(_ found: DriveFound, workspace: Workspace, desk: DriveDesk?) -> String {
        let place = of(found, workspace: workspace, desk: desk)
        let file = found.file
        return place.isEmpty ? DriveWords.fileMeta(file.version, file.size) : DriveWords.foundPlace(place, file.version, file.size)
    }
}

/// What a folder's search found: flat, as the folder shows its files — a
/// grid or a list — with each file's place where the folder says its
/// version and size. A tap opens the viewer on the files found, to step
/// through; a long press offers the file's own folder.
struct DriveFoundFiles: View {
    let workspace: Workspace
    let found: [DriveFound]
    let isList: Bool
    let open: (DriveFound) -> Void
    /// *Show in its folder*: the folder the file is in, over this one.
    let show: (DriveFound) -> Void

    @Environment(DriveDesk.self) private var desk

    var body: some View {
        if isList {
            LazyVStack(spacing: 0) {
                ForEach(found) { one in
                    Button {
                        open(one)
                    } label: {
                        row(one)
                    }
                    .buttonStyle(.plain)
                    .contextMenu { menu(one) }
                    .accessibilityIdentifier("drive-found-\(one.file.name)")
                    Divider()
                        .padding(.leading, 56)
                }
            }
        } else {
            LazyVGrid(columns: [GridItem(.adaptive(minimum: 140, maximum: 260), spacing: 8, alignment: .top)], spacing: 10) {
                ForEach(found) { one in
                    Button {
                        open(one)
                    } label: {
                        tile(one)
                    }
                    .buttonStyle(.plain)
                    .contentShape(.contextMenuPreview, RoundedRectangle(cornerRadius: 10))
                    .contextMenu { menu(one) }
                    .accessibilityIdentifier("drive-found-\(one.file.name)")
                }
            }
        }
    }

    /// A found file's long press: open it, copy its link or its path, or go
    /// to where it is.
    @ViewBuilder private func menu(_ one: DriveFound) -> some View {
        Button {
            open(one)
        } label: {
            Label(DriveWords.open, systemImage: "eye")
        }
        DriveCopyItems(
            workspace: workspace, file: one.file, path: desk.path(of: one.file, trail: one.trail, in: workspace.drive)
        )
        Button {
            show(one)
        } label: {
            Label(DriveWords.showInFolder, systemImage: "folder")
        }
    }

    private func name(_ file: DriveFile) -> some View {
        HStack(spacing: 6) {
            if file.unseen { DriveDot() }
            Text(file.name)
                .font(.subheadline.weight(.medium))
                .foregroundStyle(Theme.text1)
                .lineLimit(1)
                .truncationMode(.middle)
        }
    }

    private func tile(_ one: DriveFound) -> some View {
        VStack(alignment: .leading, spacing: 6) {
            DriveThumbView(file: one.file)
            name(one.file)
            Text(DrivePlaceWords.of(one, workspace: workspace, desk: desk))
                .font(.caption)
                .foregroundStyle(Theme.text3)
                .lineLimit(1)
                .truncationMode(.head)
        }
        .padding(4)
        .contentShape(Rectangle())
        .accessibilityElement(children: .combine)
    }

    private func row(_ one: DriveFound) -> some View {
        HStack(spacing: 12) {
            DriveSmallThumb(file: one.file)
            VStack(alignment: .leading, spacing: 2) {
                name(one.file)
                Text(DrivePlaceWords.line(one, workspace: workspace, desk: desk))
                    .font(.footnote)
                    .foregroundStyle(Theme.text3)
                    .lineLimit(1)
                    .truncationMode(.head)
            }
            .frame(maxWidth: .infinity, alignment: .leading)
        }
        .padding(.horizontal, 8)
        .padding(.vertical, 8)
        .contentShape(Rectangle())
        .accessibilityElement(children: .combine)
    }
}

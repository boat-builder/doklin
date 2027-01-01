import DoklinKit
import SwiftUI
import UIKit

/// What the Drive says of one file, in the viewer (docs/drive.md,
/// *What the apps show*, *The viewer*): the Details half of the sheet on
/// the iPhone and of the panel beside the stage on an iPad, under the
/// switch that names it (`DriveViewer`). What it is, how large
/// and where; the dot's sentence; its description, which a tap opens to
/// be written ("Add a description" while it has none); its tags, the
/// documents' own row and sheets (`TagsRow`, `TagSheetView`), with *Add
/// tag* while it has none; when it was made and last edited, and by whom
/// (the four automatic tags, shown here alone); its versions, newest first, each with
/// **View** (the viewer shows it in place), **Make current** and its own
/// link, pinned to it; **Used in**, the documents that link to it, each
/// opening in the app; its SHA-256; Delete, asked first when documents use
/// the file.
///
/// The other half is the file's comments (`DriveComments`).
///
/// A description and a tag are no edit of the file: no version, and
/// Edited stays. Each is asked of the worker, which holds a tag to the
/// workspace's list and refuses in the documents' own sentences, and a
/// description to its length; the row it answers is the file from then on
/// (`described`).
///
/// Versions and what uses the file are read when the sheet shows a file
/// and when its current version moves; nothing is kept past it.
struct DriveDetails: View {
    let workspace: Workspace
    let file: DriveFile
    /// The version the viewer shows: its row is marked.
    let showing: Int
    /// The picture's size in pixels, when it is known.
    let pixels: CGSize?
    /// The viewer already showed its person the current version.
    let opened: Bool
    /// A version's View: the viewer shows it in place.
    let view: (DriveVersion) -> Void
    /// The file changed here: its row as it is now and, after Make current,
    /// the version it is a copy of.
    let changed: (DriveFile, Int?) -> Void
    /// Its description or its tags changed here: its row as it is now, at
    /// the version it was.
    let described: (DriveFile) -> Void
    /// The description is being written: the keyboard is up.
    let writing: (Bool) -> Void
    /// The file was deleted here.
    let deleted: (DriveFile) -> Void
    /// A note for the viewer to say.
    let said: (String, Toaster.Toast.Tone) -> Void
    /// Open a document that uses the file, by its path here.
    let openDocument: (String) -> Void

    @State private var versions: [DriveVersion]?
    @State private var next: DriveCursor?
    /// The way down to it inside its section.
    @State private var trail: [DriveCrumb]?
    @State private var error: String?
    @State private var busy = false
    @State private var copied = false
    /// The documents that link to the file, once read, and whether there
    /// are more than were named.
    @State private var uses: [DriveUse]?
    @State private var usesMore = false
    /// The version whose link was just copied.
    @State private var linked: Int?
    /// Delete, waiting for its answer: documents use the file.
    @State private var deleteAsk: DeleteAsk?
    /// The description, while it is written.
    @State private var draft: String?
    /// The longest a description may be, once a refusal said (`too_long`):
    /// the worker's number, never typed here.
    @State private var most: Int?
    @State private var saving = false
    @FocusState private var writingNow: Bool
    /// The documents' tag sheets, over this one.
    @State private var tagSheet: TagSheet?
    @State private var dayPick: DayPick?
    @State private var personPick: PersonPick?
    /// The viewer's toasts: what a tag's rename says as it goes.
    @Environment(Toaster.self) private var toaster
    /// The shares seen and where each sits: part of the file's path.
    @Environment(DriveDesk.self) private var desk: DriveDesk?

    private struct DeleteAsk {
        let count: Int
        let more: Bool
    }

    private var client: DriveClient { workspace.drive.client }

    var body: some View {
        ScrollView {
            VStack(alignment: .leading, spacing: 14) {
                Text(
                    DriveWords.detailsLine(
                        file.kind, file.type, file.size, pixels: pixels.map { (w: Double($0.width), h: Double($0.height)) }, place: place
                    )
                )
                .font(.subheadline)
                .foregroundStyle(Theme.text3)
                .fixedSize(horizontal: false, vertical: true)
                .accessibilityIdentifier("drive-details-line")

                if file.unseen, !opened {
                    HStack(alignment: .firstTextBaseline, spacing: 8) {
                        Circle()
                            .fill(Theme.accent)
                            .frame(width: 8, height: 8)
                            .accessibilityHidden(true)
                        Text(DriveWords.unseenLine(who(file.by), file.version, file.at))
                            .font(.subheadline)
                            .foregroundStyle(Theme.text1)
                            .fixedSize(horizontal: false, vertical: true)
                    }
                    .accessibilityIdentifier("drive-details-unseen")
                }

                if let error {
                    Text(error)
                        .font(.subheadline)
                        .foregroundStyle(Theme.errorInk)
                        .fixedSize(horizontal: false, vertical: true)
                        .accessibilityIdentifier("drive-details-error")
                }

                descriptionCard

                if mayChange || !file.tags.isEmpty {
                    TagsRow(
                        tags: file.noteTags, list: workspace.tagList, actions: mayChange ? tagActions : nil,
                        person: { tag in
                            guard workspace.tag(named: tag.name)?.kind == .person else { return nil }
                            let shown = file.person(of: tag, people: workspace.mentionable)
                            return (shown.name, shown.gone)
                        },
                        addWhenEmpty: true
                    )
                    .disabled(saving)
                    .accessibilityElement(children: .contain)
                    .accessibilityLabel(DriveWords.tags)
                    .accessibilityIdentifier("drive-details-tags")
                }

                facts

                Text(DriveWords.versions)
                    .font(.subheadline.weight(.semibold))
                    .foregroundStyle(Theme.text1)
                    .accessibilityAddTraits(.isHeader)
                versionList

                Text(DriveWords.usedIn)
                    .font(.subheadline.weight(.semibold))
                    .foregroundStyle(Theme.text1)
                    .accessibilityAddTraits(.isHeader)
                usedIn

                if let path {
                    HStack {
                        Text(DriveWords.path)
                            .font(.subheadline)
                            .foregroundStyle(Theme.text3)
                        Spacer(minLength: 12)
                        Button {
                            UIPasteboard.general.string = path
                            said(DriveWords.notePathCopied(path), .done)
                        } label: {
                            Text(path)
                                .font(.footnote.monospaced())
                                .lineLimit(1)
                                .truncationMode(.middle)
                                .frame(minHeight: 36)
                                .contentShape(Rectangle())
                        }
                        .accessibilityLabel(DriveWords.copyPath)
                        .accessibilityIdentifier("drive-details-path")
                    }
                }

                HStack {
                    Text(DriveWords.sha256)
                        .font(.subheadline)
                        .foregroundStyle(Theme.text3)
                    Spacer(minLength: 12)
                    Button {
                        copySha()
                    } label: {
                        Text(copied ? DriveWords.copied : DriveWords.shaShort(file.sha256))
                            .font(.footnote.monospaced())
                            .frame(minHeight: 36)
                            .contentShape(Rectangle())
                    }
                    .accessibilityLabel(DriveWords.shaCopy)
                    .accessibilityIdentifier("drive-details-sha")
                }

                if canDelete {
                    Button {
                        Task { await askRemove() }
                    } label: {
                        Text(DriveWords.delete)
                            .font(.body.weight(.semibold))
                            .foregroundStyle(Theme.errorInk)
                            .frame(maxWidth: .infinity, minHeight: 48)
                            .background(Theme.sheet, in: RoundedRectangle(cornerRadius: 12))
                            .overlay(RoundedRectangle(cornerRadius: 12).strokeBorder(Theme.border, lineWidth: 1))
                    }
                    .buttonStyle(.plain)
                    .disabled(busy)
                    .accessibilityIdentifier("drive-details-delete")
                }
            }
            .padding(.horizontal, 16)
            .padding(.top, 14)
            .padding(.bottom, 24)
            .frame(maxWidth: .infinity, alignment: .leading)
        }
        .background(Theme.canvas)
        .accessibilityIdentifier("drive-details")
        .task(id: file.version) { await read() }
        .onChange(of: writingNow) { _, now in writing(now) }
        .sheet(item: $tagSheet) { TagSheetView(sheet: $0, workspace: workspace, toaster: toaster) }
        .sheet(item: $dayPick) { pick in
            DaySheet(name: pick.name, held: pick.held) { day in
                Task { await setTag(DriveTagSet(name: pick.name, value: day)) }
            }
        }
        .sheet(item: $personPick) { pick in
            // Whoever can open the file's section is not known here: the
            // worker tells only those who can.
            PersonSheet(name: pick.name, current: pick.current, people: workspace.mentionable, readers: nil) { person in
                Task { await setTag(DriveTagSet(name: pick.name, value: person.name, person: person.id)) }
            }
        }
        .alert(
            DriveWords.usedDeleteTitle(file.name),
            isPresented: Binding(get: { deleteAsk != nil }, set: { if !$0 { deleteAsk = nil } }),
            presenting: deleteAsk
        ) { _ in
            Button(DriveWords.cancel, role: .cancel) {}
            Button(DriveWords.delete, role: .destructive) {
                Task { await remove() }
            }
        } message: { ask in
            Text("\(DriveWords.usedDeleteWarning(file.name, ask.count, more: ask.more))\n\n\(DriveWords.usedDeleteBody)")
        }
    }

    /* ---------- Its description ---------- */

    @ViewBuilder private var descriptionCard: some View {
        if let draft {
            VStack(alignment: .leading, spacing: 8) {
                Text(DriveWords.descriptionTitle)
                    .font(.caption.weight(.semibold))
                    .foregroundStyle(Theme.text3)
                    .accessibilityHidden(true)
                TextField(DriveWords.addDescription, text: Binding(get: { draft }, set: { self.draft = $0 }), axis: .vertical)
                    .lineLimit(3...10)
                    .font(.body)
                    .foregroundStyle(Theme.text1)
                    .focused($writingNow)
                    // The keyboard comes with the field.
                    .onAppear { writingNow = true }
                    .disabled(saving)
                    .accessibilityLabel(DriveWords.descriptionTitle)
                    .accessibilityHint(DriveWords.descriptionLabel)
                    .accessibilityIdentifier("drive-description-field")
                Text(DriveWords.descriptionLabel)
                    .font(.footnote)
                    .foregroundStyle(Theme.text3)
                    .fixedSize(horizontal: false, vertical: true)
                HStack(spacing: 8) {
                    // How long it is, once the worker said how long it may be.
                    if let most {
                        let chars = Self.length(draft)
                        Text(DriveWords.descriptionCount(chars, most: most))
                            .font(.footnote)
                            .monospacedDigit()
                            .foregroundStyle(chars > most ? Theme.errorInk : Theme.text3)
                            .accessibilityIdentifier("drive-description-count")
                    }
                    Spacer(minLength: 0)
                    Button(DriveWords.cancel) {
                        self.draft = nil
                        error = nil
                    }
                    .buttonStyle(.bordered)
                    .disabled(saving)
                    .accessibilityIdentifier("drive-description-cancel")
                    Button(DriveWords.save) {
                        Task { await describe(draft) }
                    }
                    .buttonStyle(.borderedProminent)
                    .disabled(saving)
                    .accessibilityIdentifier("drive-description-save")
                }
            }
            .padding(12)
            .frame(maxWidth: .infinity, alignment: .leading)
            .background(Theme.sheet, in: RoundedRectangle(cornerRadius: 10))
            .overlay(RoundedRectangle(cornerRadius: 10).strokeBorder(Theme.border, lineWidth: 1))
        } else if !file.description.isEmpty {
            let words = VStack(alignment: .leading, spacing: 4) {
                Text(DriveWords.descriptionTitle)
                    .font(.caption.weight(.semibold))
                    .foregroundStyle(Theme.text3)
                Text(file.description)
                    .font(.body)
                    .foregroundStyle(Theme.text1)
                    .multilineTextAlignment(.leading)
                    .fixedSize(horizontal: false, vertical: true)
            }
            .padding(12)
            .frame(maxWidth: .infinity, alignment: .leading)
            .background(Theme.sheet, in: RoundedRectangle(cornerRadius: 10))
            .overlay(RoundedRectangle(cornerRadius: 10).strokeBorder(Theme.border, lineWidth: 1))
            .contentShape(RoundedRectangle(cornerRadius: 10))
            if mayChange {
                Button {
                    write()
                } label: {
                    words
                }
                .buttonStyle(.plain)
                .accessibilityElement(children: .combine)
                .accessibilityHint(DriveWords.editDescription)
                .accessibilityIdentifier("drive-description")
            } else {
                words
                    .accessibilityElement(children: .combine)
                    .accessibilityIdentifier("drive-description")
            }
        } else if mayChange {
            Button {
                write()
            } label: {
                Text(DriveWords.addDescription)
                    .font(.body)
                    .foregroundStyle(Theme.text3)
                    .padding(.horizontal, 12)
                    .frame(maxWidth: .infinity, minHeight: 48, alignment: .leading)
                    .background(Theme.sheet, in: RoundedRectangle(cornerRadius: 10))
                    .overlay(RoundedRectangle(cornerRadius: 10).strokeBorder(Theme.border, lineWidth: 1))
                    .contentShape(RoundedRectangle(cornerRadius: 10))
            }
            .buttonStyle(.plain)
            .accessibilityIdentifier("drive-description-add")
        }
    }

    /// Open the description to be written.
    private func write() {
        error = nil
        draft = file.description
    }

    /// Save the description as written. One the worker refuses (too long:
    /// its sentence says the limit) stays open to be shortened.
    private func describe(_ words: String) async {
        let trimmed = words.trimmingCharacters(in: .whitespacesAndNewlines)
        guard trimmed != file.description else {
            draft = nil
            return
        }
        saving = true
        defer { saving = false }
        do {
            let now = try await client.describe(space: file.space, id: file.id, description: trimmed)
            error = nil
            draft = nil
            described(now)
        } catch {
            // Too long: the refusal says the most it may be.
            if let said = (error as? DriveRefused)?.most { most = said }
            self.error = DriveModel.words(error)
        }
    }

    /// A description's length as the worker counts it: what is saved, in
    /// characters.
    private static func length(_ words: String) -> Int {
        words.trimmingCharacters(in: .whitespacesAndNewlines).unicodeScalars.count
    }

    /* ---------- Its tags ---------- */

    /// What the documents' chips and menus ask for, of a file: each change
    /// is the worker's to make, and its answer is the file's row.
    private var tagActions: TagActions {
        TagActions(
            set: { name, value in Task { await setTag(DriveTagSet(name: name, value: value)) } },
            pickDay: { name in dayPick = DayPick(name: name, held: file.tags.first { $0.name == name && $0.known }?.value) },
            setPerson: { name, person in Task { await setTag(DriveTagSet(name: name, value: person.name, person: person.id)) } },
            pickPerson: { name in
                personPick = PersonPick(name: name, current: file.tags.first { $0.name == name }?.person)
                // Somebody invited a minute ago is among them.
                Task { await workspace.loadDirectory(fresh: true) }
            },
            me: workspace.mentionable.first { $0.id == workspace.status?.meId && !$0.gone },
            // The tag is made in the list; the file gets it from Add tag.
            newTag: { tagSheet = .new(note: nil) },
            edit: { tagSheet = workspace.tag(named: $0).map(TagSheet.edit) }
        )
    }

    /// Set a tag on the file, or (a nil value) remove it.
    private func setTag(_ change: DriveTagSet) async {
        saving = true
        defer { saving = false }
        do {
            let now = try await tagged(change)
            error = nil
            described(now.file)
            // Whom a person tag newly names is told, once.
            if let told = now.told, !told.isEmpty {
                let names = DriveNames(workspace)
                said(DriveWords.toldOnce(told.map(names.plain)), .info)
            }
        } catch {
            self.error = DriveModel.words(error)
        }
    }

    /// Ask the worker for the change. A tag made on this iPhone a moment
    /// ago may not be on the domain yet (the list goes with the next
    /// sync): the worker's `no_tag` for a tag the list here holds is asked
    /// once more, after a sync.
    private func tagged(_ change: DriveTagSet) async throws -> DriveTagged {
        do {
            return try await client.setTags(space: file.space, id: file.id, set: [change])
        } catch let refused as DriveRefused where refused.code == "no_tag" && workspace.tag(named: change.name) != nil {
            await workspace.syncNow()
            try? await Task.sleep(nanoseconds: 1_500_000_000)
            return try await client.setTags(space: file.space, id: file.id, set: [change])
        }
    }

    /* ---------- Created, Edited ---------- */

    /// When it was made and last edited, and by whom: the four automatic
    /// tags, which a file has as its own row's and shows here alone, always.
    /// Edited says its version.
    private var facts: some View {
        VStack(spacing: 0) {
            fact(DriveWords.created, at: file.createdAt, by: DriveWords.factBy(who(file.createdBy)))
                .accessibilityIdentifier("drive-details-created")
            Rectangle().fill(Theme.border).frame(height: 0.5)
            fact(DriveWords.edited, at: file.at, by: DriveWords.factByVersion(who(file.by), file.version))
                .accessibilityIdentifier("drive-details-edited")
        }
        .background(Theme.sheet, in: RoundedRectangle(cornerRadius: 10))
        .overlay(RoundedRectangle(cornerRadius: 10).strokeBorder(Theme.border, lineWidth: 1))
        .clipShape(RoundedRectangle(cornerRadius: 10))
    }

    private func fact(_ label: String, at: Int, by: String) -> some View {
        let values = VStack(alignment: .leading, spacing: 1) {
            Text(Date(timeIntervalSince1970: Double(at) / 1000).formatted(date: .abbreviated, time: .shortened))
                .font(.callout)
                .foregroundStyle(Theme.text1)
            Text(by)
                .font(.caption)
                .foregroundStyle(Theme.text3)
        }
        .fixedSize(horizontal: false, vertical: true)
        let name = Text(label)
            .font(.subheadline)
            .foregroundStyle(Theme.text2)
        return ViewThatFits(in: .horizontal) {
            HStack(alignment: .firstTextBaseline, spacing: 12) {
                name.frame(minWidth: 76, alignment: .leading)
                values
                Spacer(minLength: 0)
            }
            // Large type: the value goes under its name.
            VStack(alignment: .leading, spacing: 2) {
                name
                values
            }
        }
        .padding(.horizontal, 12)
        .padding(.vertical, 9)
        .frame(maxWidth: .infinity, alignment: .leading)
        .accessibilityElement(children: .combine)
    }

    /* ---------- Used in ---------- */

    @ViewBuilder private var usedIn: some View {
        if let uses {
            if uses.isEmpty {
                Text(DriveWords.usedInNone)
                    .font(.subheadline)
                    .foregroundStyle(Theme.text3)
                    .fixedSize(horizontal: false, vertical: true)
                    .accessibilityIdentifier("drive-details-unused")
            } else {
                DriveUsedList(workspace: workspace, uses: uses, more: usesMore, open: openDocument) { words in
                    error = words
                }
            }
        } else if error == nil {
            Text(DriveWords.loading)
                .font(.subheadline)
                .foregroundStyle(Theme.text3)
        }
    }

    /* ---------- Versions ---------- */

    @ViewBuilder private var versionList: some View {
        if let versions {
            VStack(spacing: 0) {
                ForEach(Array(versions.enumerated()), id: \.element.id) { at, version in
                    if at > 0 {
                        Rectangle().fill(Theme.border).frame(height: 0.5)
                    }
                    row(version)
                }
                if next != nil {
                    Rectangle().fill(Theme.border).frame(height: 0.5)
                    Button(DriveWords.moreVersions) {
                        Task { await more() }
                    }
                    .font(.subheadline)
                    .frame(maxWidth: .infinity, minHeight: 44)
                    .accessibilityIdentifier("drive-details-more-versions")
                }
            }
            .background(Theme.sheet, in: RoundedRectangle(cornerRadius: 10))
            .overlay(RoundedRectangle(cornerRadius: 10).strokeBorder(Theme.border, lineWidth: 1))
            .clipShape(RoundedRectangle(cornerRadius: 10))
        } else if error == nil {
            Text(DriveWords.loading)
                .font(.subheadline)
                .foregroundStyle(Theme.text3)
        }
    }

    private func row(_ version: DriveVersion) -> some View {
        let current = version.version == file.version
        let onScreen = version.version == showing
        return ViewThatFits(in: .horizontal) {
            HStack(spacing: 10) {
                words(version)
                Spacer(minLength: 4)
                acts(version, current: current, onScreen: onScreen)
            }
            // Large type: the buttons go under the words.
            VStack(alignment: .leading, spacing: 8) {
                words(version)
                HStack(spacing: 8) {
                    acts(version, current: current, onScreen: onScreen)
                }
            }
        }
        .padding(.horizontal, 12)
        .padding(.vertical, 8)
        .frame(maxWidth: .infinity, minHeight: 50, alignment: .leading)
        .background(onScreen && !current ? Theme.accentWash : Color.clear)
        .accessibilityElement(children: .contain)
        .accessibilityIdentifier("drive-version-\(version.version)")
    }

    private func words(_ version: DriveVersion) -> some View {
        HStack(spacing: 10) {
            Text(String(version.version))
                .font(.caption.weight(.semibold))
                .foregroundStyle(Theme.text2)
                .monospacedDigit()
                .frame(width: 28, height: 28)
                .background(Theme.sunken, in: Circle())
                .overlay(Circle().strokeBorder(Theme.border, lineWidth: 1))
                .accessibilityLabel(DriveWords.versionLabel(version.version))
            VStack(alignment: .leading, spacing: 1) {
                Text(who(version.by))
                    .font(.callout)
                    .foregroundStyle(Theme.text1)
                    .lineLimit(1)
                Text(DriveWords.versionMeta(version.at, version.size, madeFrom: version.madeFrom))
                    .font(.caption)
                    .foregroundStyle(Theme.text3)
                    .lineLimit(1)
            }
        }
    }

    @ViewBuilder private func acts(_ version: DriveVersion, current: Bool, onScreen: Bool) -> some View {
        if current {
            Text(DriveWords.current)
                .font(.caption2.weight(.semibold))
                .foregroundStyle(Theme.accent)
                .padding(.horizontal, 7)
                .padding(.vertical, 2)
                .background(Theme.accentWash, in: Capsule())
            if showing != file.version {
                // An older one is on screen: the way back to this one.
                Button(DriveWords.view) { view(version) }
                    .buttonStyle(.bordered)
                    .controlSize(.small)
                    .accessibilityIdentifier("drive-view-version-\(version.version)")
            }
        } else {
            Button(DriveWords.view) { view(version) }
                .buttonStyle(.bordered)
                .controlSize(.small)
                .disabled(onScreen)
                .accessibilityIdentifier("drive-view-version-\(version.version)")
            Button(DriveWords.makeCurrent) {
                Task { await makeCurrent(version) }
            }
            .buttonStyle(.bordered)
            .controlSize(.small)
            .disabled(busy)
            .accessibilityIdentifier("drive-make-current-\(version.version)")
        }
        // This version's own link, pinned to it.
        Button {
            Task { await copyLink(version) }
        } label: {
            Image(systemName: linked == version.version ? "checkmark" : "link")
                .frame(minWidth: 20, minHeight: 20)
        }
        .buttonStyle(.bordered)
        .controlSize(.small)
        .accessibilityLabel(DriveWords.copyVersionLink(version.version))
        .accessibilityIdentifier("drive-copy-link-\(version.version)")
    }

    /* ---------- What it reads ---------- */

    private func who(_ by: String) -> String {
        WhoWords.name(by, me: workspace.status?.meId, people: workspace.directory, workspace: workspace.name)
    }

    /// Where it is: its section, or Shared with me and what was shared,
    /// then the folders down to it. Nil until the folders are known.
    private var place: String? {
        var steps: [String] = []
        if let section = workspace.drive.place(file.space) {
            steps.append(section.name)
        } else if let share = workspace.drive.shared(file.space) {
            steps.append(DriveWords.sharedWithMe)
            // A shared file is its share: the share's name is its own.
            if share.kind == .folder { steps.append(share.name) }
        }
        if !file.folder.isEmpty {
            guard let trail else { return nil }
            steps.append(contentsOf: trail.map(\.name))
        }
        return steps.isEmpty ? nil : steps.joined(separator: " / ")
    }

    /// What *Copy path* copies, once the way down to it is read.
    private var path: String? {
        guard let trail else { return nil }
        return desk?.path(of: file, trail: trail, in: workspace.drive)
    }

    /// Whoever may work here describes and tags a file.
    private var mayChange: Bool { workspace.may("work") && file.deletedAt == nil }

    /// What was shared with this person as a file is its owner's to delete.
    private var canDelete: Bool {
        workspace.drive.shared(file.space)?.kind != .file
    }

    private func read() async {
        do {
            let page = try await client.versions(space: file.space, id: file.id)
            versions = page.versions
            next = page.next
            error = nil
        } catch {
            self.error = DriveModel.words(error)
        }
        if let info = try? await client.file(space: file.space, id: file.id) {
            trail = info.trail
            uses = info.usedIn
            // Opened from a note before the Drive was: the places say where it is.
            if workspace.drive.places == nil { await workspace.drive.load() }
            usesMore = info.usedInMore == true
            // The documents are named as they are on this iPhone.
            if !info.usedIn.isEmpty, workspace.knownDocuments == nil { await workspace.loadDocuments() }
        }
    }

    private func more() async {
        guard let next else { return }
        do {
            let page = try await client.versions(space: file.space, id: file.id, after: next)
            versions = (versions ?? []) + page.versions
            self.next = page.next
        } catch {
            self.error = DriveModel.words(error)
        }
    }

    /* ---------- What it does ---------- */

    private func makeCurrent(_ version: DriveVersion) async {
        busy = true
        error = nil
        defer { busy = false }
        do {
            let made = try await client.makeCurrent(space: file.space, id: file.id, version: version.version, ifRev: file.version)
            changed(made, version.version)
        } catch {
            // Somebody uploaded meanwhile: show what is current now, and
            // say so in the worker's sentence.
            if let refused = error as? DriveRefused, refused.code == "moved_on",
                let info = try? await client.file(space: file.space, id: file.id)
            {
                changed(info.file, nil)
            }
            self.error = DriveModel.words(error)
        }
    }

    /// Delete: a file documents use is asked about first (*Replacing a
    /// file*), a file nothing uses asks nothing.
    private func askRemove() async {
        var uses = self.uses
        var more = usesMore
        if uses == nil, let info = try? await client.file(space: file.space, id: file.id) {
            uses = info.usedIn
            more = info.usedInMore == true
        }
        if let uses, !uses.isEmpty {
            deleteAsk = DeleteAsk(count: uses.count, more: more)
        } else {
            await remove()
        }
    }

    /// Copy a link pinned to `version` (*Links*).
    private func copyLink(_ version: DriveVersion) async {
        do {
            UIPasteboard.general.string = try await client.copyLink(file.at(version: version.version), pinned: true)
            said(DriveWords.noteLinkCopied, .done)
            linked = version.version
            try? await Task.sleep(nanoseconds: 1_600_000_000)
            if linked == version.version { linked = nil }
        } catch {
            self.error = DriveModel.words(error)
        }
    }

    private func remove() async {
        busy = true
        error = nil
        defer { busy = false }
        do {
            _ = try await client.deleteFile(space: file.space, id: file.id)
            deleted(file)
        } catch {
            self.error = DriveModel.words(error)
        }
    }

    private func copySha() {
        UIPasteboard.general.string = file.sha256
        copied = true
        Task {
            try? await Task.sleep(nanoseconds: 1_600_000_000)
            copied = false
        }
    }
}

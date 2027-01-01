import DoklinKit
import SwiftUI
import UIKit

/// Where something moves to: a folder ("" the top) of a section, and what
/// that section is called.
struct DriveMoveTo: Equatable {
    let space: String
    let folder: String
    let placeName: String
}

/// What a Drive screen is doing to one of its rows: naming it, sharing it,
/// moving it. The questions and sheets are `DriveActions`, over the screen.
@MainActor
@Observable
final class DriveActing {
    enum Naming {
        case new
        case rename(DriveItem)
    }

    struct Chosen {
        let item: DriveItem
        let to: DriveMoveTo
    }

    /// A move to another section, waiting for its answer.
    struct MoveAsk {
        let item: DriveItem
        let from: String
        let to: DriveMoveTo
    }

    var naming: Naming?
    var namingShown = false
    var newName = ""
    var sharing: DriveShareTarget?
    var moving: DriveItem?
    /// Where the Move to sheet was told to move it: acted on once the
    /// sheet has closed.
    var chosen: Chosen?
    var moveAsk: MoveAsk?
    /// A delete of a file documents use, waiting for its answer.
    var deleteAsk: DeleteAsk?

    /// A file documents use, about to be deleted: how many use it, and
    /// what the screen does once it went.
    struct DeleteAsk {
        let item: DriveItem
        let count: Int
        let more: Bool
        let gone: @MainActor () -> Void
    }

    func newFolder() {
        naming = .new
        newName = DriveWords.newFolderName
        namingShown = true
    }

    func rename(_ item: DriveItem) {
        naming = .rename(item)
        newName = item.name
        namingShown = true
    }

    /// Delete a row, asking first when it is a file documents use
    /// (*Replacing a file*, before a delete of a file documents use). A
    /// file nothing uses, a folder and a share ask nothing. `gone` runs once
    /// it went.
    func askDelete(
        _ item: DriveItem, in workspace: Workspace, desk: DriveDesk, toaster: Toaster, gone: @escaping @MainActor () -> Void
    ) async {
        if case .file(let file, nil) = item, let info = try? await workspace.drive.client.file(space: file.space, id: file.id),
            !info.usedIn.isEmpty
        {
            deleteAsk = DeleteAsk(item: item, count: info.usedIn.count, more: info.usedInMore == true, gone: gone)
            return
        }
        if await delete(item, in: workspace, desk: desk, toaster: toaster) { gone() }
    }

    /// Delete a row: a file or a folder goes to Recently deleted, a share
    /// is deleted for everyone as its own routes say. The note has Undo.
    /// Answers whether it went.
    func delete(_ item: DriveItem, in workspace: Workspace, desk: DriveDesk, toaster: Toaster) async -> Bool {
        let client = workspace.drive.client
        do {
            switch item {
            case .share(let share):
                try await client.shareDelete(id: share.id)
            case .file(let file, let share):
                if let share {
                    try await client.shareDelete(id: share.id)
                } else {
                    _ = try await client.deleteFile(space: file.space, id: file.id)
                }
            case .folder(let folder, let space):
                _ = try await client.deleteFolder(space: space, id: folder.id)
            }
        } catch {
            desk.refused(error, about: item.name, toaster: toaster)
            return false
        }
        workspace.drive.touched()
        toaster.show(
            DriveWords.noteDeleted(item.name),
            action: .init(label: DriveWords.undo) {
                Task { await Self.restore(item, in: workspace, desk: desk, toaster: toaster) }
            }
        )
        await desk.countDeleted(workspace.drive)
        if item.asShare != nil { await workspace.drive.load() }
        return true
    }

    private static func restore(_ item: DriveItem, in workspace: Workspace, desk: DriveDesk, toaster: Toaster) async {
        let client = workspace.drive.client
        do {
            switch item {
            case .share(let share):
                try await client.shareRestore(id: share.id)
            case .file(let file, let share):
                if let share {
                    try await client.shareRestore(id: share.id)
                } else {
                    _ = try await client.restoreFile(space: file.space, id: file.id)
                }
            case .folder(let folder, let space):
                _ = try await client.restoreFolder(space: space, id: folder.id)
            }
        } catch {
            toaster.show(DriveModel.words(error), tone: .error)
        }
        workspace.drive.touched()
        await desk.countDeleted(workspace.drive)
        if item.asShare != nil { await workspace.drive.load() }
    }
}

/// What the Drive's Share sheet is opened on: a folder or a file of the
/// section `parent`, not shared yet, or a Drive share as it is
/// (`DriveShareTarget`, src/ShareDialog.tsx).
struct DriveShareTarget: Identifiable {
    let id = UUID()
    let name: String
    let parent: String
    /// The folder to share, or the file: one of the two for a new share.
    let folder: String?
    let file: String?
    let share: DriveShare?
    /// Whose it is once shared, when it is not shared yet: the reader in
    /// their My files, nobody ("") in a private library.
    let owner: String

    /// What *Share…* on a row is opened on, or nil where it is not offered:
    /// in a My files, a private library and a shared folder, never in
    /// Library, which everyone has (*Sharing a folder or a file*;
    /// `shareTargetOf`, src/DriveView.tsx). `here` is the folder the row is
    /// in; none in Shared with me.
    @MainActor
    static func of(_ item: DriveItem, here: (space: String, folder: String)?, workspace: Workspace, desk: DriveDesk) -> DriveShareTarget? {
        if let share = item.asShare {
            let file = item.asFile?.id
            return DriveShareTarget(
                name: item.name, parent: "", folder: file == nil ? "" : nil, file: file, share: share, owner: share.owner
            )
        }
        guard let here, !here.space.isEmpty else { return nil }
        let section = workspace.drive.place(here.space)
        if section?.kind == DriveLook.library { return nil }
        let owner: String
        if let section {
            owner = section.kind == DriveLook.myFiles ? (workspace.status?.meId ?? "") : ""
        } else {
            owner = desk.shares[here.space]?.owner ?? ""
        }
        switch item {
        case .file(let file, _):
            return DriveShareTarget(name: item.name, parent: file.space, folder: nil, file: file.id, share: nil, owner: owner)
        case .folder(let folder, let space):
            return DriveShareTarget(name: item.name, parent: space, folder: folder.id, file: nil, share: nil, owner: owner)
        case .share:
            return nil
        }
    }
}

/// *Copy link* and *Copy path* of something in the Drive, in a menu, as a
/// document's are (`CopyItems`). A file has both; a folder has a path alone.
/// The link is what a note is given to link to the file; the path is what an
/// agent's `doklin drive` takes (`DrivePath`).
struct DriveCopyItems: View {
    let workspace: Workspace
    /// The file whose link is copied, or nil for a folder.
    let file: DriveFile?
    let path: String?

    @Environment(Toaster.self) private var toaster

    var body: some View {
        if let file {
            Button {
                copyLink(file)
            } label: {
                Label(DriveWords.copyLink, systemImage: "link")
            }
            .accessibilityIdentifier("drive-copy-link")
        }
        if let path {
            Button {
                UIPasteboard.general.string = path
                toaster.show(DriveWords.notePathCopied(path))
            } label: {
                Label(DriveWords.copyPath, systemImage: "doc.on.clipboard")
            }
            .accessibilityIdentifier("drive-copy-path")
        }
    }

    private func copyLink(_ file: DriveFile) {
        let (client, toaster) = (workspace.drive.client, toaster)
        Task {
            do {
                UIPasteboard.general.string = try await client.copyLink(file.current, pinned: false)
                toaster.show(DriveWords.noteLinkCopied)
            } catch {
                toaster.show(DriveModel.words(error), tone: .error)
            }
        }
    }
}

/// A row's menu: Open, Copy link and Copy path, then Rename, Share… where it
/// is offered, Move to and Delete, for whoever may change things here.
struct DriveItemMenu: View {
    let item: DriveItem
    let workspace: Workspace
    let acting: DriveActing
    /// What *Share…* opens on, or nil where nothing is shared on its own.
    let share: DriveShareTarget?
    /// What *Copy path* copies, or nil where nothing can say it.
    let path: String?
    let open: () -> Void
    /// Delete it, where this person may.
    var delete: (() -> Void)?

    var body: some View {
        Button(action: open) {
            Label(DriveWords.open, systemImage: item.asFile == nil ? "folder" : "eye")
        }
        DriveCopyItems(workspace: workspace, file: item.asFile, path: path)
        if workspace.may("work") {
            Button {
                acting.rename(item)
            } label: {
                Label(DriveWords.rename, systemImage: "pencil")
            }
            if let share {
                Button {
                    acting.sharing = share
                } label: {
                    Label(DriveWords.share, systemImage: "person.badge.plus")
                }
            }
            // Whoever may delete it may move it: a Drive share too, by the
            // people of the section it sits in (never to Library).
            if delete != nil {
                Button {
                    acting.moving = item
                } label: {
                    Label("\(DriveWords.moveTo)…", systemImage: "folder.badge.gearshape")
                }
            }
            if let delete {
                Divider()
                Button(role: .destructive, action: delete) {
                    Label(DriveWords.delete, systemImage: "trash")
                }
            }
        }
    }
}

/// The questions and sheets of `DriveActing`, over one screen: a name to
/// give, the Share sheet, the Move to sheet and the move's question.
struct DriveActions: ViewModifier {
    let workspace: Workspace
    @Bindable var acting: DriveActing
    /// The folder shown: where a new folder is made, and where what moves
    /// is. None in Shared with me.
    let here: (space: String, folder: String)?

    @Environment(DriveDesk.self) private var desk
    @Environment(Toaster.self) private var toaster

    func body(content: Content) -> some View {
        content
            .alert(namingTitle, isPresented: $acting.namingShown) {
                TextField(DriveWords.nameLabel, text: $acting.newName)
                    .autocorrectionDisabled()
                Button(DriveWords.cancel, role: .cancel) {}
                Button(namingButton) { commitName() }
            }
            .sheet(item: $acting.sharing) { target in
                DriveShareSheet(workspace: workspace, target: target) { people in
                    toaster.show(DriveWords.noteShared(target.name, people))
                    workspace.drive.touched()
                    Task { await workspace.drive.load() }
                } onStopped: {
                    workspace.drive.touched()
                    Task { await workspace.drive.load() }
                }
            }
            .sheet(item: $acting.moving) {
                moveChosen()
            } content: { item in
                DriveMoveSheet(workspace: workspace, item: item, from: here ?? (space: "", folder: "")) { to in
                    acting.chosen = DriveActing.Chosen(item: item, to: to)
                }
                .environment(desk)
            }
            .alert(
                moveWords?.title ?? "",
                isPresented: Binding(get: { acting.moveAsk != nil }, set: { if !$0 { acting.moveAsk = nil } }),
                presenting: acting.moveAsk
            ) { ask in
                Button(DriveWords.cancel, role: .cancel) {}
                Button(DriveWords.moveButton(ask.to.placeName)) {
                    Task { await move(ask.item, from: ask.from, to: ask.to) }
                }
            } message: { ask in
                Text(words(ask).body)
            }
            .alert(
                acting.deleteAsk.map { DriveWords.usedDeleteTitle($0.item.name) } ?? "",
                isPresented: Binding(get: { acting.deleteAsk != nil }, set: { if !$0 { acting.deleteAsk = nil } }),
                presenting: acting.deleteAsk
            ) { ask in
                Button(DriveWords.cancel, role: .cancel) {}
                Button(DriveWords.delete, role: .destructive) {
                    Task {
                        if await acting.delete(ask.item, in: workspace, desk: desk, toaster: toaster) { ask.gone() }
                    }
                }
            } message: { ask in
                Text("\(DriveWords.usedDeleteWarning(ask.item.name, ask.count, more: ask.more))\n\n\(DriveWords.usedDeleteBody)")
            }
            .driveCovering("acting", acting.sharing != nil || acting.moving != nil, desk: desk)
    }

    /* ---------- Names ---------- */

    private var namingTitle: String {
        switch acting.naming {
        case .rename(let item)?: DriveWords.renameTitle(item.name)
        default: DriveWords.newFolderTitle
        }
    }

    private var namingButton: String {
        switch acting.naming {
        case .rename?: DriveWords.rename
        default: DriveWords.create
        }
    }

    /// Give the name: a new folder's, or a rename. What the domain refuses
    /// (a name that is taken) is said in its sentence.
    private func commitName() {
        let name = acting.newName.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !name.isEmpty, let naming = acting.naming else { return }
        let client = workspace.drive.client
        Task {
            do {
                switch naming {
                case .new:
                    guard let here else { return }
                    _ = try await client.newFolder(space: here.space, parent: here.folder, name: name)
                case .rename(let item):
                    guard name != item.name else { return }
                    switch item {
                    case .share(let share):
                        try await client.shareRename(id: share.id, name: name)
                    case .file(let file, _):
                        let renamed = try await client.renameFile(space: file.space, id: file.id, name: name)
                        // The folder shows the new name while the links
                        // that said the old one are rewritten, round by
                        // round (*Links*, a rename).
                        workspace.drive.touched()
                        try await client.finishRename(space: file.space, file: file.id, from: file.name, to: name, first: renamed.links)
                    case .folder(let folder, let space):
                        _ = try await client.renameFolder(space: space, id: folder.id, name: name)
                    }
                    // A share's name is its place's in Shared with me.
                    if item.asShare != nil { await workspace.drive.load() }
                }
            } catch {
                toaster.show(DriveModel.words(error), tone: .error)
            }
            // Read again either way: renamed, or moved on while this was asked.
            workspace.drive.touched()
        }
    }

    /* ---------- Moving ---------- */

    /// The Move to sheet closed: move what it was told to, at once inside
    /// its section, after the question when it goes to another.
    private func moveChosen() {
        guard let chosen = acting.chosen, let here else { return }
        acting.chosen = nil
        if chosen.to.space == here.space {
            Task { await move(chosen.item, from: here.space, to: chosen.to) }
        } else {
            acting.moveAsk = DriveActing.MoveAsk(item: chosen.item, from: here.space, to: chosen.to)
        }
    }

    private func move(_ item: DriveItem, from: String, to: DriveMoveTo) async {
        let client = workspace.drive.client
        do {
            if let share = item.asShare {
                try await client.sharePlace(id: share.id, space: to.space, folder: to.folder)
                await workspace.drive.load()
            } else if case .file(let file, _) = item {
                _ = try await client.moveFile(space: from, id: file.id, toSpace: to.space, toFolder: to.folder)
            } else if case .folder(let folder, _) = item {
                _ = try await client.moveFolder(space: from, id: folder.id, toSpace: to.space, toFolder: to.folder)
            }
        } catch {
            desk.refused(error, about: item.name, toaster: toaster)
        }
        workspace.drive.touched()
    }

    private var moveWords: (title: String, body: String)? {
        acting.moveAsk.map(words)
    }

    /// The move's question: who will see it there, and who does today
    /// (*Moving, deleting, restoring*; `moveWords`, src/DriveView.tsx).
    private func words(_ ask: DriveActing.MoveAsk) -> (title: String, body: String) {
        let drive = workspace.drive
        let names = DriveNames(workspace)
        let what = ask.item.asFile == nil ? "everything in it" : "it"
        let to = drive.place(ask.to.space)
        let from = drive.place(ask.from)
        let will: String
        if to?.kind == DriveLook.library {
            will = DriveWords.moveToEveryone(workspace.name, what)
        } else if to?.kind == DriveLook.myFiles {
            will = DriveWords.moveToOnlyYou(what)
        } else {
            will = DriveWords.moveToPeople(desk.others(in: ask.to.space, drive: drive, names: names), ask.to.placeName, what)
        }
        let today: String
        if from?.kind == DriveLook.library {
            today = DriveWords.todayEveryone(workspace.name)
        } else if from?.kind == DriveLook.myFiles {
            today = DriveWords.todayOnlyYou
        } else {
            today = DriveWords.todayPeople(
                desk.others(in: ask.from, drive: drive, names: names), desk.spaceName(ask.from, in: drive)
            )
        }
        return (DriveWords.moveTitle(ask.item.name, ask.to.placeName), "\(will) \(today)")
    }
}

/// *Move to*: the places and their folders, one level a screen, with
/// **Move here** on each. Never into the folder that is moving, and never
/// to where it already is. The folders of a section are read when it is
/// opened.
struct DriveMoveSheet: View {
    let workspace: Workspace
    let item: DriveItem
    /// Where it is now.
    let from: (space: String, folder: String)
    let pick: (DriveMoveTo) -> Void

    @Environment(\.dismiss) private var dismiss
    @Environment(DriveDesk.self) private var desk
    @State private var path: [Level] = []
    /// Every live folder of a section, by the section's id, once read.
    @State private var folders: [String: [DriveFolder]] = [:]
    @State private var problem: String?

    struct Level: Hashable {
        let space: String
        let folder: String
        let name: String
        let placeName: String
        let symbol: String
    }

    /// The sections, and the shared folder this is in when it is in one.
    private var places: [Level] {
        // Nothing is shared in Library: a share never goes there.
        let sections = (workspace.drive.places?.sections ?? []).filter { item.asShare == nil || $0.kind != DriveLook.library }
        var all = DriveLook.ordered(sections).map {
            Level(space: $0.space, folder: "", name: $0.name, placeName: $0.name, symbol: DriveLook.symbol(place: $0.kind))
        }
        if !all.contains(where: { $0.space == from.space }) {
            let name = desk.spaceName(from.space, in: workspace.drive)
            if !name.isEmpty {
                all.insert(Level(space: from.space, folder: "", name: name, placeName: name, symbol: DriveLook.people), at: 0)
            }
        }
        return all
    }

    var body: some View {
        NavigationStack(path: $path) {
            List(places, id: \.self) { place in
                NavigationLink(value: place) {
                    Label(place.name, systemImage: place.symbol)
                        .foregroundStyle(Theme.text1)
                }
                .accessibilityIdentifier("drive-move-\(place.name)")
            }
            .navigationTitle(DriveWords.moveTo)
            .navigationBarTitleDisplayMode(.inline)
            .toolbar { cancel }
            .navigationDestination(for: Level.self) { level in
                screen(level)
            }
            .refusal($problem)
        }
    }

    @ToolbarContentBuilder private var cancel: some ToolbarContent {
        ToolbarItem(placement: .cancellationAction) {
            Button(DriveWords.cancel) { dismiss() }
        }
    }

    /// One folder of the way: its folders, and Move here.
    private func screen(_ level: Level) -> some View {
        let moving: String? = {
            if case .folder(let folder, _) = item { return folder.id }
            return nil
        }()
        let inside = (folders[level.space] ?? [])
            .filter { $0.parent == level.folder && $0.id != moving }
            .sorted { DriveLook.byName($0.name, $1.name) }
        let isHere = level.space == from.space && level.folder == from.folder
        return List(inside) { folder in
            NavigationLink(
                value: Level(space: level.space, folder: folder.id, name: folder.name, placeName: level.placeName, symbol: DriveLook.folder)
            ) {
                Label(folder.name, systemImage: DriveLook.folder)
                    .foregroundStyle(Theme.text1)
            }
            .accessibilityIdentifier("drive-move-\(folder.name)")
        }
        .overlay {
            if folders[level.space] == nil, problem == nil { ProgressView() }
        }
        .navigationTitle(level.name)
        .navigationBarTitleDisplayMode(.inline)
        .toolbar { cancel }
        .safeAreaInset(edge: .bottom) {
            Button(DriveWords.moveHere) {
                pick(DriveMoveTo(space: level.space, folder: level.folder, placeName: level.placeName))
                dismiss()
            }
            .buttonStyle(DrivePhoneButton(kind: .primary))
            .disabled(isHere)
            .padding(.horizontal, 16)
            .padding(.vertical, 10)
            .background(.bar)
            .accessibilityIdentifier("drive-move-here")
        }
        .task { await read(level.space) }
    }

    private func read(_ space: String) async {
        guard folders[space] == nil else { return }
        do {
            folders[space] = try await workspace.drive.client.folders(in: space)
        } catch {
            problem = DriveModel.words(error)
        }
    }
}

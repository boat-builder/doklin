import DoklinKit
import SwiftUI

/// The Drive tab's first screen: its places (docs/drive.md, *What the
/// apps show*). Library, each private library (a lock) and My files, each
/// saying who can open it; then Shared with me, only while it holds
/// something, and Recently deleted with how much is in it, every section's
/// in one list as on the Mac. A workspace whose worker is from before the
/// Drive says to update it, and asks nothing more (rule 7).
///
/// Read when it is shown and when it is pulled down (rule 9).
struct DrivePlacesView: View {
    let workspace: Workspace

    @Environment(DriveDesk.self) private var desk

    var body: some View {
        let drive = workspace.drive
        Group {
            if drive.state?.state == .needsWorker {
                ContentUnavailableView {
                    Label(DriveWords.drive, systemImage: "externaldrive")
                } description: {
                    Text(DriveWords.needsWorker)
                        .accessibilityIdentifier("drive-needs-worker")
                }
            } else if let places = drive.places {
                list(places)
            } else if let problem = drive.problem {
                ContentUnavailableView {
                    Label("Could not ask", systemImage: "exclamationmark.triangle")
                } description: {
                    Text(problem)
                } actions: {
                    Button("Try again") { Task { await load() } }
                }
            } else {
                ProgressView(DriveWords.loading)
                    .frame(maxWidth: .infinity, maxHeight: .infinity)
            }
        }
        .navigationTitle(DriveWords.drive)
        .navigationBarTitleDisplayMode(.large)
        .task { await load() }
    }

    private func load() async {
        await workspace.drive.load()
        if let shared = workspace.drive.places?.shared { desk.saw(shared, at: .shared) }
        await workspace.loadDirectory()
        await desk.countDeleted(workspace.drive)
    }

    private func list(_ places: DrivePlaces) -> some View {
        List {
            Section {
                ForEach(DriveLook.ordered(places.sections)) { place in
                    NavigationLink(value: Route.drive(.folder(space: place.space, folder: "", name: place.name))) {
                        row(DriveLook.symbol(place: place.kind), place.name, under: access(place))
                    }
                    .accessibilityIdentifier("drive-place-\(place.name)")
                }
            }
            Section {
                if !places.shared.isEmpty {
                    NavigationLink(value: Route.drive(.shared)) {
                        row(DriveLook.people, DriveWords.sharedWithMe, count: "\(places.shared.count)")
                    }
                    .accessibilityIdentifier("drive-place-\(DriveWords.sharedWithMe)")
                }
                NavigationLink(value: Route.drive(.deleted)) {
                    row(DriveLook.trash, DriveWords.recentlyDeleted, count: deletedCount)
                }
                .accessibilityIdentifier("drive-place-\(DriveWords.recentlyDeleted)")
            } footer: {
                Text(DriveWords.onlineOnly)
                    .multilineTextAlignment(.center)
                    .frame(maxWidth: .infinity)
                    .padding(.top, 10)
            }
        }
        .listStyle(.insetGrouped)
        .refreshable { await load() }
    }

    /// Who can open what is in a place: "Everyone in Boat Builder", "4
    /// people", "Only you".
    private func access(_ place: DrivePlace) -> String {
        switch place.kind {
        case DriveLook.library: DriveWords.accessEveryone(workspace.name)
        case DriveLook.privateLibrary: DriveWords.peopleCount(place.people.count)
        default: DriveWords.accessOnlyYou
        }
    }

    private var deletedCount: String? {
        guard let deleted = desk.deleted, deleted.count > 0 else { return nil }
        return "\(deleted.count)\(deleted.more ? "+" : "")"
    }

    private func row(_ symbol: String, _ name: String, under: String? = nil, count: String? = nil) -> some View {
        HStack(spacing: 12) {
            Image(systemName: symbol)
                .font(.system(size: 19))
                .foregroundStyle(Theme.text1)
                .frame(width: 28)
                .accessibilityHidden(true)
            VStack(alignment: .leading, spacing: 1) {
                Text(name)
                    .foregroundStyle(Theme.text1)
                if let under {
                    Text(under)
                        .font(.footnote)
                        .foregroundStyle(Theme.text3)
                }
            }
            .frame(maxWidth: .infinity, alignment: .leading)
            if let count {
                Text(count)
                    .foregroundStyle(Theme.text3)
                    .monospacedDigit()
            }
        }
        .padding(.vertical, under == nil ? 6 : 2)
    }
}

/// The screen a place of the Drive leads to.
struct DriveSpotView: View {
    let spot: DriveSpot
    let workspace: Workspace

    var body: some View {
        switch spot {
        case .folder(let space, let folder, let name):
            DriveFolderScreen(workspace: workspace, space: space, folder: folder, name: name)
                .id("\(space)|\(folder)")
        case .shared:
            DriveSharedScreen(workspace: workspace)
        case .deleted:
            DriveDeletedScreen(workspace: workspace, inside: nil)
        case .deletedFolder(let space, let folder):
            DriveDeletedScreen(workspace: workspace, inside: DriveDeletedScreen.Inside(space: space, folder: folder))
                .id(folder.id)
        }
    }
}

/// Shared with me: the folders and files other people shared with this
/// person, each with who shared it. A folder opens as a folder whose
/// section is the share itself; a file opens in the viewer. What was shared
/// with this person is its owner's to move and delete: here it is renamed
/// and shared on.
struct DriveSharedScreen: View {
    let workspace: Workspace

    @Environment(DriveDesk.self) private var desk
    @Environment(Shell.self) private var shell
    @State private var acting = DriveActing()
    @State private var viewing: DriveViewing?

    private var items: [DriveItem] {
        (workspace.drive.places?.shared ?? []).compactMap { share -> DriveItem? in
            if share.kind == .folder { return DriveItem.share(share) }
            return share.file.map { DriveItem.file($0, share: share) }
        }
    }

    var body: some View {
        let names = DriveNames(workspace)
        List {
            Section {
                ForEach(items) { item in
                    Button {
                        open(item)
                    } label: {
                        row(item, names: names)
                    }
                    .buttonStyle(.plain)
                    .contextMenu {
                        DriveItemMenu(
                            item: item, workspace: workspace, acting: acting,
                            share: DriveShareTarget.of(item, here: nil, workspace: workspace, desk: desk),
                            path: desk.path(of: item, way: [], in: workspace.drive),
                            open: { open(item) }
                        )
                    }
                    .accessibilityIdentifier("drive-tile-\(item.name)")
                }
            } header: {
                Intro(DriveWords.sharedHead)
            }
        }
        .listStyle(.insetGrouped)
        .navigationTitle(DriveWords.sharedWithMe)
        .navigationBarTitleDisplayMode(.large)
        .refreshable { await load() }
        .task { await load() }
        .onChange(of: workspace.drive.changes) { _, _ in
            Task { await load() }
        }
        .modifier(DriveActions(workspace: workspace, acting: acting, here: nil))
        .fullScreenCover(item: $viewing) {
            Task { await load() }
        } content: { viewing in
            DriveViewer(workspace: workspace, files: viewing.files, start: viewing.start, folderName: viewing.folderName)
                .modifier(DriveRaised(workspace: workspace, cover: true))
                .environment(desk)
                .environment(shell)
        }
        .driveCovering("viewer:shared", viewing != nil, desk: desk)
    }

    private func load() async {
        await workspace.drive.load()
        if let shared = workspace.drive.places?.shared { desk.saw(shared, at: .shared) }
    }

    private func open(_ item: DriveItem) {
        switch item {
        case .share(let share):
            shell.drive.append(.drive(.folder(space: share.id, folder: "", name: share.name)))
        case .file(let file, _):
            viewing = DriveViewing(files: [file], start: 0, folderName: DriveWords.sharedWithMe)
        case .folder:
            break
        }
    }

    private func row(_ item: DriveItem, names: DriveNames) -> some View {
        HStack(spacing: 12) {
            if let file = item.asFile {
                DriveSmallThumb(file: file)
            } else {
                DriveSmallIcon(symbol: "folder.fill")
            }
            VStack(alignment: .leading, spacing: 2) {
                HStack(spacing: 6) {
                    if item.asFile?.unseen == true { DriveDot() }
                    Text(item.name)
                        .fontWeight(.medium)
                        .foregroundStyle(Theme.text1)
                        .lineLimit(1)
                        .truncationMode(.middle)
                }
                Text(under(item, names: names))
                    .font(.footnote)
                    .foregroundStyle(Theme.text3)
                    .lineLimit(1)
            }
            .frame(maxWidth: .infinity, alignment: .leading)
            if item.asFile == nil {
                Image(systemName: "chevron.right")
                    .font(.footnote.weight(.semibold))
                    .foregroundStyle(Theme.text3)
                    .accessibilityHidden(true)
            }
        }
        .contentShape(Rectangle())
    }

    /// "Maya shared it", and for a file "v5 · 24 KB" after it.
    private func under(_ item: DriveItem, names: DriveNames) -> String {
        let by = item.asShare.map { DriveWords.sharedBy(names.plain($0.by)) } ?? ""
        guard let file = item.asFile else { return by }
        return "\(by) · \(DriveWords.fileMeta(file.version, file.size))"
    }
}

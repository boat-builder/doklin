import DoklinKit
import SwiftUI

/// What is directly in one folder of the Drive, as the screen holds it: the
/// first page of the listing, and the pages after as the end of each
/// scrolls into view. Read when the folder is shown, when its person pulls
/// it down, and after a change made here (rule 9); only the newest read is
/// shown.
@MainActor
@Observable
final class DriveListingModel {
    let drive: DriveModel
    let space: String
    let folder: String

    private(set) var here: DriveHere?
    private(set) var folders: [DriveFolder] = []
    private(set) var files: [DriveFile] = []
    private(set) var shares: [DriveShare] = []
    private(set) var next: DriveCursor?
    /// The listing was read at least once.
    private(set) var loaded = false
    private(set) var problem: String?
    @ObservationIgnored private var turn = 0
    @ObservationIgnored private var readingMore = false

    init(drive: DriveModel, space: String, folder: String) {
        self.drive = drive
        self.space = space
        self.folder = folder
    }

    func read() async {
        turn += 1
        let mine = turn
        do {
            let page = try await drive.client.list(space: space, folder: folder)
            guard mine == turn else { return }
            here = page.folder
            folders = page.folders
            files = page.files
            shares = page.shares
            next = page.next
            loaded = true
            problem = nil
        } catch {
            guard mine == turn else { return }
            problem = DriveModel.words(error)
        }
    }

    /// The page after. A failure is thrown for the screen to say.
    func readMore() async throws {
        guard let after = next, !readingMore else { return }
        readingMore = true
        defer { readingMore = false }
        let mine = turn
        let page = try await drive.client.list(space: space, folder: folder, after: after)
        guard mine == turn else { return }
        files += page.files
        next = page.next
    }

    /// Gone from the folder at once; the listing read after says the same.
    func drop(_ item: DriveItem) {
        switch item {
        case .folder(let folder, _):
            folders.removeAll { $0.id == folder.id }
        case .share(let share):
            shares.removeAll { $0.id == share.id }
        case .file(let file, let share):
            files.removeAll { $0.id == file.id }
            if let share { shares.removeAll { $0.id == share.id } }
        }
    }

    /// Folders first, by name, a shared folder among them; then the files
    /// in the worker's order, a shared file put among them by its name.
    var items: [DriveItem] {
        var first: [DriveItem] = folders.map { .folder($0, space: space) }
        first += shares.filter { $0.kind == .folder }.map { .share($0) }
        first.sort { DriveLook.byName($0.name, $1.name) }
        var rest: [DriveItem] = files.map { .file($0, share: nil) }
        let sharedFiles: [DriveItem] = shares.compactMap { share in
            guard share.kind == .file, let file = share.file else { return nil }
            return DriveItem.file(file, share: share)
        }
        if !sharedFiles.isEmpty {
            rest += sharedFiles
            rest.sort { DriveLook.byName($0.name, $1.name) }
        }
        return first + rest
    }
}

/// A folder of the Drive (docs/drive-plan.md, *What the apps show*): a grid
/// or a list, the choice kept on this device; folders first. A tile shows
/// the thumbnail or the icon with the extension, the name and "v5 · 24 KB";
/// a video a play mark; a file with a version its reader has not opened a
/// dot before its name; an upload on its way a tile with how far it is.
///
/// A tap opens a folder over this one and a file in the viewer, with the
/// folder's files to step through. A long press is the row's menu. **+**
/// adds from the Photo Library or Files, or makes a folder.
///
/// Under the title a search box ("Search Brand") and one row of chips: where
/// to look (In Brand), Type, Tag, Person, Edited — each a sheet
/// (`DriveFilterChips`, `DriveFilterSheet`). With words or a pick the
/// folder shows what the domain found in it and everything beneath it,
/// flat, each file with its place (`DriveFindModel`, `DriveFoundFiles`);
/// the first chip widens it to the whole Drive. Nothing of it is kept.
struct DriveFolderScreen: View {
    let workspace: Workspace
    let space: String
    let folder: String
    /// What it was called where it was opened from.
    let name: String

    @Environment(Shell.self) private var shell
    @Environment(Toaster.self) private var toaster
    @Environment(DriveDesk.self) private var desk
    @Environment(Workspaces.self) private var device
    @Environment(\.horizontalSizeClass) private var width
    /// Grid or list, kept per device (`VIEW_KEY`, src/DriveView.tsx).
    @AppStorage("drive-view") private var viewKind = "grid"
    @State private var model: DriveListingModel
    @State private var acting = DriveActing()
    @State private var viewing: DriveViewing?
    @State private var pick: DrivePick?
    /// The folder's search: its words, its chips, what they found.
    @State private var find: DriveFindModel
    /// The chip whose sheet is up.
    @State private var asking: DriveFilterAsk?

    init(workspace: Workspace, space: String, folder: String, name: String) {
        self.workspace = workspace
        self.space = space
        self.folder = folder
        self.name = name
        _model = State(initialValue: DriveListingModel(drive: workspace.drive, space: space, folder: folder))
        _find = State(initialValue: DriveFindModel(drive: workspace.drive, space: space, folder: folder))
    }

    /// The folder's name now: the listing's, once it has said.
    private var title: String {
        if !folder.isEmpty, let said = model.here?.name, !said.isEmpty { return said }
        if folder.isEmpty {
            let said = desk.spaceName(space, in: workspace.drive)
            if !said.isEmpty { return said }
        }
        return name
    }

    private var here: (space: String, folder: String) { (space, folder) }
    private var mayChange: Bool { workspace.may("work") }
    private var isList: Bool { viewKind == "list" }

    /// New files on their way into this folder: tiles of their own.
    private var arriving: [DriveUploadJob] {
        workspace.drive.uploads(into: space, folder: folder).filter { $0.state != .failed && $0.state != .asking }
    }

    var body: some View {
        let items = model.items
        let arriving = self.arriving
        let names = DriveNames(workspace)
        let finding = find.filter.isActive
        shown(items, arriving, names: names, finding: finding)
            .background(Theme.canvas)
            .navigationTitle(title)
            .navigationBarTitleDisplayMode(.large)
            .toolbar { tools }
            .searchable(text: $find.filter.text, placement: .navigationBarDrawer(displayMode: .always), prompt: DriveWords.searchIn(title))
            .textInputAutocapitalization(.never)
            .autocorrectionDisabled()
            .refreshable { await refresh() }
            .task { await read() }
            // Not a search a keystroke: wait until the typing pauses.
            .task(id: find.filter) {
                if find.filter.isActive { try? await Task.sleep(nanoseconds: 250_000_000) }
                guard !Task.isCancelled else { return }
                await search()
            }
            .onChange(of: workspace.drive.changes) { _, _ in
                Task {
                    await read()
                    await search()
                }
            }
            .sheet(item: $asking) { ask in
                DriveFilterSheet(ask: ask, filter: $find.filter, workspace: workspace, folder: title, top: folder.isEmpty)
            }
            .modifier(DriveActions(workspace: workspace, acting: acting, here: here))
            .drivePickers($pick, multiple: true) { urls in
                await upload(urls)
            } failed: { words in
                toaster.show(words, tone: .error)
            }
            .fullScreenCover(item: $viewing) {
                // Opened, so seen; and a version may have been added there, or
                // a tag that the search asks for.
                Task {
                    await read()
                    await search()
                }
            } content: { viewing in
                DriveViewer(workspace: workspace, files: viewing.files, start: viewing.start, folderName: viewing.folderName)
                    .modifier(DriveRaised(workspace: workspace, cover: true))
                    .environment(desk)
                    .environment(shell)
            }
            .driveCovering("viewer:\(space)|\(folder)", viewing != nil, desk: desk)
    }

    /// The chips, then the folder's own files, or what its search found in
    /// their place.
    private func shown(_ items: [DriveItem], _ arriving: [DriveUploadJob], names: DriveNames, finding: Bool) -> some View {
        ScrollView {
            VStack(spacing: 8) {
                DriveFilterChips(filter: find.filter, folder: title) { asking = $0 }
                if finding {
                    found
                } else if model.loaded, !(items.isEmpty && arriving.isEmpty) {
                    Group {
                        if isList {
                            list(items, arriving, names: names)
                        } else {
                            grid(items, arriving)
                        }
                    }
                    .padding(.horizontal, 12)
                    .padding(.bottom, 16)
                }
            }
        }
        .overlay {
            if !finding { blank(empty: items.isEmpty && arriving.isEmpty) }
        }
    }

    /* ---------- Reading ---------- */

    private func read() async {
        await model.read()
        desk.saw(model.shares, at: .folder(space: space, folder: folder))
    }

    private func refresh() async {
        await workspace.drive.load()
        await read()
        await search()
    }

    /* ---------- The folder, searched ---------- */

    /// Ask for what the box and the chips say now.
    private func search() async {
        await find.run(list: workspace.tagList, offline: workspace.status?.phase == .offline)
    }

    /// What the search found, in place of the folder's own files: how many
    /// and where, with Clear; the files, flat; or that nothing matches,
    /// with the way to the whole Drive.
    @ViewBuilder private var found: some View {
        if let problem = find.problem {
            Text(problem)
                .font(.subheadline)
                .foregroundStyle(Theme.text2)
                .multilineTextAlignment(.center)
                .fixedSize(horizontal: false, vertical: true)
                .padding(.horizontal, 24)
                .padding(.top, 40)
                .accessibilityIdentifier("drive-found-problem")
        } else if !find.loaded {
            ProgressView(DriveWords.searching)
                .padding(.top, 40)
        } else {
            HStack(spacing: 8) {
                Text(DriveWords.countLine(find.count, whole: find.filter.whole, folder: title, top: folder.isEmpty))
                    .font(.subheadline)
                    .foregroundStyle(Theme.text2)
                    .fixedSize(horizontal: false, vertical: true)
                    .frame(maxWidth: .infinity, alignment: .leading)
                    .accessibilityIdentifier("drive-found-count")
                Button(DriveWords.clear) { find.clear() }
                    .font(.subheadline)
                    .frame(minHeight: 44)
                    .accessibilityLabel(DriveWords.clearFilters)
                    .accessibilityIdentifier("drive-found-clear")
            }
            .padding(.horizontal, 16)
            if find.found.isEmpty {
                VStack(spacing: 12) {
                    Text(DriveWords.noMatch)
                        .font(.headline)
                        .foregroundStyle(Theme.text1)
                    Text(DriveWords.noMatchLine(find.filter.whole ? nil : title))
                        .font(.subheadline)
                        .foregroundStyle(Theme.text2)
                    if !find.filter.whole {
                        Button(DriveWords.lookWholeDrive) { find.filter.whole = true }
                            .buttonStyle(DrivePhoneButton(kind: .primary))
                            .frame(maxWidth: 280)
                            .accessibilityIdentifier("drive-found-whole")
                    }
                }
                .multilineTextAlignment(.center)
                .fixedSize(horizontal: false, vertical: true)
                .padding(.horizontal, 24)
                .padding(.top, 32)
                // Its own element holding its button, so the button keeps
                // its own identifier.
                .accessibilityElement(children: .contain)
                .accessibilityIdentifier("drive-found-none")
            } else {
                DriveFoundFiles(workspace: workspace, found: find.found, isList: isList) { one in
                    // The files found, in the order shown, to step through.
                    let files = find.found.map(\.file)
                    viewing = DriveViewing(files: files, start: files.firstIndex { $0.id == one.file.id } ?? 0, folderName: title)
                } show: { one in
                    showFolder(of: one)
                }
                .padding(.horizontal, 12)
                if find.more > 0 {
                    ProgressView(DriveWords.loadingMore)
                        .font(.footnote)
                        .foregroundStyle(Theme.text3)
                        .frame(maxWidth: .infinity)
                        .padding(.vertical, 16)
                        // A new page is a new end to scroll to.
                        .id(find.found.count)
                        .task { await moreFound() }
                }
                Color.clear.frame(height: 16)
            }
        }
    }

    /// *Show in its folder*: the folder a found file is in opens over this
    /// one; a file of this very folder shows by the search being cleared.
    private func showFolder(of one: DriveFound) {
        let file = one.file
        guard file.space != space || file.folder != folder else {
            find.clear()
            return
        }
        let name = one.trail.last?.name ?? desk.spaceName(file.space, in: workspace.drive)
        shell.drive.append(.drive(.folder(space: file.space, folder: file.folder, name: name)))
    }

    private func moreFound() async {
        do {
            try await find.readMore()
        } catch {
            toaster.show(DriveModel.words(error), tone: .error)
        }
    }

    private func more() async {
        do {
            try await model.readMore()
        } catch {
            toaster.show(DriveModel.words(error), tone: .error)
        }
    }

    /// The end of the files read so far, in the grid or the list: the
    /// page after is read once it scrolls into view.
    @ViewBuilder private var moreRow: some View {
        if let next = model.next {
            ProgressView(DriveWords.loadingMore)
                .font(.footnote)
                .foregroundStyle(Theme.text3)
                .frame(maxWidth: .infinity)
                .padding(.vertical, 16)
                // A new page is a new end to scroll to.
                .id(next)
                .task { await more() }
        }
    }

    /* ---------- What shows in place of the files ---------- */

    @ViewBuilder private func blank(empty: Bool) -> some View {
        if !model.loaded {
            if let problem = model.problem {
                ContentUnavailableView {
                    Label("Could not ask", systemImage: "exclamationmark.triangle")
                } description: {
                    Text(problem)
                } actions: {
                    Button("Try again") { Task { await read() } }
                }
            } else {
                ProgressView(DriveWords.loading)
            }
        } else if empty {
            ContentUnavailableView {
                Label(DriveWords.emptyTitle, systemImage: "arrow.up.doc")
            } description: {
                if mayChange { Text(DriveWords.emptyLine(.phone)) }
            }
            .accessibilityIdentifier("drive-empty")
        }
    }

    @ToolbarContentBuilder private var tools: some ToolbarContent {
        ToolbarItem(placement: .topBarTrailing) {
            Button {
                viewKind = isList ? "grid" : "list"
            } label: {
                Image(systemName: isList ? "square.grid.2x2" : "list.bullet")
            }
            .accessibilityLabel(isList ? DriveWords.showAsGrid : DriveWords.showAsList)
            .accessibilityIdentifier("drive-view")
        }
        if mayChange {
            ToolbarItem(placement: .topBarTrailing) {
                Menu {
                    Section(DriveWords.addTo(title)) {
                        Button {
                            pick = .photos
                        } label: {
                            Label(DriveWords.photoLibrary, systemImage: "photo.on.rectangle")
                        }
                        .accessibilityIdentifier("drive-add-photos")
                        Button {
                            pick = .files
                        } label: {
                            Label(DriveWords.filesApp, systemImage: "folder")
                        }
                        .accessibilityIdentifier("drive-add-files")
                        Button {
                            acting.newFolder()
                        } label: {
                            Label(DriveWords.newFolder, systemImage: "folder.badge.plus")
                        }
                        .accessibilityIdentifier("drive-add-folder")
                    }
                } label: {
                    Image(systemName: "plus")
                }
                .accessibilityLabel(DriveWords.add)
                .accessibilityIdentifier("drive-add")
            }
        }
    }

    /* ---------- The grid ---------- */

    private func grid(_ items: [DriveItem], _ arriving: [DriveUploadJob]) -> some View {
        LazyVGrid(columns: [GridItem(.adaptive(minimum: 140, maximum: 260), spacing: 8, alignment: .top)], spacing: 10) {
            Section {
                tiles(items, arriving)
            } footer: {
                moreRow
            }
        }
    }

    @ViewBuilder private func tiles(_ items: [DriveItem], _ arriving: [DriveUploadJob]) -> some View {
        Group {
            ForEach(items) { item in
                Button {
                    open(item, among: items)
                } label: {
                    tile(item)
                }
                .buttonStyle(.plain)
                .contentShape(.contextMenuPreview, RoundedRectangle(cornerRadius: 10))
                .contextMenu { menu(item, among: items) }
                .accessibilityIdentifier("drive-tile-\(item.name)")
            }
            ForEach(arriving) { job in
                VStack(alignment: .leading, spacing: 6) {
                    DriveThumbView(picture: nil, symbol: "doc", ext: DriveLook.ext(of: job.name)) {
                        DriveBar(fraction: job.fraction)
                            .padding(8)
                    }
                    Text(job.name)
                        .font(.subheadline.weight(.medium))
                        .foregroundStyle(Theme.text1)
                        .lineLimit(1)
                        .truncationMode(.middle)
                    Text(DriveWords.uploadingMeta(job.fraction))
                        .font(.caption)
                        .foregroundStyle(Theme.text3)
                }
                .padding(4)
                .opacity(0.75)
                .accessibilityElement(children: .combine)
                .accessibilityIdentifier("drive-arriving-\(job.name)")
            }
        }
    }

    @ViewBuilder private func tile(_ item: DriveItem) -> some View {
        VStack(alignment: .leading, spacing: 6) {
            if let file = item.asFile {
                let job = workspace.drive.upload(of: file.id)
                DriveThumbView(file: file) {
                    if let job {
                        DriveBar(fraction: job.fraction)
                            .padding(8)
                    }
                }
                nameLine(item)
                Text(job.map { DriveWords.uploadingMeta($0.fraction) } ?? DriveWords.fileMeta(file.version, file.size))
                    .font(.caption)
                    .foregroundStyle(Theme.text3)
                    .lineLimit(1)
            } else {
                Theme.sunken
                    .aspectRatio(4.0 / 3.0, contentMode: .fit)
                    .overlay {
                        Image(systemName: "folder.fill")
                            .font(.system(size: 44, weight: .light))
                            .foregroundStyle(Theme.accent)
                    }
                    .clipShape(RoundedRectangle(cornerRadius: 8))
                    .overlay {
                        RoundedRectangle(cornerRadius: 8).strokeBorder(Theme.border, lineWidth: 1)
                    }
                nameLine(item)
                Text(item.asShare.map { DriveWords.sharedWith($0.people.count) } ?? DriveWords.folderKind)
                    .font(.caption)
                    .foregroundStyle(Theme.text3)
                    .lineLimit(1)
            }
        }
        .padding(4)
        .contentShape(Rectangle())
    }

    /// The dot, the name, and the people mark of something shared.
    private func nameLine(_ item: DriveItem) -> some View {
        HStack(spacing: 6) {
            if item.asFile?.unseen == true { DriveDot() }
            Text(item.name)
                .font(.subheadline.weight(.medium))
                .foregroundStyle(Theme.text1)
                .lineLimit(1)
                .truncationMode(.middle)
            if item.asShare != nil {
                Image(systemName: "person.2.fill")
                    .font(.caption2)
                    .foregroundStyle(Theme.text3)
                    .accessibilityLabel(DriveWords.sharedMark)
            }
        }
    }

    /* ---------- The list ---------- */

    /// Name, Version, Size, Updated, By: columns where there is the width
    /// for them, one line under the name on an iPhone.
    private func list(_ items: [DriveItem], _ arriving: [DriveUploadJob], names: DriveNames) -> some View {
        let wide = width == .regular
        return LazyVStack(spacing: 0) {
            if wide {
                HStack(spacing: 12) {
                    Text(DriveWords.columnName)
                        .frame(maxWidth: .infinity, alignment: .leading)
                    columns(DriveWords.columnVersion, DriveWords.columnSize, DriveWords.columnUpdated, DriveWords.columnBy)
                }
                .font(.caption.weight(.semibold))
                .foregroundStyle(Theme.text3)
                .padding(.horizontal, 8)
                .padding(.vertical, 8)
                .accessibilityHidden(true)
                Divider()
            }
            ForEach(items) { item in
                Button {
                    open(item, among: items)
                } label: {
                    row(item, wide: wide, names: names)
                }
                .buttonStyle(.plain)
                .contextMenu { menu(item, among: items) }
                .accessibilityIdentifier("drive-tile-\(item.name)")
                Divider()
                    .padding(.leading, 56)
            }
            ForEach(arriving) { job in
                HStack(spacing: 12) {
                    DriveSmallIcon(symbol: "arrow.up.doc")
                    VStack(alignment: .leading, spacing: 4) {
                        Text(job.name)
                            .fontWeight(.medium)
                            .foregroundStyle(Theme.text1)
                            .lineLimit(1)
                            .truncationMode(.middle)
                        Text(DriveWords.uploadingMeta(job.fraction))
                            .font(.footnote)
                            .foregroundStyle(Theme.text3)
                        DriveBar(fraction: job.fraction)
                    }
                }
                .padding(.horizontal, 8)
                .padding(.vertical, 8)
                .opacity(0.75)
                .accessibilityElement(children: .combine)
                .accessibilityIdentifier("drive-arriving-\(job.name)")
                Divider()
                    .padding(.leading, 56)
            }
            moreRow
        }
    }

    private func columns(_ version: String, _ size: String, _ updated: String, _ by: String) -> some View {
        Group {
            Text(version)
                .frame(width: 64, alignment: .leading)
            Text(size)
                .frame(width: 110, alignment: .leading)
            Text(updated)
                .frame(width: 110, alignment: .leading)
            Text(by)
                .frame(width: 160, alignment: .leading)
        }
        .lineLimit(1)
    }

    private func row(_ item: DriveItem, wide: Bool, names: DriveNames) -> some View {
        let file = item.asFile
        let job = file.flatMap { workspace.drive.upload(of: $0.id) }
        let size: String
        if let job {
            size = DriveWords.uploadingMeta(job.fraction)
        } else if let file {
            size = DriveWords.sizeWords(file.size)
        } else if let share = item.asShare {
            size = DriveWords.sharedWith(share.people.count)
        } else {
            size = ""
        }
        return HStack(spacing: 12) {
            if let file {
                DriveSmallThumb(file: file)
            } else {
                DriveSmallIcon(symbol: "folder.fill")
            }
            VStack(alignment: .leading, spacing: 2) {
                nameLine(item)
                if !wide {
                    Text(under(item, job: job, names: names))
                        .font(.footnote)
                        .foregroundStyle(Theme.text3)
                        .lineLimit(1)
                }
            }
            .frame(maxWidth: .infinity, alignment: .leading)
            if wide {
                columns(
                    file.map { DriveWords.versionMark($0.version) } ?? "", size,
                    file.map { DriveWords.whenWords($0.at) } ?? "", file.map { names.name($0.by) } ?? ""
                )
                .font(.subheadline)
                .foregroundStyle(Theme.text2)
            } else if file == nil {
                Image(systemName: "chevron.right")
                    .font(.footnote.weight(.semibold))
                    .foregroundStyle(Theme.text3)
                    .accessibilityHidden(true)
            }
        }
        .padding(.horizontal, 8)
        .padding(.vertical, 8)
        .contentShape(Rectangle())
    }

    /// An iPhone's row, under the name: "v5 · 24 KB · Today · Maya".
    private func under(_ item: DriveItem, job: DriveUploadJob?, names: DriveNames) -> String {
        guard let file = item.asFile else {
            return item.asShare.map { DriveWords.sharedWith($0.people.count) } ?? DriveWords.folderKind
        }
        if let job { return DriveWords.uploadingMeta(job.fraction) }
        return [DriveWords.fileMeta(file.version, file.size), DriveWords.whenWords(file.at), names.name(file.by)].joined(separator: " · ")
    }

    /* ---------- Opening, and a row's menu ---------- */

    private func open(_ item: DriveItem, among items: [DriveItem]) {
        switch item {
        case .folder(let folder, let space):
            shell.drive.append(.drive(.folder(space: space, folder: folder.id, name: folder.name)))
        case .share(let share):
            shell.drive.append(.drive(.folder(space: share.id, folder: "", name: share.name)))
        case .file(let file, _):
            // The folder's files, in the order shown, to step through.
            let files = items.compactMap(\.asFile)
            let start = files.firstIndex { $0.id == file.id } ?? 0
            viewing = DriveViewing(files: files.isEmpty ? [file] : files, start: start, folderName: title)
        }
    }

    private func menu(_ item: DriveItem, among items: [DriveItem]) -> some View {
        DriveItemMenu(
            item: item, workspace: workspace, acting: acting,
            share: DriveShareTarget.of(item, here: here, workspace: workspace, desk: desk),
            open: { open(item, among: items) },
            delete: {
                Task {
                    await acting.askDelete(item, in: workspace, desk: desk, toaster: toaster) { model.drop(item) }
                }
            }
        )
    }

    /* ---------- Uploading ---------- */

    /// Upload picked files into this folder. A name the listing holds is
    /// asked about first (*Replacing a file*, row 2); the rest go at once.
    /// What the listing does not hold, the worker asks at the commit.
    private func upload(_ urls: [URL]) async {
        var taken: [String: DriveFile] = [:]
        for item in model.items {
            if let file = item.asFile { taken[file.name] = file }
        }
        var free: [URL] = []
        var clashes: [DriveClash] = []
        for url in urls {
            let picked = url.lastPathComponent
            // Kept at once: iOS takes the picker's copy back before an answer.
            if let existing = taken[picked], let data = device.dataDirectory,
                let copy = try? DriveStaging.take(url, name: picked, in: data)
            {
                clashes.append(DriveClash(copy: copy, name: picked, existing: existing, space: space, folder: folder))
            } else {
                free.append(url)
            }
        }
        if !free.isEmpty {
            do {
                try await workspace.drive.add(files: free, aim: .folder(folder, in: space))
            } catch {
                desk.refused(error, about: free.count == 1 ? free[0].lastPathComponent : title, toaster: toaster)
            }
        }
        desk.ask(clashes, of: urls.count)
    }
}

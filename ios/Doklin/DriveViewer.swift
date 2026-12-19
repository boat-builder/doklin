import DoklinKit
import SwiftUI
import UIKit

/// The Drive's viewer on the iPhone and iPad (docs/drive.md, *The
/// viewer*): one file of a folder over the whole screen. Back, the name with
/// "Version 5 · 1 of 6" and the share sheet above; Comments, Details, Copy
/// link and New version below. A swipe left or right goes to the file
/// beside it, a swipe down closes, a tap hides the bars. Comments and
/// Details are one sheet with a switch, half height first; on an iPad it is
/// the panel beside the stage. The bar's Comments button carries the file's
/// open threads as its count.
///
/// A link pinned to a version opens on that version (`pinned`), as its row
/// in Details does; a mention in a comment on the file opens with the
/// Comments half showing (`comments`), a person tag set on it with the
/// Details half (`details`).
///
/// What a stage shows is `DriveViewerStage`; every byte comes through the
/// engine (`DriveClient`), but for a video, which the system's player plays
/// from a `view` link.
struct DriveViewer: View {
    @Environment(\.dismiss) private var dismiss
    @Environment(\.horizontalSizeClass) private var width
    /// The workspace's own toasts: what is said as the viewer closes.
    @Environment(Toaster.self) private var outer: Toaster?
    /// A document opened from here (*Used in*) shows under the viewer,
    /// which closes for it.
    @Environment(Shell.self) private var shell: Shell?
    /// Where the question before a replace is asked (`DriveRaised`).
    @Environment(DriveDesk.self) private var desk: DriveDesk?
    /// Where a link to another workspace's file is followed.
    @Environment(Workspaces.self) private var device: Workspaces?
    @State private var model: DriveViewerModel
    /// The phone's sheet, Comments or Details, and how tall it stands.
    @State private var sheetUp = false
    @State private var detent: PresentationDetent = .medium
    /// Which half the sheet, and the iPad's panel, shows.
    @State private var side: DriveSide
    /// The iPad's panel, kept per device.
    @AppStorage(DriveViewerKept.panel) private var panel = true
    @AppStorage(DriveViewerKept.backdrop) private var backdropKept = DriveViewerBackdrop.checks.rawValue
    @State private var pick: DrivePick?
    /// The file a new version is being picked for.
    @State private var versionOf: DriveFile?
    @State private var topHeight: CGFloat = 0
    @State private var bottomHeight: CGFloat = 0
    private let folderName: String
    /// The version a pinned link names, shown in place as the viewer opens.
    private let pinned: Int?
    /// Open with the Comments half showing: what a Drive mention asks.
    private let comments: Bool
    /// Open with the Details half showing: what a person tag set on the
    /// file asks.
    private let details: Bool

    init(
        workspace: Workspace, files: [DriveFile], start: Int, folderName: String, pinned: Int? = nil, comments: Bool = false,
        details: Bool = false
    ) {
        _model = State(initialValue: DriveViewerModel(workspace: workspace, files: files, start: start))
        _side = State(initialValue: comments ? .comments : .details)
        self.folderName = folderName
        self.pinned = pinned
        self.comments = comments
        self.details = details
    }

    private var workspace: Workspace { model.workspace }
    private var regular: Bool { width == .regular }
    private var backdrop: DriveViewerBackdrop { DriveViewerBackdrop(rawValue: backdropKept) ?? .checks }

    /// How far a pull down has gone toward closing, 0 to 1.
    private var pulled: Double { min(1, Double(model.pull) / 240) }

    var body: some View {
        HStack(spacing: 0) {
            // The keyboard a comment is written with lies over the stage:
            // its bars stay where they are.
            stage
                .ignoresSafeArea(.keyboard)
            if regular, panel, let file = model.file {
                Rectangle()
                    .fill(Theme.border)
                    .frame(width: 0.5)
                    .ignoresSafeArea()
                sideOf(file)
                    .frame(width: 320)
                    .background(Theme.canvas.ignoresSafeArea())
                    .transition(.move(edge: .trailing))
            }
        }
        .background((model.bars ? Theme.sunken : Color.black).opacity(1 - pulled).ignoresSafeArea())
        .presentationBackground(.clear)
        .statusBarHidden(!model.bars)
        .sheet(isPresented: Binding(get: { sheetUp && !regular }, set: { sheetUp = $0 })) {
            if let file = model.file {
                sideOf(file)
                    .presentationDetents([.medium, .large], selection: $detent)
                    .presentationDragIndicator(.visible)
                    .presentationBackgroundInteraction(.enabled(upThrough: .medium))
            }
        }
        // Put away, the sheet comes back at half height.
        .onChange(of: sheetUp) { _, up in
            if !up { detent = .medium }
        }
        .drivePickers($pick, multiple: false, picked: { urls in await add(urls) }, failed: { model.notes.show($0, tone: .error) })
        .task {
            // A folder emptied meanwhile has nothing to show.
            if model.files.isEmpty { dismiss() }
            model.turned()
            if comments { raise(.comments) } else if details { raise(.details) }
            if let pinned { await model.pin(pinned) }
            if workspace.directory.isEmpty { await workspace.loadDirectory() }
        }
        .onChange(of: shell?.leftDrive) { _, _ in
            sheetUp = false
            dismiss()
        }
        .onChange(of: model.current) { _, _ in model.turned() }
        .onChange(of: workspace.drive.landed?.job.id) { _, _ in landed() }
        .onChange(of: model.sharing) { _, url in
            // A version fetched to hand on, after its person went on to
            // another file, is not handed on.
            if url != nil, model.sharingFor != model.current { model.sharing = nil }
        }
        .onDisappear { model.closed() }
    }

    /* ---------- The stage, under its bars ---------- */

    private var stage: some View {
        GeometryReader { safe in
            let insets = EdgeInsets(
                top: safe.safeAreaInsets.top + topHeight, leading: 0, bottom: safe.safeAreaInsets.bottom + bottomHeight, trailing: 0
            )
            ZStack {
                DriveViewerPager(model: model, insets: insets, backdrop: backdrop)
                    .offset(y: model.pull)
                    .accessibilityIdentifier("drive-viewer-stage")
                VStack(spacing: 0) {
                    VStack(spacing: 0) {
                        topBar
                        banner
                    }
                    .onGeometryChange(for: CGFloat.self) { $0.size.height } action: { topHeight = $0 }
                    .opacity(barsOpacity)
                    .allowsHitTesting(model.bars)
                    Spacer(minLength: 0)
                    floating
                        .opacity(barsOpacity)
                        .allowsHitTesting(model.bars)
                    ToastBar(toaster: model.notes)
                    bottomBar
                        .onGeometryChange(for: CGFloat.self) { $0.size.height } action: { bottomHeight = $0 }
                        .opacity(barsOpacity)
                        .allowsHitTesting(model.bars)
                }
            }
            .animation(.default, value: model.notes.shown?.id)
        }
    }

    private var barsOpacity: Double { model.bars ? 1 - min(1, pulled * 3) : 0 }

    private var hairline: some View {
        Rectangle().fill(Theme.border).frame(height: 0.5)
    }

    @ViewBuilder private var topBar: some View {
        if let file = model.file {
            let shown = model.shown(file)
            HStack(spacing: 0) {
                Button {
                    dismiss()
                } label: {
                    HStack(spacing: 3) {
                        Image(systemName: "chevron.left")
                            .fontWeight(.semibold)
                        Text(folderName)
                            .lineLimit(1)
                    }
                    .padding(.leading, 8)
                    .frame(width: 96, height: 44, alignment: .leading)
                    .contentShape(Rectangle())
                }
                .accessibilityLabel(DriveWords.backTo(folderName))
                .accessibilityIdentifier("drive-viewer-back")

                Button {
                    show(.details)
                } label: {
                    VStack(spacing: 1) {
                        Text(file.name)
                            .font(.subheadline.weight(.semibold))
                            .foregroundStyle(Theme.text1)
                            .lineLimit(1)
                            .truncationMode(.middle)
                        Text(subtitle(file, shown))
                            .font(.caption)
                            .foregroundStyle(Theme.text3)
                            .lineLimit(1)
                            .monospacedDigit()
                    }
                    .frame(maxWidth: .infinity, minHeight: 44)
                    .contentShape(Rectangle())
                }
                .buttonStyle(.plain)
                .accessibilityLabel(DriveWords.titleLabel(file.name, shown.at.version))
                .accessibilityIdentifier("drive-viewer-title")

                HStack(spacing: 0) {
                    Spacer(minLength: 0)
                    Button {
                        model.share()
                    } label: {
                        Image(systemName: "square.and.arrow.up")
                            .frame(width: 44, height: 44)
                            .contentShape(Rectangle())
                    }
                    .background(DriveViewerShareAnchor(item: Bindable(model).sharing))
                    .accessibilityLabel(DriveWords.shareFile)
                    .accessibilityIdentifier("drive-viewer-share")
                }
                .frame(width: 96)
            }
            .padding(.horizontal, 4)
            .padding(.bottom, 4)
            .background(.bar, ignoresSafeAreaEdges: [.top, .horizontal])
            .overlay(alignment: .bottom) { hairline }
        }
    }

    /// Under the name: where the file is among the folder's, or its upload
    /// while a new version is on its way.
    private func subtitle(_ file: DriveFile, _ shown: DriveViewerShown) -> String {
        if let job = workspace.drive.upload(of: file.id) {
            return job.state == .asking ? DriveWords.needsAnswer : DriveWords.uploadingMeta(job.fraction)
        }
        return DriveWords.phoneSubtitle(shown.at.version, (model.index ?? 0) + 1, model.files.count)
    }

    /// An older version says so, with the way back and Make current.
    @ViewBuilder private var banner: some View {
        if let file = model.file, let older = model.older, older.file == file.id {
            VStack(alignment: .leading, spacing: 8) {
                Text(DriveWords.olderNote(older.version.version, model.who(older.version.by)))
                    .font(.footnote)
                    .foregroundStyle(Theme.text1)
                    .fixedSize(horizontal: false, vertical: true)
                HStack(spacing: 8) {
                    Button(DriveWords.backToVersion(file.version)) {
                        model.view(nil, of: file)
                    }
                    .buttonStyle(.bordered)
                    .accessibilityIdentifier("drive-viewer-back-to-current")
                    Button(DriveWords.makeCurrent) {
                        Task { await makeCurrent(older.version, of: file) }
                    }
                    .buttonStyle(.borderedProminent)
                    .disabled(model.busy)
                    .accessibilityIdentifier("drive-viewer-make-current")
                }
                .controlSize(.small)
            }
            .padding(.horizontal, 16)
            .padding(.vertical, 10)
            .frame(maxWidth: .infinity, alignment: .leading)
            .background(Theme.sheet)
            .overlay(alignment: .bottom) { hairline }
        }
    }

    /// What lies over the stage's foot: a preview's note, and a see-through
    /// picture's backdrop.
    @ViewBuilder private var floating: some View {
        if let file = model.file {
            HStack(alignment: .bottom, spacing: 12) {
                if file.view == .preview {
                    Text(DriveWords.previewNote(file.name))
                        .font(.footnote)
                        .foregroundStyle(Theme.text1)
                        .padding(.horizontal, 12)
                        .padding(.vertical, 8)
                        .background(.regularMaterial, in: RoundedRectangle(cornerRadius: 10))
                        .frame(maxWidth: .infinity, alignment: .leading)
                } else {
                    Spacer(minLength: 0)
                }
                if file.seeThrough, file.view == .image || file.view == .svg {
                    Menu {
                        Picker(DriveWords.backdrop, selection: $backdropKept) {
                            ForEach(DriveViewerBackdrop.allCases) { choice in
                                Text(choice.name).tag(choice.rawValue)
                            }
                        }
                    } label: {
                        Image(systemName: "circle.lefthalf.filled")
                            .frame(width: 44, height: 44)
                            .background(.regularMaterial, in: Circle())
                    }
                    .accessibilityLabel(DriveWords.backdropWords(backdrop.name))
                    .accessibilityIdentifier("drive-viewer-backdrop")
                }
            }
            .padding(.horizontal, 12)
            .padding(.bottom, 10)
        }
    }

    private var bottomBar: some View {
        HStack(spacing: 0) {
            if let file = model.file {
                let open = model.openThreads(of: file)
                Button {
                    show(.comments)
                } label: {
                    barLabel(DriveWords.comments, "bubble.left", count: open)
                }
                .buttonStyle(.plain)
                .accessibilityLabel(DriveWords.commentsOpen(open))
                .accessibilityIdentifier("drive-viewer-comments")
            }

            Button {
                show(.details)
            } label: {
                barLabel(DriveWords.details, "info.circle")
            }
            .buttonStyle(.plain)
            .accessibilityIdentifier("drive-viewer-details")

            Button {
                model.copyLink()
            } label: {
                barLabel(DriveWords.copyLink, "link")
            }
            .buttonStyle(.plain)
            .accessibilityIdentifier("drive-viewer-copy-link")

            Menu {
                Button {
                    choose(.photos)
                } label: {
                    Label(DriveWords.photoLibrary, systemImage: "photo.on.rectangle")
                }
                Button {
                    choose(.files)
                } label: {
                    Label(DriveWords.filesApp, systemImage: "folder")
                }
            } label: {
                barLabel(DriveWords.newVersion, "arrow.up.to.line")
            }
            .buttonStyle(.plain)
            .accessibilityIdentifier("drive-viewer-new-version")
        }
        .padding(.horizontal, 4)
        .padding(.top, 4)
        .background(.bar, ignoresSafeAreaEdges: [.bottom, .horizontal])
        .overlay(alignment: .top) { hairline }
    }

    /// One of the bar's buttons. `count`, past none, is a badge on its
    /// symbol: the file's open threads on Comments.
    private func barLabel(_ title: String, _ symbol: String, count: Int = 0) -> some View {
        VStack(spacing: 2) {
            Image(systemName: symbol)
                .font(.system(size: 20))
                .overlay(alignment: .topTrailing) {
                    if count > 0 {
                        Text(verbatim: "\(count)")
                            .font(.caption2.weight(.bold))
                            .monospacedDigit()
                            .foregroundStyle(.white)
                            .padding(.horizontal, 5)
                            .frame(minWidth: 17, minHeight: 17)
                            .background(Theme.accent, in: Capsule())
                            .fixedSize()
                            .offset(x: 12, y: -6)
                            .transition(.scale.combined(with: .opacity))
                            .accessibilityHidden(true)
                    }
                }
                .animation(.spring(duration: 0.25), value: count)
            Text(title)
                .font(.caption2.weight(.medium))
                .lineLimit(1)
        }
        .foregroundStyle(Theme.text1)
        .frame(maxWidth: .infinity, minHeight: 48)
        .contentShape(Rectangle())
    }

    /* ---------- Comments and Details ---------- */

    /// What the viewer says of a file beside its stage: Comments or
    /// Details, under the switch between them. The phone's sheet, and the
    /// iPad's panel.
    private func sideOf(_ file: DriveFile) -> some View {
        let open = model.openThreads(of: file)
        return VStack(spacing: 0) {
            Picker(DriveWords.detailsLabel, selection: $side) {
                Text(DriveWords.commentsCount(open))
                    .accessibilityLabel(DriveWords.commentsOpen(open))
                    .tag(DriveSide.comments)
                Text(DriveWords.details)
                    .tag(DriveSide.details)
            }
            .pickerStyle(.segmented)
            .labelsHidden()
            .padding(.horizontal, 16)
            .padding(.top, regular ? 12 : 18)
            .padding(.bottom, 10)
            .accessibilityIdentifier("drive-viewer-side")
            Rectangle().fill(Theme.border).frame(height: 0.5)
            switch side {
            case .comments: commentsOf(file)
            case .details: detailsOf(file)
            }
        }
        .background(Theme.canvas)
        // What a link in a comment opens is raised from here, over the
        // sheet: it asks for these as every viewer's cover is given them.
        .environment(desk)
        .environment(shell)
        .environment(device)
        .environment(model.notes)
    }

    private func commentsOf(_ file: DriveFile) -> some View {
        DriveComments(
            state: model.commenting(on: file), file: file,
            writing: { writing in
                // The keyboard takes half the screen: the sheet stands tall
                // while a comment is written.
                if writing, !regular { detent = .large }
            },
            showVersion: { version in
                Task { await model.pin(version) }
                if !regular { sheetUp = false }
            },
            follow: { url in
                sheetUp = false
                dismiss()
                Task { await device?.follow(url) }
            }
        )
        .id(file.id)
    }

    private func detailsOf(_ file: DriveFile) -> some View {
        let shown = model.shown(file)
        return DriveDetails(
            workspace: workspace, file: file, showing: shown.at.version, pixels: model.pixels(of: shown),
            opened: model.seenHere.contains(file.current.viewerKey),
            view: { version in
                model.view(version, of: file)
                // The version chosen is what its person wants to look at.
                if !regular { sheetUp = false }
            },
            changed: { made, from in
                model.changed(made)
                if let from { model.notes.show(DriveWords.noteMadeCurrent(made.name, made.version, from)) }
            },
            described: { model.described($0) },
            writing: { writing in
                // The keyboard takes half the screen: the sheet stands tall
                // while the description is written.
                if writing, !regular { detent = .large }
            },
            deleted: { deleted($0) },
            said: { words, tone in model.notes.show(words, tone: tone) },
            openDocument: { path in shell?.openFromDrive(path) }
        )
        .id(file.id)
    }

    /// A button of the bar: its half shows, or is put away when it is the
    /// one showing.
    private func show(_ half: DriveSide) {
        let showing = regular ? panel : sheetUp
        if showing, side == half {
            if regular {
                withAnimation(.easeInOut(duration: 0.25)) { panel = false }
            } else {
                sheetUp = false
            }
        } else {
            raise(half)
        }
    }

    /// Show a half: in the sheet on a phone, in the panel on an iPad.
    private func raise(_ half: DriveSide) {
        side = half
        if regular {
            withAnimation(.easeInOut(duration: 0.25)) { panel = true }
        } else {
            sheetUp = true
        }
    }

    /* ---------- What the viewer does ---------- */

    private func makeCurrent(_ version: DriveVersion, of file: DriveFile) async {
        do {
            let made = try await model.makeCurrent(version.version, of: file)
            model.notes.show(DriveWords.noteMadeCurrent(made.name, made.version, version.version))
        } catch {
            model.notes.show(DriveViewerModel.words(error, name: file.name), tone: .error)
        }
    }

    /// The file went to Recently deleted: the one after it shows, or the
    /// viewer closes on an emptied folder.
    private func deleted(_ file: DriveFile) {
        let was = model.remove(file)
        workspace.drive.touched()
        let model = model
        let folderName = folderName
        let last = model.files.isEmpty
        // Whichever toasts its person is looking at say it, and what Undo did.
        let toasts = last ? (outer ?? model.notes) : model.notes
        let undo = Toaster.Action(label: DriveWords.undo) {
            Task {
                do {
                    let back = try await model.client.restoreFile(space: file.space, id: file.id)
                    if !last { model.insert(back.file, at: was) }
                    model.workspace.drive.touched()
                    toasts.show(DriveWords.noteRestored(file.name, folderName))
                } catch {
                    toasts.show(DriveViewerModel.words(error, name: file.name), tone: .error)
                }
            }
        }
        toasts.show(DriveWords.noteDeleted(file.name), action: undo, fades: true)
        if last {
            sheetUp = false
            dismiss()
        } else if !regular {
            sheetUp = false
        }
    }

    private func choose(_ from: DrivePick) {
        versionOf = model.file
        pick = from
    }

    /// A new version, picked: the engine uploads it, and the questions it
    /// may raise are the Drive's own to ask. A file documents use is asked
    /// about before the upload starts (*Replacing a file*), from a copy
    /// kept at once: iOS takes the picker's file back before an answer.
    private func add(_ urls: [URL]) async {
        guard let file = versionOf.flatMap({ picked in model.files.first { $0.id == picked.id } }), let url = urls.first else { return }
        let drive = workspace.drive
        let notes = model.notes
        guard let desk, let copy = try? drive.hold(url) else {
            do {
                try await drive.add(files: [url], aim: .version(of: file))
            } catch {
                notes.show(DriveViewerModel.words(error, name: file.name), tone: .error)
            }
            return
        }
        await desk.replacing(file, drive: drive) {
            do {
                try await drive.add(files: [copy], aim: .version(of: file), move: true)
            } catch {
                notes.show(DriveViewerModel.words(error, name: file.name), tone: .error)
            }
            drive.release(copy)
        } cancel: {
            drive.release(copy)
        }
    }

    /// An upload landed: when it is a version of a file here, its row is
    /// the commit's from now on.
    private func landed() {
        guard let told = workspace.drive.landed, model.files.contains(where: { $0.id == told.committed.file.id }) else { return }
        let file = told.committed.file
        if told.committed.unchanged == true {
            model.notes.show(DriveWords.noteSameVersion(file.name), tone: .info)
        } else {
            model.changed(file, touch: false)
            model.notes.show(DriveWords.noteUpdated(file.name, file.version))
        }
    }
}

/* ---------- Kept per device ---------- */

/// What this device keeps of the viewer between two files.
enum DriveViewerKept {
    static let backdrop = "doklin.drive-viewer-backdrop"
    static let muted = "doklin.drive-viewer-muted"
    static let panel = "doklin.drive-viewer-panel"
}

/// The halves of what the viewer says of a file beside its stage.
enum DriveSide: Hashable {
    case comments, details
}

/// What lies behind a picture that can be see-through.
enum DriveViewerBackdrop: String, CaseIterable, Identifiable {
    case checks, light, dark

    var id: Self { self }

    var name: String {
        switch self {
        case .checks: return DriveWords.backdropChecks
        case .light: return DriveWords.backdropLight
        case .dark: return DriveWords.backdropDark
        }
    }
}

/* ---------- What is shown ---------- */

extension DriveAt {
    /// A version, as the viewer keys what it knows of it.
    var viewerKey: String { "\(file):\(version)" }
}

/// The version of a file a stage shows: its current one, or an older one
/// looked at in place.
struct DriveViewerShown: Equatable {
    let file: DriveFile
    let at: DriveAt
    /// That version's thumbnail, its size in bytes and who made it.
    let thumb: DriveThumb
    let size: Int
    let by: String
    let isOlder: Bool

    var key: String { at.viewerKey }
}

/// What the viewer holds: the folder's files, which is on screen, and an
/// older version looked at in place.
@MainActor
@Observable
final class DriveViewerModel {
    struct Older: Equatable {
        let file: String
        let version: DriveVersion
    }

    let workspace: Workspace
    /// The viewer's own toasts: the workspace's lie under it.
    let notes = Toaster()
    /// The folder's files, in the order the folder shows them.
    private(set) var files: [DriveFile]
    /// The file on screen, by id: where the pager is.
    var current: String?
    private(set) var older: Older?
    /// Whether the bars show: a tap on the stage hides them.
    var chrome = true
    /// How far the stage is pulled down, on its way to closing.
    var pull: CGFloat = 0
    /// Set when a pull went far enough: the pager closes the viewer.
    private(set) var closing = false
    /// A picture's own size in pixels, once the picture said it.
    private var sizes: [String: CGSize] = [:]
    /// The versions this person was shown here, so their dot's line goes.
    private(set) var seenHere: Set<String> = []
    /// A version being fetched to hand to the share sheet.
    private(set) var fetching: String?
    /// The cached copy the share sheet is to take, and the file it is of.
    var sharing: URL?
    private(set) var sharingFor: String?
    /// Make current is on its way.
    private(set) var busy = false
    /// What each file's Comments half holds, by file id, kept while the
    /// viewer is open: a look at Details, or at the file beside it, loses
    /// nothing that was being written.
    @ObservationIgnored private var commentings: [String: DriveCommenting] = [:]

    init(workspace: Workspace, files: [DriveFile], start: Int) {
        self.workspace = workspace
        self.files = files
        current = files.indices.contains(start) ? files[start].id : files.first?.id
    }

    var client: DriveClient { workspace.drive.client }
    var index: Int? { files.firstIndex { $0.id == current } }
    var file: DriveFile? { index.map { files[$0] } }

    /// A PDF, a video, an audio file and a page keep the bars: their taps
    /// are Quick Look's, the player's and the page's own.
    var bars: Bool {
        guard chrome == false, let view = file?.view else { return true }
        return view == .pdf || view == .video || view == .audio || view == .html
    }

    func shown(_ file: DriveFile) -> DriveViewerShown {
        if let older, older.file == file.id, older.version.version != file.version {
            let version = older.version
            return DriveViewerShown(
                file: file, at: file.at(version: version.version), thumb: version.thumb, size: version.size, by: version.by, isOlder: true
            )
        }
        return DriveViewerShown(file: file, at: file.current, thumb: file.thumb, size: file.size, by: file.by, isOlder: false)
    }

    /// The Comments half of `file`: made when first asked for, which reads
    /// nothing.
    func commenting(on file: DriveFile) -> DriveCommenting {
        if let held = commentings[file.id] { return held }
        let made = DriveCommenting(workspace: workspace, file: file)
        commentings[file.id] = made
        return made
    }

    /// How many of a file's threads are open: what its Comments half read,
    /// once it has; until then the folder's word for it (`threads`).
    func openThreads(of file: DriveFile) -> Int {
        commenting(on: file).model.openCount ?? file.threads ?? 0
    }

    /// A member id in words, as the documents say who.
    func who(_ by: String) -> String {
        WhoWords.name(by, me: workspace.status?.meId, people: workspace.directory, workspace: workspace.name)
    }

    /// The picture's size in pixels: the worker's word for it, else the
    /// picture's own.
    func pixels(of shown: DriveViewerShown) -> CGSize? {
        if let w = shown.thumb.w, let h = shown.thumb.h, w > 0, h > 0 { return CGSize(width: w, height: h) }
        return sizes[shown.key]
    }

    func measured(_ size: CGSize, of shown: DriveViewerShown) {
        guard size.width > 0, size.height > 0, sizes[shown.key] != size else { return }
        sizes[shown.key] = size
    }

    /* ---------- Going about ---------- */

    /// Another file is on screen: an older version stays with the file it
    /// was chosen on, and the files beside this one get their previews
    /// ahead, so each is there the moment it is swiped to.
    func turned() {
        if let older, older.file != current { self.older = nil }
        guard let index else { return }
        for beside in [index + 1, index - 1] where files.indices.contains(beside) {
            let file = files[beside]
            guard file.thumb.state == "made" else { continue }
            let client = client
            Task { _ = try? await client.preview(space: file.space, id: file.id, version: file.version) }
        }
    }

    func toggleBars() {
        withAnimation(.easeInOut(duration: 0.2)) { chrome.toggle() }
    }

    /// The stage follows the finger down.
    func pulled(_ distance: CGFloat) {
        pull = max(0, distance)
    }

    /// The finger let go: far or fast enough closes, anything less springs back.
    func released(_ distance: CGFloat, speed: CGFloat) {
        if distance > 110 || (distance > 20 && speed > 900) {
            closing = true
        } else {
            withAnimation(.spring(duration: 0.3)) { pull = 0 }
        }
    }

    /// Show a version in place: nil, or the current one, is back to current.
    func view(_ version: DriveVersion?, of file: DriveFile) {
        if let version, version.version != file.version {
            older = Older(file: file.id, version: version)
        } else {
            older = nil
        }
    }

    /* ---------- Changes ---------- */

    /// The file's row as it is now: after Make current, or a version that
    /// landed. The folder under the viewer reads itself again.
    func changed(_ file: DriveFile, touch: Bool = true) {
        guard let at = files.firstIndex(where: { $0.id == file.id }) else { return }
        files[at] = file
        if older?.file == file.id { older = nil }
        if touch { workspace.drive.touched() }
    }

    /// The file's row with a new description or new tags: no version moved,
    /// so an older one looked at stays on screen. The folder under the
    /// viewer reads itself again.
    func described(_ file: DriveFile) {
        guard let at = files.firstIndex(where: { $0.id == file.id }) else { return }
        files[at] = file
        workspace.drive.touched()
    }

    /// Take a deleted file out. Answers where it was.
    func remove(_ file: DriveFile) -> Int {
        guard let at = files.firstIndex(where: { $0.id == file.id }) else { return files.count }
        if current == file.id {
            let next = files.indices.contains(at + 1) ? files[at + 1].id : (at > 0 ? files[at - 1].id : nil)
            current = next
        }
        if older?.file == file.id { older = nil }
        files.remove(at: at)
        return at
    }

    /// Put a restored file back where it was, and show it.
    func insert(_ file: DriveFile, at index: Int) {
        guard !files.contains(where: { $0.id == file.id }) else { return }
        files.insert(file, at: min(max(0, index), files.count))
        current = file.id
    }

    /// Make an older version the newest. Somebody who uploaded meanwhile is
    /// shown: the row is read again, and the worker's sentence says so.
    func makeCurrent(_ version: Int, of file: DriveFile) async throws -> DriveFile {
        busy = true
        defer { busy = false }
        do {
            let made = try await client.makeCurrent(space: file.space, id: file.id, version: version, ifRev: file.version)
            changed(made)
            return made
        } catch let refused as DriveRefused where refused.code == "moved_on" {
            if let info = try? await client.file(space: file.space, id: file.id) { changed(info.file) }
            throw refused
        }
    }

    /* ---------- Bytes ---------- */

    /// The version on this iPhone: its cached copy, downloaded first when
    /// it is not held. Asked each time, since the cache is the engine's.
    func open(_ shown: DriveViewerShown) async throws -> URL {
        try await workspace.drive.open(shown.at, seen: false).url
    }

    /// The version is on the screen: its person has seen it. An older one,
    /// and one already seen, send nothing.
    func show(_ shown: DriveViewerShown) {
        // Opened here: it leads the Recent of a note's picker.
        if let wsId = workspace.status?.wsId { DriveRecent.used(space: shown.file.space, file: shown.file.id, wsId: wsId) }
        guard !shown.isOlder, shown.file.unseen, !seenHere.contains(shown.key) else { return }
        seenHere.insert(shown.key)
        let client = client
        Task {
            do {
                try await client.seen(space: shown.at.space, file: shown.at.file, version: shown.at.version)
            } catch {
                // Asked again the next time it shows.
                seenHere.remove(shown.key)
            }
        }
    }

    /// Hand the version on screen to the share sheet: Open in…, Save to
    /// Files. It is downloaded first when this iPhone does not hold it.
    func share() {
        guard let file, fetching == nil else { return }
        let shown = self.shown(file)
        fetching = shown.key
        Task {
            defer { fetching = nil }
            do {
                let url = try await open(shown)
                sharingFor = file.id
                sharing = url
            } catch {
                notes.show(Self.words(error, name: file.name), tone: .error)
            }
        }
    }

    /* ---------- Links ---------- */

    /// Copy the link of the file on screen, to its newest version: what a
    /// note is given to link to it (*Links*).
    func copyLink() {
        guard let file else { return }
        let client = client
        Task {
            do {
                UIPasteboard.general.string = try await client.copyLink(file.current, pinned: false)
                notes.show(DriveWords.noteLinkCopied)
            } catch {
                notes.show(DriveModel.words(error), tone: .error)
            }
        }
    }

    /// Show the version a pinned link names, in place, as its row in
    /// Details would. The versions come newest first, a page at a time.
    func pin(_ wanted: Int) async {
        guard let file, wanted != file.version else { return }
        var after: DriveCursor?
        do {
            repeat {
                let page = try await client.versions(space: file.space, id: file.id, after: after)
                if let found = page.versions.first(where: { $0.version == wanted }) {
                    view(found, of: file)
                    return
                }
                // Past where it would be: it is not in the history.
                if let last = page.versions.last, last.version < wanted { break }
                after = page.next
            } while after != nil
            notes.show(DriveWords.linkNoVersion(file.name, wanted), tone: .error)
        } catch {
            notes.show(DriveModel.words(error), tone: .error)
        }
    }

    /// The viewer closed: the folder's dots follow what was seen here.
    func closed() {
        if !seenHere.isEmpty { workspace.drive.touched() }
    }

    /// A failure as its person reads it: the worker's sentence or the
    /// engine's, else that the file could not be shown.
    static func words(_ error: Error, name: String) -> String {
        if let refused = error as? DriveRefused { return refused.message }
        if let said = error as? DoklinError { return said.message }
        return DriveWords.couldntShow(name)
    }
}

/* ---------- The pager ---------- */

/// The folder's files side by side, one a screen: a swipe goes to the next,
/// as Photos does.
private struct DriveViewerPager: View {
    @Environment(\.dismiss) private var dismiss
    let model: DriveViewerModel
    let insets: EdgeInsets
    let backdrop: DriveViewerBackdrop

    var body: some View {
        @Bindable var model = model
        GeometryReader { full in
            ScrollViewReader { reader in
                ScrollView(.horizontal) {
                    LazyHStack(spacing: 0) {
                        ForEach(model.files) { file in
                            DriveViewerPage(model: model, file: file, active: model.current == file.id, insets: insets, backdrop: backdrop)
                                .frame(width: full.size.width, height: full.size.height)
                                .id(file.id)
                        }
                    }
                    .scrollTargetLayout()
                }
                .scrollTargetBehavior(.paging)
                .scrollPosition(id: $model.current)
                .scrollIndicators(.hidden)
                .scrollDisabled(model.pull > 0)
                .ignoresSafeArea()
                .onAppear {
                    if let current = model.current { reader.scrollTo(current, anchor: .leading) }
                }
                // A turn of the device, or the panel coming and going: the
                // file on screen stays the one on screen.
                .onChange(of: full.size) { _, _ in
                    if let current = model.current { reader.scrollTo(current, anchor: .leading) }
                }
            }
        }
        .ignoresSafeArea()
        .onChange(of: model.closing) { _, closing in
            if closing { dismiss() }
        }
    }
}

/// One file's screen: the version of it that is shown, on a stage of its own.
private struct DriveViewerPage: View {
    let model: DriveViewerModel
    let file: DriveFile
    let active: Bool
    let insets: EdgeInsets
    let backdrop: DriveViewerBackdrop

    var body: some View {
        let shown = model.shown(file)
        DriveViewerStage(model: model, shown: shown, active: active, insets: insets, backdrop: backdrop)
            // Another version is another stage: nothing of the last one stays.
            .id(shown.key)
    }
}

/* ---------- The share sheet ---------- */

/// Where the system's share sheet rises from: given a file, it presents
/// Apple's own sheet (Open in…, Save to Files, AirDrop) over whatever is on
/// top, anchored here on an iPad.
struct DriveViewerShareAnchor: UIViewRepresentable {
    @Binding var item: URL?

    func makeUIView(context: Context) -> UIView {
        let view = UIView()
        view.isUserInteractionEnabled = false
        return view
    }

    func updateUIView(_ view: UIView, context: Context) {
        guard let url = item, !context.coordinator.presenting else { return }
        context.coordinator.presenting = true
        let coordinator = context.coordinator
        let done = $item
        // Never presented from inside a view update.
        DispatchQueue.main.async {
            guard done.wrappedValue != nil, var top = view.window?.rootViewController else {
                coordinator.presenting = false
                done.wrappedValue = nil
                return
            }
            while let over = top.presentedViewController, !over.isBeingDismissed { top = over }
            let sheet = UIActivityViewController(activityItems: [url], applicationActivities: nil)
            sheet.popoverPresentationController?.sourceView = view
            sheet.popoverPresentationController?.sourceRect = view.bounds
            sheet.completionWithItemsHandler = { _, _, _, _ in
                coordinator.presenting = false
                done.wrappedValue = nil
            }
            top.present(sheet, animated: true)
        }
    }

    func makeCoordinator() -> Coordinator { Coordinator() }

    final class Coordinator {
        var presenting = false
    }
}

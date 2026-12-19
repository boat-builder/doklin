import DoklinKit
import SwiftUI

/// The Drive's links on the iPhone (docs/drive-plan.md, *Links*): the
/// documents that use a file, as Details and the question before a replace
/// list them, and a link to a file, opened — tapped in a note, or followed
/// from outside the app.

/* ---------- Used in ---------- */

extension DriveUse {
    /// Where the document is on this iPhone, by its file's id: `path` is
    /// its section's own, which is not a path here. Nil until sync has
    /// brought the document.
    @MainActor
    func here(in workspace: Workspace) -> String? {
        workspace.documents.document(id: file)?.path
    }
}

/// The documents that link to a Drive file, by name with their folders as
/// *Linked from* says them. A tap opens one (`open`, with its path here);
/// one that has not reached this iPhone says so (`missing`).
struct DriveUsedList: View {
    let workspace: Workspace
    let uses: [DriveUse]
    /// More documents use it than `uses` names.
    let more: Bool
    let open: (String) -> Void
    let missing: (String) -> Void

    var body: some View {
        VStack(alignment: .leading, spacing: 8) {
            VStack(spacing: 0) {
                ForEach(Array(uses.enumerated()), id: \.offset) { at, use in
                    if at > 0 {
                        Rectangle().fill(Theme.border).frame(height: 0.5)
                    }
                    row(use, here: use.here(in: workspace))
                }
            }
            .background(Theme.sheet, in: RoundedRectangle(cornerRadius: 10))
            .overlay(RoundedRectangle(cornerRadius: 10).strokeBorder(Theme.border, lineWidth: 1))
            .clipShape(RoundedRectangle(cornerRadius: 10))
            if more {
                Text(DriveWords.usedInMore)
                    .font(.footnote)
                    .foregroundStyle(Theme.text3)
                    .fixedSize(horizontal: false, vertical: true)
            }
        }
        .accessibilityIdentifier("drive-used-in")
    }

    /// One document: named and placed as it is here; one not here yet by
    /// the name its section gives it.
    private func row(_ use: DriveUse, here: String?) -> some View {
        let note = LinkedNote(path: here ?? DocLinks.name(of: use.path))
        return Button {
            if let here, workspace.files.exists(here) {
                open(here)
            } else {
                missing(LinkProblem.notHere(note.path))
            }
        } label: {
            HStack(spacing: 10) {
                Image(systemName: "doc.text")
                    .foregroundStyle(Theme.text2)
                    .frame(width: 24)
                    .accessibilityHidden(true)
                VStack(alignment: .leading, spacing: 1) {
                    Text(note.name)
                        .font(.callout)
                        .foregroundStyle(Theme.text1)
                        .lineLimit(1)
                        .truncationMode(.middle)
                    if !note.place.isEmpty {
                        Text(note.place)
                            .font(.caption)
                            .foregroundStyle(Theme.text3)
                            .lineLimit(1)
                            .truncationMode(.head)
                    }
                }
                .frame(maxWidth: .infinity, alignment: .leading)
                Image(systemName: "chevron.right")
                    .font(.footnote.weight(.semibold))
                    .foregroundStyle(Theme.text3)
                    .accessibilityHidden(true)
            }
            .padding(.horizontal, 12)
            .padding(.vertical, 8)
            .frame(maxWidth: .infinity, minHeight: 50, alignment: .leading)
            .contentShape(Rectangle())
        }
        .buttonStyle(.plain)
        .accessibilityIdentifier("drive-used-\(note.name)")
    }
}

/* ---------- A link, opened ---------- */

/// A Drive file a link asks to see: its id, the section the link says it is
/// in, and the version a pinned link names. A mention in a comment on the
/// file asks the same, with its comments showing (`comments`); a person tag
/// set on it, with its Details showing (`details`), where its tags are.
struct DriveLinkAsk: Identifiable, Equatable {
    let id = UUID()
    let space: String
    let file: String
    let version: Int?
    /// Open with the Comments half up: what a Drive mention leads to.
    let comments: Bool
    /// Open with the Details half up: what a person tag on a file leads to.
    let details: Bool

    init(space: String, file: String, version: Int?, comments: Bool = false, details: Bool = false) {
        self.space = space
        self.file = file
        self.version = version
        self.comments = comments
        self.details = details
    }

    /// Asked by a notification: a file that is gone is said in the Drive's
    /// own sentence, never as a link that leads nowhere.
    var notified: Bool { comments || details }

    init(_ ref: DriveDestination) {
        self.init(space: ref.space, file: ref.file, version: ref.version)
    }
}

/// Opens the Drive file a link names in the viewer, over the screen it is
/// on (*The viewer*, opening; *Links*, deleted). The file is asked for by
/// its id, in the link's section first (`DriveModel.find`).
///
/// Over a note (`back` its name) Back returns to the note. From outside
/// (`back` nil) the Drive tab's screens under the viewer are the file's
/// folder, so Back leads there.
///
/// A file in Recently deleted says so, with **Restore** for whoever may
/// work here. A section this person cannot open, a file deleted for good
/// and one that never was are one sentence (`DriveWords.linkCantOpen`); a
/// mention's file that is gone says the Drive's own sentence for what is
/// gone (rule 2), the engine's.
struct DriveLinkOpening: ViewModifier {
    let workspace: Workspace
    @Binding var ask: DriveLinkAsk?
    var back: String?

    @Environment(DriveDesk.self) private var desk
    @Environment(Shell.self) private var shell
    @Environment(Toaster.self) private var toaster
    @Environment(Workspaces.self) private var device
    @State private var viewing: Viewing?
    @State private var problem: String?
    @State private var gone: Gone?
    /// This screen's own name among the desk's covers.
    @State private var cover = "viewer:link:\(UUID().uuidString)"

    struct Viewing: Identifiable {
        let id = UUID()
        let file: DriveFile
        let folderName: String
        let asked: DriveLinkAsk
    }

    /// A linked file that is in Recently deleted.
    struct Gone {
        let file: DriveFile
        let asked: DriveLinkAsk
    }

    func body(content: Content) -> some View {
        content
            .onChange(of: ask?.id, initial: true) { _, _ in
                guard let asked = ask else { return }
                ask = nil
                Task { await open(asked) }
            }
            .fullScreenCover(item: $viewing) { viewing in
                DriveViewer(
                    workspace: workspace, files: [viewing.file], start: 0, folderName: viewing.folderName, pinned: viewing.asked.version,
                    comments: viewing.asked.comments, details: viewing.asked.details
                )
                .modifier(DriveRaised(workspace: workspace, cover: true))
                .environment(desk)
                .environment(shell)
                .environment(toaster)
                .environment(device)
            }
            .driveCovering(cover, viewing != nil, desk: desk)
            .alert(
                problem ?? "",
                isPresented: Binding(get: { problem != nil }, set: { if !$0 { problem = nil } })
            ) {
                Button(DriveWords.ok, role: .cancel) {}
            }
            .alert(
                gone.map { DriveWords.linkDeletedTitle($0.file.name) } ?? "",
                isPresented: Binding(get: { gone != nil }, set: { if !$0 { gone = nil } }),
                presenting: gone
            ) { was in
                if workspace.may("work") {
                    Button(DriveWords.restore) {
                        Task { await restore(was) }
                    }
                }
                Button(DriveWords.cancel, role: .cancel) {}
            } message: { was in
                let names = DriveNames(workspace)
                Text(DriveWords.linkDeletedBody(was.file.deletedBy.map { names.name($0) }, was.file.deletedAt ?? Clock.now))
            }
    }

    private func open(_ asked: DriveLinkAsk) async {
        let drive = workspace.drive
        do {
            let info = try await drive.find(asked.file, in: asked.space)
            if info.file.deletedAt != nil {
                if workspace.directory.isEmpty { await workspace.loadDirectory() }
                gone = Gone(file: info.file, asked: asked)
            } else {
                await show(info, asked)
            }
        } catch let refused as DriveRefused where [403, 404, 410].contains(refused.status) {
            problem = asked.notified ? refused.message : DriveWords.linkCantOpen
        } catch {
            problem = DriveModel.words(error)
        }
    }

    private func show(_ info: DriveFileInfo, _ asked: DriveLinkAsk) async {
        let drive = workspace.drive
        if drive.places == nil { await drive.load() }
        if let shared = drive.places?.shared { desk.saw(shared, at: .shared) }
        if back == nil { shell.drive = Self.way(to: info, in: drive) }
        viewing = Viewing(file: info.file, folderName: back ?? folderName(of: info), asked: asked)
    }

    /// Bring a deleted file back, and open it.
    private func restore(_ gone: Gone) async {
        let drive = workspace.drive
        do {
            let restored = try await drive.client.restoreFile(space: gone.file.space, id: gone.file.id)
            drive.touched()
            await desk.countDeleted(drive)
            // Read again: the folders above it may have been made anew.
            let info = try await drive.find(restored.file.id, in: restored.file.space)
            toaster.show(DriveWords.noteRestored(info.file.name, folderName(of: info)))
            await show(info, gone.asked)
        } catch {
            problem = DriveModel.words(error)
        }
    }

    /// The folder a file is in, as its Back says it: the folder's name, or
    /// its section's at the top.
    private func folderName(of info: DriveFileInfo) -> String {
        if let last = info.trail.last { return last.name }
        let section = desk.spaceName(info.file.space, in: workspace.drive)
        return section.isEmpty ? DriveWords.drive : section
    }

    /// The Drive tab's screens down to a file's folder: its section (or
    /// Shared with me and what was shared), then each folder of the way.
    /// Empty when the file's section is none this person has.
    @MainActor
    static func way(to info: DriveFileInfo, in drive: DriveModel) -> [Route] {
        let space = info.file.space
        var routes: [Route] = []
        if let place = drive.place(space) {
            routes.append(.drive(.folder(space: space, folder: "", name: place.name)))
        } else if let share = drive.shared(space) {
            routes.append(.drive(.shared))
            // A shared file is its share: nothing is under it.
            guard share.kind == .folder else { return routes }
            routes.append(.drive(.folder(space: space, folder: "", name: share.name)))
        } else {
            return []
        }
        return routes + info.trail.map { .drive(.folder(space: space, folder: $0.id, name: $0.name)) }
    }
}

import DoklinKit
import SwiftUI
import UIKit
import UniformTypeIdentifiers

/// The + above the keyboard (docs/drive-plan.md, *Files in notes*): a
/// picture or a file put into the note at the caret.
///
/// Photos, Camera and Files hand over a file from outside the Drive. iOS
/// takes its own copy back, so each is copied into the uploads' own folder
/// first (`DriveModel.hold`), and the editor's page is handed the copies: it
/// knows where the caret is and which Drive folder matches the note's, and
/// asks for each upload in turn (`NoteEditorDrive`, `upload`). Drive opens
/// the picker's sheet over the files the Drive already holds.
struct NoteAdding: ViewModifier {
    let workspace: Workspace
    @Binding var ask: NoteAdd?
    /// Something could not be added: a sentence for the person.
    let failed: (String) -> Void

    @State private var pick: DrivePick?
    @State private var camera = false
    @State private var picking = false

    func body(content: Content) -> some View {
        content
            .onChange(of: ask) { _, asked in
                guard let asked else { return }
                ask = nil
                switch asked {
                case .photos: pick = .photos
                case .files: pick = .files
                case .camera:
                    if UIImagePickerController.isSourceTypeAvailable(.camera) {
                        camera = true
                    } else {
                        failed(DriveWords.noCamera)
                    }
                case .drive: picking = true
                }
            }
            .drivePickers($pick, multiple: true, picked: { urls in await upload(urls) }, failed: failed)
            .fullScreenCover(isPresented: $camera) {
                NoteCamera { taken, couldnt in
                    camera = false
                    if couldnt { failed(DriveWords.noteCantAdd) }
                    guard let taken else { return }
                    Task {
                        await upload([taken])
                        try? FileManager.default.removeItem(at: taken.deletingLastPathComponent())
                    }
                }
                .ignoresSafeArea()
            }
            .sheet(isPresented: $picking) {
                NoteDrivePicker(workspace: workspace) { url, name, link in
                    Task {
                        if !(await EditorPage.shared.insertDrive(url: url, name: name, link: link)) { failed(DriveWords.noteCantAdd) }
                    }
                }
            }
    }

    /// Keep a copy of each file and hand the copies to the note. A file
    /// that cannot be read is said; the rest go.
    private func upload(_ urls: [URL]) async {
        let drive = workspace.drive
        var copies: [URL] = []
        for url in urls {
            do {
                copies.append(try drive.hold(url))
            } catch {
                failed(DriveModel.words(error))
            }
        }
        guard !copies.isEmpty else { return }
        if !(await EditorPage.shared.uploadFiles(copies)) {
            // The note took none: nothing is uploaded from them.
            for copy in copies { drive.release(copy) }
            failed(DriveWords.noteCantAdd)
        }
    }
}

/* ---------- The camera ---------- */

/// The system's camera, for one photo or one video. What was taken is
/// handed over as a file in a folder of its own, named by when it was
/// taken, which the caller removes.
private struct NoteCamera: UIViewControllerRepresentable {
    /// The file taken, or nil; and whether something was taken that could
    /// not be kept.
    let done: (URL?, Bool) -> Void

    func makeCoordinator() -> Coordinator { Coordinator(done) }

    func makeUIViewController(context: Context) -> UIImagePickerController {
        let camera = UIImagePickerController()
        camera.sourceType = .camera
        camera.mediaTypes = UIImagePickerController.availableMediaTypes(for: .camera) ?? [UTType.image.identifier]
        camera.delegate = context.coordinator
        return camera
    }

    func updateUIViewController(_ camera: UIImagePickerController, context: Context) {}

    final class Coordinator: NSObject, UIImagePickerControllerDelegate, UINavigationControllerDelegate {
        let done: (URL?, Bool) -> Void

        init(_ done: @escaping (URL?, Bool) -> Void) {
            self.done = done
        }

        func imagePickerController(_ picker: UIImagePickerController, didFinishPickingMediaWithInfo info: [UIImagePickerController.InfoKey: Any]) {
            let file = Self.file(info)
            done(file, file == nil)
        }

        func imagePickerControllerDidCancel(_ picker: UIImagePickerController) {
            done(nil, false)
        }

        /// What the camera took, as a file: a video's movie, or the photo
        /// as a JPEG.
        private static func file(_ info: [UIImagePickerController.InfoKey: Any]) -> URL? {
            let files = FileManager.default
            let dir = files.temporaryDirectory.appendingPathComponent(UUID().uuidString, isDirectory: true)
            do {
                try files.createDirectory(at: dir, withIntermediateDirectories: true)
                if let movie = info[.mediaURL] as? URL {
                    let copy = dir.appendingPathComponent(DriveWords.cameraName(Date(), video: true))
                    try files.copyItem(at: movie, to: copy)
                    return copy
                }
                if let photo = info[.originalImage] as? UIImage, let data = photo.jpegData(compressionQuality: 0.9) {
                    let copy = dir.appendingPathComponent(DriveWords.cameraName(Date(), video: false))
                    try data.write(to: copy)
                    return copy
                }
            } catch {
                // Said by the caller: nothing was kept.
            }
            try? files.removeItem(at: dir)
            return nil
        }
    }
}

/* ---------- The Drive's picker ---------- */

/// A file the Drive already holds, chosen for the note: a search of the
/// whole Drive, what was used lately on this iPhone, then the Drive's
/// sections and their folders. A
/// tap on a file writes it into the note, as a block where the caret is on
/// an empty line, or always as a link (the switch at the top).
struct NoteDrivePicker: View {
    let workspace: Workspace
    /// The file's Copy link, its name, and whether it goes in as a link.
    let chosen: (String, String, Bool) -> Void

    /// A folder of the Drive the sheet shows ("" a section's top).
    struct Spot: Hashable {
        let space: String
        let folder: String
        let name: String
    }

    @Environment(\.dismiss) private var dismiss
    @State private var path: [Spot] = []
    @State private var asLink = false
    @State private var recent: [DriveFile] = []
    @State private var problem: String?
    @State private var choosing = false
    @State private var query = ""
    /// What the words typed found, once they rested; nil while it is asked.
    @State private var found: Found?

    struct Found {
        let query: String
        let files: [DriveFound]
        let more: Int
        let problem: String?
    }

    private var words: String { query.trimmingCharacters(in: .whitespacesAndNewlines) }

    private var drive: DriveModel { workspace.drive }

    var body: some View {
        NavigationStack(path: $path) {
            top
                .navigationTitle(DriveWords.drive)
                .navigationBarTitleDisplayMode(.inline)
                .toolbar {
                    ToolbarItem(placement: .cancellationAction) {
                        Button(DriveWords.cancel) { dismiss() }
                    }
                }
                .navigationDestination(for: Spot.self) { spot in
                    NoteDriveFolder(workspace: workspace, spot: spot, asLink: $asLink, pick: pick)
                        .toolbar {
                            ToolbarItem(placement: .cancellationAction) {
                                Button(DriveWords.cancel) { dismiss() }
                            }
                        }
                }
        }
        .alert(problem ?? "", isPresented: Binding(get: { problem != nil }, set: { if !$0 { problem = nil } })) {
            Button(DriveWords.ok, role: .cancel) {}
        }
        .task { await load() }
        .task(id: words) { await search() }
        .accessibilityIdentifier("note-drive-picker")
    }

    private var top: some View {
        List {
            NoteAddAs(asLink: $asLink)
            if !words.isEmpty {
                results
            } else if let places = drive.places {
                if !recent.isEmpty {
                    Section(DriveWords.pickerRecent) {
                        ForEach(recent) { file in
                            NoteDriveFileRow(file: file) { pick(file) }
                        }
                    }
                }
                Section(DriveWords.pickerBrowse) {
                    ForEach(DriveLook.ordered(places.sections)) { place in
                        NavigationLink(value: Spot(space: place.space, folder: "", name: place.name)) {
                            Label(place.name, systemImage: DriveLook.symbol(place: place.kind))
                        }
                    }
                }
            } else if let state = drive.state, state.state != .ready {
                Text(DriveWords.pickerNoDrive)
                    .foregroundStyle(Theme.text2)
            } else if let said = drive.problem {
                Text(said)
                    .foregroundStyle(Theme.text2)
            } else {
                ProgressView()
                    .frame(maxWidth: .infinity)
                    .listRowBackground(Color.clear)
            }
        }
        .searchable(text: $query, placement: .navigationBarDrawer(displayMode: .always), prompt: DriveWords.pickerSearch)
        .autocorrectionDisabled()
        .textInputAutocapitalization(.never)
    }

    /// What the words typed found in the whole Drive, each with where it is.
    @ViewBuilder private var results: some View {
        if let found, found.query == words {
            if let problem = found.problem {
                Text(problem)
                    .foregroundStyle(Theme.text2)
            } else if found.files.isEmpty {
                Text(DriveWords.pickerNoMatch)
                    .foregroundStyle(Theme.text3)
                    .accessibilityIdentifier("note-drive-no-match")
            } else {
                Section(DriveWords.foundCount(found.files.count, more: found.more)) {
                    ForEach(found.files) { hit in
                        NoteDriveFileRow(file: hit.file, place: DrivePlaceWords.of(hit, workspace: workspace, desk: nil)) { pick(hit.file) }
                    }
                }
            }
        } else {
            HStack(spacing: 10) {
                ProgressView()
                Text(DriveWords.searching)
                    .foregroundStyle(Theme.text2)
            }
            .listRowBackground(Color.clear)
        }
    }

    /// The whole Drive searched for the words typed, once they rest, as the
    /// Drive's other searches wait.
    private func search() async {
        let asked = words
        guard !asked.isEmpty else {
            found = nil
            return
        }
        try? await Task.sleep(for: .milliseconds(250))
        guard !Task.isCancelled else { return }
        do {
            let answer = try await drive.client.search(DriveSearchAsk(query: asked))
            guard !Task.isCancelled else { return }
            found = Found(query: asked, files: answer.files, more: answer.more, problem: nil)
        } catch {
            guard !Task.isCancelled else { return }
            found = Found(query: asked, files: [], more: 0, problem: DriveModel.words(error))
        }
    }

    private func load() async {
        if drive.places == nil { await drive.load() }
        guard let wsId = workspace.status?.wsId else { return }
        // Only ids are kept: what each file is now is asked. One that is
        // gone, or deleted, is not offered.
        var found: [DriveFile] = []
        for target in DriveRecent.list(wsId) {
            guard let info = try? await drive.find(target.file, in: target.space), info.file.deletedAt == nil else { continue }
            found.append(info.file)
            recent = found
        }
    }

    private func pick(_ file: DriveFile) {
        guard !choosing else { return }
        choosing = true
        Task {
            defer { choosing = false }
            do {
                let url = try await drive.client.copyLink(file.current, pinned: false)
                if let wsId = workspace.status?.wsId { DriveRecent.used(space: file.space, file: file.id, wsId: wsId) }
                chosen(url, file.name, asLink)
                dismiss()
            } catch {
                problem = DriveModel.words(error)
            }
        }
    }
}

/// The sheet's switch: what a tap on a file writes.
private struct NoteAddAs: View {
    @Binding var asLink: Bool

    var body: some View {
        Picker(DriveWords.addAs, selection: $asLink) {
            Text(DriveWords.asBlock).tag(false)
            Text(DriveWords.asLink).tag(true)
        }
        .pickerStyle(.segmented)
        .listRowBackground(Color.clear)
        .listRowInsets(EdgeInsets())
        .accessibilityIdentifier("note-add-as")
    }
}

/// One folder of the Drive in the picker: its folders, then its files with
/// their thumbnails.
private struct NoteDriveFolder: View {
    let workspace: Workspace
    let spot: NoteDrivePicker.Spot
    @Binding var asLink: Bool
    let pick: (DriveFile) -> Void

    @State private var folders: [DriveFolder] = []
    @State private var files: [DriveFile] = []
    @State private var next: DriveCursor?
    @State private var loaded = false
    @State private var loadingMore = false
    @State private var problem: String?

    var body: some View {
        List {
            NoteAddAs(asLink: $asLink)
            if let problem {
                Section {
                    Text(problem)
                        .foregroundStyle(Theme.text2)
                    Button(DriveWords.tryAgain) {
                        Task { await load() }
                    }
                }
            } else if !loaded {
                ProgressView()
                    .frame(maxWidth: .infinity)
                    .listRowBackground(Color.clear)
            } else if folders.isEmpty, files.isEmpty {
                Text(DriveWords.pickerFolderEmpty)
                    .foregroundStyle(Theme.text3)
            } else {
                if !folders.isEmpty {
                    Section(DriveWords.pickerFolders) {
                        ForEach(folders) { folder in
                            NavigationLink(value: NoteDrivePicker.Spot(space: spot.space, folder: folder.id, name: folder.name)) {
                                Label(folder.name, systemImage: DriveLook.folder)
                            }
                        }
                    }
                }
                if !files.isEmpty {
                    Section(DriveWords.pickerFiles) {
                        ForEach(files) { file in
                            NoteDriveFileRow(file: file) { pick(file) }
                        }
                        if next != nil {
                            Button(DriveWords.showMore) {
                                Task { await more() }
                            }
                            .disabled(loadingMore)
                        }
                    }
                }
            }
        }
        .navigationTitle(spot.name)
        .navigationBarTitleDisplayMode(.inline)
        .task { await load() }
    }

    private func load() async {
        problem = nil
        do {
            let listing = try await workspace.drive.client.list(space: spot.space, folder: spot.folder)
            folders = listing.folders.sorted { DriveLook.byName($0.name, $1.name) }
            files = listing.files
            next = listing.next
            loaded = true
        } catch {
            guard !Task.isCancelled else { return }
            problem = DriveModel.words(error)
        }
    }

    private func more() async {
        guard let after = next, !loadingMore else { return }
        loadingMore = true
        defer { loadingMore = false }
        do {
            let listing = try await workspace.drive.client.list(space: spot.space, folder: spot.folder, after: after)
            files += listing.files
            next = listing.next
        } catch {
            problem = DriveModel.words(error)
        }
    }
}

/// A file in the picker: its thumbnail, its name, its version and size,
/// and where it is when it was found by a search.
private struct NoteDriveFileRow: View {
    let file: DriveFile
    var place: String = ""
    let pick: () -> Void

    var body: some View {
        Button(action: pick) {
            HStack(spacing: 12) {
                DriveSmallThumb(file: file)
                VStack(alignment: .leading, spacing: 1) {
                    Text(file.name)
                        .font(.callout)
                        .foregroundStyle(Theme.text1)
                        .lineLimit(1)
                        .truncationMode(.middle)
                    Text(place.isEmpty ? DriveWords.fileMeta(file.version, file.size) : DriveWords.foundPlace(place, file.version, file.size))
                        .font(.caption)
                        .foregroundStyle(Theme.text3)
                }
                Spacer(minLength: 0)
            }
            .contentShape(Rectangle())
        }
        .buttonStyle(.plain)
        .accessibilityIdentifier("note-drive-file-\(file.name)")
    }
}

import DoklinKit
import PhotosUI
import SwiftUI
import UniformTypeIdentifiers

/// Where a Drive upload is picked from: the iPhone's +, and the viewer's
/// New version (docs/drive-plan.md, *What the apps show*). Photos hands each
/// item over as the file it is — a HEIC stays a HEIC, a video its movie —
/// and Files as security-scoped files; either way each is copied into the
/// uploads' own folder before the engine is told (`DriveModel.add`), since
/// iOS takes its copy back.
enum DrivePick: Identifiable {
    case photos
    case files

    var id: Self { self }
}

/// A Photos item as a file, under the name Photos gives it.
struct DrivePhotoFile: Transferable {
    let url: URL

    static var transferRepresentation: some TransferRepresentation {
        FileRepresentation(importedContentType: .item) { received in
            // Photos' copy lives only as long as this call: moved out at once,
            // to a folder of its own so the name stays the original's.
            let dir = FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString, isDirectory: true)
            try FileManager.default.createDirectory(at: dir, withIntermediateDirectories: true)
            let copy = dir.appendingPathComponent(received.file.lastPathComponent)
            try FileManager.default.copyItem(at: received.file, to: copy)
            return DrivePhotoFile(url: copy)
        }
    }
}

extension View {
    /// Raise the picker `pick` names, and hand what was picked to `picked`
    /// as files this app may read and move. `multiple`: the + takes many; a
    /// new version is one file. A file that could not be read is said in
    /// `failed`.
    func drivePickers(
        _ pick: Binding<DrivePick?>, multiple: Bool, picked: @escaping ([URL]) async -> Void,
        failed: @escaping (String) -> Void
    ) -> some View {
        modifier(DrivePickersModifier(pick: pick, multiple: multiple, picked: picked, failed: failed))
    }
}

private struct DrivePickersModifier: ViewModifier {
    @Binding var pick: DrivePick?
    let multiple: Bool
    let picked: ([URL]) async -> Void
    let failed: (String) -> Void

    @State private var items: [PhotosPickerItem] = []

    private var photos: Binding<Bool> {
        Binding(get: { pick == .photos }, set: { if !$0, pick == .photos { pick = nil } })
    }

    private var files: Binding<Bool> {
        Binding(get: { pick == .files }, set: { if !$0, pick == .files { pick = nil } })
    }

    func body(content: Content) -> some View {
        content
            .photosPicker(
                isPresented: photos, selection: $items, maxSelectionCount: multiple ? nil : 1, selectionBehavior: .ordered,
                matching: .any(of: [.images, .videos, .livePhotos]), preferredItemEncoding: .current
            )
            .onChange(of: items) { _, chosen in
                guard !chosen.isEmpty else { return }
                items = []
                Task { await take(chosen) }
            }
            .fileImporter(isPresented: files, allowedContentTypes: [.item], allowsMultipleSelection: multiple) { result in
                switch result {
                case .success(let urls): Task { await take(urls) }
                case .failure(let error): failed(error.localizedDescription)
                }
            }
    }

    private func take(_ chosen: [PhotosPickerItem]) async {
        var urls: [URL] = []
        for item in chosen {
            do {
                if let file = try await item.loadTransferable(type: DrivePhotoFile.self) { urls.append(file.url) }
            } catch {
                failed("Doklin couldn’t read that from your photo library.")
            }
        }
        guard !urls.isEmpty else { return }
        await picked(urls)
        for url in urls { try? FileManager.default.removeItem(at: url.deletingLastPathComponent()) }
    }

    /// Files' picks are read only inside their security scope.
    private func take(_ urls: [URL]) async {
        let opened = urls.map { ($0, $0.startAccessingSecurityScopedResource()) }
        await picked(urls)
        for (url, scoped) in opened where scoped { url.stopAccessingSecurityScopedResource() }
    }
}

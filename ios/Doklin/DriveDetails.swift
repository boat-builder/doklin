import DoklinKit
import SwiftUI
import UIKit

/// What the Drive says of one file, in the viewer (docs/drive-plan.md,
/// *What the apps show*, *The viewer*): a sheet on the iPhone, half height
/// first, and the panel beside the stage on an iPad. What it is, how large
/// and where; the dot's sentence; its versions, newest first, each with
/// **View** (the viewer shows it in place), **Make current** and its own
/// link, pinned to it; **Used in**, the documents that link to it, each
/// opening in the app; its SHA-256; Delete, asked first when documents use
/// the file.
///
/// Comments come with their phase: until then they are left out, never
/// stood in for (rule 10).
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

    private struct DeleteAsk {
        let count: Int
        let more: Bool
    }

    private var client: DriveClient { workspace.drive.client }

    var body: some View {
        ScrollView {
            VStack(alignment: .leading, spacing: 14) {
                Text(DriveWords.details)
                    .font(.headline)
                    .foregroundStyle(Theme.text1)
                    .accessibilityAddTraits(.isHeader)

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
            .padding(.top, 18)
            .padding(.bottom, 24)
            .frame(maxWidth: .infinity, alignment: .leading)
        }
        .background(Theme.canvas)
        .accessibilityIdentifier("drive-details")
        .task(id: file.version) { await read() }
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

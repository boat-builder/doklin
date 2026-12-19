import DoklinKit
import SwiftUI

/// Something in Recently deleted: a file, a folder or a Drive share, the
/// section it was deleted in, and the way down to where it was.
struct DriveGone: Identifiable {
    enum What {
        case file(DriveFile)
        case folder(DriveFolder)
        /// Restored whole, its people with it.
        case share(DriveShare)
    }

    let space: String
    let what: What
    let place: [DriveCrumb]

    var id: String {
        switch what {
        case .file(let file): "file:\(file.id)"
        case .folder(let folder): "folder:\(folder.id)"
        case .share(let share): "share:\(share.id)"
        }
    }

    var name: String {
        switch what {
        case .file(let file): file.name
        case .folder(let folder): folder.name
        case .share(let share): share.name
        }
    }

    /// When it was deleted, 0 when the row does not say.
    var at: Int {
        switch what {
        case .file(let file): file.deletedAt ?? 0
        case .folder(let folder): folder.deletedAt ?? 0
        case .share(let share): share.deletedAt ?? 0
        }
    }

    var by: String {
        switch what {
        case .file(let file): file.deletedBy ?? ""
        case .folder(let folder): folder.deletedBy ?? ""
        // Who deleted a share is not kept, as for a document's.
        case .share: ""
        }
    }
}

/// Recently deleted, every section's in one list, newest first
/// (docs/drive-plan.md, *What the apps show*; `DriveDeleted`,
/// src/DriveDeleted.tsx): name, where it was, who deleted it and when, how
/// many days are left (a warning colour at three or fewer), Restore. A
/// deleted folder opens what its delete took (`inside`), where each thing
/// restores on its own.
///
/// Read when it is shown and after a restore made here.
struct DriveDeletedScreen: View {
    struct Inside {
        let space: String
        let folder: DriveFolder
    }

    let workspace: Workspace
    let inside: Inside?

    @Environment(DriveDesk.self) private var desk
    @Environment(Toaster.self) private var toaster
    @State private var rows: [DriveGone]?
    /// The page after, for each section that has one.
    @State private var more: [String: DriveCursor] = [:]
    @State private var problem: String?
    @State private var busy: String?
    /// Only the newest read is shown.
    @State private var turn = 0

    var body: some View {
        let names = DriveNames(workspace)
        List {
            Section {
                if let rows {
                    if rows.isEmpty {
                        Hint(DriveWords.deletedEmpty)
                            .accessibilityIdentifier("drive-deleted-empty")
                    }
                    ForEach(rows) { gone in
                        row(gone, names: names)
                    }
                    if !more.isEmpty {
                        Button(DriveWords.showMore) { Task { await readMore() } }
                            .accessibilityIdentifier("drive-deleted-more")
                    }
                } else if let problem {
                    Text(problem)
                        .foregroundStyle(Theme.errorInk)
                    Button("Try again") { Task { await read() } }
                } else {
                    ProgressView(DriveWords.loading)
                        .frame(maxWidth: .infinity)
                }
            } header: {
                Intro(DriveWords.deletedHead)
            }
        }
        .listStyle(.insetGrouped)
        .navigationTitle(inside?.folder.name ?? DriveWords.recentlyDeleted)
        .navigationBarTitleDisplayMode(inside == nil ? .large : .inline)
        .refreshable { await read() }
        .task { await read() }
    }

    @ViewBuilder private func row(_ gone: DriveGone, names: DriveNames) -> some View {
        if case .folder(let folder) = gone.what {
            NavigationLink(value: Route.drive(.deletedFolder(space: gone.space, folder: folder))) {
                line(gone, names: names)
            }
            .accessibilityIdentifier("drive-gone-\(gone.name)")
        } else {
            line(gone, names: names)
                .accessibilityIdentifier("drive-gone-\(gone.name)")
        }
    }

    private func line(_ gone: DriveGone, names: DriveNames) -> some View {
        let days = DriveWords.daysLeft(gone.at)
        return HStack(spacing: 12) {
            switch gone.what {
            case .file(let file): DriveSmallThumb(file: file)
            case .share(let share):
                if let file = share.file {
                    DriveSmallThumb(file: file)
                } else {
                    DriveSmallIcon(symbol: "folder.fill.badge.person.crop")
                }
            case .folder: DriveSmallIcon(symbol: "folder.fill")
            }
            VStack(alignment: .leading, spacing: 2) {
                Text(gone.name)
                    .fontWeight(.medium)
                    .foregroundStyle(Theme.text1)
                    .lineLimit(1)
                    .truncationMode(.middle)
                Text(place(gone))
                    .font(.footnote)
                    .foregroundStyle(Theme.text3)
                    .lineLimit(1)
                if !gone.by.isEmpty {
                    Text(DriveWords.deletedBy(names.name(gone.by), gone.at))
                        .font(.footnote)
                        .foregroundStyle(Theme.text2)
                        .lineLimit(1)
                }
                if gone.at > 0 {
                    Text(DriveWords.daysLeftWords(days))
                        .font(.footnote)
                        .foregroundStyle(days <= DriveWords.daysLeftWarn ? Theme.warnInk : Theme.text3)
                }
            }
            .frame(maxWidth: .infinity, alignment: .leading)
            if workspace.may("work") {
                Button(DriveWords.restore) {
                    Task { await restore(gone) }
                }
                .buttonStyle(.bordered)
                .controlSize(.small)
                .disabled(busy != nil)
                .accessibilityIdentifier("drive-restore-\(gone.name)")
            }
        }
        .padding(.vertical, 2)
    }

    /// Where it was: "Library / Brand".
    private func place(_ gone: DriveGone) -> String {
        ([desk.spaceName(gone.space, in: workspace.drive)] + gone.place.map(\.name)).filter { !$0.isEmpty }.joined(separator: " / ")
    }

    /* ---------- Reading ---------- */

    private func read() async {
        turn += 1
        let mine = turn
        let client = workspace.drive.client
        do {
            if let inside {
                // What that folder's delete took: its own listing.
                let listing = try await client.list(space: inside.space, folder: inside.folder.id)
                guard mine == turn else { return }
                let here = listing.folder.name.isEmpty ? inside.folder.name : listing.folder.name
                let place = listing.folder.trail + [DriveCrumb(id: listing.folder.id, name: here)]
                rows = listing.folders.map { DriveGone(space: inside.space, what: .folder($0), place: place) }
                    + listing.files.map { DriveGone(space: inside.space, what: .file($0), place: place) }
                more = [:]
                problem = nil
                return
            }
            if workspace.drive.places == nil { await workspace.drive.load() }
            var all: [DriveGone] = []
            var nexts: [String: DriveCursor] = [:]
            for section in workspace.drive.places?.sections ?? [] {
                let page = try await client.deleted(space: section.space)
                all += Self.gone(page, in: section.space)
                if let next = page.next { nexts[section.space] = next }
            }
            guard mine == turn else { return }
            rows = all.sorted { $0.at > $1.at }
            more = nexts
            problem = nil
        } catch {
            guard mine == turn else { return }
            problem = DriveModel.words(error)
        }
    }

    private func readMore() async {
        let client = workspace.drive.client
        do {
            var added: [DriveGone] = []
            var nexts: [String: DriveCursor] = [:]
            for (space, after) in more {
                let page = try await client.deleted(space: space, after: after)
                added += Self.gone(page, in: space)
                if let next = page.next { nexts[space] = next }
            }
            rows = ((rows ?? []) + added).sorted { $0.at > $1.at }
            more = nexts
        } catch {
            toaster.show(DriveModel.words(error), tone: .error)
        }
    }

    private static func gone(_ page: DriveDeletedPage, in space: String) -> [DriveGone] {
        page.folders.map { DriveGone(space: space, what: .folder($0), place: page.trails[$0.parent] ?? []) }
            + page.files.map { DriveGone(space: space, what: .file($0), place: page.trails[$0.folder] ?? []) }
            + page.shares.map { DriveGone(space: space, what: .share($0.share), place: page.trails[$0.folder] ?? []) }
    }

    /* ---------- Restoring ---------- */

    private func restore(_ gone: DriveGone) async {
        busy = gone.id
        defer { busy = nil }
        let drive = workspace.drive
        do {
            switch gone.what {
            case .file(let file):
                let answer = try await drive.client.restoreFile(space: gone.space, id: file.id)
                // The deleted folder it was taken with, when more of it
                // stays behind.
                var taken: String?
                if let rest = answer.rest, rest.files > 0 {
                    if inside?.folder.id == rest.folder {
                        taken = inside?.folder.name
                    } else {
                        taken = (rows ?? []).first { $0.id == "folder:\(rest.folder)" }?.name
                    }
                }
                if let taken {
                    toaster.show(DriveWords.noteRestoredRest(answer.file.name, taken))
                } else {
                    let now = await path(gone.space, answer.file.folder)
                    toaster.show(DriveWords.noteRestored(answer.file.name, now))
                }
            case .folder(let folder):
                let answer = try await drive.client.restoreFolder(space: gone.space, id: folder.id)
                let now = await path(gone.space, answer.folder.parent)
                toaster.show(DriveWords.noteRestored(answer.folder.name, now))
            case .share(let share):
                // Back where it sat, or at its section's top when that
                // folder is gone by then.
                try await drive.client.shareRestore(id: share.id)
                let now = await path(gone.space, gone.place.last?.id ?? "")
                toaster.show(DriveWords.noteRestored(share.name, now))
            }
            drive.touched()
            await desk.countDeleted(drive)
            await read()
        } catch {
            toaster.show(DriveModel.words(error), tone: .error)
        }
    }

    /// "Library/Brand": where something is now, by the folders as they are.
    /// A restore remakes the folders above it that were deleted, so they
    /// are read again.
    private func path(_ space: String, _ folder: String) async -> String {
        let folders = (try? await workspace.drive.client.folders(in: space)) ?? []
        let byId = Dictionary(folders.map { ($0.id, $0) }, uniquingKeysWith: { first, _ in first })
        var way: [String] = []
        var at = byId[folder]
        while let step = at, way.count < 64 {
            way.insert(step.name, at: 0)
            at = byId[step.parent]
        }
        return ([desk.spaceName(space, in: workspace.drive)] + way).filter { !$0.isEmpty }.joined(separator: "/")
    }
}

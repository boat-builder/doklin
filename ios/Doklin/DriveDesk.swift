import DoklinKit
import SwiftUI

/// Where a screen of the Drive tab is: a folder of a section (a Drive share
/// is a section of its own, `space` its id), Shared with me, or Recently
/// deleted — every section's in one list, or what one deleted folder took
/// (`DriveSpot`, src/driveStore.ts). `name` is what the folder was called
/// when it was opened: its title until its listing says.
enum DriveSpot: Hashable {
    case folder(space: String, folder: String, name: String)
    case shared
    case deleted
    case deletedFolder(space: String, folder: DriveFolder)
}

/// One thing a folder shows: a folder, a shared folder sitting in it, or a
/// file (a shared file with its share).
enum DriveItem: Identifiable, Hashable {
    case folder(DriveFolder, space: String)
    case share(DriveShare)
    case file(DriveFile, share: DriveShare?)

    var id: String {
        switch self {
        case .folder(let folder, _): "d:\(folder.id)"
        case .share(let share): "s:\(share.id)"
        case .file(let file, _): "f:\(file.id)"
        }
    }

    var name: String {
        switch self {
        case .folder(let folder, _): folder.name
        case .share(let share): share.name
        case .file(let file, _): file.name
        }
    }

    /// The file this is, when it is one.
    var asFile: DriveFile? {
        if case .file(let file, _) = self { return file }
        return nil
    }

    /// The Drive share this is, when it is one.
    var asShare: DriveShare? {
        switch self {
        case .folder: nil
        case .share(let share): share
        case .file(_, let share): share
        }
    }
}

/// A name taken in the folder shown, asked about before its upload starts
/// (*Replacing a file*, row 2). `copy` is the picked file, already in the
/// uploads' own folder: iOS takes the picker's copy back before an answer.
struct DriveClash: Identifiable, Equatable {
    let id = UUID()
    let copy: URL
    let name: String
    let existing: DriveFile
    let space: String
    let folder: String
}

/// A refusal said in a dialog of the app's own (`too_large`, `full`,
/// `shared`): `deleted` offers the way to Recently deleted.
struct DriveRefusal: Equatable {
    let title: String
    let body: String
    var deleted = false
}

/// A replace of a file documents use, waiting for its answer (*Replacing a
/// file*): `replace` starts the upload, `cancel` lets go of what was picked.
struct DriveUsedAsk: Identifiable {
    let id = UUID()
    let file: DriveFile
    let uses: [DriveUse]
    /// More documents use it than `uses` names.
    let more: Bool
    let replace: @MainActor () async -> Void
    let cancel: @MainActor () async -> Void
}

/// What the Drive's screens of one workspace share, and what rises over
/// every tab: the shares seen and where each sits, how much is in Recently
/// deleted, how fast the uploads go, and the questions waiting for an
/// answer. `WorkspaceView` makes one; the Drive tab, the bar above the tabs
/// and `DriveRaised` read it.
@MainActor
@Observable
final class DriveDesk {
    struct DeletedCount: Equatable {
        let count: Int
        /// A section's first page was not all of it.
        let more: Bool
    }

    struct Several: Equatable {
        var clashes: [DriveClash]
        /// How many files were chosen, the taken ones among them.
        let all: Int
    }

    enum ClashAnswer {
        case skip, keepBoth, replace
    }

    /// The Drive shares seen, by id, and where each sits.
    private(set) var shares: [String: DriveShare] = [:]
    private(set) var seats: [String: DriveSeat] = [:]
    /// How many things are in Recently deleted, over every section. Nil
    /// until read.
    private(set) var deleted: DeletedCount?
    /// The list of uploads is asked for.
    var showingUploads = false
    /// The questions put aside for now (Show Recently deleted), by job id.
    var snoozed: Set<String> = []
    /// Names taken, asked about before their uploads start: several at
    /// once, then one at a time.
    var several: Several?
    var clashes: [DriveClash] = []
    var refusal: DriveRefusal?
    /// Replaces of files documents use, each asked about before its upload
    /// starts.
    var used: [DriveUsedAsk] = []
    /// The sheets and covers a Drive screen has up, by name: nothing rises
    /// from under them (`DriveRaised`).
    var covers: Set<String> = []
    /// Seconds left of an upload that is moving, by its id.
    private(set) var left: [String: Double] = [:]
    /// How many landed since the list was last empty: the "1" of "1 of 3".
    private(set) var landed = 0

    /// Over how long a rate is measured (`RATE_WINDOW_MS`, src/DriveUploads.tsx).
    private static let rateWindowMs = 8000
    @ObservationIgnored private var samples: [String: [(at: Int, sent: Int)]] = [:]
    /// What each upload started here was aimed at as the folder showed it:
    /// a note says where the file is when that changed meanwhile.
    @ObservationIgnored private var shownAs: [String: (folder: String, name: String)] = [:]

    /* ---------- Shares and who can open what ---------- */

    /// The shares a listing or the places named: they sit at `seat`.
    func saw(_ more: [DriveShare], at seat: DriveSeat) {
        for share in more {
            if shares[share.id] != share { shares[share.id] = share }
            if seats[share.id] != seat { seats[share.id] = seat }
        }
    }

    /// A section's name, or a share's.
    func spaceName(_ space: String, in drive: DriveModel) -> String {
        drive.place(space)?.name ?? shares[space]?.name ?? drive.shared(space)?.name ?? ""
    }

    /// The names of the people who can open what is in a space, besides the
    /// reader: nobody for Library (everyone can) and for a My files
    /// (`othersIn`, src/driveStore.ts).
    func others(in space: String, drive: DriveModel, names: DriveNames) -> [String] {
        if let section = drive.place(space) {
            return section.kind == DriveLook.privateLibrary ? section.people.filter { $0 != names.me }.map(names.plain) : []
        }
        guard let share = shares[space] else { return [] }
        // Whoever has the place it sits in can open it too.
        var above: [String] = []
        if case .folder(let seat, _, _)? = seats[space] { above = drive.place(seat)?.people ?? [] }
        var ids: [String] = []
        for id in [share.owner] + above + share.people where !id.isEmpty && id != names.me && !ids.contains(id) { ids.append(id) }
        return ids.map(names.plain)
    }

    /* ---------- Copy path ---------- */

    /// What *Copy path* copies for a file, `trail` the way down to its
    /// folder (`DrivePath`).
    func path(of file: DriveFile, trail: [DriveCrumb], in drive: DriveModel) -> String? {
        paths(drive).of(file, trail: trail)
    }

    /// What it copies for a row of the folder `way` leads to.
    func path(of item: DriveItem, way: [DriveCrumb], in drive: DriveModel) -> String? {
        switch item {
        case .folder(let folder, let space): paths(drive).of(space: space, way: way.map(\.name) + [folder.name], isFolder: true)
        case .share(let share): paths(drive).of(space: share.id, way: [], isFolder: true)
        case .file(let file, _): path(of: file, trail: way, in: drive)
        }
    }

    private func paths(_ drive: DriveModel) -> DrivePath {
        DrivePath(places: drive.places, shares: shares, seats: seats)
    }

    /* ---------- Recently deleted's count ---------- */

    /// Count what is in Recently deleted, a first page a section.
    func countDeleted(_ drive: DriveModel) async {
        guard let sections = drive.places?.sections else { return }
        var count = 0
        var more = false
        for section in sections {
            guard let page = try? await drive.client.deleted(space: section.space) else { continue }
            count += page.folders.count + page.files.count + page.shares.count
            if page.next != nil { more = true }
        }
        deleted = DeletedCount(count: count, more: more)
    }

    /* ---------- How fast the uploads go ---------- */

    /// The uploads as the engine just said them: how long each moving one
    /// has left, from what was sent over the last few seconds.
    func took(_ jobs: [DriveUploadJob]) {
        let now = Clock.now
        var next: [String: Double] = [:]
        for job in jobs {
            guard job.state == .uploading, job.stalled == nil else {
                samples[job.id] = nil
                continue
            }
            var kept = (samples[job.id] ?? []).filter { now - $0.at <= Self.rateWindowMs }
            kept.append((at: now, sent: job.sent))
            samples[job.id] = kept
            let first = kept[0]
            let span = now - first.at
            let gone = job.sent - first.sent
            if span >= 1500, gone > 0 { next[job.id] = Double(job.size - job.sent) / (Double(gone) / (Double(span) / 1000)) }
        }
        for id in samples.keys where !jobs.contains(where: { $0.id == id }) { samples[id] = nil }
        left = next
        if jobs.isEmpty {
            snoozed = []
            landed = 0
        }
    }

    /// An upload landed.
    func counted() {
        landed += 1
    }

    /* ---------- Names that are taken ---------- */

    /// Ask about names the folder holds, `all` files having been chosen.
    func ask(_ found: [DriveClash], of all: Int) {
        guard !found.isEmpty else { return }
        if found.count == 1 || several != nil {
            clashes.append(contentsOf: found)
        } else {
            several = Several(clashes: found, all: all)
        }
    }

    /// Answer one taken name: its upload starts as a new version of the
    /// file there, as a file beside it, or not at all. The copy is the
    /// uploads' from then on, or goes.
    func answer(_ clash: DriveClash, _ answer: ClashAnswer, drive: DriveModel, dataDirectory: URL?) async throws {
        defer {
            if let dataDirectory { DriveStaging.release(clash.copy.path, in: dataDirectory) }
        }
        switch answer {
        case .skip:
            return
        case .replace:
            let jobs = try await drive.add(
                files: [clash.copy], aim: DriveAim(space: clash.existing.space, file: clash.existing.id), move: true
            )
            for job in jobs { shownAs[job.id] = (clash.existing.folder, clash.existing.name) }
        case .keepBoth:
            try await drive.add(
                files: [clash.copy], aim: DriveAim(space: clash.space, folder: clash.folder, name: clash.name, keepBoth: true),
                move: true
            )
        }
    }

    /// What the upload `id` was aimed at as its folder showed it, once.
    func aimed(_ id: String) -> (folder: String, name: String)? {
        shownAs.removeValue(forKey: id)
    }

    /* ---------- A file documents use ---------- */

    /// A new version of `file` is about to be uploaded: when documents link
    /// to it, its person is asked first (*Replacing a file*, before a
    /// replace of a file documents use). A file nothing uses, and one whose
    /// uses could not be asked for, is replaced at once: the question is a
    /// courtesy, never a gate.
    func replacing(
        _ file: DriveFile, drive: DriveModel, replace: @escaping @MainActor () async -> Void,
        cancel: @escaping @MainActor () async -> Void
    ) async {
        guard let info = try? await drive.client.file(space: file.space, id: file.id), !info.usedIn.isEmpty else {
            await replace()
            return
        }
        used.append(DriveUsedAsk(file: info.file, uses: info.usedIn, more: info.usedInMore == true, replace: replace, cancel: cancel))
    }

    /* ---------- Refusals ---------- */

    /// Say a failure: the three the contract words in a dialog, any other
    /// in its own sentence. `name` is what it was about.
    func refused(_ error: Error, about name: String, toaster: Toaster) {
        switch (error as? DriveRefused)?.code ?? "" {
        case "too_large":
            refusal = DriveRefusal(title: DriveWords.tooLargeTitle(name), body: DriveModel.words(error))
        case "full":
            refusal = DriveRefusal(title: DriveWords.fullTitle, body: DriveModel.words(error), deleted: true)
        case "shared":
            refusal = DriveRefusal(title: DriveWords.sharedTitle(name), body: DriveWords.sharedBody)
        default:
            toaster.show(DriveModel.words(error), tone: .error)
        }
    }
}

/// Who did what in the Drive, in words: a `by` is a member's id (a person's
/// or an agent's), named as the documents name it (`WhoWords`), read with
/// the workspace's directory.
struct DriveNames {
    /// This person's own id: what "You" is said for. Nil until the domain said.
    let me: String?
    let directory: [DirectoryPerson]
    let workspace: String

    @MainActor
    init(_ workspace: Workspace) {
        me = workspace.status?.meId
        directory = workspace.directory
        self.workspace = workspace.name
    }

    /// A member id in words: "You", "Maya", "Maya’s Research agent".
    func name(_ id: String) -> String {
        WhoWords.name(id, me: me, people: directory, workspace: workspace)
    }

    /// A member id as a name alone, never "You".
    func plain(_ id: String) -> String {
        if id.isEmpty { return "" }
        if id == me { return directory.first { $0.id == id }?.name ?? "You" }
        return WhoWords.name(id, me: me, people: directory, workspace: workspace)
    }

    /// The people of the workspace (no agent), for sharing.
    var people: [DirectoryPerson] { directory.filter { $0.isPerson && !$0.gone } }
}

extension View {
    /// Tell the desk that a sheet or a cover of this screen is up, so
    /// nothing tries to rise from under it.
    func driveCovering(_ name: String, _ on: Bool, desk: DriveDesk) -> some View {
        onChange(of: on, initial: true) { _, on in
            if on { desk.covers.insert(name) } else { desk.covers.remove(name) }
        }
    }
}

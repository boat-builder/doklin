// One workspace's Drive as the screens hold it: whether it has one, its
// places, the uploads on this iPhone and what is arriving. Every screen of
// the Drive tab and the viewer read it; each folder's listing is asked by
// the screen that shows it (rule 9: a listing is read when it is shown, on
// a refresh its person asks for, and after a change made here — `changes`).
//
// The uploads are the engine's (engine/src/cloud/drive_uploads.rs), which
// outlive the app: picked files are copied in first (`DriveStaging`), and a
// copy goes when its upload leaves the list.

import Foundation
import Observation

@MainActor
@Observable
public final class DriveModel {
    public let root: String
    public let client: DriveClient
    /// Where the engine's own files are: the staged copies sit beside them.
    @ObservationIgnored private let dataDirectoryNow: @MainActor () -> URL?
    private var dataDirectory: URL? { dataDirectoryNow() }

    /// Whether there is a Drive (`needsWorker`: rule 7), and its limits.
    public private(set) var state: DriveState?
    /// The sections with a Drive, and Shared with me.
    public private(set) var places: DrivePlaces?
    /// What the last read of the places said, when it failed.
    public private(set) var problem: String?
    /// The uploads on this iPhone, in the order they were added.
    public private(set) var uploads: [DriveUploadJob] = []
    /// What is arriving, by file id.
    public private(set) var loading: [String: DriveLoading] = [:]
    /// The last upload that landed: the screens say so and read again.
    public private(set) var landed: DriveUploaded?
    /// Moves whenever something changed here — an upload landed, a file or
    /// a folder was made, moved, deleted or restored — so a folder on
    /// screen reads itself again.
    public private(set) var changes = 0
    /// The files the Drive links of the notes read here lead to, by id, as
    /// far as they were asked for: a link's chip shows its file's icon.
    public private(set) var linked: [String: DriveFile] = [:]
    @ObservationIgnored private var askedLinked: Set<String> = []

    init(root: String, dataDirectory: @escaping @MainActor () -> URL?) {
        self.root = root
        client = DriveClient(root: root)
        dataDirectoryNow = dataDirectory
    }

    /// The Drive tab opened, or was pulled down: what there is, again.
    public func load() async {
        do {
            let state = try await client.state()
            self.state = state
            guard state.state == .ready else { return }
            places = try await client.places()
            problem = nil
            uploads = (try? await client.uploads()) ?? uploads
        } catch {
            problem = Self.words(error)
        }
    }

    /// Whether the workspace has a Drive to ask, read once when nothing has
    /// said yet: what a search and a tag's rename ask before they ask it.
    public func ready() async -> Bool {
        if state == nil || state?.state == .unknown, let said = try? await client.state() { state = said }
        return state?.state == .ready
    }

    /// The uploads this iPhone holds, from the engine's own list (no
    /// request to the domain): ones from an earlier launch show at once.
    public func loadUploads() async {
        if let jobs = try? await client.uploads() { uploads = jobs }
    }

    /// Something was changed here: the screens on show read again.
    public func touched() {
        changes += 1
    }

    /// A section by its id ("" Library), as the places list it.
    public func place(_ space: String) -> DrivePlace? {
        places?.sections.first { $0.space == space }
    }

    /// A Drive share of Shared with me, by its id.
    public func shared(_ id: String) -> DriveShare? {
        places?.shared.first { $0.id == id }
    }

    /* ---------- A file by its id ---------- */

    /// A file by its id, as a link names it (*Links*): looked for in the
    /// section the link says first, then in every other this person can
    /// open, since a file keeps its id when it moves to another section. One
    /// that is nowhere is the first section's refusal.
    public func find(_ id: String, in space: String) async throws -> DriveFileInfo {
        do {
            let info = try await client.file(space: space, id: id)
            linked[id] = info.file
            return info
        } catch let refused as DriveRefused where refused.status == 404 || refused.status == 403 {
            if places == nil { places = try? await client.places() }
            let others = (places?.sections.map(\.space) ?? []) + (places?.shared.map(\.id) ?? [])
            for other in others where other != space {
                if let info = try? await client.file(space: other, id: id) {
                    linked[id] = info.file
                    return info
                }
            }
            throw refused
        }
    }

    /// The Drive links a note on screen shows: each one's file is asked
    /// for once, for its chip's icon. One this person can't open stays the
    /// plain chip, and is not asked for again; a failure to ask is.
    public func know(_ refs: [DriveDestination]) async {
        for ref in refs where !askedLinked.contains(ref.file) {
            askedLinked.insert(ref.file)
            do {
                _ = try await find(ref.file, in: ref.space)
            } catch is DriveRefused {
                continue
            } catch {
                askedLinked.remove(ref.file)
            }
        }
    }

    /* ---------- Uploads ---------- */

    /// Keep a picked file while its person is asked about it: iOS takes a
    /// picker's copy back before an answer. The copy is the uploads' own
    /// once it is added (`add(files:aim:move:)` with `move`), or is let go
    /// (`release`).
    public func hold(_ file: URL) throws -> URL {
        guard let dataDirectory else { throw DoklinError("The Drive isn’t ready on this iPhone yet.") }
        return try DriveStaging.take(file, name: file.lastPathComponent, in: dataDirectory)
    }

    /// Let go of a copy `hold` made, when nothing is uploaded from it.
    public func release(_ copy: URL) {
        if let dataDirectory { DriveStaging.release(copy.path, in: dataDirectory) }
    }

    /// Upload these files, picked or handed over, to `aim`: each is copied
    /// in first, since iOS takes its own copy back. A file that cannot be
    /// read is said; the rest go.
    @discardableResult
    public func add(files: [URL], aim: DriveAim, move: Bool = false) async throws -> [DriveUploadJob] {
        guard let dataDirectory else { throw DoklinError("The Drive isn’t ready on this iPhone yet.") }
        var added: [DriveUploadJob] = []
        var failed: Error?
        for file in files {
            do {
                let copy = try DriveStaging.take(file, name: file.lastPathComponent, in: dataDirectory, move: move)
                added.append(try await enqueue(copy, aim: aim))
            } catch {
                failed = error
            }
        }
        if let failed, added.isEmpty { throw failed }
        return added
    }

    /// Upload bytes handed over whole (a picture from Photos) as `name`.
    @discardableResult
    public func add(data: Data, name: String, aim: DriveAim) async throws -> DriveUploadJob {
        guard let dataDirectory else { throw DoklinError("The Drive isn’t ready on this iPhone yet.") }
        return try await enqueue(try DriveStaging.take(data, name: name, in: dataDirectory), aim: aim)
    }

    /// Keep bytes handed over whole while they wait for their upload: a
    /// file pasted into a note (*Files in notes*).
    public func hold(_ data: Data, name: String) throws -> URL {
        guard let dataDirectory else { throw DoklinError("The Drive isn’t ready on this iPhone yet.") }
        return try DriveStaging.take(data, name: name, in: dataDirectory)
    }

    /// Upload a copy this model holds (`hold`) into a note: the upload is
    /// started with the domain first (`reserve`), so the answer says the id
    /// the note links to. `path` is the copy's, as the editor's page hands
    /// it back: only a copy of the uploads' own folder is taken. A refusal
    /// of the start is thrown, and the copy let go.
    public func add(held path: String, aim: DriveAim, reserve: Bool) async throws -> DriveUploadJob {
        guard let dataDirectory, DriveStaging.holds(path, in: dataDirectory) else {
            throw DoklinError("Doklin has no copy of that file to upload. Add it again.")
        }
        return try await enqueue(URL(fileURLWithPath: path), aim: aim, reserve: reserve)
    }

    private func enqueue(_ copy: URL, aim: DriveAim, reserve: Bool = false) async throws -> DriveUploadJob {
        do {
            let job = try await client.upload(path: copy, aim: aim, reserve: reserve)
            if !uploads.contains(where: { $0.id == job.id }) { uploads.append(job) }
            return job
        } catch {
            if let dataDirectory { DriveStaging.release(copy.path, in: dataDirectory) }
            throw error
        }
    }

    public func pause(_ job: DriveUploadJob, _ paused: Bool) async throws {
        try await client.pause(job.id, paused)
    }

    /// Cancel an upload: it leaves the list, its copy here goes, and the
    /// domain drops its parts.
    public func cancel(_ job: DriveUploadJob) async throws {
        try await client.cancel(job.id)
        uploads.removeAll { $0.id == job.id }
        if let dataDirectory { DriveStaging.release(job.path, in: dataDirectory) }
    }

    /// Answer the question an upload stopped at (or, with none, try again).
    public func answer(_ job: DriveUploadJob, _ answer: DriveAnswer) async throws {
        try await client.answer(job.id, answer)
    }

    /// The uploads that stopped at a question for this person.
    public var asking: [DriveUploadJob] { uploads.filter { $0.state == .asking } }

    /// The upload aimed at `file`, under way or waiting: its tile shows it.
    public func upload(of file: String) -> DriveUploadJob? {
        uploads.first { $0.file == file && $0.state != .failed }
    }

    /// The uploads aimed at a folder, for its tiles still on their way.
    public func uploads(into space: String, folder: String) -> [DriveUploadJob] {
        uploads.filter { $0.space == space && $0.file == nil && ($0.folder ?? "") == folder }
    }

    /* ---------- Bytes ---------- */

    /// What has arrived of a version, while it arrives.
    public func arriving(_ at: DriveAt) -> DriveLoading? {
        guard let heard = loading[at.file], heard.version == at.version else { return nil }
        return heard
    }

    /// A version on this iPhone, downloaded first when it is not held. Its
    /// person opened it: the dot goes.
    public func open(_ at: DriveAt, seen: Bool = true) async throws -> DriveOpened {
        defer { loading[at.file] = nil }
        let opened = try await client.open(at)
        if seen { try? await client.seen(space: at.space, file: at.file, version: at.version) }
        return opened
    }

    /* ---------- What the engine says ---------- */

    func heard(_ event: DriveEvent) {
        switch event {
        case .uploads(let told):
            // An upload that left the list, landed or cancelled, needs its
            // copy no more.
            let still = Set(told.uploads.map(\.path))
            if let dataDirectory {
                for job in uploads where !still.contains(job.path) { DriveStaging.release(job.path, in: dataDirectory) }
            }
            uploads = told.uploads
        case .uploaded(let told):
            landed = told
            uploads.removeAll { $0.id == told.job.id }
            if let dataDirectory { DriveStaging.release(told.job.path, in: dataDirectory) }
            changes += 1
        case .loading(let told):
            loading[told.file] = told
        }
    }

    /// A failure as its person reads it.
    public static func words(_ error: Error) -> String {
        if let refused = error as? DriveRefused { return refused.message }
        return (error as? DoklinError)?.message ?? error.localizedDescription
    }
}

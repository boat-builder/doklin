import DoklinKit
import Foundation
import UIKit

/// The Drive, for the note the editor's page holds (docs/drive.md,
/// *Files in notes*). The page's Drive blocks ask `backend.drive` there
/// (src/ios-editor/drive.ts); each call comes over the editor's bridge and
/// is answered here through the workspace's own `DriveClient`, in the
/// worker's shapes (`DriveBridge`). So the page reaches no domain and holds
/// no token, as before.
///
/// The calls and their arguments are a contract with src/ios-editor/drive.ts
/// (change both): see `call`.
///
/// Bytes are not answered: `show`, `preview` and `uploadPicture` answer an
/// address under `doklin-editor://app/drive/` (`DriveServed`), and the
/// editor's scheme serves the file from this iPhone (`served`), by ranges
/// to a player. Only an address answered here is served.
@MainActor
final class NoteEditorDrive {
    /// A file the page may load, and what it is told the file is.
    struct Served: Sendable {
        let url: URL
        let mime: String
    }

    /// Runs a line of the page's script (`EditorPage.run`).
    var run: (String, [String: Any]) async -> Any? = { _, _ in nil }
    /// The workspace of the note the page holds.
    private(set) var workspace: Workspace?
    private var served: [DriveServed: Served] = [:]
    private var hearing: Task<Void, Never>?

    /// The page is handed a note of `workspace`.
    func open(_ workspace: Workspace?) {
        if self.workspace !== workspace { served = [:] }
        self.workspace = workspace
        if workspace != nil { listen() }
    }

    /// What the page's links are told of the workspace's Drive (`DriveHome`,
    /// src/driveLinks.ts); nil until the domain said which workspace it is.
    static func home(_ workspace: Workspace?) -> [String: Any]? {
        guard let workspace, let status = workspace.status, !status.domain.isEmpty, !status.wsId.isEmpty else { return nil }
        let nothing: Any = NSNull()
        return ["root": workspace.root, "domain": status.domain, "workspace": status.wsId, "me": status.meId.map { $0 as Any } ?? nothing]
    }

    /// The file an address under `/drive/` names, when this answered it.
    func file(_ asked: DriveServed) -> Served? {
        served[asked]
    }

    /* ---------- What the engine says ---------- */

    /// Pass on what the engine says of the workspace's Drive, as it said
    /// it: the page's blocks follow their uploads and what is arriving.
    private func listen() {
        guard hearing == nil else { return }
        hearing = Task { [weak self] in
            for await event in Engine.shared.events() {
                guard let self else { return }
                self.heard(event)
            }
        }
    }

    private func heard(_ event: EngineEvent) {
        guard let workspace, let told = DriveEvent(event), told.root == workspace.root else { return }
        let name: String
        switch told {
        case .uploads: name = "uploads"
        case .uploaded: name = "uploaded"
        case .loading: name = "loading"
        }
        let payload = String(decoding: event.payload, as: UTF8.self)
        Task { _ = await run("window.doklin.driveEvent(name, payload)", ["name": name, "payload": payload]) }
    }

    /* ---------- The calls ---------- */

    /// The page asked: `{kind: "drive", id, call, args}`. It is answered
    /// once, by its id: `{ok}`, `{refused}` or `{error}`.
    func asked(_ message: [String: Any]) {
        guard let id = (message["id"] as? NSNumber)?.intValue, let call = message["call"] as? String else { return }
        let args = message["args"] as? [String: Any] ?? [:]
        Task {
            let said = await answer(call, args)
            _ = await run("window.doklin.driveAnswer(id, answer)", ["id": id, "answer": said])
        }
    }

    private func answer(_ call: String, _ args: [String: Any]) async -> [String: Any] {
        guard let workspace else { return ["error": DriveWords.pickerNoDrive] }
        do {
            return ["ok": try await self.call(call, args, in: workspace)]
        } catch let refused as DriveRefused {
            return ["refused": DriveBridge.refusal(refused)]
        } catch {
            return ["error": DriveModel.words(error)]
        }
    }

    private static let unknown = DoklinError("The note asked the Drive for something this version of Doklin doesn’t know. Update Doklin.")

    /// One call of the page's (src/ios-editor/drive.ts: change both), by
    /// its name and arguments. What it answers is what a message may hold:
    /// JSON's own values.
    private func call(_ call: String, _ args: [String: Any], in workspace: Workspace) async throws -> Any {
        let drive = workspace.drive
        let client = drive.client
        func text(_ key: String) throws -> String {
            guard let value = args[key] as? String else { throw Self.unknown }
            return value
        }
        func number(_ key: String) throws -> Int {
            guard let value = (args[key] as? NSNumber)?.intValue else { throw Self.unknown }
            return value
        }
        let nothing: Any = NSNull()

        switch call {
        case "state":
            return try DriveBridge.json(try await client.state())
        case "places":
            return try DriveBridge.json(try await client.places())
        case "folders":
            return try DriveBridge.json(try await client.folders(in: text("space")))
        case "folderNew":
            let made = try await client.newFolder(space: text("space"), parent: text("parent"), name: text("name"))
            drive.touched()
            return try DriveBridge.json(made)
        case "file":
            return try DriveBridge.json(try await client.file(space: text("space"), id: text("id")))
        case "fileRestore":
            let restored = try await client.restoreFile(space: text("space"), id: text("id"))
            drive.touched()
            return try DriveBridge.json(restored)
        case "seen":
            try await client.seen(space: text("space"), file: text("file"), version: number("version"))
            return nothing
        case "copyLink":
            let version = (args["version"] as? NSNumber)?.intValue
            let at = DriveAt(space: try text("space"), file: try text("id"), version: version ?? 0, name: "")
            return try await client.copyLink(at, pinned: version != nil)
        case "directory":
            if workspace.directory.isEmpty { await workspace.loadDirectory() }
            return workspace.directory.map { person -> [String: Any] in
                [
                    "id": person.id, "name": person.name, "person": person.person.map { $0 as Any } ?? nothing,
                    "workspaceAgent": person.workspaceAgent, "integration": person.integration, "gone": person.gone,
                ]
            }

        /* Uploads. */
        case "uploads":
            return try DriveBridge.json(try await client.uploads())
        case "upload":
            // A copy this app made (`uploadFiles`, `held`), aimed as the
            // page says: only a copy of the uploads' own folder is taken.
            guard let said = args["aim"] as? [String: Any], let space = said["space"] as? String else { throw Self.unknown }
            let aim = DriveAim(
                space: space, file: said["file"] as? String, folder: said["folder"] as? String, name: said["name"] as? String,
                ifRev: (said["ifRev"] as? NSNumber)?.intValue, keepBoth: said["keepBoth"] as? Bool ?? false,
                restore: said["restore"] as? Bool ?? false
            )
            let job = try await drive.add(held: try text("path"), aim: aim, reserve: args["reserve"] as? Bool ?? false)
            if let reserved = job.reserved, let wsId = workspace.status?.wsId {
                DriveRecent.used(space: job.space, file: reserved, wsId: wsId)
            }
            return try DriveBridge.json(job)
        case "pause":
            try await client.pause(try text("id"), args["paused"] as? Bool ?? true)
            return nothing
        case "cancel":
            let id = try text("id")
            if let job = drive.uploads.first(where: { $0.id == id }) {
                try await drive.cancel(job)
            } else {
                try await client.cancel(id)
            }
            served[.upload(id)] = nil
            return nothing
        case "uploadPicture":
            // The copy an upload is sending, for the block that shows it:
            // a picture the page can draw, else nothing.
            let id = try text("id")
            guard let job = drive.uploads.first(where: { $0.id == id }) else { return nothing }
            let mime = Self.mime(of: job.name)
            guard mime.hasPrefix("image/"), FileManager.default.fileExists(atPath: job.path) else { return nothing }
            let key = DriveServed.upload(id)
            served[key] = Served(url: URL(fileURLWithPath: job.path), mime: mime)
            return key.path()
        case "held":
            // A file pasted into the note: its bytes, kept as a copy the
            // upload can read.
            guard let data = Data(base64Encoded: try text("bytes")) else { throw Self.unknown }
            let copy = try drive.hold(data, name: try text("name"))
            return ["name": copy.lastPathComponent, "size": data.count, "path": copy.path]

        /* Bytes. */
        case "show":
            let at = try Self.at(args["at"])
            let url = try await held(at, in: drive)
            let size = ((try? FileManager.default.attributesOfItem(atPath: url.path))?[.size] as? NSNumber)?.intValue ?? 0
            return ["url": DriveServed.version(file: at.file, version: at.version).path(name: at.name), "size": size]
        case "read":
            // A PDF's reader asks for its ranges: a message holds no bytes,
            // so they cross as base64.
            let at = try Self.at(args["at"])
            let url = try await held(at, in: drive)
            let start = max(0, try number("start"))
            let count = max(0, try number("end") - start)
            let name = at.name
            return try await Task.detached(priority: .userInitiated) { () throws -> String in
                do {
                    let handle = try FileHandle(forReadingFrom: url)
                    defer { try? handle.close() }
                    try handle.seek(toOffset: UInt64(start))
                    return (try handle.read(upToCount: count) ?? Data()).base64EncodedString()
                } catch {
                    throw DoklinError(DriveWords.couldntShow(name))
                }
            }.value
        case "preview":
            let key = DriveServed.preview(file: try text("id"), version: try number("version"))
            guard let url = try await client.preview(space: try text("space"), id: try text("id"), version: try number("version")) else {
                return nothing
            }
            served[key] = Served(url: url, mime: "image/webp")
            return key.path()
        case "download":
            // The iPhone's Download is the system's sheet: Save to Files,
            // Open in….
            let at = try Self.at(args["at"])
            let url = try await held(at, in: drive)
            return Self.share(url)
        default:
            throw Self.unknown
        }
    }

    /// A version on this iPhone, downloaded first when it is not held, and
    /// from now on one the page may load. Showing it in a note opens
    /// nothing: the dot stays until the viewer shows it.
    private func held(_ at: DriveAt, in drive: DriveModel) async throws -> URL {
        let key = DriveServed.version(file: at.file, version: at.version)
        if let have = served[key], FileManager.default.fileExists(atPath: have.url.path) { return have.url }
        let url = try await drive.open(at, seen: false).url
        served[key] = Served(url: url, mime: Self.mime(of: at.name))
        return url
    }

    /// `{space, file, version, name}`, as the page names a version (`DriveAt`).
    private static func at(_ value: Any?) throws -> DriveAt {
        guard let said = value as? [String: Any], let space = said["space"] as? String, let file = said["file"] as? String,
              let version = (said["version"] as? NSNumber)?.intValue, let name = said["name"] as? String
        else { throw unknown }
        return DriveAt(space: space, file: file, version: version, name: name)
    }

    /// Raise the system's share sheet for a file, over whatever is on top.
    /// False when there is nothing to raise it over.
    private static func share(_ url: URL) -> Bool {
        let view = EditorPage.shared.view
        guard var top = view.window?.rootViewController else { return false }
        while let over = top.presentedViewController, !over.isBeingDismissed { top = over }
        let sheet = UIActivityViewController(activityItems: [url], applicationActivities: nil)
        sheet.popoverPresentationController?.sourceView = view
        sheet.popoverPresentationController?.sourceRect = CGRect(x: view.bounds.midX, y: view.bounds.midY, width: 1, height: 1)
        top.present(sheet, animated: true)
        return true
    }

    /// What the page is told a file is, by its name: what an `<img>`, a
    /// `<video>` and an `<audio>` go by.
    static func mime(of name: String) -> String {
        switch (name as NSString).pathExtension.lowercased() {
        case "png", "apng": return "image/png"
        case "jpg", "jpeg": return "image/jpeg"
        case "gif": return "image/gif"
        case "webp": return "image/webp"
        case "avif": return "image/avif"
        case "heic", "heif": return "image/heic"
        case "svg": return "image/svg+xml"
        case "bmp": return "image/bmp"
        case "tif", "tiff": return "image/tiff"
        case "pdf": return "application/pdf"
        case "mp4", "m4v": return "video/mp4"
        case "mov": return "video/quicktime"
        case "webm": return "video/webm"
        case "mp3": return "audio/mpeg"
        case "m4a": return "audio/mp4"
        case "aac": return "audio/aac"
        case "wav": return "audio/wav"
        case "flac": return "audio/flac"
        case "ogg", "oga": return "audio/ogg"
        default: return "application/octet-stream"
        }
    }
}

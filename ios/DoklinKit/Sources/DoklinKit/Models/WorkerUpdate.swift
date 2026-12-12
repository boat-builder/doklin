// "Update the worker": the domain's worker updating itself to the latest
// Doklin release (cloud-worker/src/update.ts), the superadmin's to start —
// the Mac's card (src/WorkerUpdate.tsx) on this iPhone.
//
// Once, the superadmin makes a Cloudflare API token that may edit the worker
// and pastes it here; the worker keeps it as its own secret, and no device
// holds it. After that an update is the one button: the engine walks the
// worker through its steps (engine/src/cloud/worker.rs), and nothing changes
// for anybody until the last one switches everyone to the new worker.

import Foundation
import Observation

/// Where an update of the worker under way is: `step` is files, stage,
/// check, switch or done, `done` of `total`, which is the files and the
/// three steps after; or finish, `done` of `total` the sections whose file
/// lists move into the domain's database.
public struct WorkerProgress: Equatable, Sendable {
    public let step: String
    public let done: Int
    public let total: Int

    public init(step: String, done: Int, total: Int) {
        self.step = step
        self.done = done
        self.total = total
    }

    public var fraction: Double { Double(done) / Double(max(1, total)) }
}

/// The worker's update in the Mac's words (`workerStepLine`, src/cloud.ts;
/// the rest src/WorkerUpdate.tsx — change both).
public enum WorkerWords {
    public static let title = "Update the worker"

    /// What an update under way is doing, in a line.
    public static func step(_ progress: WorkerProgress) -> String {
        let files = progress.total - 3
        switch progress.step {
        case "files": return "Sending the new worker’s files — \(min(progress.done, files)) of \(files)…"
        case "stage": return "Putting the new worker beside the running one…"
        case "check": return "Checking that the new worker answers as it should…"
        case "switch": return "Switching everyone to the new worker…"
        case "finish": return "Moving the file lists into the domain’s database — \(progress.done) of \(progress.total)…"
        default: return "Done."
        }
    }

    /// What the worker's version means for this `device`: what its update
    /// would bring, or that there is none to make.
    public static func explain(_ answer: WorkerAnswer?, waiting: Bool, device: String) -> String {
        guard let answer else { return "Asking the worker…" }
        if (answer.moving ?? 0) > 0 { return "The update to v\(answer.version) isn’t finished yet." }
        if waiting {
            return "This \(device)’s changes are waiting on the update: the worker doesn’t understand what the app is trying to sync yet. Everything else keeps working."
        }
        guard let latest = answer.latest else {
            return "Doklin’s latest release couldn’t be read from GitHub just now — try again in a while."
        }
        if latest.worker > answer.version { return "Doklin \(latest.tag) brings a newer worker." }
        return "Up to date: this is the latest release’s worker."
    }

    /// Said while an update that switched the worker has lists left to move
    /// (`WORKER_FINISHING`, src/cloud.ts — change both).
    public static let finishing =
        "The last update switched the worker, but each section’s file list still has to move into the domain’s database, and nothing syncs until it has. It takes a moment."

    /// Said when this device waits on an update no release has yet.
    public static let noReleaseYet =
        "The latest release’s worker is the one this domain runs, so this app is newer than any release: the update comes with the next one."

    public static let howLong =
        "It takes a minute or two, and sync keeps working meanwhile. Everyone moves to the new worker in one step at the end — and if it doesn’t answer as it should, the domain keeps the one it has."

    public static func updated(_ domain: String, version: Int) -> String { "\(domain) runs v\(version) now." }

    public static func lastFailed(_ why: String) -> String { "The last update didn’t go through: \(why)" }

    public static let connectTitle = "Connect Cloudflare — once"
    public static let anotherTitle = "Use another Cloudflare token"
    public static let connectWhy =
        "The worker updates itself with a Cloudflare API token that may edit it. You make the token once; the worker keeps it as its own secret, and no device holds it. After that, every update is this one button."
    public static let makeTitle = "Make the token on Cloudflare"
    public static let makeNote =
        "On the account this domain’s worker is on: Manage Account → Account API Tokens → Create Token → Start from scratch."
    public static let scopeTitle = "Let it edit this worker and read the usage"
    /// Cloudflare's token form, for the worker the answer names (nil: a
    /// worker before v62, which doesn't say).
    public static func scopeNote(_ script: String?) -> String {
        let which = script.map { "the one worker \($0)" } ?? "this domain’s worker alone"
        return "Under Permission policies, change the scope from Entire Account to \(which), and tick Editor on the Workers row — not Workers Scripts (Legacy). Then add a policy for the Entire Account with Read on Account Analytics, which Cloudflare usage reads its counts with. Leave everything else as it is, then create it."
    }
    public static let pasteTitle = "Paste it here"
    public static let pasteNote =
        "The test command Cloudflare shows beneath the token — it names the account the token is for — or the token alone."

    /// Where the token is made.
    public static let dashboard = URL(string: "https://dash.cloudflare.com/")!
}

/// The Update the worker screen: what the worker runs and the latest
/// release's, connecting Cloudflare once, and the update itself, step by step.
@MainActor
@Observable
public final class WorkerUpdateModel {
    public let workspace: Workspace
    public private(set) var answer: WorkerAnswer?
    public private(set) var phase: LoadPhase = .idle
    public private(set) var connecting = false
    /// The update under way, as the engine last said.
    public private(set) var progress: WorkerProgress?
    /// What the worker said once an update switched to the new version.
    public private(set) var updated: WorkerAnswer?
    public var problem: String?

    public init(workspace: Workspace) {
        self.workspace = workspace
    }

    private var root: JSONValue { .string(workspace.root) }

    public var running: Bool { progress != nil && updated == nil }

    /// The last update switched the worker but has file lists left to move:
    /// finished before anything newer.
    public var finishing: Bool { (answer?.moving ?? 0) > 0 }

    /// The release to update to: the latest, when it is newer than what the
    /// domain runs.
    public var target: WorkerRelease? {
        guard !finishing, let answer, let latest = answer.latest, latest.worker > answer.version else { return nil }
        return latest
    }

    /// Why the last update didn't go through, while it is the last one.
    public var lastFailed: String? {
        guard let update = answer?.update, update.phase == "failed" else { return nil }
        return update.error
    }

    public func load() async {
        if answer == nil { phase = .loading }
        do {
            answer = try await Engine.shared.call("cloud_worker_status", ["root": root])
            phase = .loaded
        } catch {
            let message = Self.message(error)
            if answer == nil { phase = .failed(message) } else { problem = message }
        }
    }

    /// Hand the worker a Cloudflare token (or the test command Cloudflare
    /// shows with it) to keep as its own secret. True once it holds it.
    public func connect(_ paste: String) async -> Bool {
        connecting = true
        problem = nil
        defer { connecting = false }
        do {
            answer = try await Engine.shared.call("cloud_worker_connect", ["root": root, "paste": .string(paste)])
            phase = .loaded
            return true
        } catch {
            problem = Self.message(error)
            return false
        }
    }

    /// Update the worker to the latest release, its steps heard as the
    /// engine walks them.
    public func update() async {
        problem = nil
        updated = nil
        progress = WorkerProgress(step: "files", done: 0, total: 3)
        let place = workspace.root
        let events = Engine.shared.events()
        let hearing = Task { [weak self] in
            for await event in events where event.name == "cloud-progress" {
                guard let said = event.decode(CloudProgress.self), said.root == place, said.kind == "worker", let step = said.step
                else { continue }
                self?.progress = WorkerProgress(step: step, done: said.done, total: said.total)
            }
        }
        defer { hearing.cancel() }
        do {
            let after: WorkerAnswer = try await Engine.shared.call("cloud_worker_update", ["root": root])
            answer = after
            updated = after
        } catch {
            problem = Self.message(error)
            progress = nil
            if let now: WorkerAnswer = try? await Engine.shared.call("cloud_worker_status", ["root": root]) { answer = now }
        }
        await workspace.refresh()
    }

    private static func message(_ error: Error) -> String {
        (error as? DoklinError)?.message ?? error.localizedDescription
    }
}

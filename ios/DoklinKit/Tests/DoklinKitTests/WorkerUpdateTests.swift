// The worker updating itself, as this iPhone reads it: the engine's answer
// and its progress events decoded, and what is said of them in the Mac's
// words (src/cloud.ts `workerStepLine`, src/WorkerUpdate.tsx). No engine, no
// worker: the walk itself is the engine's (engine/src/cloud/worker.rs), held
// by its own tests.

import XCTest
@testable import DoklinKit

final class WorkerUpdateTests: XCTestCase {
    private func answer(_ json: String) throws -> WorkerAnswer {
        try JSONDecoder().decode(WorkerAnswer.self, from: Data(json.utf8))
    }

    func testTheEnginesAnswerIsRead() throws {
        // A worker before v62 doesn't say its name: read all the same, since
        // an app reads older workers to update them.
        let fresh = try answer(#"{"version":61,"connected":false,"latest":null,"update":null}"#)
        XCTAssertEqual(fresh, WorkerAnswer(version: 61, connected: false, script: nil, latest: nil, update: nil))
        let named = try answer(#"{"version":62,"connected":false,"script":"doklin-notes-example-com","latest":null,"update":null}"#)
        XCTAssertEqual(named.script, "doklin-notes-example-com")

        let failed = try answer(
            #"{"version":61,"connected":true,"latest":{"worker":62,"tag":"v0.1.300"},"update":{"phase":"failed","worker":62,"tag":"v0.1.300","files":12,"sent":12,"by":"m-1","at":1765400000000,"error":"v61 answered in its place."}}"#
        )
        XCTAssertEqual(failed.latest, WorkerRelease(worker: 62, tag: "v0.1.300"))
        XCTAssertEqual(failed.update?.phase, "failed")
        XCTAssertEqual(failed.update?.error, "v61 answered in its place.")
    }

    func testAWorkerStepIsHeardAndAJoinsDownloadStillIs() throws {
        let step = try JSONDecoder().decode(
            CloudProgress.self, from: Data(#"{"root":"/w","kind":"worker","step":"files","done":2,"total":15}"#.utf8)
        )
        XCTAssertEqual(step.kind, "worker")
        XCTAssertEqual(step.step, "files")
        let download = try JSONDecoder().decode(CloudProgress.self, from: Data(#"{"root":"/w","kind":"download","done":2,"total":9}"#.utf8))
        XCTAssertNil(download.step)
    }

    func testEachStepInTheMacsWords() {
        XCTAssertEqual(WorkerWords.step(WorkerProgress(step: "files", done: 2, total: 15)), "Sending the new worker’s files — 2 of 12…")
        XCTAssertEqual(
            WorkerWords.step(WorkerProgress(step: "files", done: 14, total: 15)), "Sending the new worker’s files — 12 of 12…",
            "the steps after the files never count as files"
        )
        XCTAssertEqual(WorkerWords.step(WorkerProgress(step: "stage", done: 12, total: 15)), "Putting the new worker beside the running one…")
        XCTAssertEqual(WorkerWords.step(WorkerProgress(step: "check", done: 13, total: 15)), "Checking that the new worker answers as it should…")
        XCTAssertEqual(WorkerWords.step(WorkerProgress(step: "switch", done: 14, total: 15)), "Switching everyone to the new worker…")
        XCTAssertEqual(
            WorkerWords.step(WorkerProgress(step: "finish", done: 2, total: 9)), "Moving the file lists into the domain’s database — 2 of 9…",
            "the lists are counted apart"
        )
        XCTAssertEqual(WorkerWords.step(WorkerProgress(step: "done", done: 15, total: 15)), "Done.")
        XCTAssertEqual(WorkerProgress(step: "check", done: 1, total: 3).fraction, 1.0 / 3.0, accuracy: 0.0001)
    }

    func testWhatTheVersionMeans() throws {
        let older = try answer(#"{"version":61,"connected":true,"latest":{"worker":62,"tag":"v0.1.300"},"update":null}"#)
        let current = try answer(#"{"version":62,"connected":true,"latest":{"worker":62,"tag":"v0.1.300"},"update":null}"#)
        XCTAssertEqual(WorkerWords.explain(nil, waiting: false, device: "iPhone"), "Asking the worker…")
        XCTAssertEqual(WorkerWords.explain(older, waiting: false, device: "iPhone"), "Doklin v0.1.300 brings a newer worker.")
        XCTAssertEqual(WorkerWords.explain(current, waiting: false, device: "iPhone"), "Up to date: this is the latest release’s worker.")
        XCTAssertEqual(
            WorkerWords.explain(older, waiting: true, device: "iPad"),
            "This iPad’s changes are waiting on the update: the worker doesn’t understand what the app is trying to sync yet. Everything else keeps working."
        )
        XCTAssertEqual(
            WorkerWords.explain(try answer(#"{"version":61,"connected":false,"latest":null,"update":null}"#), waiting: false, device: "iPhone"),
            "Doklin’s latest release couldn’t be read from GitHub just now — try again in a while."
        )
        XCTAssertEqual(WorkerWords.updated("notes.example.com", version: 62), "notes.example.com runs v62 now.")
    }

    func testAnUpdateSwitchedButNotFinishedIsFinishedBeforeAnythingNewer() throws {
        let left = try answer(#"{"version":63,"connected":true,"latest":{"worker":64,"tag":"v0.1.301"},"update":null,"moving":4}"#)
        XCTAssertEqual(left.moving, 4)
        XCTAssertEqual(WorkerWords.explain(left, waiting: false, device: "iPhone"), "The update to v63 isn’t finished yet.")
        let older = try answer(#"{"version":62,"connected":true,"latest":null,"update":null}"#)
        XCTAssertNil(older.moving, "a worker before v63 says nothing of lists")
    }

    func testTheTokenIsMadeForTheWorkerTheAnswerNames() {
        XCTAssertEqual(
            WorkerWords.scopeNote("doklin-notes-example-com"),
            "Under Permission policies, change the scope from Entire Account to the one worker doklin-notes-example-com, and tick Editor on the Workers row — not Workers Scripts (Legacy). Then add a policy for the Entire Account with Read on Account Analytics, which Cloudflare usage reads its counts with. Leave everything else as it is, then create it."
        )
        XCTAssertTrue(WorkerWords.scopeNote(nil).contains("to this domain’s worker alone,"), "a worker before v62 doesn't say its name")
    }
}

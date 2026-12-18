import Foundation
import XCTest

@testable import DoklinKit

/// The Drive's shapes as the engine passes them on, and its words, the
/// Mac's (src/driveWords.ts).
final class DriveTests: XCTestCase {
    private let fileJSON = """
        {"id":"f1","space":"","folder":"","name":"logo.svg","size":24000,"type":"svg","kind":"vector","view":"svg",
         "version":5,"sha256":"9f2c00000000000041ab","by":"m1","at":1000,"createdBy":"m1","createdAt":900,
         "description":"","thumb":{"state":"self"},"seen":3}
        """

    func testAFileReadsAndKnowsItsDot() throws {
        let file = try JSONDecoder().decode(DriveFile.self, from: Data(fileJSON.utf8))
        XCTAssertEqual(file.kind, .vector)
        XCTAssertEqual(file.view, .svg)
        XCTAssertTrue(file.unseen)
        XCTAssertTrue(file.seeThrough)
        XCTAssertEqual(file.extLabel, "SVG")
        // An agent's answer says no `seen`: no dot.
        let agent = fileJSON.replacingOccurrences(of: ",\"seen\":3", with: "")
        XCTAssertFalse(try JSONDecoder().decode(DriveFile.self, from: Data(agent.utf8)).unseen)
        // Never opened: a dot.
        let never = fileJSON.replacingOccurrences(of: "\"seen\":3", with: "\"seen\":null")
        XCTAssertTrue(try JSONDecoder().decode(DriveFile.self, from: Data(never.utf8)).unseen)
    }

    func testAKindThisBuildDoesNotKnowIsAFile() throws {
        let odd = fileJSON.replacingOccurrences(of: "\"kind\":\"vector\"", with: "\"kind\":\"hologram\"")
            .replacingOccurrences(of: "\"view\":\"svg\"", with: "\"view\":\"3d\"")
        let file = try JSONDecoder().decode(DriveFile.self, from: Data(odd.utf8))
        XCTAssertEqual(file.kind, .file)
        XCTAssertEqual(file.view, .none)
    }

    func testARefusalIsToldByItsCode() throws {
        let told = """
            {"refused":{"status":409,"code":"unseen","error":"Maya uploaded a newer logo.svg.",
             "body":{"code":"unseen","current":{"version":5,"by":"m1","byName":"Maya","at":1000,"size":24000}}}}
            """
        guard case .refused(let question) = try JSONDecoder().decode(DriveTold<DriveNothing>.self, from: Data(told.utf8)) else {
            return XCTFail("a refusal read as done")
        }
        XCTAssertEqual(question.code, "unseen")
        XCTAssertEqual(question.refused.current?.byName, "Maya")
        XCTAssertEqual(question.refused.message, "Maya uploaded a newer logo.svg.")
    }

    func testAListingReadsWithItsCursor() throws {
        let page = """
            {"folder":{"id":"","name":"Library"},"files":[\(fileJSON)],"next":"abc"}
            """
        let listing = try JSONDecoder().decode(DriveListing.self, from: Data(page.utf8))
        XCTAssertEqual(listing.files.count, 1)
        XCTAssertEqual(listing.folders, [])
        XCTAssertEqual(listing.next, .string("abc"))
    }

    func testAnUploadJobReads() throws {
        let job = """
            {"id":"u-1","space":"","folder":"","name":"a.png","path":"/x/a.png","size":200,"mtime":1,"keepBoth":false,
             "restore":false,"state":"uploading","sent":50}
            """
        let read = try JSONDecoder().decode(DriveUploadJob.self, from: Data(job.utf8))
        XCTAssertEqual(read.state, .uploading)
        XCTAssertEqual(read.fraction, 0.25)
    }

    func testWords() {
        let now = 1_000_000_000_000
        XCTAssertEqual(DriveWords.fileMeta(5, 24_000), "v5 · 24 KB")
        XCTAssertEqual(DriveWords.kindWords(.vector, "svg"), "SVG image")
        XCTAssertEqual(DriveWords.kindWords(.design, "fig"), "Figma file")
        XCTAssertEqual(DriveWords.kindsWords(.design, "fig"), "Figma files")
        XCTAssertEqual(DriveWords.kindsWords(.video, "mkv"), "MKV videos")
        XCTAssertEqual(
            DriveWords.cantShow(.design, "fig", .phone), "Doklin can’t show Figma files. Open it in another app, or save it to Files."
        )
        XCTAssertEqual(DriveWords.cantShow(.design, "fig", .mac), "Doklin can’t show Figma files. Open it in its app, or download it.")
        XCTAssertEqual(DriveWords.timeWords(now - 12 * 60_000, now: now), "12 minutes ago")
        XCTAssertEqual(DriveWords.unseenLine("Maya", 5, now - 12 * 60_000, now: now), "Maya uploaded version 5 12 minutes ago. You haven’t opened it.")
        XCTAssertEqual(DriveWords.loadingWords(12_000_000, 48_000_000), "Loading 12 of 48 MB")
        XCTAssertEqual(DriveWords.loadingWords(1_500_000, 4_000_000), "Loading 1.5 of 4 MB")
        XCTAssertEqual(DriveWords.progressLine(870_000_000, 1_400_000_000, 120), "870 MB of 1.4 GB · 2 min left")
        XCTAssertEqual(DriveWords.clockWords(3765), "1:02:45")
        XCTAssertEqual(DriveWords.listed(["Maya", "Arjun", "Lea"]), "Maya, Arjun and Lea")
        XCTAssertEqual(DriveWords.theirsLabel("Maya", 5), "Maya’s, version 5")
        XCTAssertEqual(DriveWords.shaShort("9f2c00000000000041ab"), "9f2c…41ab")
        XCTAssertEqual(DriveWords.daysLeft(now - 27 * 86_400_000, now: now), 3)
        XCTAssertEqual(DriveWords.phoneSubtitle(5, 1, 6), "Version 5 · 1 of 6")
    }

    func testAFilesCommentsRead() throws {
        let threads = """
            {"done":{"threads":[
              {"id":"c-000000000001","version":3,"comments":[
                {"id":"c-000000000001","by":"m1","at":1,"body":"@Sherin is this right?","people":[{"name":"sherin","id":"m2"}]},
                {"id":"c-000000000002","by":"m2","at":2,"body":"Yes."}]},
              {"id":"c-000000000003","version":4,"resolved":{"by":"m2","at":4},"comments":[
                {"id":"c-000000000003","by":"m1","at":3,"body":"Thicker?"}]}]}}
            """
        struct Threads: Decodable { let threads: [DriveThread] }
        guard case .done(let read) = try JSONDecoder().decode(DriveTold<Threads>.self, from: Data(threads.utf8)) else {
            return XCTFail("threads read as a refusal")
        }
        XCTAssertEqual(read.threads.count, 2)
        XCTAssertEqual(read.threads[0].comments[0].people, [DrivePerson(name: "sherin", id: "m2")])
        XCTAssertNil(read.threads[0].comments[1].people)
        XCTAssertNil(read.threads[0].resolved)
        XCTAssertEqual(read.threads[1].resolved, DriveResolved(by: "m2", at: 4))

        let said = """
            {"thread":"c-000000000001","comment":"c-000000000009","version":5,"mentions":["Sherin"],"newMentions":["Sherin"],
             "notMentions":[{"name":"Drive bot","why":"Drive bot is an agent, and only a person is mentioned."}]}
            """
        let written = try JSONDecoder().decode(DriveCommented.self, from: Data(said.utf8))
        XCTAssertEqual(written.newMentions, ["Sherin"])
        XCTAssertEqual(written.notMentions?.first?.name, "Drive bot")
        XCTAssertNil(try JSONDecoder().decode(DriveCommented.self, from: Data(#"{"thread":"c-1","comment":"c-1","version":1}"#.utf8)).mentions)

        // A file's open threads, absent when none is.
        XCTAssertNil(try JSONDecoder().decode(DriveFile.self, from: Data(fileJSON.utf8)).threads)
        let counted = fileJSON.replacingOccurrences(of: "\"seen\":3", with: "\"seen\":3,\"threads\":2")
        XCTAssertEqual(try JSONDecoder().decode(DriveFile.self, from: Data(counted.utf8)).threads, 2)
    }

    func testCommentWords() {
        XCTAssertEqual(DriveWords.onVersion(4), "on version 4")
        XCTAssertEqual(DriveWords.resolvedCount(1), "1 resolved")
        XCTAssertEqual(DriveWords.resolvedCount(3), "3 resolved")
        XCTAssertEqual(DriveWords.commentPlaceholder, "Comment, or @ to mention")
        XCTAssertEqual(DriveWords.noComments, "No comments yet.")
    }

    func testACopyGoesWhenNoUploadNamesIt() throws {
        let data = FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString)
        defer { try? FileManager.default.removeItem(at: data) }
        let kept = try DriveStaging.take(Data("a".utf8), name: "a/b.txt", in: data)
        let gone = try DriveStaging.take(Data("b".utf8), name: "c.txt", in: data)
        XCTAssertEqual(kept.lastPathComponent, "a-b.txt")
        DriveStaging.sweep(keeping: [kept.path], in: data)
        XCTAssertTrue(FileManager.default.fileExists(atPath: kept.path))
        XCTAssertFalse(FileManager.default.fileExists(atPath: gone.path))
        DriveStaging.release(kept.path, in: data)
        XCTAssertFalse(FileManager.default.fileExists(atPath: kept.path))
    }
}

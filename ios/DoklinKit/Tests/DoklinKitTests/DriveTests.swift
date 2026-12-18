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

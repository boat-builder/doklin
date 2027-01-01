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

    /// *Copy path*: what the worker calls each place, then the folders down
    /// to the thing and its name (`drivePath`, src/driveStore.ts).
    func testWhatCopyPathCopies() throws {
        func share(_ id: String, _ kind: String, _ name: String, _ more: String = "") -> String {
            """
            {"id":"\(id)","kind":"\(kind)","name":"\(name)","by":"m1","owner":"m1","people":["m2"]\(more)}
            """
        }
        func file(in space: String, _ name: String) throws -> DriveFile {
            let json = fileJSON.replacingOccurrences(of: "\"space\":\"\"", with: "\"space\":\"\(space)\"")
                .replacingOccurrences(of: "logo.svg", with: name)
            return try JSONDecoder().decode(DriveFile.self, from: Data(json.utf8))
        }
        func seen(_ json: String) throws -> DriveShare { try JSONDecoder().decode(DriveShare.self, from: Data(json.utf8)) }
        let answer = """
            {"sections":[{"space":"","kind":"library","name":"Library","people":[],"path":"drive:Library"},
                         {"space":"p-1","kind":"private","name":"My files","people":["m1"],"path":"drive:My files"},
                         {"space":"t-1","kind":"team","name":"Founders","people":["m1"],"path":"drive:Founders 2"}],
             "shared":[\(share("s-kit", "folder", "Kit", ",\"path\":\"drive:Shared with me/Kit (Maya)\"")),
                       \(share("s-one", "file", "one.pdf", ",\"path\":\"drive:Shared with me/one.pdf\""))]}
            """
        let places = try JSONDecoder().decode(DrivePlaces.self, from: Data(answer.utf8))
        let work = DriveCrumb(id: "d1", name: "Work")
        let shares = try [
            "s-kit": places.shared[0], "s-one": places.shared[1],
            "s-mine": seen(share("s-mine", "folder", "Posters")), "s-pdf": seen(share("s-pdf", "file", "price.pdf")),
        ]
        let seats: [String: DriveSeat] = [
            "s-kit": .shared, "s-one": .shared, "s-mine": .folder(space: "p-1", folder: "d1", way: [work]),
            "s-pdf": .folder(space: "s-mine", folder: "", way: []),
        ]
        let paths = DrivePath(places: places, shares: shares, seats: seats)
        XCTAssertEqual(try paths.of(file(in: "", "logo.svg"), trail: [DriveCrumb(id: "d2", name: "Brand")]), "drive:Library/Brand/logo.svg")
        XCTAssertEqual(paths.of(space: "", way: ["Brand"], isFolder: true), "drive:Library/Brand/")
        XCTAssertEqual(try paths.of(file(in: "t-1", "a.png"), trail: []), "drive:Founders 2/a.png", "the worker's name for it")
        XCTAssertEqual(try paths.of(file(in: "s-kit", "a.png"), trail: [work]), "drive:Shared with me/Kit (Maya)/Work/a.png")
        XCTAssertEqual(try paths.of(file(in: "s-one", "one.pdf"), trail: []), "drive:Shared with me/one.pdf", "a shared file is its share")
        XCTAssertEqual(paths.of(space: "s-mine", way: [], isFolder: true), "drive:My files/Work/Posters/")
        XCTAssertEqual(try paths.of(file(in: "s-pdf", "price.pdf"), trail: []), "drive:My files/Work/Posters/price.pdf")
        XCTAssertNil(try paths.of(file(in: "s-other", "a.png"), trail: []), "a share this app has not seen")

        // A worker from before the paths: nothing is offered.
        let before = answer.replacingOccurrences(of: #","path":"[^"]*""#, with: "", options: .regularExpression)
        let old = try DrivePath(places: JSONDecoder().decode(DrivePlaces.self, from: Data(before.utf8)), shares: shares, seats: seats)
        for space in ["", "p-1", "s-kit", "s-mine"] { XCTAssertNil(old.of(space: space, way: [], isFolder: true), space) }

        // The way down to a folder is its trail and itself; a section's top has none.
        func here(_ json: String) throws -> [String] { try JSONDecoder().decode(DriveHere.self, from: Data(json.utf8)).way.map(\.name) }
        XCTAssertEqual(try here(#"{"id":"","name":"Library","trail":[]}"#), [])
        XCTAssertEqual(try here(#"{"id":"d3","name":"Logos","trail":[{"id":"d2","name":"Brand"}]}"#), ["Brand", "Logos"])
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

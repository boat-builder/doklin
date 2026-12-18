import Foundation
import XCTest

@testable import DoklinKit

/// Drive files in notes (docs/drive-plan.md, *Files in notes*): how the
/// reader tells a block from a chip, and what the editor's page and the app
/// say to each other.
final class DriveNotesTests: XCTestCase {
    private let link = "https://doklin.cc/open#d=notes.example.com&w=w-0a1b2c3d4e5f&f=d-0a1b2c3d4e5f"

    private func blocks(_ s: String) -> [Block] { MarkdownDocument.parse(s).blocks.map(\.block) }

    /* ---------- The parse ---------- */

    func testAPictureAloneWithADriveLinkIsABlock() throws {
        guard case .driveEmbed(let embed) = try XCTUnwrap(blocks("![logo.svg](\(link))").first) else {
            return XCTFail("a Drive file alone in its paragraph is a block")
        }
        XCTAssertEqual(embed.href, link)
        XCTAssertEqual(embed.name, "logo.svg")
        XCTAssertEqual(embed.link.file, "d-0a1b2c3d4e5f")
        XCTAssertEqual(embed.link.space, "")
        XCTAssertNil(embed.link.version)
        XCTAssertEqual(embed.title, "")
        XCTAssertEqual(embed.ratio, 1)
    }

    func testABlockKeepsItsPinAndItsSize() throws {
        guard case .driveEmbed(let embed) = try XCTUnwrap(blocks("Before.\n\n![cut.mp4](\(link)&v=3 \"0.60\")\n\nAfter.").dropFirst().first) else {
            return XCTFail("a sized Drive file is a block")
        }
        XCTAssertEqual(embed.link.version, 3)
        XCTAssertEqual(embed.title, "0.60")
        XCTAssertEqual(embed.ratio, 0.6, accuracy: 0.0001)
    }

    func testATitleThatIsNoRatioIsFullSize() {
        let embed = { (title: String) in
            DriveEmbed(href: "", link: DriveDestination(domain: "a.example.com", workspace: "w", space: "", file: "d", version: nil), name: "", title: title)
        }
        XCTAssertEqual(embed("").ratio, 1)
        XCTAssertEqual(embed("a caption").ratio, 1)
        XCTAssertEqual(embed("1e3").ratio, 1)
        XCTAssertEqual(embed("0").ratio, 1)
        XCTAssertEqual(embed("2").ratio, 1)
        XCTAssertEqual(embed("0.05").ratio, DriveEmbed.ratioMin)
        XCTAssertEqual(embed(" 0.5 ").ratio, 0.5)
    }

    func testAnyOtherPictureAloneIsAPicture() {
        XCTAssertEqual(blocks("![a cat](cat.png)"), [.image(source: "cat.png", alt: "a cat")])
    }

    func testADriveFileInASentenceOrAListItemIsNoBlock() throws {
        // In a sentence: a picture among the words, which the reader draws
        // as the file's chip.
        XCTAssertEqual(
            blocks("See ![logo.svg](\(link)) here."),
            [.paragraph([.text("See "), .image(source: link, alt: "logo.svg"), .text(" here.")])]
        )
        // Alone on a list item's line: still the chip.
        guard case .list(let list) = try XCTUnwrap(blocks("- ![logo.svg](\(link))").first) else { return XCTFail("a list") }
        XCTAssertEqual(list.items[0].blocks.map(\.block), [.paragraph([.image(source: link, alt: "logo.svg")])])
    }

    func testAQuoteHoldsABlockEvenInsideAListItem() throws {
        guard case .blockquote(let quoted) = try XCTUnwrap(blocks("> ![logo.svg](\(link))").first), case .driveEmbed = quoted.first?.block else {
            return XCTFail("a quote holds a Drive block")
        }
        guard case .list(let list) = try XCTUnwrap(blocks("- item\n\n  > ![logo.svg](\(link))").first),
              case .blockquote(let inner) = list.items[0].blocks.last?.block, case .driveEmbed = inner.first?.block
        else { return XCTFail("a quote in a list item holds a Drive block") }
    }

    func testABlockCopiesAsItWasWritten() {
        let written = "![cut.mp4](\(link) \"0.60\")"
        XCTAssertEqual(MarkdownDocument.parse(written).blocks.first?.plainText, "cut.mp4")
        XCTAssertEqual(InlineParser.lonePicture(written)?.title, "0.60")
        XCTAssertNil(InlineParser.lonePicture("words ![a](b)"))
    }

    /* ---------- What the page is served ---------- */

    func testAServedPathReadsBack() {
        let version = DriveServed.version(file: "d-1", version: 4)
        XCTAssertEqual(version.path(name: "Q3 plan.pdf"), "/drive/v/d-1/4/Q3%20plan.pdf")
        // The scheme's handler reads a path percent-decoded.
        XCTAssertEqual(DriveServed(path: "/drive/v/d-1/4/Q3 plan.pdf"), version)
        XCTAssertEqual(DriveServed(path: "/drive/v/d-1/4/a/b.pdf"), version)
        let preview = DriveServed.preview(file: "d-1", version: 4)
        XCTAssertEqual(DriveServed(path: preview.path()), preview)
        let upload = DriveServed.upload("u-9")
        XCTAssertEqual(DriveServed(path: upload.path()), upload)
        for path in ["/doc/a.png", "/drive/", "/drive/v/d-1/0/x", "/drive/v/d-1/x/x", "/drive/v/d-1/4", "/drive/p/d-1", "/drive/x/1"] {
            XCTAssertNil(DriveServed(path: path), path)
        }
    }

    func testARangeIsReadAgainstTheFile() {
        XCTAssertEqual(ByteRange.parse(nil, size: 100), .whole)
        XCTAssertEqual(ByteRange.parse("bytes=0-", size: 100), .part(0..<100))
        XCTAssertEqual(ByteRange.parse("bytes=0-1", size: 100), .part(0..<2))
        XCTAssertEqual(ByteRange.parse("bytes=10-499", size: 100), .part(10..<100))
        XCTAssertEqual(ByteRange.parse("bytes=-20", size: 100), .part(80..<100))
        XCTAssertEqual(ByteRange.parse("bytes=-200", size: 100), .part(0..<100))
        XCTAssertEqual(ByteRange.parse("bytes=100-", size: 100), .none)
        XCTAssertEqual(ByteRange.parse("bytes=5-2", size: 100), .none)
        XCTAssertEqual(ByteRange.parse("bytes=x", size: 100), .none)
        XCTAssertEqual(ByteRange.parse("items=0-1", size: 100), .whole)
    }

    /* ---------- What the page is answered ---------- */

    func testAnAnswerKeepsAnAbsentFieldAbsent() throws {
        let told = """
            {"id":"u1","space":"","name":"a.png","path":"/x/a.png","size":10,"keepBoth":true,"restore":false,
             "reserved":"d-1","state":"uploading","sent":4}
            """
        let job = try JSONDecoder().decode(DriveUploadJob.self, from: Data(told.utf8))
        let said = try XCTUnwrap(try DriveBridge.json(job) as? [String: Any])
        XCTAssertEqual(said["reserved"] as? String, "d-1")
        XCTAssertEqual(said["state"] as? String, "uploading")
        // The page tells a field that is not there from one that is null.
        XCTAssertNil(said["file"])
        XCTAssertNil(said["question"])
        let state = try XCTUnwrap(try DriveBridge.json(DriveState(state: .needsWorker, limits: nil)) as? [String: Any])
        XCTAssertEqual(state["state"] as? String, "needs-worker")
    }

    func testARefusalIsHandedOverWhole() {
        let refused = DriveRefused(status: 413, code: "too_large", message: "That file is too large.", body: Data(#"{"error":"x","maxFileBytes":5}"#.utf8))
        let said = DriveBridge.refusal(refused)
        XCTAssertEqual(said["status"] as? Int, 413)
        XCTAssertEqual(said["code"] as? String, "too_large")
        XCTAssertEqual(said["error"] as? String, "That file is too large.")
        XCTAssertEqual((said["body"] as? [String: Any])?["maxFileBytes"] as? Int, 5)
    }

    /* ---------- Recent, the uploads' copies, the camera ---------- */

    func testTheLastUsedFileLeadsRecent() throws {
        let name = "drive-notes-\(UUID().uuidString)"
        let defaults = try XCTUnwrap(UserDefaults(suiteName: name))
        defer { defaults.removePersistentDomain(forName: name) }
        XCTAssertEqual(DriveRecent.list("w1", in: defaults), [])
        DriveRecent.used(space: "", file: "a", wsId: "w1", in: defaults)
        DriveRecent.used(space: "s1", file: "b", wsId: "w1", in: defaults)
        DriveRecent.used(space: "", file: "a", wsId: "w1", in: defaults)
        XCTAssertEqual(DriveRecent.list("w1", in: defaults).map(\.file), ["a", "b"])
        XCTAssertEqual(DriveRecent.list("w2", in: defaults), [])
        for n in 0..<20 { DriveRecent.used(space: "", file: "f\(n)", wsId: "w1", in: defaults) }
        XCTAssertEqual(DriveRecent.list("w1", in: defaults).count, DriveRecent.most)
        XCTAssertEqual(DriveRecent.list("w1", in: defaults).first?.file, "f19")
        DriveRecent.forget("w1", in: defaults)
        XCTAssertEqual(DriveRecent.list("w1", in: defaults), [])
    }

    func testOnlyACopyOfTheUploadsFolderIsOne() throws {
        let dir = FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString, isDirectory: true)
        defer { try? FileManager.default.removeItem(at: dir) }
        let copy = try DriveStaging.take(Data("x".utf8), name: "a.txt", in: dir)
        XCTAssertTrue(DriveStaging.holds(copy.path, in: dir))
        XCTAssertFalse(DriveStaging.holds("/etc/hosts", in: dir))
        XCTAssertFalse(DriveStaging.holds(DriveStaging.folder(in: dir).appendingPathComponent("a.txt").path, in: dir))
        XCTAssertFalse(DriveStaging.holds(copy.deletingLastPathComponent().path + "/../../../etc/hosts", in: dir))
        DriveStaging.release(copy.path, in: dir)
        XCTAssertFalse(FileManager.default.fileExists(atPath: copy.path))
    }

    func testAPhotoTakenIsNamedByWhenItWas() throws {
        var calendar = Calendar(identifier: .gregorian)
        calendar.timeZone = try XCTUnwrap(TimeZone(identifier: "UTC"))
        let taken = try XCTUnwrap(calendar.date(from: DateComponents(year: 2026, month: 3, day: 14, hour: 9, minute: 41, second: 7)))
        XCTAssertEqual(DriveWords.cameraName(taken, video: false, calendar: calendar), "Photo 2026-03-14 09.41.07.jpg")
        XCTAssertEqual(DriveWords.cameraName(taken, video: true, calendar: calendar), "Video 2026-03-14 09.41.07.mov")
    }
}

// A note's custom view on the iPhone: what the app says of it, held to the
// words and prompts the Mac's are (verify-harness/views-fixture.json, which
// verify-harness/views.test.mjs checks src/viewWords.ts against); which
// notes this device shows plain; and a note's view file, read with it,
// heard of, and taken away.

import XCTest
@testable import DoklinKit

final class ViewsTests: XCTestCase {
    private struct Fixture: Decodable {
        struct Prompt: Decodable {
            let kind: String
            let name: String
            let path: String
            let problems: [String]
            let prompt: String
        }
        let words: [String: String]
        let prompts: [Prompt]
    }

    private static let fixture: Fixture = {
        let repo = URL(fileURLWithPath: #filePath)
            .deletingLastPathComponent().deletingLastPathComponent().deletingLastPathComponent()
            .deletingLastPathComponent().deletingLastPathComponent()
        let url = repo.appendingPathComponent("verify-harness/views-fixture.json")
        guard let data = try? Data(contentsOf: url), let fixture = try? JSONDecoder().decode(Fixture.self, from: data) else {
            fatalError("\(url.path) is missing, or is not the fixture")
        }
        return fixture
    }()

    func testTheWordsAreTheMacs() {
        let words = Self.fixture.words
        // What the iPhone says, by the Mac's name for it.
        let said: [String: String] = [
            "SHOW_PLAIN": ViewWords.showPlain,
            "SHOW_VIEW": ViewWords.showView,
            "VIEW_MISFIT": ViewWords.viewMisfit,
            "COPY_CHANGE_PROMPT": ViewWords.copyChangePrompt,
            "COPY_FIX_PROMPT": ViewWords.copyFixPrompt,
            "COPY_MAKE_PROMPT": ViewWords.copyMakePrompt,
            "REMOVE_VIEW": ViewWords.removeView,
            "HTML_LEAVING": ViewWords.htmlLeaving,
            "COPY_MOVE_PROMPT": ViewWords.copyMovePrompt,
            "PROMPT_COPIED": ViewWords.promptCopied,
            "REMOVE_VIEW_TITLE": ViewWords.removeViewTitle,
            "REMOVE_VIEW_CONFIRM": ViewWords.removeViewConfirm,
            "VIEW_REMOVED": ViewWords.viewRemoved,
            "removeViewBody(trash)": ViewWords.removeViewBody(trash: true),
            "removeViewBody(history)": ViewWords.removeViewBody(trash: false),
            "viewNotRemoved(why)": ViewWords.viewNotRemoved("the disk is full"),
        ]
        for (name, words_) in said {
            XCTAssertEqual(words_, words[name], name)
        }
    }

    func testThePromptsAreTheMacs() {
        XCTAssertFalse(Self.fixture.prompts.isEmpty)
        for c in Self.fixture.prompts {
            guard let kind = ViewWords.Prompt(rawValue: c.kind) else {
                XCTFail("no prompt to \(c.kind)")
                continue
            }
            XCTAssertEqual(ViewWords.prompt(kind, name: c.name, path: c.path, problems: c.problems), c.prompt, "\(c.kind) for \(c.name)")
        }
    }

    /// Each note is shown in its view until it is switched to plain here,
    /// and the choice is kept on the device, by where the note is.
    @MainActor
    func testANoteShownPlainStaysSoOnThisDeviceAlone() {
        let defaults = UserDefaults(suiteName: "doklin-test-\(UUID().uuidString)")!
        let choice = ViewChoice(defaults: defaults)
        XCTAssertFalse(choice.showsPlain("/w/Library/Plan.md"), "shown in its view until switched")
        choice.show("/w/Library/Plan.md", plain: true)
        XCTAssertTrue(choice.showsPlain("/w/Library/Plan.md"))
        XCTAssertFalse(choice.showsPlain("/other/Library/Plan.md"), "another workspace's note of that name is another note")
        XCTAssertTrue(ViewChoice(defaults: defaults).showsPlain("/w/Library/Plan.md"), "kept on the device")
        choice.show("/w/Library/Plan.md", plain: false)
        XCTAssertFalse(ViewChoice(defaults: defaults).showsPlain("/w/Library/Plan.md"), "and switched back")
    }

    /// A note's view is read with it, a change of its view file is the
    /// note's to hear of, and Remove takes the file away and keeps the note.
    @MainActor
    func testANotesViewIsReadHeardOfAndRemoved() async throws {
        let root = FileManager.default.temporaryDirectory.appendingPathComponent("doklin-views-\(UUID().uuidString)")
        try FileManager.default.createDirectory(at: root, withIntermediateDirectories: true)
        defer { try? FileManager.default.removeItem(at: root) }
        let device = Workspaces(remembered: UserDefaults(suiteName: "doklin-test-\(UUID().uuidString)")!)
        let workspace = device.workspace(root.path)
        let view = "<view v=\"1\">\n<style>.note { gap: 8px; }</style>\n</view>\n"
        try FileManager.default.createDirectory(at: workspace.files.url("Plans"), withIntermediateDirectories: true)
        try workspace.files.write("Plans/Launch.md", Data("# Launch\n".utf8))
        try workspace.files.write("Plans/Launch.view", Data(view.utf8))
        try workspace.files.write("Plans/Other.md", Data("# Other\n".utf8))

        let note = DocumentModel(workspace: workspace, path: "Plans/Launch.md")
        note.load()
        XCTAssertEqual(note.view, view, "read with the note")
        let other = DocumentModel(workspace: workspace, path: "Plans/Other.md")
        other.load()
        XCTAssertNil(other.view, "a note with none has none")

        XCTAssertTrue(note.isAffected(by: ["plans/launch.view"]), "its view file changing is the note's")
        XCTAssertFalse(note.isAffected(by: ["plans/other.view", "plans/launch.views"]))

        // Written elsewhere while it is edited: read again, alone.
        let next = view.replacingOccurrences(of: "8px", with: "12px")
        try workspace.files.write("Plans/Launch.view", Data(next.utf8))
        note.readView()
        XCTAssertEqual(note.view, next)

        try await note.removeView()
        XCTAssertNil(note.view)
        XCTAssertFalse(workspace.files.exists("Plans/Launch.view"), "the view file goes")
        XCTAssertEqual(try workspace.files.text("Plans/Launch.md"), "# Launch\n", "the note stays as it is")
        XCTAssertTrue(workspace.lastChanged.contains("plans/launch.view"), "and every screen hears it went")
        try await note.removeView()
        XCTAssertNil(note.view, "a view already gone: nothing to do")
    }
}

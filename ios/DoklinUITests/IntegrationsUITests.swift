// Integrations, through the real screens against the harness worker: the
// list in Settings, Fireflies' own screen, and its account connected in the
// three steps, each doing what it says: a key Fireflies does not know
// refused in words, then one it knows; the folder; the webhook's address and
// secret, and the call that moves the screen on by itself. Then the meeting
// that call was about, opened as the note it became; the settings changed;
// and Fireflies disconnected, its note still here.

import XCTest

final class IntegrationsUITests: UITestCase {
    /// Fireflies' screen, from Settings.
    private func openFireflies() {
        setting("Integrations")
        expect(marked("integration-fireflies"), "Fireflies in the list").tap()
    }

    private func pasteKey(_ key: String) {
        expect(marked("integration-connect"), "Connect on Fireflies' screen").tap()
        expect(text(containing: "Step 1 of 3"), "the first step")
        type(key, into: expect(app.secureTextFields["integration-key"], "the key's field"))
        marked("integration-key-save").tap()
    }

    /// Wait for an element on screen to say `words`, as `format` reads it.
    private func waits(for element: XCUIElement, _ format: String, _ words: String, _ what: String, file: StaticString = #filePath, line: UInt = #line) {
        let met = XCTNSPredicateExpectation(predicate: NSPredicate(format: format, words), object: element)
        if XCTWaiter().wait(for: [met], timeout: 20) != .completed {
            record("never — \(what)")
            XCTFail("\(what) never happened: \(element.label)", file: file, line: line)
        }
    }

    func testFirefliesConnectedAMeetingArrivesAndDisconnected() throws {
        launchAndJoin()

        setting("Integrations")
        expect(text(containing: "what they make arrives in"), "what integrations are")
        record("integrations")
        expect(marked("integration-fireflies"), "Fireflies in the list").tap()
        expect(marked("integration-connect"), "Connect on Fireflies' screen")
        expect(text(containing: "Every meeting you organise, as a note"), "what Fireflies does here")
        XCTAssertFalse(marked("integration-disconnect").exists, "Disconnect, with nothing connected")
        record("Fireflies, not connected")

        // The key: one it does not know, then its own.
        pasteKey("not-a-key-it-knows")
        expect(marked("integration-problem"), "the key refused, and why")
        record("a key, refused")
        app.buttons["Cancel"].firstMatch.tap()
        expectGone(app.secureTextFields["integration-key"], "the steps, cancelled")
        pasteKey("harness-fireflies-key")

        // The folder offered, which nobody made yet, and only she opens.
        expect(text(containing: "Step 2 of 3"), "the second step")
        let offered = expect(marked("integration-folder-My files/Meetings"), "the folder offered first")
        XCTAssertTrue(offered.isSelected && offered.label.contains("Only you"), offered.label)
        record("the folder step")
        marked("integration-folder-save").tap()

        // The webhook: waiting, until Fireflies calls.
        expect(text(containing: "Step 3 of 3"), "the third step")
        let address = expect(marked("integration-url"), "the webhook's address")
        waits(for: address, "label CONTAINS %@", "/api/hooks/", "the address, from the domain")
        expect(marked("integration-waiting"), "waiting for the first call")
        record("the webhook step")
        try ask("meeting")
        expectGone(marked("integration-waiting"), "the steps, done by themselves", timeout: 45)
        let badge = expect(marked("integration-badge"), "Fireflies' badge")
        XCTAssertEqual(badge.label, "Connected")
        let meeting = expect(marked("integration-item"), "the meeting, among the recent ones")
        XCTAssertTrue(meeting.label.contains("Weekly sync"), meeting.label)
        record("Fireflies, connected")

        // The meeting's note, signed by nobody she can mention.
        meeting.tap()
        expect(text(containing: "The launch is on the 4th."), "the meeting, as a note", timeout: 60)
        record("a meeting's note")

        // Another folder, and private meetings too.
        openFireflies()
        expect(marked("integration-folder"), "the folder's row").tap()
        reveal(marked("integration-folder-Library/Projects"), "a folder of Library's").tap()
        let folder = expect(marked("integration-folder"), "the folder's row, back")
        waits(for: folder, "label CONTAINS %@", "Library / Projects", "the folder chosen")
        let toggle = app.switches["integration-private"].firstMatch
        tick(toggle)
        waits(for: toggle, "value == %@ AND enabled == true", "1", "private meetings, on")
        record("Fireflies, its settings changed")

        // Disconnected: Connect again, and the note is still here.
        reveal(marked("integration-disconnect"), "Disconnect").tap()
        answer("Disconnect")
        expect(marked("integration-connect"), "Connect, once it is disconnected")
        browse()
        reveal(marked("entry-Meetings"), "the folder the first call made, still under My files")
    }
}

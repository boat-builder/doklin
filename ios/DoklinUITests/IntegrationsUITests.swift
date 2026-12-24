// Integrations, through the real screens against the harness worker: the
// list in Settings, Fireflies' own screen, and its account connected in the
// three steps, each doing what it says: a key Fireflies does not know
// refused in words, then one it knows; the folder; the webhook's address and
// secret, and the call that moves the screen on by itself. Then the meeting
// that call was about, opened as the note it became; the settings changed;
// and Fireflies disconnected, its note still here. Then Granola, in its two:
// signed in to on its own page in iOS's sheet, which closes by itself once
// the domain has the account; the folder; and a meeting brought in by
// *Check now*. And over to its API key: no more checks, and a meeting Granola
// calls about.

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

    func testBothConnectedTheirMeetingsArriveAndDisconnected() throws {
        launchAndJoin()
        try fireflies()
        try granola()
    }

    private func fireflies() throws {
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

    private func granola() throws {
        setting("Integrations")
        expect(marked("integration-granola"), "Granola in the list").tap()
        expect(text(containing: "Every meeting you record"), "what Granola does here")
        marked("integration-connect").tap()
        expect(text(containing: "Step 1 of 2"), "the first step")
        record("Granola, to sign in to")
        marked("integration-sign-in").tap()

        // iOS asks whether the app may use the page; then Granola's own
        // (serve-worker.mjs's), and the domain's, which says whose Doklin
        // the meetings go to.
        // A tap as iOS's question comes up can do nothing, hence `tap(_:_:for:_:)`.
        let asked = expect(XCUIApplication(bundleIdentifier: "com.apple.springboard").buttons["Continue"], "iOS asking about the page")
        tap(asked, "iOS's Continue", for: app.webViews.links["Allow"].firstMatch, "Granola's page").tap()
        expect(app.webViews.buttons["Connect"].firstMatch, "the domain's page after it")
        record("the domain's page, over the app")
        app.webViews.buttons["Connect"].firstMatch.tap()
        expect(text(containing: "Step 2 of 2"), "the second step, once the page closed by itself")
        XCTAssertTrue(marked("integration-folder-My files/Meetings").isSelected, "the folder offered first")
        marked("integration-folder-save").tap()
        expectGone(marked("integration-folder-save"), "the steps, done", timeout: 45)
        XCTAssertEqual(expect(marked("integration-badge"), "Granola's badge").label, "Connected")

        // A meeting Granola has written up since: here once it is asked.
        try ask("granolaHas?title=Pricing")
        reveal(marked("integration-check"), "Check now").tap()
        let meeting = reveal(marked("integration-item"), "the meeting, among the recent ones")
        XCTAssertTrue(meeting.label.contains("Pricing"), meeting.label)
        record("Granola, connected")

        // Only the meetings of one of the folders there.
        reveal(marked("integration-only"), "Granola's folders").tap()
        expect(marked("integration-only-Sales"), "a folder there").tap()
        waits(for: marked("integration-only-Sales"), "selected == true AND label CONTAINS %@", "Sales", "the folder, chosen")
        record("Granola's folders")
        back()
        waits(for: expect(marked("integration-only"), "the folders' row, back"), "label CONTAINS %@", "Sales", "the folder in its row")

        // Over to an API key, all meetings again: there is nothing to check
        // and no webhook to add, and what Granola calls about is here.
        marked("integration-only").tap()
        expect(marked("integration-only-all"), "all meetings").tap()
        waits(for: marked("integration-only-all"), "selected == true AND label CONTAINS %@", "All meetings", "all meetings, chosen")
        back()
        reveal(marked("integration-use-key"), "an API key instead").tap()
        type("harness-granola-key", into: expect(app.secureTextFields["integration-key"], "the key's field"))
        record("Granola, a key to go over to")
        marked("integration-key-save").tap()
        let webhook = reveal(marked("integration-webhook"), "the webhook the key made")
        XCTAssertTrue(webhook.label.contains("Doklin made it"), webhook.label)
        XCTAssertFalse(marked("integration-use-key").exists, "a key offered, with one given")
        XCTAssertFalse(marked("integration-check").exists, "Check now, with a key")
        record("Granola, with a key")
        // The screen stays up: what arrives is there by itself.
        let newest = reveal(marked("integration-item"), "the newest of the recent ones")
        try ask("granolaCalls?title=Budget")
        waits(for: newest, "label CONTAINS %@", "Budget", "the meeting Granola called about", timeout: 60)

        reveal(marked("integration-disconnect"), "Disconnect").tap()
        answer("Disconnect")
        expect(marked("integration-connect"), "Connect, once it is disconnected")
    }
}

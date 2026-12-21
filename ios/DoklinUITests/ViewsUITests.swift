// A note with a custom view (docs/views.md), driven in a simulator against
// the harness worker (`node verify-harness/drive-ios.mjs --app`). An agent
// left the note and its view on another device: here it is read drawn in
// its view, in the editor's page, a tab tapped; shown plain on this iPhone
// and in its view again; edited there in place. Then what sync does with a
// view, as with any of a note's files: no row of its own, removed and
// brought back with its note from Recently deleted, carried along by a
// rename and a move. Last, the view removed: the note reads plain.

import XCTest

final class ViewsUITests: UITestCase {
    /// The words of the menus and the question, as the app has them
    /// (`ViewWords`, DoklinKit).
    private let showPlain = "Show the plain note"
    private let showView = "Show the note\u{2019}s view"
    private let removeView = "Remove the view\u{2026}"
    private let removeTitle = "Remove this note\u{2019}s view?"

    /// The note in the editor's page, as it reads drawn in its view.
    private var page: XCUIElement { marked("note-page") }

    /// Words of the note drawn in the page.
    private func drawn(_ words: String) -> XCUIElement {
        app.webViews.staticTexts[words]
    }

    /// An item of More, the menu in the bar under the note. A tap made as
    /// the screen settles can be lost: tap again until it is offered.
    private func more(_ item: String, _ what: String, file: StaticString = #filePath, line: UInt = #line) {
        let offered = app.buttons[item]
        for _ in 0..<3 where !offered.exists {
            marked("more").tap()
            if offered.waitForExistence(timeout: 3) { break }
        }
        expect(offered, what, file: file, line: line).tap()
    }

    /// An item of a row's menu in the tree, held for.
    private func choose(_ item: String, on row: XCUIElement, _ what: String, file: StaticString = #filePath, line: UInt = #line) {
        let offered = app.buttons[item]
        for _ in 0..<4 where !offered.exists {
            row.press(forDuration: 1.2)
            if offered.waitForExistence(timeout: 3) { break }
        }
        expect(offered, what, file: file, line: line).tap()
    }

    /// The note, opened from the tree: read drawn in its view, its first
    /// tab shown.
    private func openInItsView(_ row: XCUIElement, _ what: String, file: StaticString = #filePath, line: UInt = #line) {
        reveal(row, what, file: file, line: line).tap()
        expect(page, "\(what), read in its view", file: file, line: line)
        expect(drawn("Freeze the build."), "\(what): its first tab's words, drawn", file: file, line: line)
    }

    func testANoteReadInItsViewEditedThereAndItsViewRemoved() throws {
        try ask("viewed?name=Launch week")
        launchAndJoin()

        // One row: the note. Its view is not a file of the tree.
        let note = reveal(marked("entry-Launch week"), "the note with a view, under Library")
        XCTAssertFalse(marked("entry-Launch week.view").exists, "the note's view has a row of its own")
        record("a note with a view, in the tree")

        // Read in its view: the first tab's words, not the second's.
        openInItsView(note, "the note")
        XCTAssertFalse(drawn("Ship it.").exists, "the second tab's words, shown before it is picked")
        record("a note read in its view")

        // A tab tapped shows its words, and no keyboard comes up.
        drawn("Friday").tap()
        expect(drawn("Ship it."), "the second tab's words, once it is tapped")
        expectGone(drawn("Freeze the build."), "the first tab's words, once the second is tapped")
        XCTAssertEqual(app.keyboards.count, 0, "a keyboard, for a tab tapped in a note that is read")
        record("a tab picked")

        // The plain note on this iPhone: the reader, with every word.
        more(showPlain, "the switch to the plain note, in More")
        expectGone(page, "the page, once the plain note is asked for")
        expect(app.staticTexts["Freeze the build."], "the plain note's first tab's words")
        expect(app.staticTexts["Ship it."], "the plain note's second tab's words")
        record("the plain note")

        // In its view again, and edited there: what is typed is in the note,
        // and Done reads it in its view again.
        more(showView, "the switch to the view, in More")
        expect(page, "the note, in its view again")
        expect(drawn("We ship on Friday."), "the note's first line, drawn again")
        let editor = editAtTheEnd()
        editor.typeText("\nOn time.")
        record("the note edited in its view")
        marked("done").tap()
        expect(page, "the note, read in its view after Done")
        expect(drawn("On time."), "the typed line, in the tab it was typed in")
        record("edited in its view, read again")
        back()

        // Removed here: one row under Recently deleted, which brings the
        // note back with its view.
        let row = reveal(marked("entry-Launch week"), "the note, in the tree again")
        swipe(row, for: app.buttons["Remove"], "Remove, under the swipe").tap()
        answer("Remove")
        expectGone(marked("entry-Launch week"), "the removed note, in the tree")
        setting("Recently deleted")
        expect(marked("deleted-Launch week"), "the removed note under Recently deleted")
        XCTAssertFalse(marked("deleted-Launch week.view").exists, "the note's view is a row of its own under Recently deleted")
        record("a note with a view, recently deleted")
        tap(marked("restore-Launch week"), "Restore, on the note", for: text(containing: "Launch week is back."), "the toast saying so")
        browse()
        openInItsView(marked("entry-Launch week"), "the note brought back")
        back()

        // Renamed, then moved into Projects: its view goes along each time,
        // here and on the domain.
        choose("Rename", on: reveal(marked("entry-Launch week"), "the note, to rename"), "Rename, on the note")
        let name = expect(app.alerts.textFields.firstMatch, "the new name's field")
        type(String(repeating: XCUIKeyboardKey.delete.rawValue, count: 12) + "Launch days", into: name)
        answerAlert("Rename", with: "Rename")
        let renamed = reveal(marked("entry-Launch days"), "the note, renamed")
        XCTAssertFalse(marked("entry-Launch days.view").exists, "the renamed note's view has a row of its own")
        try ask("held?path=Launch%20days.view")
        openInItsView(renamed, "the renamed note")
        back()

        swipe(reveal(marked("entry-Launch days"), "the renamed note, to move"), for: app.buttons["Move"], "Move, under the swipe").tap()
        expect(marked("move-to-Library/Projects"), "Projects, to move the note into").tap()
        try ask("held?path=Projects/Launch%20days.view")
        let moved = marked("entry-Launch days")
        if !moved.waitForExistence(timeout: 3) { reveal(marked("entry-Projects"), "the Projects folder").tap() }
        openInItsView(moved, "the moved note")
        record("renamed and moved, in its view still")

        // The view removed, asked first: the note reads plain, with every word.
        more(removeView, "Remove the view, in More")
        answerAlert(removeTitle, with: "Remove view")
        expect(text(containing: "View removed."), "the toast saying so")
        expectGone(page, "the page, once the view is removed")
        expect(app.staticTexts["Ship it."], "every tab's words, in the plain note")
        expect(app.staticTexts["On time."], "the typed line, in the plain note")
        record("the view removed")
        more("Copy a prompt for a view", "the prompt to make a view, for a note with none")
        expect(text(containing: "Prompt copied."), "the toast saying so")
        XCTAssertFalse(page.exists, "the page, for a note with no view")
        back()

        removeFromThisDevice()
        expect(marked("line"), "the first screen after removing the workspace")
    }
}

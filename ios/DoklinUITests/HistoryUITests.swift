// The history screens, driven in a simulator against the harness worker
// (`node verify-harness/drive-ios.mjs --app`): a note's versions — opened
// from the line under its title, one named, one read with what putting it
// back would change, restored, undone — the workspace's moments — restore
// one, undo — and a note removed and brought back from Recently deleted.

import XCTest

final class HistoryUITests: UITestCase {
    /// Anything on screen whose words hold `words`: a row of a list as well
    /// as a text.
    private func anything(containing words: String) -> XCUIElement {
        app.descendants(matching: .any).matching(NSPredicate(format: "label CONTAINS[c] %@", words)).firstMatch
    }

    /// The toast's Undo, which takes the toast away as it runs. A tap on it
    /// can be lost: the toast stays as it was, with nothing undone. Tap
    /// again while Undo is still offered.
    private func undo(file: StaticString = #filePath, line: UInt = #line) {
        let button = expect(app.buttons["Undo"], "Undo, in the toast", file: file, line: line)
        for _ in 0..<3 where button.exists {
            button.tap()
            _ = button.waitForNonExistence(timeout: 5)
        }
    }

    func testANotesVersionsTheWorkspacesMomentsAndWhatWasDeleted() throws {
        launchAndJoin()

        // An edit made here, so the note has a version before it and one after.
        reveal(marked("entry-Scratch"), "the Scratch note").tap()
        expect(app.staticTexts["Scratch"], "Scratch's heading")
        let editor = editAtTheEnd()
        editor.typeText("\nA line for history.")
        marked("done").tap()
        expect(app.staticTexts["A line for history."], "the line, saved")

        // The line under the title says who edited it last, and leads to its
        // versions: the newest is the note now, the one before it is from
        // before the edit.
        let last = expect(marked("last-edit"), "the line under the title")
        XCTAssertTrue(last.label.contains("You"), last.label)
        record("who edited it last")
        last.tap()
        let versions = app.buttons.matching(identifier: "version-row")
        expect(versions.element(boundBy: 1), "a second version")
        XCTAssertTrue(versions.element(boundBy: 0).label.contains("Now"), versions.element(boundBy: 0).label)
        expect(text(containing: "Restoring never removes a version"), "the list's promise")
        record("a note's versions")

        // Named, it is kept for good, and its name leads its row.
        swipe(versions.element(boundBy: 1), for: app.buttons["Name"], "Name, under the swipe").tap()
        expect(app.alerts.textFields.firstMatch, "the name's field").typeText("Before the line")
        app.alerts.buttons["Save"].tap()
        expect(anything(containing: "Before the line"), "the name, on its row")
        record("a version, named")

        // The older one, read as the note reads, with the line a restore
        // would take away marked in it.
        versions.element(boundBy: 1).tap()
        expect(text(containing: "“Before the line”"), "the version's banner")
        expect(app.staticTexts["Not public."], "what the note said then")
        expect(marked("version-legend"), "what the marks mean")
        expect(app.staticTexts["A line for history."], "the line, marked as going away")
        record("an old version, with what changed")
        app.buttons["More"].tap()
        expect(app.buttons["Hide changes"], "Hide changes in the menu").tap()
        expectGone(app.staticTexts["A line for history."], "the line, with the changes hidden")
        record("an old version, as it was")

        // Restoring it: back on the note, which says what it said then.
        marked("restore-version").tap()
        expect(app.staticTexts["Not public."], "the note after the restore")
        expectGone(app.staticTexts["A line for history."], "the line, after the restore")
        expect(text(containing: "is still in the history."), "the restore's toast")
        record("restored")

        // Undo puts back what it said before.
        undo()
        expect(app.staticTexts["A line for history."], "the line, back after Undo")
        record("undone")
        back()

        // The workspace's history opens on Library's moments; the first,
        // from joining, would put Scratch back as it was.
        setting("Workspace history")
        expect(app.navigationBars["Library history"], "Library's history, first")
        let moments = app.buttons.matching(identifier: "moment-row")
        expect(moments.element(boundBy: 1), "a second moment")
        XCTAssertGreaterThanOrEqual(moments.count, 2)
        record("the workspace's history")
        moments.element(boundBy: moments.count - 1).tap()
        expect(anything(containing: "Scratch.md"), "Scratch among what restoring that moment changes")
        expect(text(containing: "If you restore"), "the plan's heading")
        record("a moment")
        marked("restore-all").tap()
        expect(text(containing: "Write 1 file"), "the restore's question, in counts")
        record("restoring a moment, asked")
        answer("Cancel")

        // Restored, Scratch is as it was when this iPhone joined; the
        // toast's Undo puts the line back.
        marked("restore-all").tap()
        expect(text(containing: "Write 1 file"), "the restore's question, asked again")
        answer("Restore")
        expect(text(containing: "Restored — 1 file written."), "the moment restore's toast")
        record("a moment restored")
        undo()
        expectGone(text(containing: "Restored — 1 file written."), "the moment restore's toast, after Undo")
        browse()
        reveal(marked("entry-Scratch"), "the Scratch note, after the moment's undo").tap()
        expect(app.staticTexts["A line for history."], "the line, back after the moment's Undo")
        back()

        // A note removed here is under Recently deleted, as one row with its
        // comments, and comes back to its folder. The tree is longer than a
        // screen, and finding Scratch left this row under the navigation bar.
        let comments = reveal(marked("entry-Comments"), "the Comments note")
        swipe(comments, for: app.buttons["Remove"], "Remove, under the swipe").tap()
        answer("Remove")
        expectGone(marked("entry-Comments"), "the removed note, in the folder")
        setting("Recently deleted")
        expect(marked("deleted-Comments"), "the removed note under Recently deleted")
        XCTAssertFalse(marked("deleted-Comments.meta.jsonl").exists, "the note's comments are a row of their own")
        record("recently deleted")
        tap(marked("restore-Comments"), "Restore, on Comments", for: text(containing: "Comments is back."), "the toast saying so")
        expectGone(marked("deleted-Comments"), "the note, under Recently deleted once it is back")
        record("brought back")
        browse()
        expect(marked("entry-Comments"), "the note, back in its folder")
        record("back in the folder")

        removeFromThisDevice()
        expect(marked("line"), "the first screen after removing the workspace")
    }
}

// Tables on an iPhone, driven in a simulator (UITestCase.swift).
//
// Read, in the seed's Sizes note (cloud-worker/test/seed.mjs): the widths a
// table's columns were saved with, its header row held under the bar while
// its rows go by, a wide table's first column held while the others go by,
// a table on a screen of its own, turned and pinched, and a cell pressed
// for its copies. Then made, in a note of its own: a table put in from the
// panel that turns a block into another, filled from the bar over the
// keyboard, a column moved from the panel in the keyboard's place, and the
// keyboard asked back.

import XCTest

final class TablesUITests: UITestCase {
    func testATableReadAndATableMade() throws {
        launchAndJoin()

        /* ---------- Read ---------- */
        reveal(marked("entry-Sizes"), "the Sizes note").tap()
        let name = expect(app.staticTexts["Name"], "the first table's header row")
        // Where the note's text starts across the screen.
        let title = marked("title")
        let margin = title.frame.minX
        XCTAssertEqual(name.frame.width, 260, accuracy: 0.5, "the first column, as wide as it was saved")
        record("a table, read")

        drag(by: CGVector(dx: 0, dy: -300))
        drag(by: CGVector(dx: 0, dy: -300))
        XCTAssertTrue(name.isHittable, "the header row, in view with its table's rows going by")
        XCTAssertEqual(name.frame.minY, roof, accuracy: 2, "the header row, held under the bar")
        record("a long table, its header row held")

        // Its rows pulled sideways take the held header row with them.
        let place = app.staticTexts["Location"]
        sideways(at: roof + 200, until: place)
        XCTAssertTrue(place.exists && place.isHittable, "the last column's header, gone sideways with the rows under it")
        XCTAssertEqual(place.frame.width, 140, accuracy: 0.5, "the last column, as wide as it was saved")
        XCTAssertEqual(place.frame.minY, roof, accuracy: 2, "the header row, still held under the bar")
        record("a long table, pulled sideways under its held header row")

        // The first of that name: while the table has a screen of its own
        // its header row is there too.
        let quarter = reveal(
            app.staticTexts.matching(NSPredicate(format: "label == %@", "Quarter")).firstMatch, "the wide table's header row"
        )
        // Up from the screen's foot, where the bar with Edit lies over its
        // rows: a finger pulls a table by rows it can see.
        for _ in 0..<4 where quarter.frame.minY > app.frame.height * 0.45 {
            drag(by: CGVector(dx: 0, dy: -250))
        }
        let left = quarter.frame.minX
        let end = app.staticTexts["What happened"]
        sideways(at: quarter.frame.maxY + 70, until: end)
        XCTAssertTrue(end.exists && end.isHittable, "the wide table's last column, scrolled to")
        XCTAssertTrue(quarter.isHittable, "the first column's header, in view with the others gone by")
        XCTAssertEqual(quarter.frame.minX, left, accuracy: 2, "the first column, held where it was")
        record("a wide table, its first column held")

        // Pulled back the other way it is the table that moves: the screen
        // stays, though a swipe to the right on it goes back.
        let pull = app.coordinate(withNormalizedOffset: .zero).withOffset(CGVector(dx: app.frame.width * 0.45, dy: quarter.frame.maxY + 70))
        pull.press(forDuration: 0.05, thenDragTo: pull.withOffset(CGVector(dx: app.frame.width * 0.4, dy: 0)), withVelocity: .fast, thenHoldForDuration: 0)
        XCTAssertTrue(quarter.exists && quarter.isHittable, "the note, still open after its table is pulled to the right")
        XCTAssertFalse(end.exists && end.isHittable, "the wide table's last column, gone by again")

        let fullScreen = try XCTUnwrap(inFront(app.buttons.matching(identifier: "table-full-screen")), "the full screen button on the table in view")
        fullScreen.tap()
        expect(marked("table-close"), "the table on a screen of its own")
        addTeardownBlock { XCUIDevice.shared.orientation = .portrait }
        XCUIDevice.shared.orientation = .landscapeLeft
        expect(marked("table-close"), "Close, with the iPhone on its side")
        // The note is under this screen: what is in front is what can be touched.
        let head = try XCTUnwrap(
            inFront(app.staticTexts.matching(NSPredicate(format: "label == %@", "Quarter"))), "the header row on the table's own screen"
        )
        let rows = try XCTUnwrap(inFront(app.scrollViews.matching(identifier: "table-rows")), "the rows on the table's own screen")
        let before = head.frame.width
        record("a table on a screen of its own, the iPhone on its side")
        rows.pinch(withScale: 1.6, velocity: 1.5)
        XCTAssertGreaterThan(head.frame.width, before + 1, "the table, larger after a pinch")
        record("a table on a screen of its own, pinched larger")

        // Closed with the iPhone still on its side: the note was turned
        // under that screen. It stands where a touch leaves it, and upright
        // again where it stood before.
        marked("table-close").tap()
        XCTAssertTrue(marked("table-close").waitForNonExistence(timeout: 10), "the table's own screen, closed")
        let turned = title.frame.minX
        drag(by: CGVector(dx: 0, dy: -20))
        drag(by: CGVector(dx: 0, dy: 20))
        XCTAssertEqual(title.frame.minX, turned, accuracy: 0.5, "the note on its side, not moved across the screen by a touch")
        record("the note again, the iPhone on its side")
        XCUIDevice.shared.orientation = .portrait
        for _ in 0..<40 where app.frame.width > app.frame.height {
            Thread.sleep(forTimeInterval: 0.25)
        }
        XCTAssertEqual(title.frame.minX, margin, accuracy: 0.5, "the note upright again, where it was across the screen")
        // iOS 26 does not always bring a turned note back to its place.
        reveal(quarter, "the wide table again")
        for _ in 0..<4 where quarter.frame.minY > app.frame.height * 0.45 {
            drag(by: CGVector(dx: 0, dy: -250))
        }

        let cell = app.coordinate(withNormalizedOffset: .zero).withOffset(CGVector(dx: quarter.frame.midX, dy: quarter.frame.maxY + 70))
        cell.press(forDuration: 1.2)
        expect(app.buttons["Copy cell"], "Copy cell, in a cell's menu")
        expect(app.buttons["Copy row"], "Copy row, in a cell's menu")
        record("a cell's menu")
        expect(app.buttons["Copy table"], "Copy table, in a cell's menu").tap()
        XCTAssertTrue(app.buttons["Copy cell"].waitForNonExistence(timeout: 10), "the menu, away after a copy")

        cell.doubleTap()
        expect(text(containing: "other devices see it view-only"), "the editor, after a double tap on a cell")
        expect(app.webViews.textViews["Note"], "the note in the editor")
        record("a table in the editor")
        marked("done").tap()
        // Read again is the bar with Edit, wherever the note stands: iOS 26
        // does not always bring it back to its place from the editor either.
        expect(marked("edit"), "the note, read again")
        back()

        /* ---------- Made ---------- */

        browse()
        newNote(named: "Table try")
        let keyboard = app.keyboards.firstMatch
        marked("turn-into").tap()
        expect(marked("insert-table"), "Table, among what a block can be turned into").tap()
        expect(marked("table-next"), "the table's keys, in the bar over the keyboard")
        XCTAssertTrue(keyboard.waitForExistence(timeout: 10), "the keyboard, back once the table is in")

        // Three by three, the caret in its first cell: filled a cell at a
        // time with the bar's Next.
        app.typeText("Fruit")
        marked("table-next").tap()
        app.typeText("Shade")
        marked("table-next").tap()
        marked("table-next").tap()
        app.typeText("Apple")
        marked("table-next").tap()
        app.typeText("Red")
        record("a table, typed into")

        // More: the table's panel in the keyboard's place, about the column
        // the caret is in.
        marked("table-more").tap()
        expect(marked("table-panel"), "the table's panel")
        XCTAssertTrue(keyboard.waitForNonExistence(timeout: 10), "the keyboard, away while the panel is up")
        XCTAssertEqual(expect(marked("table-panel-title"), "what the panel is about").label, "Shade column")
        record("the table's panel")
        expect(marked("table-move-left"), "Move left, in the panel").tap()

        // A colour for the column, from the panel: its swatch is the one
        // shown as chosen once the page has given the column the colour.
        expect(marked("table-tint-yellow"), "Yellow, among the column's colours").tap()
        let chosen = XCTNSPredicateExpectation(predicate: NSPredicate(format: "isSelected == true"), object: marked("table-tint-yellow"))
        XCTAssertEqual(XCTWaiter.wait(for: [chosen], timeout: 10), .completed, "Yellow, shown as the column's colour")
        record("a column coloured from the panel")

        // Show keyboard: the panel goes, and the caret is in the cell it was about.
        expect(marked("show-keyboard"), "Show keyboard, in the bar").tap()
        XCTAssertTrue(keyboard.waitForExistence(timeout: 10), "the keyboard, back in the panel's place")
        XCTAssertTrue(marked("table-panel").waitForNonExistence(timeout: 10), "the panel, away once the keyboard is back")
        app.typeText("dish")
        record("a column moved, and the keyboard back")
        marked("done").tap()

        // Read: the columns in the order they were left.
        let shade = expect(app.staticTexts["Shade"], "the new table, read")
        let fruit = expect(app.staticTexts["Fruit"], "its other header")
        XCTAssertLessThan(shade.frame.minX, fruit.frame.minX, "the column that was moved left, left of the other")
        expect(app.staticTexts["Reddish"], "what was typed once the keyboard was back, in the cell the panel was about")
        record("the new table, read")
        back()
        expect(marked("entry-Table try"), "the new note in the tree, under Library")

        removeFromThisDevice()
        expect(marked("line"), "the first screen after removing the workspace")
    }

    /// Move what the screen shows by a finger's drag from its lower middle,
    /// with no fling after it: what is under the finger ends where the
    /// finger does.
    /// Of the elements a query finds, the one in front: the last that can
    /// be touched.
    private func inFront(_ query: XCUIElementQuery) -> XCUIElement? {
        _ = query.firstMatch.waitForExistence(timeout: 10)
        return query.allElementsBoundByIndex.last { $0.isHittable }
    }

    /// The note pulled by a finger that stops before it lifts: it stays
    /// where it was let go.
    private func drag(by offset: CGVector) {
        let from = app.coordinate(withNormalizedOffset: CGVector(dx: 0.5, dy: 0.75))
        from.press(forDuration: 0.1, thenDragTo: from.withOffset(offset), withVelocity: .slow, thenHoldForDuration: 0.4)
    }

    /// The table that has rows `down` the screen flicked leftwards, until
    /// something of it is in reach.
    private func sideways(at down: CGFloat, until element: XCUIElement) {
        let from = app.coordinate(withNormalizedOffset: .zero).withOffset(CGVector(dx: app.frame.width * 0.85, dy: down))
        for _ in 0..<12 where !(element.exists && element.isHittable) {
            from.press(forDuration: 0.05, thenDragTo: from.withOffset(CGVector(dx: -app.frame.width * 0.7, dy: 0)), withVelocity: .fast, thenHoldForDuration: 0)
        }
    }
}

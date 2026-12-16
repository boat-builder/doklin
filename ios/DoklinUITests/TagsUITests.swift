// Tags, driven through the real screens against the harness worker (`node
// verify-harness/drive-ios.mjs --app`): a note's first tag made from its
// More menu, with what its values mean; its chip set to another value;
// Settings' Tags, which lists the tag, and that value renamed there, which
// changes the note to match; the note found by its tag in Search; and a
// tag that takes a day, made from the note, shown as "Dec 16" and set to
// tomorrow from its chip; a tag that takes a person, made from the note
// for nobody yet, then set to the person at this iPhone from Tag; the
// note's Info, saying when it was made and last edited and by whom; Edited
// by switched on in Settings and shown on the note as a chip nobody sets;
// and the note found by when it was edited, the results in the order it
// was made.

import XCTest

final class TagsUITests: UITestCase {
    func testTagsOnANote() throws {
        launchAndJoin()

        // A note with no tags: the first is made from More, and the note
        // gets the first of its values.
        reveal(marked("entry-Ideas"), "the Ideas note").tap()
        expect(text(containing: "A teleporter, or a jetpack."), "the note's text")
        marked("more").tap()
        expect(app.buttons["Add tag"], "Add tag in More").tap()
        expect(app.buttons["New tag…"], "New tag… under Add tag").tap()
        type("Status", into: expect(marked("tag-name"), "the new tag's name field"))
        type("Todo\nDoing\nDone", into: expect(marked("tag-values"), "the new tag's values"))
        type("Where a piece of work is.", into: expect(marked("tag-desc"), "what the values mean"))
        record("a tag, being made")
        marked("tag-create").tap()
        expect(app.buttons["Status, Todo"], "the note's chip, with the first value")
        record("a tag, made")

        // The chip's menu: another value.
        app.buttons["Status, Todo"].tap()
        expect(app.buttons["Doing"], "Doing in the chip's menu").tap()
        expect(app.buttons["Status, Doing"], "the chip, with the value picked")
        record("a tag, set")
        back()

        // Settings' Tags lists it, with what its values mean; a value
        // renamed there changes the note that has it.
        setting("Tags")
        let row = expect(marked("tags-edit-Status"), "Status in Settings' Tags")
        XCTAssertTrue(row.label.contains("Where a piece of work is."), "what Status's values mean, in \(row.label)")
        record("the workspace's tags")
        row.tap()
        let doing = expect(marked("tag-value-1"), "Doing's field")
        focus(doing, at: CGVector(dx: 0.95, dy: 0.5))
        doing.typeText(String(repeating: XCUIKeyboardKey.delete.rawValue, count: 5) + "Underway")
        expect(marked("tag-edit-effect"), "what the rename changes")
        record("a value, being renamed")
        marked("tag-save").tap()
        expect(text(containing: "One note changed to match."), "the note the rename changed", timeout: 60)
        expect(app.buttons.matching(NSPredicate(format: "label CONTAINS %@", "Underway")).firstMatch, "the renamed value in the list")
        browse()
        reveal(marked("entry-Ideas"), "the Ideas note").tap()
        expect(app.buttons["Status, Underway"], "the note's chip, renamed with the list")
        record("a note, renamed to match")

        // Search finds it by its tag.
        tab("Search")
        type("status:underway", into: expect(app.searchFields.firstMatch, "the search field"))
        expect(marked("result-Ideas"), "the note, found by its tag")
        record("search, by a tag")

        // A tag that takes a day: made from the note, which gets today.
        browse()
        reveal(marked("entry-Ideas"), "the Ideas note").tap()
        expect(marked("tag-add"), "Tag beside the chips").tap()
        expect(app.buttons["New tag…"], "New tag… under Tag").tap()
        // Return puts the keyboard away: Create, further down, lies under it.
        type("Due\n", into: expect(marked("tag-name"), "the new tag's name field"))
        expect(app.buttons["A day"], "A day, for what it takes").tap()
        XCTAssertFalse(marked("tag-values").exists, "a tag that takes a day has no values")
        record("a date tag, being made")
        marked("tag-create").tap()
        let short = DateFormatter()
        short.locale = Locale(identifier: "en_US_POSIX")
        short.dateFormat = "MMM d"
        let today = Date()
        let tomorrow = Calendar.current.date(byAdding: .day, value: 1, to: today)!
        expect(app.buttons["Due, \(short.string(from: today))"], "the note's chip, with today")
        app.buttons["Due, \(short.string(from: today))"].tap()
        expect(app.buttons["Tomorrow"], "Tomorrow in the chip's menu").tap()
        // Tomorrow is shown with its year when it is next year's.
        let sameYear = Calendar.current.component(.year, from: tomorrow) == Calendar.current.component(.year, from: today)
        let year = sameYear ? "" : ", \(Calendar.current.component(.year, from: tomorrow))"
        expect(app.buttons["Due, \(short.string(from: tomorrow))\(year)"], "the chip, with tomorrow")
        record("a date tag, set")

        // A tag that takes a person: made from the note for nobody yet,
        // then set from Tag to the person at this iPhone.
        expect(marked("tag-add"), "Tag beside the chips").tap()
        expect(app.buttons["New tag…"], "New tag… under Tag").tap()
        type("Lead\n", into: expect(marked("tag-name"), "the new tag's name field"))
        expect(app.buttons["A person"], "A person, for what it takes").tap()
        XCTAssertFalse(marked("tag-values").exists, "a tag that takes a person has no values")
        record("a person tag, being made")
        marked("tag-create").tap()
        expect(marked("tag-add"), "Tag beside the chips").tap()
        expect(app.buttons["Lead"], "Lead under Tag, which the note lacks").tap()
        expect(app.buttons["Me"], "Me under Lead").tap()
        expect(app.buttons["Lead, Sherin"], "the chip, with the person at this iPhone")
        record("a person tag, set")

        // Info: when the note was made and last edited, and by whom.
        marked("more").tap()
        expect(app.buttons["Info"], "Info in More").tap()
        expect(marked("info-edited", where: "label CONTAINS %@", "by you"), "Info's Edited, by you")
        expect(marked("info-created", where: "NOT (label CONTAINS %@)", "Not recorded"), "Info's Created, with when")
        record("a note's info")
        expect(marked("info-done"), "Info's Done").tap()

        // Edited by, switched on in Settings' Tags: a chip on the note that
        // nobody sets.
        setting("Tags")
        tick(reveal(marked("tags-auto-editedBy"), "Show Edited by in Settings' Tags"))
        record("an automatic tag, switched on")
        browse()
        reveal(marked("entry-Ideas"), "the Ideas note").tap()
        expect(marked("tag-Edited by", where: "label == %@", "Edited by, you"), "the note's Edited by chip, saying you")
        record("an automatic tag, on a note")

        // Search finds it by when it was edited, and lists by when it was made.
        tab("Search")
        let field = expect(app.searchFields.firstMatch, "the search field")
        type(String(repeating: XCUIKeyboardKey.delete.rawValue, count: 30) + "edited:today", into: field)
        expect(marked("result-Ideas"), "the note, found by when it was edited")
        // The order is the last chip over the results: past an iPhone's
        // edge until the chips are scrolled.
        let order = expect(marked("search-order"), "the order menu")
        if !order.isHittable {
            app.scrollViews.containing(.button, identifier: "search-order").firstMatch.swipeLeft()
        }
        order.tap()
        expect(app.buttons["Oldest created"], "Oldest created in the order menu").tap()
        let found = expect(marked("result-Ideas"), "the note, in the order it was made")
        XCTAssertTrue(found.label.contains("Created"), "when it was made, in \(found.label)")
        record("search, by an automatic tag")
    }

    /// What has `identifier` once its label is as `format` says: facts
    /// arrive a moment after what shows them.
    private func marked(_ identifier: String, where format: String, _ words: String) -> XCUIElement {
        app.descendants(matching: .any).matching(NSPredicate(format: "identifier == %@ AND (\(format))", identifier, words)).firstMatch
    }
}

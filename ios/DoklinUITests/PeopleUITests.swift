// Who is in the workspace and how they got in, through the real screens
// against the harness worker: the people, an invite made, made again from
// their menu and withdrawn, a role given and taken back, this iPhone among
// Sherin's devices and a line for another, the worker's update with a token
// refused, an agent added, changed on its own screen and removed, who else
// is here, and sharing in place: a folder of My files shared with somebody,
// renamed, stopped, deleted for everyone and restored; a document shared on
// its own; a folder somebody else shares, found under Shared with me, copied
// and left; a shared folder deleted on another device while a note in it
// is open here; and a private library: made with somebody in it, its people
// changed, renamed, deleted and restored — and one left with nobody, which
// the superadmin is told of and takes over.

import XCTest

final class PeopleUITests: UITestCase {
    /// Words anywhere on screen, whatever their case (section headers are
    /// drawn in capitals).
    private func words(_ text: String) -> XCUIElement {
        app.staticTexts.matching(NSPredicate(format: "label CONTAINS[c] %@", text)).firstMatch
    }

    /// Open one of the workspace's settings.
    private func open(_ item: String) {
        setting(item)
    }

    /// Answer "are you sure" with the button that does it: in a sheet, or in
    /// a popover beside the button that asked — then the last of that name.
    private func confirm(_ label: String) {
        let inSheet = app.sheets.buttons[label]
        if inSheet.waitForExistence(timeout: 3) {
            inSheet.tap()
            return
        }
        let named = app.buttons.matching(NSPredicate(format: "label == %@", label))
        expect(named.element(boundBy: max(0, named.count - 1)), "\(label), to confirm").tap()
    }

    /// Wait for something to go.
    private func gone(_ element: XCUIElement, _ what: String, file: StaticString = #filePath, line: UInt = #line) {
        let going = XCTNSPredicateExpectation(predicate: NSPredicate(format: "exists == false"), object: element)
        if XCTWaiter().wait(for: [going], timeout: 20) != .completed {
            record("still there — \(what)")
            XCTFail("\(what) never went", file: file, line: line)
        }
    }

    /// Wait for something to be on screen, where a finger can reach it: as
    /// long as `expect` waits, since one look at the screen can take a slow
    /// runner most of ten seconds.
    private func inView(_ element: XCUIElement, _ what: String, file: StaticString = #filePath, line: UInt = #line) {
        let shown = XCTNSPredicateExpectation(predicate: NSPredicate(format: "exists == true AND hittable == true"), object: element)
        if XCTWaiter().wait(for: [shown], timeout: 30) != .completed {
            record("out of view — \(what)")
            XCTFail("\(what) is not in view", file: file, line: line)
        }
    }

    /// Long-press a row until its menu offers `item`, and choose it. What a
    /// row offers follows the domain — a folder just renamed is shared again
    /// once the engine has caught up — so a menu without it is shut, by a tap
    /// above it, and asked for again.
    private func choose(_ item: String, on row: XCUIElement, _ what: String, file: StaticString = #filePath, line: UInt = #line) {
        let offered = app.buttons[item]
        for _ in 0..<8 where !offered.exists {
            row.press(forDuration: 1.0)
            if offered.waitForExistence(timeout: 3) { break }
            for _ in 0..<4 where !row.isHittable {
                app.coordinate(withNormalizedOffset: CGVector(dx: 0.5, dy: 0.12)).tap()
                Thread.sleep(forTimeInterval: 1)
            }
            Thread.sleep(forTimeInterval: 3)
        }
        expect(offered, what, file: file, line: line).tap()
    }

    /// The plus on the My files heading, in reach: the heading is under
    /// Library's rows, further down than a screen shows.
    private func newInMyFiles() -> XCUIElement {
        reveal(marked("new-mine"), "New in My files, once the domain has said it is hers")
    }

    /// Choose something in the menu at the end of a person's line.
    private func pick(_ item: String, for email: String, file: StaticString = #filePath, line: UInt = #line) {
        let more = reveal(marked("person-more-\(email)"), "the menu on \(email)")
        let offered = app.buttons[item]
        // The list is drawn again as an answer lands, and a menu goes with it.
        for _ in 0..<3 where !offered.exists {
            more.tap()
            _ = offered.waitForExistence(timeout: 5)
        }
        expect(offered, "\(item) in the menu on \(email)", file: file, line: line).tap()
    }

    /// Make a folder in My files, from the plus on its heading.
    private func newFolderInMyFiles(_ name: String) -> XCUIElement {
        newInMyFiles().tap()
        expect(app.buttons["New folder"], "New folder in the menu").tap()
        // A field in an alert carries no mark of its own: it is the alert's one field.
        type(name, into: expect(app.alerts["New folder"].textFields.firstMatch, "the folder's name field"))
        answerAlert("New folder", with: "Create")
        return reveal(marked("entry-\(name)"), "the new folder, under My files")
    }

    /// Make a note in a folder, from its row's menu: it opens in the editor
    /// as Untitled with the caret in its title, and is named there. Answers
    /// the note's text.
    private func newNote(named name: String, in folder: XCUIElement, _ what: String) -> XCUIElement {
        choose("New note here", on: folder, what)
        expect(text(containing: "other devices see it view-only"), "the new note, open to edit")
        let title = expect(app.webViews.textViews["Title"], "the new note's title")
        title.tap()
        title.typeText(name + "\n")
        return expect(app.webViews.textViews["Note"], "the new note's text")
    }

    /// Share what the open Share sheet is about with Bea, and close it.
    private func shareWithBea(_ what: String) {
        expect(text(containing: "It stays where it is. The people you pick find it under Shared with me"), "what sharing \(what) does")
        tick(expect(marked("share-pick-bea@example.com"), "Bea, to pick"))
        record("\(what), being shared")
        marked("share-submit").tap()
        expect(words("2 people can open it"), "Sherin and Bea can open \(what)")
        expect(marked("share-member-Bea"), "Bea, whom \(what) is shared with")
        record("who can open \(what)")
        marked("share-close").tap()
    }

    /// Wait for a row, or the line that says who can open a note, to say
    /// `words`: one element, whose label is everything it shows.
    private func says(_ element: XCUIElement, _ words: String, _ what: String, timeout: TimeInterval = 60, file: StaticString = #filePath, line: UInt = #line) {
        until(what, timeout: timeout, { element.exists && (element.label.localizedCaseInsensitiveContains(words) || anything(saying: words)) }, file: file, line: line)
    }

    /// Whether anything on screen says `words`.
    private func anything(saying words: String) -> Bool {
        app.descendants(matching: .any).matching(NSPredicate(format: "label CONTAINS[c] %@", words)).count > 0
    }

    /// Wait for something to be so.
    private func until(_ what: String, timeout: TimeInterval = 60, _ met: () -> Bool, file: StaticString = #filePath, line: UInt = #line) {
        let deadline = Date().addingTimeInterval(timeout)
        while Date() < deadline {
            if met() { return }
            Thread.sleep(forTimeInterval: 1)
        }
        record("never — \(what)")
        XCTFail("\(what) never happened", file: file, line: line)
    }

    func testPeopleDevicesAgentsAndSharing() throws {
        launchAndJoin()

        // People: Sherin is the workspace's superadmin, and this iPhone is hers.
        open("People")
        let sherin = expect(marked("person-sherin@example.com"), "Sherin among the people")
        XCTAssertTrue(sherin.label.contains("Sherin") && sherin.label.contains("you") && sherin.label.contains("Superadmin"), sherin.label)
        XCTAssertFalse(marked("person-more-sherin@example.com").exists, "nothing to do with yourself here")
        record("people")

        // An invite: the line to send, once, then the code waits until it is withdrawn.
        marked("invite-open").tap()
        type("bea@example.com", into: expect(marked("invite-email"), "the invite's email field"))
        type("Bea", into: marked("invite-name"))
        record("an invite, filled in")
        marked("invite-send").tap()
        expect(text(containing: "doklin-invite http://localhost"), "the invite's line")
        expect(words("Send this line to Bea"), "whom the line is for")
        record("an invite's line")
        reveal(marked("once-done"), "Done under the code").tap()
        expect(words("Invited, not here yet"), "those who have not come, apart from those here")
        let bea = reveal(marked("person-bea@example.com"), "Bea, invited")
        says(bea, "the code runs out in", "Bea's code, waiting")

        // A new code, asked for in Bea's menu: it is shown at the top, and
        // the list goes there.
        pick("Make a new code…", for: "bea@example.com")
        expect(marked("invite-send"), "the invite, filled in again").tap()
        inView(marked("once-shown"), "the new code")
        expect(words("Send this line to Bea"), "whom the new line is for")
        record("a new code, scrolled into view")
        reveal(marked("once-done"), "Done under the new code").tap()
        pick("Withdraw the code…", for: "bea@example.com")
        confirm("Withdraw the code")
        says(bea, "no code is waiting", "Bea's code, withdrawn")

        // A role, given and taken back.
        pick("Make an owner…", for: "bea@example.com")
        record("asking whether to make Bea an owner")
        confirm("Make an owner")
        waits(for: bea, "label CONTAINS %@", "Owner", "Bea, an owner")
        record("Bea, an owner")
        pick("Make a member…", for: "bea@example.com")
        confirm("Make a member")
        waits(for: bea, "label CONTAINS %@", "Member", "Bea, a member again")
        back()

        // Devices: this iPhone, never offered for signing out — her Mac is —
        // the way back in, and a line for another.
        open("Devices")
        expect(marked("device-Sherin's MacBook Pro"), "her Mac among her devices")
        expect(app.descendants(matching: .any).matching(NSPredicate(format: "identifier BEGINSWITH %@ AND label CONTAINS %@", "device-", "this iPhone")).firstMatch, "this iPhone among her devices")
        record("devices")
        XCTAssertEqual(app.buttons.matching(NSPredicate(format: "label == %@", "Sign out")).count, 1, "only the Mac is offered for signing out, never this iPhone")
        expect(text(containing: "Recover with your Cloudflare account"), "the way back in, for the superadmin")
        marked("device-add").tap()
        expect(text(containing: "doklin-invite http://localhost"), "the line for another device")
        expect(text(containing: "It works once, for "), "how long the line lasts")
        record("a line for another device")
        reveal(marked("once-done"), "Done under the code").tap()
        expect(marked("device-add"), "Add a device, again")
        back()

        // The worker, the superadmin's to update: what the domain runs, and
        // Cloudflare connected once — a token Cloudflare won't place for it
        // is refused in words. (The harness reaches neither GitHub nor
        // Cloudflare.)
        open("Worker")
        let version = expect(marked("worker-version"), "what the worker runs")
        XCTAssertTrue(version.label.hasPrefix("v"), version.label)
        expect(words("be read from GitHub"), "no release to read from the harness")
        expect(words("Make the token on Cloudflare"), "the steps to a token")
        expect(words("tick Editor on the Workers row"), "made for the one worker the answer names")
        expect(words("Read on Account Analytics"), "and able to read the account's usage")
        type("harness-token-0123456789abcdef", into: reveal(app.secureTextFields["worker-token"], "the token's field"))
        record("a Cloudflare token, pasted")
        reveal(marked("worker-connect"), "Connect under the token").tap()
        expect(words("which account this token is for"), "the token refused, and why")
        record("a token Cloudflare won't place")
        back()

        // Cloudflare usage, the superadmin's and the owners': with Cloudflare
        // not connected (and out of the harness's reach), it says what comes
        // first.
        open("Cloudflare usage")
        expect(words("Cloudflare’s own counts for the whole account"), "what the counts are")
        expect(marked("usage-problem"), "why there are no counts yet")
        expect(words("Connect Cloudflare first"), "connecting Cloudflare comes first")
        record("Cloudflare usage, before Cloudflare is connected")
        back()

        // Agents: one added, which opens its own screen with its login, shown
        // once. What it may do is changed there, and its name; then, back on
        // the list, its line says so. Then it is removed.
        open("Agents")
        expect(marked("agents-empty"), "no agents yet")
        record("no agents yet")
        marked("agent-open").tap()
        type("Research bot\n", into: expect(marked("agent-name"), "the agent's name field"))
        record("an agent, being added")
        reveal(marked("agent-save"), "Add, under the form").tap()
        expect(text(containing: "doklin login http://localhost"), "the agent's login, on its screen")
        record("an agent's login")
        reveal(marked("once-done"), "Done under the code").tap()
        let publish = reveal(app.switches["agent-scope-publish"].firstMatch, "what it may do: publish")
        tick(publish)
        waits(for: publish, "value == %@", "1", "publishing, allowed")
        reveal(marked("agent-rename"), "Rename").tap()
        let named = expect(app.alerts.textFields.firstMatch, "the agent's name, to change")
        type(String(repeating: XCUIKeyboardKey.delete.rawValue, count: 12) + "Desk bot", into: named)
        answerAlert("Rename this agent", with: "Save")
        waits(for: reveal(marked("agent-remove"), "Remove, under the rest"), "label CONTAINS %@", "Desk bot", "the agent, renamed")
        record("an agent's own screen")
        back()
        let bot = expect(marked("agent-Desk bot"), "the agent among yours")
        XCTAssertTrue(bot.label.contains("Read, comment, edit, publish") && bot.label.contains("Login code waiting"), bot.label)
        record("agents")
        bot.tap()
        reveal(marked("agent-remove"), "Remove on the agent's screen").tap()
        confirm("Remove")
        expect(marked("agents-empty"), "no agents once it is removed")

        // The workspace's own agents, an owner's list beside theirs.
        expect(app.segmentedControls.buttons["Workspace"], "the workspace's agents, in the picker").tap()
        expect(marked("workspace-agents-empty"), "none of the workspace's")
        record("the workspace's agents")
        back()

        // Here now: nobody else has the workspace open — then another device
        // of Sherin's is editing the plan, which opens here view-only until this
        // iPhone takes it over.
        open("Here now")
        expect(marked("here-alone"), "only this iPhone here")
        try ask("editing?path=Projects/plan.md")
        // It is here once a poll has said so: pulling the list down asks now.
        // This iPhone names the plan by its path here, Library's name first.
        let editing = text(containing: "editing Library/Projects/plan.md")
        for _ in 0..<6 where !editing.waitForExistence(timeout: 10) {
            app.collectionViews.firstMatch.swipeDown()
        }
        expect(editing, "the other device, editing the plan", timeout: 15)
        record("here now")
        let other = app.buttons.matching(NSPredicate(format: "label BEGINSWITH %@", "Sherin's Mac (drive)")).firstMatch
        let viewOnly = text(containing: "Open on your other device, Sherin's Mac (drive) — view only")
        // The row is drawn again as the poll lands: a tap in between is tried once more.
        for _ in 0..<3 where !viewOnly.exists {
            expect(other, "the other device's row").tap()
            _ = viewOnly.waitForExistence(timeout: 8)
        }
        expect(viewOnly, "the plan, view only")
        record("the plan, view only")
        marked("edit").tap()
        expect(app.buttons["Take over"], "Take over in the editor").tap()
        gone(app.buttons["Taking over…"], "the other device's hold")
        XCTAssertFalse(app.buttons["Take over"].exists, "the plan is still view-only after taking it over")
        record("the plan, taken over")
        marked("done").tap()
        expect(app.staticTexts["The plan"], "the plan, read")
        XCTAssertFalse(text(containing: "view only").exists, "the plan is still view-only")

        // The headings, as the Mac's sidebar has them: My files is further
        // down than a screen shows, and Shared with me is not one while
        // nothing is shared with her.
        browse()
        reveal(app.staticTexts["My files"], "the My files heading")
        XCTAssertFalse(app.staticTexts["Shared with me"].exists, "Shared with me is a heading with nothing shared with her")

        // A folder made in My files, shared with Bea where it is: it stays
        // under My files, and its row says it is shared.
        let finance = newFolderInMyFiles("Finance")
        choose("Share…", on: finance, "Share on a folder of My files")
        shareWithBea("the folder")
        says(finance, "Shared with 1 person", "the shared folder's row says it is shared")
        record("my files, with the shared folder")

        // Renamed here, for everyone who can open it: the same share still.
        choose("Rename", on: finance, "Rename on the shared folder")
        expect(text(containing: "It is renamed for everyone who can open it."), "what renaming something shared does")
        let name = expect(app.alerts.textFields.firstMatch, "the new name's field")
        type(String(repeating: XCUIKeyboardKey.delete.rawValue, count: 12) + "Money", into: name)
        answerAlert("Rename", with: "Rename")
        let money = reveal(marked("entry-Money"), "the folder, renamed")
        says(money, "Shared with 1 person", "the folder is still shared, under its new name")

        // A note in it, for everyone the folder is shared with. It is also
        // what makes the folder worth keeping once deleted: a share that
        // holds nothing is erased, not kept.
        newNote(named: "Salaries", in: money, "New note here on the shared folder").typeText("By month.")
        marked("done").tap()
        says(expect(marked("audience"), "who can open a note in the shared folder"), "You and 1 other", "a note in the shared folder is Bea's to open too")
        browse()

        // One document, shared on its own, from the line that says who can
        // open it.
        _ = newInMyFiles()
        let note = newNote(named: "Pay rise", from: "new-mine")
        note.typeText("Ask in March.")
        marked("done").tap()
        says(expect(marked("audience"), "who can open the note"), "Only you", "a note in My files is hers alone")
        marked("share").tap()
        shareWithBea("the note")
        says(marked("audience"), "You and 1 other", "who can open the note now, above its title")
        record("a shared note")
        browse()
        reveal(marked("entry-Pay rise"), "the shared note, still under My files")

        // Stopped with Bea, then deleted for everyone: it goes from here with
        // no word of news, and waits in Recently deleted.
        choose("Share…", on: money, "Share on the shared folder")
        expect(words("2 people can open it"), "Sherin and Bea, before it stops")
        app.buttons["Stop sharing"].firstMatch.tap()
        confirm("Stop sharing")
        expect(words("1 person can open it"), "only Sherin can open it")
        reveal(marked("share-delete"), "Delete it for everyone").tap()
        confirm("Delete the folder")
        gone(marked("entry-Money"), "the deleted folder, from the tree")
        XCTAssertFalse(text(containing: "is no longer on this iPhone").exists, "something given up here was told as news")
        record("my files, after the delete")

        // …from where it comes back as it was: a share, with nobody on it now.
        open("Recently deleted")
        expect(marked("deleted-share-Money"), "the deleted folder, to restore", timeout: 60)
        record("recently deleted, with the shared folder")
        marked("restore-share-Money").tap()
        gone(marked("deleted-share-Money"), "the restored folder, from Recently deleted")
        browse()
        expect(marked("entry-Money"), "the folder, restored", timeout: 60)
        // In reach, not just there: the restore's word, over the tab bar,
        // can cover a row at the foot of the list, and a tap there opens it.
        let restored = reveal(marked("entry-Money"), "the restored folder, in reach")
        says(restored, "Shared with nobody yet", "the folder is restored as the share it was")
        if (restored.value as? String) == "Closed" { restored.tap() }
        expect(marked("entry-Salaries"), "the note in the folder, back with it", timeout: 60)
        record("my files, with the folder restored")

        // What somebody else shares with her shows under Shared with me:
        // hers to read and edit, not hers to move.
        try ask("shared?name=Budget")
        let budget = marked("entry-Budget")
        // It is here once a poll has listed it: pulling the tree down asks now.
        for _ in 0..<6 where !budget.waitForExistence(timeout: 10) {
            app.collectionViews.firstMatch.swipeDown()
        }
        says(reveal(budget, "the folder Cy shared, under Shared with me"), "Shared with you", "its row says it is shared with her")
        expect(app.staticTexts["Shared with me"], "the Shared with me heading, now that something is shared with her")
        record("shared with me")

        // She was told of it: Notifications lists what Cy shared, in a
        // sentence.
        tab("Notifications")
        says(
            expect(marked("notification-shared"), "what Cy shared, in her Notifications", timeout: 60),
            "Cy shared “Budget” with you", "the row says who shared what"
        )
        record("notifications")
        browse()
        reveal(budget, "the folder Cy shared, back in Browse").tap()
        reveal(marked("entry-Numbers"), "the note in the folder, opened in place").tap()
        expect(text(containing: "Shared by Cy, in Budget."), "the shared note, read", timeout: 60)
        says(expect(marked("audience"), "who can open the shared note"), "You and 1 other", "Cy and she can open the shared note")
        browse()

        // She copies it into her own files… Back on Browse the tree is at
        // its top again, and the two rows of one name are told apart by
        // what each says.
        let shared = app.buttons.matching(NSPredicate(format: "identifier == %@ AND label CONTAINS %@", "entry-Budget", "Shared with you")).firstMatch
        let copy = app.buttons.matching(NSPredicate(format: "identifier == %@ AND NOT (label CONTAINS %@)", "entry-Budget", "Shared with you")).firstMatch
        reveal(shared, "the folder shared with her, to copy").press(forDuration: 1.0)
        expect(app.buttons["Copy to My files"], "Copy to My files on what is shared with her")
        XCTAssertFalse(app.buttons["Move…"].exists, "something shared with her was offered to move")
        XCTAssertTrue(app.buttons["Leave…"].exists, "something shared with her is left, never deleted")
        app.buttons["Copy to My files"].tap()
        expect(text(containing: "Copied to My files as “Budget”."), "the copy, said")
        app.buttons["Dismiss"].tap()
        reveal(copy, "the copy, a row under My files")
        record("a copy in My files")

        // …and leaves it: the row under Shared with me goes; the copy stays,
        // and nothing is told as news.
        choose("Leave…", on: reveal(shared, "the folder shared with her, to leave"), "Leave on what is shared with her")
        confirm("Leave")
        until("the folder she left, gone from Shared with me") { !shared.exists }
        until("the Shared with me heading, gone with the last thing under it") { !app.staticTexts["Shared with me"].exists }
        XCTAssertFalse(anything(saying: "Shared with you"), "what she left is still marked as shared with her")
        XCTAssertTrue(copy.exists, "her copy went with what she left")
        XCTAssertFalse(text(containing: "is no longer on this iPhone").exists, "something left here was told as news")
        record("shared with me, after leaving")

        // Another folder she shares, with a note in it open for editing —
        // deleted for everyone on another device of hers. The editor closes
        // with what was typed, nothing puts the folder back, and the iPhone
        // says why it went.
        let plans = newFolderInMyFiles("Plans")
        choose("Share…", on: plans, "Share on the second folder")
        shareWithBea("the second folder")
        newNote(named: "Draft", in: plans, "New note here on the second folder").typeText("Numbers nobody else may see.")
        record("a note in Plans, being edited")
        try ask("deleted?name=Plans")
        expect(text(containing: "“Plans” is no longer on this iPhone"), "why the folder went", timeout: 60)
        gone(app.webViews.textViews["Note"], "the editor, in a folder that is gone")
        expect(app.navigationBars["Browse"], "the tree, once the folder is gone")
        record("a shared folder deleted elsewhere")
        // Long enough for a save the editor had waiting.
        Thread.sleep(forTimeInterval: 2)
        XCTAssertFalse(marked("entry-Plans").exists, "the folder came back on this iPhone")
        app.buttons["Dismiss"].tap()

        // A private library, made from the plus at the top of Browse with
        // Bea in it: a section of its own beside Library, under its name,
        // saying how many are in it and what it is for while it is empty.
        browse()
        expect(marked("new"), "New, at the top of Browse").tap()
        expect(app.buttons["New private library…"], "New private library in the menu").tap()
        expect(text(containing: "Only the people you pick can open it."), "what a private library is")
        // Return puts the keyboard away, from over the people to pick.
        type("Founders\n", into: expect(marked("library-name"), "the library's name field"))
        tick(reveal(marked("library-pick-bea@example.com"), "Bea, to pick for the library"))
        record("a private library, being made")
        reveal(marked("library-submit"), "Create library").tap()
        gone(marked("library-submit"), "the sheet, once the library is made")
        reveal(app.staticTexts["Founders"], "the library's heading, beside Library")
        expect(text(containing: "Only the 2 people in “Founders” can open what is put here."), "what the empty library says it is for")
        says(marked("library-people"), "2 people are in it", "the heading says how many are in it")
        record("browse, with the private library")

        // Its people, from the menu on its heading: Sherin and Bea. Cy is
        // added, and taken out again.
        reveal(marked("library-menu"), "the menu on the library's heading").tap()
        tap(app.buttons["People…"], "People in the library's menu", for: words("2 people are in it"), "Sherin and Bea, in the library")
        expect(marked("library-member-Bea"), "Bea, in the library")
        tap(marked("library-add-cy@example.com"), "Add, on Cy", for: words("3 people are in it"), "Cy, added to the library")
        record("the library's people")
        reveal(marked("library-take-out-Cy"), "Take out, on Cy").tap()
        confirm("Take out")
        expect(words("2 people are in it"), "Cy, taken out of the library")
        marked("library-close").tap()

        // Renamed from the same menu, for everyone in it.
        reveal(marked("library-menu"), "the menu on the library's heading, to rename it").tap()
        expect(app.buttons["Rename…"], "Rename in the library's menu").tap()
        expect(text(containing: "It is renamed for everyone in it."), "what renaming a library does")
        let libraryName = expect(app.alerts["Rename library"].textFields.firstMatch, "the library's new name field")
        type(String(repeating: XCUIKeyboardKey.delete.rawValue, count: 12) + "Partners", into: libraryName)
        answerAlert("Rename library", with: "Rename")
        reveal(app.staticTexts["Partners"], "the library's heading, renamed")
        XCTAssertFalse(app.staticTexts["Founders"].exists, "the library is still headed by its old name")

        // A note in it, for its people. It is also what makes the library
        // worth keeping once deleted.
        _ = reveal(marked("new-library"), "New, on the library's heading")
        newNote(named: "Terms", from: "new-library").typeText("Between the two of us.")
        marked("done").tap()
        says(expect(marked("audience"), "who can open a note in the library"), "You and 1 other", "a note in the library is Bea's to open too")
        browse()

        // Deleted for everyone in it, from the same menu: it goes with no
        // word of news, the way back is offered at once, and it waits in
        // Recently deleted, apart from what was shared.
        reveal(marked("library-menu"), "the menu on the library's heading, to delete it").tap()
        expect(app.buttons["Delete library…"], "Delete library in the menu").tap()
        confirm("Delete for everyone")
        expect(text(containing: "“Partners” is deleted for everyone, and kept for 30 days."), "the delete, said")
        expect(app.buttons["Restore"], "the way back, offered at once")
        gone(app.staticTexts["Partners"], "the deleted library's heading")
        XCTAssertFalse(text(containing: "is no longer on this iPhone").exists, "a library deleted here was told as news")
        record("browse, after deleting the library")
        app.buttons["Dismiss"].tap()
        open("Recently deleted")
        let deleted = expect(marked("deleted-share-Partners"), "the deleted library, to restore", timeout: 60)
        XCTAssertTrue(deleted.label.contains("private library"), deleted.label)
        expect(words("Private libraries"), "the deleted libraries, under a heading of their own")
        record("recently deleted, with the library")
        marked("restore-share-Partners").tap()
        expect(text(containing: "“Partners” is back, for everyone in it."), "the restore, said")
        gone(marked("deleted-share-Partners"), "the restored library, from Recently deleted")
        browse()
        reveal(app.staticTexts["Partners"], "the library's heading, restored")
        expect(marked("entry-Terms"), "the note in the library, back with it", timeout: 60)

        // A private library left with nobody — somebody made it, alone in
        // it, and was removed from the workspace — is the superadmin's to
        // take over. She is told, and the row leads to Recently deleted,
        // which lists it.
        try ask("orphaned?name=Old%20deals")
        tab("Notifications")
        let nobody = marked("notification-unowned")
        // It is here once a poll has listed it: pulling the list down asks now.
        for _ in 0..<6 where !nobody.waitForExistence(timeout: 10) {
            app.collectionViews.firstMatch.swipeDown()
        }
        says(
            expect(nobody, "the library left with nobody, in her Notifications", timeout: 15),
            "“Old deals” has nobody in it now: Dee was removed", "the row says what happened to it"
        )
        nobody.tap()
        expect(app.navigationBars["Recently deleted"], "Recently deleted, where a library is taken over")
        let unowned = expect(marked("unowned-Old deals"), "the library left with nobody, to take over", timeout: 60)
        XCTAssertTrue(unowned.label.contains("nobody is in it"), unowned.label)
        record("recently deleted, with a library left with nobody")
        marked("take-over-Old deals").tap()
        expect(text(containing: "“Old deals” is back, and you are the one person in it."), "the take over, said")
        gone(marked("unowned-Old deals"), "the library taken over, from Recently deleted")

        // Its people are the next thing, from the line that said so. Alone
        // in it she cannot leave: the domain says why.
        app.buttons["Add people"].tap()
        expect(words("1 person is in it"), "Sherin, the one person in it")
        record("the people of a library taken over")
        reveal(marked("library-leave"), "Leave this library").tap()
        expect(text(containing: "A private library always has somebody in it"), "why its last person cannot leave")
        answerAlert("That did not work", with: "OK")
        marked("library-close").tap()
        browse()
        reveal(app.staticTexts["Old deals"], "the library taken over, a heading in Browse")

        // Bea removed from the workspace.
        open("People")
        expect(app.buttons.matching(NSPredicate(format: "label BEGINSWITH %@", "Remove from")).firstMatch, "Remove Bea").tap()
        confirm("Remove")
        gone(marked("person-bea@example.com"), "Bea, removed")
        record("people, after removing Bea")
        back()

        removeFromThisDevice()
        expect(marked("line"), "the first screen after removing the workspace")
    }
}

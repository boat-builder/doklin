// What every journey through the app's screens shares: the device line it
// joins with, finding things, and keeping what was on screen.
//
// `node verify-harness/drive-ios.mjs --app` serves what only the domain's
// side can do, at an address in the environment: each test class asks it for
// a line of its own as it starts — a line works once, and a new one stops the
// one before. A class run without the drive skips itself.

import XCTest

class UITestCase: XCTestCase {
    let app = XCUIApplication()
    /// `doklin-invite <address> <code>`, for this class alone.
    var line = ""
    /// Where the drive answers.
    private var drive: URL!

    override func setUpWithError() throws {
        continueAfterFailure = false
        guard let raw = ProcessInfo.processInfo.environment["DOKLIN_TEST_DRIVE"], let drive = URL(string: raw) else {
            throw XCTSkip("no worker to talk to — run: node verify-harness/drive-ios.mjs --app")
        }
        self.drive = drive
        line = try ask("line")
    }

    /// Ask the drive for something only the domain's side can do: `line`;
    /// `editing?path=<path in Library, without its name>` — another device
    /// editing it now; `shared?name=<name>` — somebody else sharing a folder
    /// with this person; `deleted?name=<name>` — a folder this person shares
    /// deleted on another device of theirs. What else it is asked is listed
    /// at `serveAsks`, verify-harness/drive-ios.mjs.
    /// What the drive could not do fails the journey there, in its words,
    /// rather than later as something else.
    @discardableResult
    func ask(_ what: String) throws -> String {
        let url = try XCTUnwrap(URL(string: what, relativeTo: drive), "the drive cannot be asked for \(what)")
        let answer = DriveAnswer()
        let answered = DispatchSemaphore(value: 0)
        URLSession.shared.dataTask(with: url) { data, response, error in
            answer.body = data.map { String(decoding: $0, as: UTF8.self) } ?? ""
            answer.status = (response as? HTTPURLResponse)?.statusCode ?? 0
            answer.error = error
            answered.signal()
        }.resume()
        guard answered.wait(timeout: .now() + 120) == .success else {
            throw DriveRefused(what: what, why: "it did not answer within two minutes")
        }
        if let error = answer.error { throw DriveRefused(what: what, why: error.localizedDescription) }
        guard answer.status == 200 else { throw DriveRefused(what: what, why: "\(answer.status) \(answer.body)") }
        return answer.body
    }

    /* ---------- Finding things ---------- */

    func marked(_ identifier: String) -> XCUIElement {
        app.descendants(matching: .any).matching(identifier: identifier).firstMatch
    }

    func text(containing words: String) -> XCUIElement {
        app.staticTexts.matching(NSPredicate(format: "label CONTAINS[c] %@", words)).firstMatch
    }

    /// What is on screen, into the log and the result bundle.
    func record(_ title: String) {
        print("UI> ---- \(title)")
        for row in app.debugDescription.split(separator: "\n") { print("UI> \(row)") }
        let shot = XCTAttachment(screenshot: app.screenshot())
        shot.name = title
        shot.lifetime = .keepAlways
        add(shot)
    }

    @discardableResult
    func expect(_ element: XCUIElement, _ what: String, timeout: TimeInterval = 30, file: StaticString = #filePath, line: UInt = #line) -> XCUIElement {
        if !element.waitForExistence(timeout: timeout) {
            record("missing — \(what)")
            XCTFail("\(what) never appeared", file: file, line: line)
        }
        return element
    }

    /// Wait for an element on screen to say `words`, as `format` reads it.
    func waits(for element: XCUIElement, _ format: String, _ words: String, _ what: String, timeout: TimeInterval = 20, file: StaticString = #filePath, line: UInt = #line) {
        let met = XCTNSPredicateExpectation(predicate: NSPredicate(format: format, words), object: element)
        if XCTWaiter().wait(for: [met], timeout: timeout) != .completed {
            record("never — \(what)")
            XCTFail("\(what) never happened: \(element.label)", file: file, line: line)
        }
    }

    func back() {
        app.navigationBars.buttons.element(boundBy: 0).tap()
    }

    /// Swipe a row for a button under it, and wait for the button. On CI a
    /// swipe has moved nothing (the row never left its place); a person
    /// swipes again, and so does this. A row already open stays open under
    /// another swipe: no row here takes a full swipe as its button.
    @discardableResult
    func swipe(_ row: XCUIElement, for button: XCUIElement, _ what: String, file: StaticString = #filePath, line: UInt = #line) -> XCUIElement {
        for _ in 0..<3 {
            row.swipeLeft()
            if button.waitForExistence(timeout: 5) { return button }
        }
        return expect(button, what, timeout: 5, file: file, line: line)
    }

    /// Tap a row of a list for what it opens, or a button for what it does,
    /// and wait for that. The bar over the tabs holds a list up while it has
    /// something to say, and a list at its end slides down when the bar
    /// leaves: a tap that lands while it slides opens nothing. A button can
    /// take a tap and do nothing too, as Add on a library's people, Restore
    /// under Recently deleted, a day in an @ list and iOS's own Continue once
    /// did. A person taps again, and so does this: only on something that is
    /// gone, or disabled while it works, once it has taken a tap.
    @discardableResult
    func tap(
        _ row: XCUIElement, _ name: String, for opened: XCUIElement, _ what: String, file: StaticString = #filePath, line: UInt = #line
    ) -> XCUIElement {
        for _ in 0..<3 {
            reveal(row, name, file: file, line: line).tap()
            if opened.waitForExistence(timeout: 5) { return opened }
            // No longer in front: the tap went through, and what it opens
            // is on its way.
            guard row.exists else { break }
        }
        return expect(opened, what, file: file, line: line)
    }

    /// Scroll a list until something in it is on screen, clear of the bars:
    /// the navigation bar over its top, and the tab bar and the bar over it
    /// along the bottom edge. A row half under a bar counts as hittable,
    /// and a tap or a swipe on it lands on the bar. Most things are further
    /// down. What an earlier scroll left under the navigation bar is pulled
    /// out from under it, and what is no longer drawn is looked for back up
    /// the list.
    @discardableResult
    func reveal(_ element: XCUIElement, _ what: String, file: StaticString = #filePath, line: UInt = #line) -> XCUIElement {
        scroll(to: element, tries: 8)
        if !element.exists {
            for _ in 0..<8 {
                if element.exists { break }
                app.swipeDown()
            }
            scroll(to: element, tries: 4)
        }
        return expect(element, what, timeout: 5, file: file, line: line)
    }

    /// Scroll until something is in reach, and no further: each look asks
    /// the app several questions, and a look that changes nothing is time
    /// a journey has little of. A swipe that moved nothing ends it too: the
    /// list has no further to go, as under its last row.
    private func scroll(to element: XCUIElement, tries: Int) {
        var before: CGRect?
        for _ in 0..<tries {
            let frame = element.exists ? element.frame : nil
            guard let under = covered(element, at: frame) else { return }
            if under > 0 {
                // Out from under the navigation bar, with no fling to carry it past.
                let from = app.coordinate(withNormalizedOffset: CGVector(dx: 0.5, dy: 0.4))
                from.press(forDuration: 0.1, thenDragTo: from.withOffset(CGVector(dx: 0, dy: min(max(under + 16, 48), 480))))
                before = nil
            } else {
                if let frame, frame == before { return }
                before = frame
                app.swipeUp()
            }
        }
    }

    /// Nil when something, drawn at `frame`, is in reach. Otherwise how far
    /// it is under the navigation bar, or 0 when it is further down, under
    /// the bars along the bottom edge, or not drawn.
    private func covered(_ element: XCUIElement, at frame: CGRect?) -> CGFloat? {
        guard let frame else { return 0 }
        let roof = self.roof
        if frame.minY < roof { return roof - frame.minY }
        guard element.isHittable else { return 0 }
        let bar = app.tabBars.firstMatch
        return !bar.exists || !bar.isHittable || frame.maxY < bar.frame.minY - 64 ? nil : 0
    }

    /// The bottom edge of the navigation bar over the screen in front: the
    /// last one, since a sheet's comes after the screen's it covers. None,
    /// or one that is covered, is no edge at all.
    var roof: CGFloat {
        let bars = app.navigationBars
        let count = bars.count
        guard count > 0 else { return 0 }
        let bar = bars.element(boundBy: count - 1)
        return bar.isHittable ? bar.frame.maxY : 0
    }

    /* ---------- Getting around ---------- */

    /// Back one screen by the navigation bar's back button: false when
    /// there is none, at the top of a tab.
    @discardableResult
    func backIfAny() -> Bool {
        let button = app.navigationBars.buttons["BackButton"]
        guard button.exists else { return false }
        button.tap()
        return true
    }

    /// A tab, by its name: Browse, Recent, Notifications, Search. A search
    /// being typed is ended, and a document, which hides the tab bar, backed
    /// out of first. A list scrolled down shrinks the
    /// bar to the tab in front, which a tap opens out again, as scrolling
    /// back up does.
    func tab(_ name: String) {
        closeSearch()
        let button = app.tabBars.buttons[name]
        backTo(button)
        if !button.exists {
            let shrunk = app.tabBars.buttons.matching(NSPredicate(format: "value == %@", "Collapsed")).firstMatch
            if shrunk.exists { shrunk.tap() }
            if !button.waitForExistence(timeout: 3) { app.swipeDown() }
        }
        expect(button, "the \(name) tab").tap()
    }

    /// A search being typed ended, by the button beside its field (Search's
    /// Close, a drawer's Cancel): its keyboard lies over the tab bar, which
    /// has shrunk to the tab it came from, so a tap on that tab lands on
    /// the keyboard.
    private func closeSearch() {
        guard app.keyboards.count > 0,
              let field = app.searchFields.allElementsBoundByIndex.first(where: { $0.isHittable }) else { return }
        let row = field.frame
        let beside = app.buttons.matching(NSPredicate(format: "label IN %@", ["Close", "Cancel"])).allElementsBoundByIndex
            .first { $0.frame.minX >= row.maxX && $0.frame.midY >= row.minY && $0.frame.midY <= row.maxY }
        guard let beside else { return }
        beside.tap()
        _ = app.keyboards.firstMatch.waitForNonExistence(timeout: 5)
    }

    /// Back until `root` shows: the top of a tab.
    private func backTo(_ root: XCUIElement) {
        for _ in 0..<6 {
            if root.waitForExistence(timeout: 2) || !backIfAny() { return }
        }
    }

    /// Browse, at its top: the workspace's tree.
    func browse() {
        for _ in 0..<2 where !app.navigationBars["Browse"].exists {
            tab("Browse")
            backTo(app.navigationBars["Browse"])
        }
    }

    /// Recent, at its top: what changed.
    func recent() {
        for _ in 0..<2 where !app.navigationBars["Recent changes"].exists {
            tab("Recent")
            backTo(app.navigationBars["Recent changes"])
        }
    }

    /// The workspace's settings, through its name on Browse.
    func settings() {
        browse()
        // A tap the moment the app has launched can be lost: tap again when
        // the switcher did not open.
        for _ in 0..<3 where !marked("workspace-settings").exists {
            marked("workspace-menu").tap()
            _ = marked("workspace-settings").waitForExistence(timeout: 5)
        }
        expect(marked("workspace-settings"), "Settings in the switcher").tap()
    }

    /// One of the workspace's settings — People, Your devices, Workspace
    /// history…
    func setting(_ item: String) {
        settings()
        let row = app.buttons.matching(NSPredicate(format: "label BEGINSWITH %@", item)).firstMatch
        // Settings, done arriving: a row below its edge, which a list
        // doesn't make until it is scrolled to, is revealed.
        _ = app.staticTexts["Pages and history"].waitForExistence(timeout: 5)
        reveal(row, "\(item) in Settings").tap()
    }

    /* ---------- Typing ---------- */

    /// Give a field the keyboard, by a tap in its middle or at `point` of
    /// it. A tap made while its screen is still settling — a sheet coming
    /// up, the editor fading in, the first screen after a removal — can land
    /// before the field takes the keyboard, and what is typed then has
    /// nowhere to go: tap again until it has it.
    func focus(_ field: XCUIElement, at point: CGVector? = nil) {
        for _ in 0..<5 {
            if let point { field.coordinate(withNormalizedOffset: point).tap() } else { field.tap() }
            for _ in 0..<8 {
                if (field.value(forKey: "hasKeyboardFocus") as? Bool) == true { return }
                Thread.sleep(forTimeInterval: 0.25)
            }
        }
    }

    /// Tick a switch in a form: its knob, not its words.
    func tick(_ toggle: XCUIElement) {
        let knob = toggle.switches.firstMatch
        if knob.exists { knob.tap() } else { toggle.coordinate(withNormalizedOffset: CGVector(dx: 0.93, dy: 0.5)).tap() }
    }

    func type(_ words: String, into field: XCUIElement) {
        focus(field)
        field.typeText(words)
    }

    /// Answer the alert called `title` with one of its buttons, once its
    /// field is typed into. On iOS 27 a tap made just after typing can be
    /// lost: the alert stays up as it was, its action never run. Tap again
    /// while it is. An alert can list one button twice (a destructive one
    /// with an identifier was, on GitHub's simulator): the first is tapped.
    func answerAlert(_ title: String, with button: String, file: StaticString = #filePath, line: UInt = #line) {
        let alert = expect(app.alerts[title], "the \(title) alert", file: file, line: line)
        for _ in 0..<3 where alert.exists {
            alert.buttons[button].firstMatch.tap()
            _ = alert.waitForNonExistence(timeout: 3)
        }
        if alert.exists {
            record("still up — the \(title) alert")
            XCTFail("the \(title) alert stayed up after \(button)", file: file, line: line)
        }
    }

    /// What was pasted into the screen that just went is a service's key, and
    /// iOS doesn't offer to keep it as a password. It offers a few seconds
    /// after a screen it takes for a sign-in has gone, over everything: said
    /// here, and sent away, so the rest of the journey still tells its own.
    func expectNoPasswordKept(_ what: String, file: StaticString = #filePath, line: UInt = #line) {
        let offer = app.staticTexts["Save Password?"]
        guard offer.waitForExistence(timeout: 8) else { return }
        record("offered — \(what) as a password")
        continueAfterFailure = true
        XCTFail("iOS offered to keep \(what) as a password", file: file, line: line)
        continueAfterFailure = false
        app.buttons["Not Now"].firstMatch.tap()
    }

    /// Wait for something to go.
    func expectGone(_ element: XCUIElement, _ what: String, timeout: TimeInterval = 15, file: StaticString = #filePath, line: UInt = #line) {
        let gone = expectation(for: NSPredicate(format: "exists == false"), evaluatedWith: element)
        if XCTWaiter().wait(for: [gone], timeout: timeout) != .completed {
            record("still there — \(what)")
            XCTFail("\(what) never went", file: file, line: line)
        }
    }

    /// Answer a question just asked with one of its buttons — the last of
    /// that name on screen, which is the question's. A question with no
    /// Cancel of its own goes with a tap away from it.
    func answer(_ button: String) {
        let inSheet = app.sheets.buttons[button]
        if inSheet.waitForExistence(timeout: 5) {
            inSheet.tap()
            return
        }
        let named = app.buttons.matching(identifier: button)
        if named.count > 0 {
            named.element(boundBy: named.count - 1).tap()
        } else if button == "Cancel" {
            tapAway(from: app.popovers.firstMatch)
            expectGone(app.popovers.firstMatch, "the question, after a tap away from it")
        } else {
            record("no \(button) to answer with")
            XCTFail("the question has no \(button)")
        }
    }

    /// A tap outside a question drawn as a popover, which shuts it: in the
    /// larger space above or below it, wherever iOS puts it — iOS 27 draws
    /// it over the top of the screen.
    func tapAway(from popover: XCUIElement) {
        let screen = app.windows.firstMatch.frame
        var y = screen.height * 0.08
        if popover.exists {
            let shown = popover.frame
            y = shown.minY > screen.maxY - shown.maxY ? shown.minY / 2 : (shown.maxY + screen.maxY) / 2
        }
        app.coordinate(withNormalizedOffset: .zero).withOffset(CGVector(dx: screen.midX, dy: y)).tap()
    }

    /// Edit the note on screen, with the caret after its last line. The
    /// editor opens with its caret on the block that was being read. A tap
    /// after the last line gives it the keyboard and moves the caret there —
    /// but one made while the editor is still coming up can take the
    /// keyboard and leave the caret where it was, so ⌘↓ then takes it to the
    /// end of the note.
    @discardableResult
    func editAtTheEnd() -> XCUIElement {
        marked("edit").tap()
        expect(text(containing: "other devices see it view-only"), "the editor, ready")
        let editor = expect(app.webViews.textViews["Note"], "the editor")
        focus(editor, at: CGVector(dx: 0.97, dy: 0.97))
        editor.typeKey(.downArrow, modifierFlags: .command)
        return editor
    }

    /// Make a note with New — Browse's own, which makes it in Library, or the
    /// plus on another heading (`new-mine`) — which opens it in the editor as
    /// Untitled with the caret in its title, and name it: the file takes the
    /// name, and Return goes into the note, whose text view this answers.
    @discardableResult
    func newNote(named name: String, from menu: String = "new") -> XCUIElement {
        marked(menu).tap()
        expect(app.buttons["New note"], "New note in the menu").tap()
        expect(text(containing: "other devices see it view-only"), "the new note, open to edit")
        let title = expect(app.webViews.textViews["Title"], "the new note's title")
        title.tap()
        title.typeText(name + "\n")
        return expect(app.webViews.textViews["Note"], "the new note's text")
    }

    /* ---------- Launching ---------- */

    /// Launch the app, or launch it again. Every launch in a journey is this
    /// one, never `app.launch()`.
    ///
    /// XCTest gives up on a launch when it cannot take its hold on the app's
    /// process in time ("Timed out while acquiring background assertion").
    /// The app is running by then: it is the simulator that was slow, and a
    /// run's first launch, on a simulator made minutes before, takes several
    /// times what the later ones do. So that one refusal is expected here,
    /// and the app is launched once more. Anything else a launch fails with
    /// fails the journey there, and so does a second refusal.
    func launch() {
        var gaveUp = false
        var failed = false
        let options = XCTExpectedFailure.Options()
        options.isStrict = false
        options.issueMatcher = { issue in
            // Whatever else a launch says once XCTest has given up on it is
            // the same refusal.
            if issue.compactDescription.contains("Timed out while acquiring background assertion") { gaveUp = true }
            if !gaveUp { failed = true }
            return gaveUp
        }
        // A failure that is expected still ends a test that stops at its
        // first failure, and the test passes: the journey would pass without
        // having been made. So this one launch goes on after a failure.
        let stops = continueAfterFailure
        continueAfterFailure = true
        XCTExpectFailure("XCTest gave up on a launch the simulator was slow with", options: options) {
            app.launch()
        }
        continueAfterFailure = stops
        if failed {
            XCTFail("The app could not be launched.")
        } else if gaveUp {
            print("UI> ---- XCTest gave up on the launch; launching once more")
            app.launch()
        }
    }

    /* ---------- Joining and leaving ---------- */

    /// Launch, take off any workspace a stopped run left behind, and join
    /// with this class's line. Ends on Browse, the workspace's tree, where
    /// what everyone has is under Library.
    func launchAndJoin() {
        launch()
        for _ in 0..<3 where marked("workspace-menu").waitForExistence(timeout: 8) {
            removeFromThisDevice()
            _ = marked("line").waitForExistence(timeout: 10)
        }
        type(line, into: expect(marked("line"), "the line field"))
        marked("join").tap()
        expect(marked("workspace-menu"), "Browse, once joined", timeout: 60)
        expect(marked("entry-Projects"), "the workspace, downloaded", timeout: 60)
        expect(app.staticTexts["Library"], "Library's heading over what everyone has")
    }

    /// Take the workspace being looked at off this device, from its
    /// settings. The button names the device: an iPhone, or an iPad.
    func removeFromThisDevice() {
        settings()
        let named = NSPredicate(format: "label BEGINSWITH %@", "Remove from this ")
        let remove = app.buttons.matching(named).firstMatch
        // Settings, done arriving: the button is at its foot, which a list
        // doesn't make until it is scrolled to, and is revealed.
        _ = app.staticTexts["Pages and history"].waitForExistence(timeout: 5)
        reveal(remove, "Remove from this device in Settings").tap()
        let confirm = app.sheets.buttons.matching(named).firstMatch
        if confirm.waitForExistence(timeout: 5) {
            confirm.tap()
        } else {
            remove.tap()
        }
        // A workspace that could not sync first — its worker gone, as one a
        // stopped run left behind — is asked about once more.
        let anyway = app.buttons["Remove anyway"]
        if anyway.waitForExistence(timeout: 15) { anyway.tap() }
    }
}

/// The drive's answer to one question, filled in on URLSession's queue and
/// read once the semaphore says it is there.
private final class DriveAnswer: @unchecked Sendable {
    var body = ""
    var status = 0
    var error: Error?
}

private struct DriveRefused: LocalizedError {
    let what: String
    let why: String

    var errorDescription: String? { "the drive could not answer \(what): \(why)" }
}

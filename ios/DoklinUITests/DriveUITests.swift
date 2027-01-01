// The Drive, driven through the real screens against the harness worker
// (`node verify-harness/drive-ios.mjs --app`): the Drive tab's places, an
// empty Library, its filters (a chip's sheet, a pick the domain answers,
// Clear), a folder made from + and found again as the domain lists it, its
// path copied, and opened.

import XCTest

final class DriveUITests: UITestCase {
    func testTheDrive() throws {
        launchAndJoin()

        tab("Drive")
        let library = expect(marked("drive-place-Library"), "Library among the Drive's places", timeout: 60)
        expect(marked("drive-place-My files"), "My files among the Drive's places")
        record("the Drive's places")

        library.tap()
        expect(marked("drive-empty"), "an empty Library")
        record("an empty Library")

        // The folder's filters: a chip opens its sheet, and a pick is asked
        // of the domain, which finds nothing in a Drive with no file.
        expect(marked("drive-filter-kind"), "the Type chip").tap()
        expect(marked("drive-filter-pick-Images"), "Images, in the Type chip's sheet").tap()
        expect(marked("drive-found-none"), "that no file matches, in place of the files", timeout: 60)
        expect(marked("drive-found-whole"), "the way to the whole Drive")
        record("a filter that finds nothing")
        expect(marked("drive-found-clear"), "Clear").tap()
        expect(marked("drive-empty"), "the folder as it was")

        // A folder, made from +: its name is asked, with one ready.
        expect(marked("drive-add"), "the + of the folder").tap()
        // A menu's items keep their words, not their identifiers, as the
        // other journeys find them.
        expect(app.buttons["New folder"], "New folder under +").tap()
        let alert = expect(app.alerts.firstMatch, "the new folder's name")
        record("a folder, being named")
        alert.buttons["Create"].tap()
        let folder = expect(marked("drive-tile-Untitled folder"), "the new folder, as the domain lists it", timeout: 60)
        record("a folder, made")

        // Its long press copies its path, as an agent's `doklin drive` takes it.
        folder.press(forDuration: 1.2)
        expect(app.buttons["Copy path"], "Copy path in the folder's menu").tap()
        expect(text(containing: "Path copied: drive:Library/Untitled folder/"), "the path, copied")
        record("a folder's path, copied")

        folder.tap()
        expect(marked("drive-empty"), "the new folder, empty")
        record("inside the new folder")
    }
}

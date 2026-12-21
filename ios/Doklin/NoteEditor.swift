// Editing a note in place: the Mac's own editor (src/ios-editor/, built into
// the app as Editor/ by scripts/ios-editor.sh) in a web view, driven from
// here. The bridge is `window.doklin` there and the `doklin` message handler
// here — change both sides with src/ios-editor/main.ts.
//
// The web view is made once, after the first frame, and kept: Edit hands it
// a note, it does not start a browser. A note with a custom view is read in
// it too, drawn in its view (NoteReading.swift), and edited there in place.
// The page holds one note at a time, for the screen that opened it last
// (`holder`); a screen shown again opens its note again. It is served from a scheme of the
// app's own (`doklin-editor://app/`), which answers the editor's files, the
// note's pictures and the Drive files the note shows (`/drive/…`,
// NoteEditorDrive.swift) from this iPhone and nothing else; every other
// load is blocked, so nothing in the page reaches a domain or the
// workspace's token. What the page asks of the Drive it asks the app.

import DoklinKit
import ObjectiveC
import SwiftUI
import UIKit
import WebKit

/// Somebody mentioned who cannot open the document, and the sentence that
/// says so and asks whether to share it (`Mentions.cannotOpenNotice`).
struct Unshared: Identifiable, Equatable {
    let id = UUID()
    let person: MentionPerson
    let message: String
}

/// The one web view the editor runs in, and what it last said.
@MainActor
@Observable
final class EditorPage: NSObject {
    static let shared = EditorPage()
    static let scheme = "doklin-editor"

    /// The page has loaded and can take a note.
    private(set) var ready = false
    /// The marks where the caret is: `strong`, `emphasis`, `strike_through`, `inlineCode`.
    private(set) var marks: Set<String> = []
    /// The kind of block the caret is in: `text`, `heading2`, `todo`, …
    private(set) var block = "text"
    /// Words of the note are selected: what the selection menu's *Copy as
    /// Markdown* is offered for.
    @ObservationIgnored fileprivate var selected = false
    /// Where in a table the selection is: the bar holds a table's keys
    /// while it is in one.
    private(set) var table: TableAt?
    /// A table's panel, up in the keyboard's place for as long as the page
    /// says it is (src/ios-editor/tableBar.ts).
    private(set) var tablePanel: TablePanel?
    /// A table of the note open as a sheet, for as long as the page shows
    /// one (src/ios-editor/sheet.ts): what the bar over it says.
    private(set) var sheet: SheetShown?
    /// Whether a sheet shows all a cell holds, on as many lines as it
    /// takes: one choice for every sheet on this device, kept on it.
    private(set) var sheetWrap = UserDefaults.standard.bool(forKey: EditorPage.wrapKey)
    private static let wrapKey = "sheetWrap"

    /// The screen whose note the page holds (`DocumentView`'s), and what
    /// the page says goes to its editing or its reading, whichever has it
    /// now.
    private(set) var holder: UUID?
    @ObservationIgnored private var heard: ((Said) -> Void)?
    /// An editing holds the page until what it typed is in the file: no
    /// other screen opens a note in it until then.
    @ObservationIgnored private var editing: UUID?
    @ObservationIgnored private var freed: [CheckedContinuation<Void, Never>] = []
    @ObservationIgnored fileprivate var files: WorkspaceFiles?
    @ObservationIgnored private var made: WKWebView?
    @ObservationIgnored private var waiting: [CheckedContinuation<Void, Never>] = []
    @ObservationIgnored private let relay = Relay()
    @ObservationIgnored private let server = EditorFiles()
    /// A table opens as a sheet on an iPad with a keyboard.
    @ObservationIgnored private let keyboard = AttachedKeyboard()
    /// The Drive, for the page's Drive blocks (NoteEditorDrive.swift).
    @ObservationIgnored let drive = NoteEditorDrive()

    enum Said {
        case loaded(EditorText)
        case changed(EditorText)
        /// Its links shown where their files are now: not an edit.
        case relinked(EditorText)
        /// Something to tell the person about what they picked. `share`:
        /// the member id of somebody just mentioned who cannot open the
        /// note, whom sharing it would let in.
        case notice(String, share: String?)
        case failed(String)
        /// A title to make the note's name; `left`: the title was left that way.
        case title(String, left: Bool)
        /// Show a Drive file: in the viewer, or (`folder`) in its folder
        /// of the Drive.
        case driveShow(DriveTarget, folder: Bool)
        /// While the note is read: a link tapped (`closed`: one to a
        /// document this person can't open), a comment's words tapped, a
        /// double tap (Edit, there), and the block at the top of the
        /// screen once scrolling stops, as `open` takes it.
        case follow(String, closed: Bool)
        case thread(String)
        case edit
        case top(Int, prefix: String)
    }

    /// Make the web view and load the editor, ahead of the first Edit.
    func warm() {
        _ = view
    }

    var view: WKWebView {
        if let made { return made }
        let configuration = WKWebViewConfiguration()
        configuration.websiteDataStore = .nonPersistent()
        configuration.setURLSchemeHandler(server, forURLScheme: Self.scheme)
        // A video and an audio file of the Drive play in the note, once
        // Play is pressed there: the page asks the app for the file first,
        // so the press is over by the time it plays.
        configuration.allowsInlineMediaPlayback = true
        configuration.mediaTypesRequiringUserActionForPlayback = []
        configuration.allowsPictureInPictureMediaPlayback = false
        configuration.preferences.isElementFullscreenEnabled = true
        relay.page = self
        drive.run = { [weak self] body, arguments in await self?.run(body, arguments) }
        configuration.userContentController.add(relay, name: "doklin")
        let view = EditorWebView(frame: .zero, configuration: configuration)
        view.isOpaque = false
        view.backgroundColor = .clear
        view.scrollView.backgroundColor = .clear
        view.scrollView.keyboardDismissMode = .interactive
        view.navigationDelegate = relay
        #if DEBUG
            view.isInspectable = true
        #endif
        made = view
        server.page = self
        keyboard.changed = { [weak self] in self?.tellSheets() }
        // Nothing the page asks for leaves this iPhone.
        WKContentRuleListStore.default().compileContentRuleList(
            forIdentifier: "doklin-editor-offline",
            encodedContentRuleList: #"[{"trigger":{"url-filter":"^(https?|wss?|ftp):"},"action":{"type":"block"}}]"#
        ) { list, _ in
            if let list { configuration.userContentController.add(list) }
        }
        if let page = URL(string: "\(Self.scheme)://app/index.html") {
            view.load(URLRequest(url: page))
        }
        return view
    }

    fileprivate func said(_ body: Any) {
        guard let message = body as? [String: Any], let kind = message["kind"] as? String else { return }
        switch kind {
        case "ready":
            ready = true
            table = nil
            tablePanel = nil
            sheet = nil
            tellSheets()
            view.dropInputAccessory()
            waiting.forEach { $0.resume() }
            waiting = []
        case "loaded":
            heard?(.loaded(EditorText(message)))
        case "changed":
            heard?(.changed(EditorText(message)))
        case "relinked":
            heard?(.relinked(EditorText(message)))
        case "notice":
            if let text = message["message"] as? String { heard?(.notice(text, share: message["share"] as? String)) }
        case "failed":
            heard?(.failed(message["message"] as? String ?? "The editor could not open this note."))
        case "title":
            if let title = message["title"] as? String { heard?(.title(title, left: message["left"] as? Bool ?? false)) }
        case "selection":
            marks = Set(message["marks"] as? [String] ?? [])
            block = message["block"] as? String ?? "text"
            selected = message["selected"] as? Bool ?? false
            let at = EditorSaid.read(TableAt.self, from: message["table"])
            if at != table { table = at }
        case "tablePanel":
            let panel = EditorSaid.read(TablePanel.self, from: message["panel"])
            // It comes up in the keyboard's place: the keyboard goes. A tap
            // in the note brings the keyboard back, and the page then says
            // the panel is gone.
            if panel != nil, tablePanel == nil { blur() }
            tablePanel = panel
        case "sheet":
            sheet = EditorSaid.read(SheetShown.self, from: message["sheet"])
        case "drive":
            drive.asked(message)
        case "driveShow":
            if let space = message["space"] as? String, let file = message["file"] as? String {
                let target = DriveTarget(space: space, file: file, version: (message["version"] as? NSNumber)?.intValue)
                heard?(.driveShow(target, folder: message["how"] as? String == "folder"))
            }
        case "follow":
            if let href = message["href"] as? String { heard?(.follow(href, closed: message["closed"] as? Bool ?? false)) }
        case "thread":
            if let id = message["id"] as? String { heard?(.thread(id)) }
        case "edit":
            heard?(.edit)
        case "top":
            if let block = (message["block"] as? NSNumber)?.intValue {
                heard?(.top(block, prefix: message["prefix"] as? String ?? ""))
            }
        default:
            break
        }
    }

    private func whenReady() async {
        _ = view
        if ready { return }
        await withCheckedContinuation { waiting.append($0) }
    }

    /* ---------- Whose note it holds ---------- */

    /// Whether the page holds the note of the screen `owner`, loaded.
    func holds(_ owner: UUID) -> Bool {
        ready && holder == owner
    }

    /// What the page says goes to `hear` from now on: the screen that holds
    /// it, handing it from its reading to its editing and back.
    func take(_ owner: UUID, hear: @escaping (Said) -> Void) {
        guard holder == owner else { return }
        heard = hear
    }

    /// `owner` edits in the page: nobody else opens a note in it until it
    /// lets go (`release`), once what it typed is in the file.
    func hold(editing owner: UUID) {
        editing = owner
    }

    /// `owner` is done with the page: its editing lets go, and what the
    /// page says goes nowhere until a screen opens a note in it.
    func release(_ owner: UUID) {
        if holder == owner { heard = nil }
        guard editing == owner else { return }
        editing = nil
        freed.forEach { $0.resume() }
        freed = []
    }

    /// Wait until no other screen's editing holds the page.
    func free(for owner: UUID) async {
        while let other = editing, other != owner {
            await withCheckedContinuation { freed.append($0) }
        }
    }

    /// Hand the editor a note, as the file has it, with the caret at the
    /// start of its top-level block `block` (whose text starts `prefix`) —
    /// or, `naming`, in its title, which is `name`. `path` is where it is in
    /// the workspace, for its links, and `documents` what they can lead to;
    /// `people` are whom it can mention (nil: nobody can be) and `readers`
    /// who can open it, by member id (nil: everyone in the workspace);
    /// `shares` names the shares and the private libraries this person can
    /// open, by section, for what is said of who can open a document;
    /// `tags`, the workspace's list, says which lines of its block are the
    /// tags shown under the title; `drive` is the workspace whose Drive the
    /// note's Drive files are in. `view` is the note's custom view (nil:
    /// none), drawn when `shown` and Doklin can read it; `reading`, the note
    /// is read, not edited. The page is `owner`'s from now on, and what it
    /// says goes to `hear`.
    func open(
        _ markdown: String, meta: String?, path: String, name: String, workspace: String, documents: [WorkspaceDocument],
        recent: [String], people: [DirectoryPerson]?, readers: [String]?, shares: [String: DocLinks.ShareNamed],
        files: WorkspaceFiles, block: Int?, prefix: String?, naming: Bool, tags: [TagDef], drive home: Workspace,
        view: String?, shown: Bool, reading: Bool, for owner: UUID, hear: @escaping (Said) -> Void
    ) async {
        await whenReady()
        holder = owner
        heard = hear
        self.files = files
        drive.open(home)
        table = nil
        tablePanel = nil
        sheet = nil
        let folders = DocLinks.directory(of: path).split(separator: "/").map { $0.addingPercentEncoding(withAllowedCharacters: .urlPathAllowed) ?? String($0) }
        let base = "/doc/" + folders.map { $0 + "/" }.joined()
        let nothing: Any = NSNull()
        let input: [String: Any] = [
            "markdown": markdown,
            "base": base,
            "meta": meta.map { $0 as Any } ?? nothing,
            "note": path,
            "name": name,
            "documents": documents.map(Self.json),
            "recent": recent,
            "workspace": workspace,
            "people": people.map { $0.map(Self.json) as Any } ?? nothing,
            "readers": readers.map { $0 as Any } ?? nothing,
            "shares": shares.mapValues(Self.json),
            "block": block.map { $0 as Any } ?? nothing,
            "prefix": prefix.map { $0 as Any } ?? nothing,
            "naming": naming,
            "tags": tags.map(Self.json),
            "drive": NoteEditorDrive.home(home).map { $0 as Any } ?? nothing,
            "view": view.map { $0 as Any } ?? nothing,
            "shown": shown,
            "reading": reading,
        ]
        _ = await run("await window.doklin.load(input)", ["input": input])
    }

    /* ---------- A note's custom view ---------- */

    /// Read → edited, in place: the note takes keys when `editable`, with
    /// the caret where a double tap asked for Edit, else at the block at
    /// the top of the screen.
    func edit(_ editable: Bool) {
        Task { _ = await run("window.doklin.edit(editable)", ["editable": editable]) }
    }

    /// Edited → read, in place: the keyboard goes.
    func read() {
        Task { _ = await run("window.doklin.read()") }
    }

    /// The note's view now (nil: it has none), and whether it is shown:
    /// drawn again, or taken off, in place.
    func view(_ text: String?, shown: Bool) {
        let nothing: Any = NSNull()
        Task { _ = await run("window.doklin.view(text, shown)", ["text": text.map { $0 as Any } ?? nothing, "shown": shown]) }
    }

    /// Bring the note's top-level block `block` (whose text starts
    /// `prefix`) to the top of the screen: the outline, while it is read.
    func scroll(to block: Int, prefix: String) {
        Task { _ = await run("window.doklin.scrollTo(block, prefix)", ["block": block, "prefix": prefix]) }
    }

    /// Whether Doklin can read `view` and what of it no longer fits `note`
    /// (the file as it is) called `name`, as a write answers an agent;
    /// nil when the page can't say.
    func fit(_ view: String, note: String, name: String) async -> ViewFit? {
        await whenReady()
        let arguments: [String: Any] = ["view": view, "note": note, "name": name]
        guard let said = await run("return window.doklin.fit(view, note, name)", arguments) as? [String: Any],
            let reads = said["reads"] as? Bool
        else { return nil }
        return ViewFit(view: view, reads: reads, problems: said["problems"] as? [String] ?? [])
    }

    /// Write a Drive file the picker chose into the note at the caret, by
    /// its Copy link: a block on an empty line, a chip in a sentence, or
    /// (`link`) always a chip. False when the note took nothing.
    func insertDrive(url: String, name: String, link: Bool) async -> Bool {
        let file: [String: Any] = ["url": url, "name": name, "form": link ? "link" : "auto"]
        return await run("return window.doklin.insertDrive(file)", ["file": file]) as? Bool ?? false
    }

    /// Upload files into the note at the caret: copies the Drive holds
    /// (`DriveModel.hold`), which the page hands back to be uploaded once
    /// it knows where each goes. False when the note took none of them.
    func uploadFiles(_ copies: [URL]) async -> Bool {
        let files: [[String: Any]] = copies.map { copy in
            let size = ((try? FileManager.default.attributesOfItem(atPath: copy.path))?[.size] as? NSNumber)?.intValue ?? 0
            return ["name": copy.lastPathComponent, "size": size, "path": copy.path]
        }
        return await run("return window.doklin.uploadFiles(files)", ["files": files]) as? Bool ?? false
    }

    /// The note's block is `head` now, and the list `tags`: what a write
    /// puts back from now on, and the chips under the title.
    func head(_ head: String, tags: [TagDef]) {
        let now: [String: Any] = ["head": head, "tags": tags.map(Self.json)]
        Task { _ = await run("window.doklin.head(now)", ["now": now]) }
    }

    private static func json(_ tag: TagDef) -> [String: Any] {
        ["name": tag.name, "values": tag.values]
    }

    private static func json(_ person: DirectoryPerson) -> [String: Any] {
        ["id": person.id, "name": person.name, "gone": person.gone]
    }

    /// A share or a private library, as the page names it (`ShareNamed`,
    /// src/docLinks.ts).
    private static func json(_ share: DocLinks.ShareNamed) -> [String: Any] {
        ["name": share.name, "alone": share.alone, "library": share.library]
    }

    /// What a title came to: the note's name and where it is now, and why
    /// `title` could not be its name (nil when it is).
    func named(_ name: String, note: String, title: String, problem: String?) {
        let nothing: Any = NSNull()
        let answer: [String: Any] = ["name": name, "note": note, "title": title, "problem": problem.map { $0 as Any } ?? nothing]
        Task { _ = await run("window.doklin.named(answer)", ["answer": answer]) }
    }

    /// The workspace's documents changed: the note's links follow.
    func documents(_ documents: [WorkspaceDocument]) {
        Task { _ = await run("window.doklin.documents(list)", ["list": documents.map(Self.json)]) }
    }

    /// The workspace's people changed, who can open the note did, or what
    /// is shared and which private libraries there are: the list `@` opens
    /// and the note's mentions follow.
    func people(_ people: [DirectoryPerson]?, readers: [String]?, shares: [String: DocLinks.ShareNamed]) {
        let nothing: Any = NSNull()
        let now: [String: Any] = [
            "people": people.map { $0.map(Self.json) as Any } ?? nothing,
            "readers": readers.map { $0 as Any } ?? nothing,
            "shares": shares.mapValues(Self.json),
        ]
        Task { _ = await run("window.doklin.people(now)", ["now": now]) }
    }

    private static func json(_ document: WorkspaceDocument) -> [String: Any] {
        let nothing: Any = NSNull()
        return [
            "path": document.path,
            "fileId": document.fileId.map { $0 as Any } ?? nothing,
            "section": document.section.map { $0 as Any } ?? nothing,
        ]
    }

    func command(_ name: String) {
        Task { _ = await run("window.doklin.command(name)", ["name": name]) }
    }

    func editable(_ on: Bool) {
        Task { _ = await run("window.doklin.editable(on)", ["on": on]) }
    }

    /// The table's panel shows another of its parts: the page selects what
    /// that part is about, and sends the panel as it is then.
    func tablePanel(show part: TablePanel.Part) {
        Task { _ = await run("window.doklin.tablePanel(part)", ["part": part.rawValue]) }
    }

    /// An entry of the table's panel, run on the note. A copy is the
    /// table as text, which the page hands back for the clipboard: true
    /// when something was copied.
    func tableRun(_ part: TablePanel.Part, _ name: String) async -> Bool {
        let arguments = ["part": part.rawValue, "name": name]
        guard let text = await run("return window.doklin.tableRun(part, name)", arguments) as? String else { return false }
        UIPasteboard.general.string = text
        return true
    }

    /// The keyboard, back in the panel's place: the note takes the keys,
    /// with the caret in the cell the panel was about.
    func focus() {
        Task { _ = await run("window.doklin.focus()") }
    }

    /// Editing is over: a panel that is up goes with it.
    func closeTablePanel() {
        guard tablePanel != nil else { return }
        tablePanel = nil
        Task { _ = await run("window.doklin.tablePanelClosed()") }
    }

    /// What this device says of sheets, said to the page: whether it opens
    /// a table as one, and whether one shows all a cell holds. Said when
    /// the page is ready, and again when either changes.
    private func tellSheets() {
        guard ready else { return }
        let set: [String: Any] = ["on": keyboard.attached, "wrap": sheetWrap]
        Task { _ = await run("window.doklin.sheets(set)", ["set": set]) }
    }

    /// The sheet bar's Wrap.
    func wrapSheets(_ on: Bool) {
        guard on != sheetWrap else { return }
        sheetWrap = on
        UserDefaults.standard.set(on, forKey: Self.wrapKey)
        tellSheets()
    }

    /// The sheet bar's way back: the note, at the sheet's table.
    func sheetLeave() {
        Task { _ = await run("window.doklin.sheetLeave()") }
    }

    /// The sheet bar's Fit columns: each as wide as what it holds.
    func sheetFit() {
        Task { _ = await run("window.doklin.sheetFit()") }
    }

    /// The selection menu's *Copy as Markdown*: the page puts the selected
    /// words on the clipboard as their source, and says so if it could not.
    func copyAsMarkdown() {
        Task { _ = await run("await window.doklin.copyAsMarkdown()") }
    }

    /// What `owner`'s note would hold if it were written now: nil once the
    /// page holds another screen's.
    func markdown(for owner: UUID) async -> EditorText? {
        guard holds(owner), let said = await run("return window.doklin.markdown()") as? [String: Any], holder == owner else { return nil }
        return EditorText(said)
    }

    /// Put the keyboard away.
    func blur() {
        Task { await blurred() }
    }

    /// Put the keyboard away, and hear what leaving the field said: a title
    /// left is handed over as it goes.
    func blurred() async {
        _ = await run("window.doklin.blur()")
    }

    /// Run `body` in the page, as an async function of `arguments`; its
    /// answer, or nil.
    private func run(_ body: String, _ arguments: [String: Any] = [:]) async -> Any? {
        let view = self.view
        return await withCheckedContinuation { (done: CheckedContinuation<Any?, Never>) in
            view.callAsyncJavaScript(body, arguments: arguments, in: nil, in: .page) { result in
                switch result {
                case .success(let value): done.resume(returning: value is NSNull ? nil : value)
                case .failure: done.resume(returning: nil)
                }
            }
        }
    }

    /// The message handler and navigation delegate, held weakly by the page
    /// they serve (WebKit keeps a message handler alive).
    private final class Relay: NSObject, WKScriptMessageHandler, WKNavigationDelegate {
        weak var page: EditorPage?

        func userContentController(_ controller: WKUserContentController, didReceive message: WKScriptMessage) {
            let body = message.body
            MainActor.assumeIsolated { page?.said(body) }
        }

        func webView(_ webView: WKWebView, decidePolicyFor action: WKNavigationAction) async -> WKNavigationActionPolicy {
            action.request.url?.scheme == EditorPage.scheme ? .allow : .cancel
        }

        func webViewWebContentProcessDidTerminate(_ webView: WKWebView) {
            // Its memory was taken back: load the editor again, ready for the next Edit.
            MainActor.assumeIsolated { page?.restart() }
        }
    }

    fileprivate func restart() {
        ready = false
        // The note it held is gone with it: its screen opens it again.
        holder = nil
        heard = nil
        if let page = URL(string: "\(Self.scheme)://app/index.html") {
            made?.load(URLRequest(url: page))
        }
    }
}

/// `doklin-editor://app/…`: the editor's own files, from the app; the note's
/// pictures (`/doc/<path>`), from the workspace on this iPhone; and the
/// Drive files the page was answered an address for (`/drive/…`,
/// `DriveServed`), from the engine's cache, by ranges where a player asks
/// for them. Nothing else.
private final class EditorFiles: NSObject, WKURLSchemeHandler {
    weak var page: EditorPage?
    private let editor = Bundle.main.url(forResource: "Editor", withExtension: nil)
    /// The asks for a Drive file still wanted: one that was stopped (a
    /// player that seeks stops the ask before) is never answered again.
    private var live: Set<ObjectIdentifier> = []
    /// How much of a file is handed over at a time.
    private static let chunk = 1 << 20

    func webView(_ webView: WKWebView, start task: any WKURLSchemeTask) {
        guard let url = task.request.url else {
            task.didFailWithError(URLError(.badURL))
            return
        }
        // `URL.path` is the path with its escapes read, as a Drive file's
        // address is read.
        if url.path.hasPrefix(DriveServed.root) {
            guard let asked = DriveServed(path: url.path), let file = MainActor.assumeIsolated({ page?.drive.file(asked) }) else {
                task.didFailWithError(URLError(.fileDoesNotExist))
                return
            }
            serve(file, to: task, at: url)
            return
        }
        let path = url.path.removingPercentEncoding ?? url.path
        var data: Data?
        if path.hasPrefix("/doc/") {
            let file = String(path.dropFirst("/doc/".count))
            if FileKind.of(file) == .image {
                data = MainActor.assumeIsolated { try? page?.files?.read(file) }
            }
        } else if let editor {
            let file = editor.appendingPathComponent(path == "/" ? "index.html" : String(path.dropFirst()))
            if file.standardizedFileURL.path.hasPrefix(editor.standardizedFileURL.path) {
                data = try? Data(contentsOf: file)
            }
        }
        guard let data else {
            task.didFailWithError(URLError(.fileDoesNotExist))
            return
        }
        // The page a custom view's islands are drawn in (src/viewIslands.ts)
        // is sealed as a browser's /app/island is (cloud-worker/web/_headers):
        // a sandbox of its own, wherever it is opened.
        if path == "/island.html",
            let response = HTTPURLResponse(
                url: url, statusCode: 200, httpVersion: "HTTP/1.1",
                headerFields: [
                    "Content-Type": "text/html; charset=utf-8", "Content-Length": String(data.count),
                    "Content-Security-Policy": "sandbox allow-scripts", "Referrer-Policy": "no-referrer",
                ]
            )
        {
            task.didReceive(response)
            task.didReceive(data)
            task.didFinish()
            return
        }
        task.didReceive(URLResponse(url: url, mimeType: Self.type(of: path), expectedContentLength: data.count, textEncodingName: nil))
        task.didReceive(data)
        task.didFinish()
    }

    func webView(_ webView: WKWebView, stop task: any WKURLSchemeTask) {
        live.remove(ObjectIdentifier(task))
    }

    /* A Drive file. */

    private struct Answer {
        let status: Int
        let headers: [String: String]
        let body: Data
    }

    /// Answer `task` with a Drive file, or the part of it the ask's `Range`
    /// names: a `<video>` and an `<audio>` read a file by ranges, and play
    /// nothing that does not answer them. The file is mapped, never read
    /// whole, and handed over a piece at a time.
    private func serve(_ file: NoteEditorDrive.Served, to task: any WKURLSchemeTask, at url: URL) {
        let id = ObjectIdentifier(task)
        live.insert(id)
        let range = task.request.value(forHTTPHeaderField: "Range")
        DispatchQueue.global(qos: .userInitiated).async {
            let answer = Self.read(file, range: range)
            DispatchQueue.main.async { [weak self] in
                guard let self, self.live.contains(id) else { return }
                guard let answer,
                    let response = HTTPURLResponse(url: url, statusCode: answer.status, httpVersion: "HTTP/1.1", headerFields: answer.headers)
                else {
                    self.live.remove(id)
                    task.didFailWithError(URLError(.cannotOpenFile))
                    return
                }
                task.didReceive(response)
                self.send(answer.body, from: 0, to: task, id: id)
            }
        }
    }

    private func send(_ body: Data, from: Int, to task: any WKURLSchemeTask, id: ObjectIdentifier) {
        // A stopped ask takes nothing more: WebKit raises on one that does.
        guard live.contains(id) else { return }
        let end = min(body.count, from + Self.chunk)
        if end > from { task.didReceive(body.subdata(in: (body.startIndex + from)..<(body.startIndex + end))) }
        if end >= body.count {
            live.remove(id)
            task.didFinish()
            return
        }
        DispatchQueue.main.async { [weak self] in self?.send(body, from: end, to: task, id: id) }
    }

    private static func read(_ file: NoteEditorDrive.Served, range: String?) -> Answer? {
        guard let data = try? Data(contentsOf: file.url, options: .alwaysMapped) else { return nil }
        var headers = ["Content-Type": file.mime, "Accept-Ranges": "bytes", "Cache-Control": "no-store"]
        switch ByteRange.parse(range, size: data.count) {
        case .whole:
            headers["Content-Length"] = String(data.count)
            return Answer(status: 200, headers: headers, body: data)
        case .part(let part):
            headers["Content-Length"] = String(part.count)
            headers["Content-Range"] = "bytes \(part.lowerBound)-\(part.upperBound - 1)/\(data.count)"
            return Answer(status: 206, headers: headers, body: data[(data.startIndex + part.lowerBound)..<(data.startIndex + part.upperBound)])
        case .none:
            headers["Content-Range"] = "bytes */\(data.count)"
            headers["Content-Length"] = "0"
            return Answer(status: 416, headers: headers, body: Data())
        }
    }

    private static func type(of path: String) -> String {
        switch (path as NSString).pathExtension.lowercased() {
        case "html": return "text/html"
        case "js", "mjs": return "text/javascript"
        case "css": return "text/css"
        case "json": return "application/json"
        case "svg": return "image/svg+xml"
        case "png": return "image/png"
        case "jpg", "jpeg": return "image/jpeg"
        case "gif": return "image/gif"
        case "webp": return "image/webp"
        case "avif": return "image/avif"
        case "heic": return "image/heic"
        case "woff2": return "font/woff2"
        case "woff": return "font/woff"
        case "ttf": return "font/ttf"
        case "wasm": return "application/wasm"
        default: return "application/octet-stream"
        }
    }
}

/// The editor's web view: WebKit's, with *Copy as Markdown* after Cut, Copy
/// and Paste in the menu over selected words. The page does the copying
/// (src/clipboard.ts), so the Mac's rule is the iPhone's.
private final class EditorWebView: WKWebView {
    override func buildMenu(with builder: any UIMenuBuilder) {
        super.buildMenu(with: builder)
        guard builder.system == .context, EditorPage.shared.selected else { return }
        let copy = UIAction(title: "Copy as Markdown") { _ in EditorPage.shared.copyAsMarkdown() }
        builder.insertSibling(UIMenu(title: "", options: .displayInline, children: [copy]), afterMenu: .standardEdit)
    }
}

extension WKWebView {
    /// WebKit puts a bar of its own over the keyboard (previous, next, done);
    /// the editor has its own, so WebKit's goes. Its content view becomes a
    /// subclass of itself with no accessory view.
    func dropInputAccessory() {
        guard let content = scrollView.subviews.first(where: { String(describing: type(of: $0)).hasPrefix("WKContent") }) else { return }
        let base: AnyClass = type(of: content)
        let name = "\(NSStringFromClass(base))_DoklinNoAccessory"
        var subclass: AnyClass? = NSClassFromString(name)
        if subclass == nil, let made = objc_allocateClassPair(base, name, 0) {
            let none: @convention(block) (AnyObject) -> UIView? = { _ in nil }
            class_addMethod(made, #selector(getter: UIResponder.inputAccessoryView), imp_implementationWithBlock(none), "@@:")
            objc_registerClassPair(made)
            subclass = made
        }
        if let subclass { object_setClass(content, subclass) }
    }
}

/// The editor's web view, in the screen whose note it holds. A screen
/// behind another, or in another tab, keeps its place for it: the web view
/// comes back once the page holds that screen's note again (`held`).
struct EditorSurface: UIViewRepresentable {
    /// Whether the page holds this screen's note (`EditorPage.holder`).
    let held: Bool

    func makeUIView(context: Context) -> UIView {
        let holder = UIView()
        holder.backgroundColor = .clear
        updateUIView(holder, context: context)
        return holder
    }

    func updateUIView(_ holder: UIView, context: Context) {
        let view = EditorPage.shared.view
        guard held, view.superview !== holder else { return }
        view.removeFromSuperview()
        view.frame = holder.bounds
        view.autoresizingMask = [.flexibleWidth, .flexibleHeight]
        holder.addSubview(view)
    }
}

/// What the editor would write: the note's markdown, and the records its
/// sidecar is to hold for the text's links, for the people it mentions and
/// for the widths of its tables' columns.
struct EditorText: Equatable {
    var markdown: String
    var links: [LinkRecord]
    var people: [PersonRecord]
    var tables: [TableCols]

    init(_ message: [String: Any]) {
        markdown = message["markdown"] as? String ?? ""
        func pairs(_ key: String) -> [(String, String)] {
            (message[key] as? [[Any]] ?? []).compactMap { pair in
                guard pair.count == 2, let id = pair[0] as? String, let what = pair[1] as? String else { return nil }
                return (id, what)
            }
        }
        links = pairs("links").map { LinkRecord(id: JSString($0.0), file: JSString($0.1)) }
        people = pairs("people").map { PersonRecord(id: JSString($0.0), member: JSString($0.1)) }
        tables = EditorSaid.tables(message["tables"])
    }
}

/// A Drive file the note asked to be shown (*Open in viewer*, a tap on a
/// picture, *Show in Drive*): in the viewer over the note, or (`folder`)
/// in its folder of the Drive.
struct DriveShowing: Identifiable, Equatable {
    let id = UUID()
    let target: DriveTarget
    let folder: Bool
}

/// What the + above the keyboard adds to the note.
enum NoteAdd: Identifiable {
    case photos, camera, files, drive

    var id: Self { self }
}

/* ---------- One note being edited ---------- */

/// A note being edited here: what the editor holds, what the file holds,
/// and saving the one into the other as typing pauses. While it is open,
/// other devices see it edited here and open it view-only; one that holds it
/// already makes it view-only here, until this iPhone takes over. Sync
/// merges what was typed here with what changed elsewhere meanwhile —
/// unless both changed while this editor held unsaved text: then the person
/// chooses, as on a Mac.
@MainActor
@Observable
final class NoteEditing {
    enum Phase: Equatable {
        case opening
        case editing
        case failed(String)
    }

    let model: DocumentModel
    /// The screen it edits for: the editor's page is its while it edits.
    let owner: UUID
    /// Whether the note's custom view, when it has one, is drawn while it
    /// is edited: this device shows it, rather than the plain note.
    let showsView: Bool
    private(set) var phase: Phase = .opening
    /// What the file holds, as far as this editing knows.
    private(set) var saved: String
    /// The note as the editor first had it: opening a note writes nothing.
    private var baseline: EditorText?
    /// What the editor holds now.
    private var current: EditorText?
    /// What this editing last wrote, or is writing.
    private var written: EditorText?
    /// The block at the note's top that the editor puts back on every
    /// write, and the tag list its chips were drawn with.
    private var head = ""
    private var shownTags: [TagDef] = []
    private(set) var saving = false
    /// The file changed elsewhere while something typed here was unsaved.
    var changedElsewhere = false
    var takingOver = false
    var failure: String?
    /// Somebody just mentioned who cannot open the note, and the sentence
    /// that says so: the screen offers to share it with them.
    var unshared: Unshared?
    /// A Drive file the note asked to be shown: the screen shows it.
    var showing: DriveShowing?
    @ObservationIgnored private var pending: Task<Void, Never>?
    /// The renames a title asked for, one after another.
    @ObservationIgnored private var renaming: Task<Void, Never>?

    init(model: DocumentModel, owner: UUID, showsView: Bool) {
        self.model = model
        self.owner = owner
        self.showsView = showsView
        saved = model.text ?? ""
    }

    /// What the editor holds now, as a write would hold it.
    var text: EditorText? { current ?? baseline }

    /// Typed here and not in the file yet.
    var unsaved: Bool {
        guard let current else { return false }
        return current != (written ?? baseline)
    }

    var lease: LeaseHolder? { model.lease }

    /// Open the note in the editor, with the caret at top-level block
    /// `block` — or, `naming`, in its title.
    func start(at block: Int?, prefix: String?, naming: Bool = false) async {
        let page = EditorPage.shared
        // Another screen's editing lets go of the page first.
        await page.free(for: owner)
        page.hold(editing: owner)
        await model.editing(true)
        let meta = try? model.workspace.files.text(DocLinks.metaFile(of: model.path))
        let workspace = model.workspace
        head = Frontmatter.split(saved).head
        shownTags = workspace.tagList
        await workspace.loadDirectory()
        let (people, readers) = Self.whom(model)
        await page.open(
            saved, meta: meta, path: model.path, name: model.title, workspace: workspace.name,
            documents: workspace.documents.documents, recent: workspace.recent?.files.map(\.path) ?? [], people: people,
            readers: readers, shares: Sections.named(in: workspace.status), files: workspace.files, block: block,
            prefix: prefix, naming: naming, tags: shownTags, drive: workspace, view: model.view, shown: showsView,
            reading: false, for: owner
        ) { [weak self] said in self?.hear(said) }
        page.editable(lease == nil && !changedElsewhere)
        // Somebody invited a minute ago can be mentioned: the domain is
        // asked who is here, when what this device holds is old.
        await workspace.loadDirectory(fresh: true)
    }

    /// Edit the note the page holds for reading (a note with a custom view,
    /// NoteReading.swift), in place: `loaded` is what it loaded, as the
    /// editor would write it. Nothing is loaded again: the note stays where
    /// it is, and the caret goes where a double tap asked for Edit, else to
    /// the block at the top of the screen.
    func start(inPlace loaded: EditorText) async {
        let page = EditorPage.shared
        page.hold(editing: owner)
        page.take(owner) { [weak self] said in self?.hear(said) }
        head = Frontmatter.split(saved).head
        shownTags = model.workspace.tagList
        baseline = loaded
        current = loaded
        written = nil
        phase = .editing
        page.edit(lease == nil && !changedElsewhere)
        await model.editing(true)
        await model.workspace.loadDirectory(fresh: true)
    }

    /// Whom `model`'s note can mention: the workspace's people (no agent is
    /// one), once it is known who they are and which section the note is
    /// in. And who can open it, by member id: nil when everyone can.
    static func whom(_ model: DocumentModel) -> (people: [DirectoryPerson]?, readers: [String]?) {
        let workspace = model.workspace
        let place = workspace.place(of: model.path)
        let people = workspace.status == nil || place == .nowhere ? nil : workspace.directory.filter(\.isPerson)
        return (people, workspace.status.flatMap { Sections.people(of: place, in: $0) })
    }

    /// Sync moved the note, or renamed it as somebody renamed it: the editor
    /// shows its name now, its links lead from where it is, and other
    /// devices see it edited there.
    func relocated() {
        guard phase == .editing else { return }
        EditorPage.shared.named(model.title, note: model.path, title: model.title, problem: nil)
        Task { await model.editing(true) }
    }

    /// The workspace's documents changed: the editor shows the note's links
    /// where their files are now.
    func documentsChanged() {
        guard phase == .editing else { return }
        EditorPage.shared.documents(model.workspace.documents.documents)
    }

    /// The workspace's people changed, who can open the note did, or what
    /// is shared and which private libraries there are: the editor offers
    /// them, and names them, as they are now.
    func peopleChanged() {
        guard phase == .editing else { return }
        let (people, readers) = Self.whom(model)
        EditorPage.shared.people(people, readers: readers, shares: Sections.named(in: model.workspace.status))
    }

    private func hear(_ said: EditorPage.Said) {
        switch said {
        case .loaded(let markdown):
            baseline = markdown
            current = markdown
            written = nil
            phase = .editing
        case .changed(let markdown):
            current = markdown
            schedule()
        case .relinked(let text):
            // With nothing unsaved, that is the note now: nothing to save
            // until the person types. Unsaved typing goes with it.
            if unsaved {
                current = text
                schedule()
            } else {
                baseline = text
                current = text
                written = nil
            }
        case .notice(let message, let share):
            // Somebody who can't open the note, where this person may share
            // it: the sentence comes with the way to. Anything else is said.
            if let share, let person = model.workspace.mentionable.first(where: { $0.id == share }),
               model.workspace.shareable(ShareTarget(path: model.path, isFolder: false)) {
                unshared = Unshared(person: person, message: message)
            } else {
                model.problem = message
            }
        case .failed(let message):
            phase = .failed(message)
        case .title(let title, let left):
            rename(to: title, left: left)
        case .driveShow(let target, let folder):
            showing = DriveShowing(target: target, folder: folder)
        case .follow, .thread, .edit, .top:
            // Said only while a note is read: an edited one takes a tap as
            // the caret's.
            break
        }
    }

    /// Make `title` the note's name, after any rename asked for before it.
    /// What was typed into the note goes into the file first. Why it can't
    /// be is said under the title — or, once the title was left, here, as
    /// the title goes back to the name.
    private func rename(to title: String, left: Bool) {
        let before = renaming
        renaming = Task {
            await before?.value
            var problem: String?
            do {
                pending?.cancel()
                await save()
                try await model.rename(to: title)
                // Other devices see the note edited under its new name.
                await model.editing(true)
            } catch {
                problem = (error as? DoklinError)?.message ?? error.localizedDescription
            }
            if left, let problem { model.problem = problem }
            EditorPage.shared.named(model.title, note: model.path, title: title, problem: problem)
        }
    }

    /// Save once the typing pauses.
    private func schedule() {
        pending?.cancel()
        guard unsaved, !changedElsewhere else { return }
        pending = Task {
            try? await Task.sleep(nanoseconds: 700_000_000)
            guard !Task.isCancelled else { return }
            await save()
        }
    }

    /// Write what was typed. True when the file now holds it.
    @discardableResult
    func save() async -> Bool {
        if let now = await EditorPage.shared.markdown(for: owner), phase == .editing { current = now }
        guard unsaved, let typed = current else { return true }
        guard !changedElsewhere else { return false }
        saving = true
        defer { saving = false }
        written = typed
        do {
            try await model.save(typed.markdown, links: typed.links, people: typed.people, tables: typed.tables, over: saved)
            saved = typed.markdown
            return true
        } catch is DocumentModel.ChangedElsewhere {
            written = nil
            pending?.cancel()
            changedElsewhere = true
            EditorPage.shared.editable(false)
        } catch {
            written = nil
            failure = (error as? DoklinError)?.message ?? error.localizedDescription
        }
        return false
    }

    /// The workspace's tag list changed: the chips are drawn with it.
    func tagsChanged() {
        guard model.workspace.tagList != shownTags else { return }
        shownTags = model.workspace.tagList
        EditorPage.shared.head(head, tags: shownTags)
    }

    /// Files of the workspace changed: when this note is one of them and
    /// not by this editing's hand, take the new text — or, with unsaved
    /// typing here, ask. True when the note is gone and editing is over.
    func heardChange() async -> Bool {
        guard model.isAffected(by: model.workspace.lastChanged) else { return false }
        if !model.exists {
            // Moved or removed on another device, or its folder left this
            // iPhone: there is nothing here to save into. The editing is
            // over, so it lets go of the page: the next note opens in it.
            pending?.cancel()
            EditorPage.shared.closeTablePanel()
            await model.editing(false)
            EditorPage.shared.release(owner)
            return true
        }
        guard let disk = try? model.workspace.files.text(model.path), disk != saved, disk != written?.markdown else { return false }
        // Only the block changed — a tag set on another device: the editor
        // puts the new one back from now on, and nothing typed is in the way.
        let now = Frontmatter.split(disk)
        if now.body == Frontmatter.split(saved).body {
            adopt(now.head, of: disk)
            return false
        }
        if unsaved {
            pending?.cancel()
            changedElsewhere = true
            EditorPage.shared.editable(false)
        } else {
            saved = disk
            await start(at: nil, prefix: nil)
        }
        return false
    }

    /// The file is `disk`, which differs from what this editing knows only
    /// in its block, `newHead`: every text it holds takes that block.
    private func adopt(_ newHead: String, of disk: String) {
        let old = head
        let rehead = { (text: EditorText?) -> EditorText? in
            guard var text, text.markdown.unicodeScalars.starts(with: old.unicodeScalars) else { return text }
            text.markdown = newHead + String(text.markdown.unicodeScalars.dropFirst(old.unicodeScalars.count))
            return text
        }
        saved = disk
        baseline = rehead(baseline)
        current = rehead(current)
        written = rehead(written)
        head = newHead
        EditorPage.shared.head(newHead, tags: shownTags)
    }

    func reload() async {
        guard let disk = try? model.workspace.files.text(model.path) else { return }
        changedElsewhere = false
        saved = disk
        await start(at: nil, prefix: nil)
    }

    func keepMine() async {
        changedElsewhere = false
        // What the other device wrote stays in the note's history.
        saved = (try? model.workspace.files.text(model.path)) ?? saved
        EditorPage.shared.editable(lease == nil)
        await save()
    }

    func takeOver() {
        takingOver = true
        Task { await model.takeOver() }
    }

    /// Another device's hold came or went.
    func leaseChanged() {
        takingOver = false
        EditorPage.shared.editable(lease == nil && !changedElsewhere)
    }

    /// Done: once what was typed is in the file — never over typing that is
    /// not, which the banner or the alert explains. True when it is over.
    func finish() async -> Bool {
        // A title being left as Done is tapped is the note's name first.
        await EditorPage.shared.blurred()
        await renaming?.value
        pending?.cancel()
        guard await save() else { return false }
        EditorPage.shared.closeTablePanel()
        EditorPage.shared.blur()
        await model.editing(false)
        EditorPage.shared.release(owner)
        model.load()
        return true
    }

    /// Leaving without Done (the app goes to the background, the screen
    /// closes): what was typed is written.
    func leave() async {
        await EditorPage.shared.blurred()
        await renaming?.value
        pending?.cancel()
        await save()
        EditorPage.shared.closeTablePanel()
        await model.editing(false)
        EditorPage.shared.release(owner)
    }
}

/* ---------- The bar over the keyboard ---------- */

/// What can be done to the words while editing: the marks, lists and to-dos,
/// undo — and *Aa*, which turns the block into another kind. In a table it
/// holds the table's keys instead: the cell before and the cell after, a
/// line break in the cell, a row under this one and a column right of it,
/// and *More*, which brings the table's panel up in the keyboard's place.
///
/// Before the words' keys is **+** (docs/drive.md, *Files in notes*):
/// a picture or a file put into the note at the caret, from Photos, the
/// camera or Files (uploaded to the Drive), or one the Drive already holds.
struct EditorBar: View {
    @Binding var turning: Bool
    /// What + asks for; nil where the note's workspace has no Drive to put
    /// a file in, and there is no +.
    var add: ((NoteAdd) -> Void)?

    private var page: EditorPage { EditorPage.shared }

    var body: some View {
        HStack(spacing: 2) {
            if page.table != nil || page.tablePanel != nil {
                tableKeys
            } else {
                textKeys
            }
        }
        .padding(.horizontal, 8)
        .padding(.vertical, 6)
        .glassEffect(.regular, in: Capsule())
    }

    @ViewBuilder private var textKeys: some View {
        if let add {
            Menu {
                Button {
                    add(.photos)
                } label: {
                    Label(DriveWords.notePhotos, systemImage: "photo.on.rectangle")
                }
                .accessibilityIdentifier("note-add-photos")
                Button {
                    add(.camera)
                } label: {
                    Label(DriveWords.noteCamera, systemImage: "camera")
                }
                .accessibilityIdentifier("note-add-camera")
                Button {
                    add(.files)
                } label: {
                    Label(DriveWords.filesApp, systemImage: "folder")
                }
                .accessibilityIdentifier("note-add-files")
                Divider()
                Button {
                    add(.drive)
                } label: {
                    Label {
                        Text(DriveWords.drive)
                        Text(DriveWords.noteDriveHint)
                    } icon: {
                        Image(systemName: "externaldrive")
                    }
                }
                .accessibilityIdentifier("note-add-drive")
            } label: {
                Image(systemName: "plus")
                    .font(.body.weight(.medium))
                    .frame(width: 38, height: 34)
                    .foregroundStyle(Theme.text1)
                    .contentShape(Rectangle())
            }
            .menuOrder(.fixed)
            .accessibilityLabel(DriveWords.addToNote)
            .accessibilityIdentifier("note-add")
        }
        tool("textformat", "Turn into", on: turning) {
            turning.toggle()
            if turning { page.blur() }
        }
        .accessibilityIdentifier("turn-into")
        tool("bold", "Bold", on: page.marks.contains("strong")) { page.command("bold") }
        tool("italic", "Italic", on: page.marks.contains("emphasis")) { page.command("italic") }
        tool("list.bullet", "List", on: page.block == "bullet") { page.command("bullet") }
        tool("checklist", "To-do", on: page.block == "todo") { page.command("todo") }
        Spacer(minLength: 4)
        tool("arrow.uturn.backward", "Undo") { page.command("undo") }
        tool("arrow.uturn.forward", "Redo") { page.command("redo") }
        tool("keyboard.chevron.compact.down", "Hide keyboard") {
            turning = false
            page.blur()
        }
    }

    /// Every key but *More* and *Undo* is one of the keyboard's: pressed
    /// with the panel up, the page puts the panel away and takes the keys.
    @ViewBuilder private var tableKeys: some View {
        tool("chevron.left", "Previous cell") { page.command("tablePrevious") }
            .accessibilityIdentifier("table-previous")
        tool("chevron.right", "Next cell") { page.command("tableNext") }
            .accessibilityIdentifier("table-next")
        tool("arrow.turn.down.left", "Line break") { page.command("tableBreak") }
            .accessibilityIdentifier("table-break")
        key("Add row") { page.command("tableAddRow") } icon: { InsertGlyph(side: .below) }
            .accessibilityIdentifier("table-add-row")
        key("Add column") { page.command("tableAddColumn") } icon: { InsertGlyph(side: .right) }
            .accessibilityIdentifier("table-add-column")
        tool("ellipsis", "More", on: page.tablePanel != nil) { page.command("tableMore") }
            .accessibilityIdentifier("table-more")
        Spacer(minLength: 4)
        tool("arrow.uturn.backward", "Undo") { page.command("undo") }
        if page.tablePanel != nil {
            tool("keyboard", "Show keyboard") { page.focus() }
                .accessibilityIdentifier("show-keyboard")
        } else {
            tool("keyboard.chevron.compact.down", "Hide keyboard") { page.blur() }
        }
    }

    private func tool(_ symbol: String, _ label: String, on: Bool = false, run: @escaping () -> Void) -> some View {
        key(label, on: on, run: run) {
            Image(systemName: symbol)
                .font(.body.weight(.medium))
        }
    }

    private func key<Icon: View>(_ label: String, on: Bool = false, run: @escaping () -> Void, @ViewBuilder icon: () -> Icon) -> some View {
        Button(action: run) {
            icon()
                .frame(width: 38, height: 34)
                .foregroundStyle(on ? Theme.accent : Theme.text1)
                .background(on ? Theme.accentWash : Color.clear, in: RoundedRectangle(cornerRadius: 9))
        }
        .buttonStyle(.plain)
        .accessibilityLabel(label)
        .accessibilityAddTraits(on ? .isSelected : [])
    }
}

/// *Aa*: the block as another kind, the marks, and a table put in under
/// the block, in place of the keyboard.
struct TurnIntoPanel: View {
    let done: () -> Void

    private var page: EditorPage { EditorPage.shared }
    private let kinds: [(String, String, String)] = [
        ("text", "Text", "text.alignleft"),
        ("heading1", "Heading 1", "textformat.size.larger"),
        ("heading2", "Heading 2", "textformat.size"),
        ("heading3", "Heading 3", "textformat.size.smaller"),
        ("bullet", "List", "list.bullet"),
        ("ordered", "Numbered", "list.number"),
        ("todo", "To-do", "checklist"),
        ("quote", "Quote", "text.quote"),
        ("codeBlock", "Code", "curlybraces"),
    ]

    var body: some View {
        VStack(alignment: .leading, spacing: 14) {
            Text("Turn into")
                .font(.footnote.weight(.semibold))
                .foregroundStyle(Theme.text2)
            LazyVGrid(columns: Array(repeating: GridItem(.flexible(), spacing: 8), count: 3), spacing: 8) {
                ForEach(kinds, id: \.0) { kind in
                    Button {
                        page.command(kind.0)
                        done()
                    } label: {
                        VStack(spacing: 6) {
                            Image(systemName: kind.2)
                                .font(.title3)
                            Text(kind.1)
                                .font(.caption)
                        }
                        .frame(maxWidth: .infinity, minHeight: 54)
                        .foregroundStyle(page.block == kind.0 ? Theme.accent : Theme.text1)
                        .background(page.block == kind.0 ? Theme.accentWash : Theme.sunken, in: RoundedRectangle(cornerRadius: 12))
                    }
                    .buttonStyle(.plain)
                    .accessibilityAddTraits(page.block == kind.0 ? .isSelected : [])
                }
            }
            Text("Insert")
                .font(.footnote.weight(.semibold))
                .foregroundStyle(Theme.text2)
            LazyVGrid(columns: Array(repeating: GridItem(.flexible(), spacing: 8), count: 3), spacing: 8) {
                Button {
                    page.command("table")
                    done()
                } label: {
                    VStack(spacing: 6) {
                        Image(systemName: "tablecells")
                            .font(.title3)
                        Text("Table")
                            .font(.caption)
                    }
                    .frame(maxWidth: .infinity, minHeight: 54)
                    .foregroundStyle(Theme.text1)
                    .background(Theme.sunken, in: RoundedRectangle(cornerRadius: 12))
                }
                .buttonStyle(.plain)
                .accessibilityIdentifier("insert-table")
            }
            HStack(spacing: 8) {
                mark("bold", "B", "strong", "Bold")
                mark("italic", "I", "emphasis", "Italic")
                mark("strike", "S", "strike_through", "Strikethrough")
                mark("code", "`a`", "inlineCode", "Code")
                Spacer()
                Button { page.command("outdent") } label: { Image(systemName: "decrease.indent") }
                    .accessibilityLabel("Outdent")
                Button { page.command("indent") } label: { Image(systemName: "increase.indent") }
                    .accessibilityLabel("Indent")
            }
            .buttonStyle(.glass)
        }
        .padding(16)
        .background(Theme.sheet)
    }

    private func mark(_ command: String, _ title: String, _ name: String, _ label: String) -> some View {
        Button {
            page.command(command)
        } label: {
            Text(title)
                .font(.body.weight(command == "bold" ? .bold : .regular))
                .italic(command == "italic")
                .strikethrough(command == "strike")
                .frame(minWidth: 28)
                .foregroundStyle(page.marks.contains(name) ? Theme.accent : Theme.text1)
        }
        .accessibilityLabel(label)
        .accessibilityAddTraits(page.marks.contains(name) ? .isSelected : [])
    }
}

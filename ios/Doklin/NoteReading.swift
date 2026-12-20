// A note with a custom view, read in the editor's page (docs/views.md): drawn
// in its view, as a Mac draws it, where the reader would show it plain. The
// page is the one the editor runs in (NoteEditor.swift), loaded read-only:
// no keyboard, its links followed by the screen, a tap on a comment's words
// opens its thread, a double tap asks for Edit there. Edit turns the same
// page editable, in place (`NoteEditing.start(inPlace:)`), and Done hands it
// back here.
//
// The page holds one note at a time. A screen whose note it no longer holds
// (another screen opened one in it, or its web content was started again)
// opens its note again when it shows, at the block that was at the top of
// the screen.

import DoklinKit
import SwiftUI

@MainActor
@Observable
final class NoteReading {
    enum Phase: Equatable {
        case opening
        case shown
        /// The page can't show the note: the reader shows it instead.
        case failed(String)
    }

    /// What the page asked of the screen while the note is read.
    enum Ask: Equatable {
        /// A link tapped; `closed`, one to a document this person can't open.
        case follow(String, closed: Bool)
        /// A comment's words tapped: its thread.
        case thread(String)
        /// A double tap: Edit, there.
        case edit
        /// A Drive file the note shows, to be shown.
        case drive(DriveShowing)
    }

    struct Asked: Identifiable, Equatable {
        let id = UUID()
        let ask: Ask
    }

    let model: DocumentModel
    /// The screen it reads for (`EditorPage.holder`).
    let owner: UUID
    private(set) var phase: Phase = .opening
    /// What the page asked, for the screen to do.
    var asked: Asked?
    /// What the page loaded, as the editor would write it: what Edit, in
    /// place, starts from.
    @ObservationIgnored private var loaded: EditorText?
    /// The note's text and view the page shows.
    @ObservationIgnored private var source: String?
    @ObservationIgnored private var drawn: String?
    /// The note's block at the top of the screen, for when the page is this
    /// note's again, and where Edit starts when it opens the note anew.
    @ObservationIgnored private(set) var top: (block: Int, prefix: String)?
    /// A `show` under way, and whether it was asked again meanwhile.
    @ObservationIgnored private var opening = false
    @ObservationIgnored private var again = false

    init(model: DocumentModel, owner: UUID) {
        self.model = model
        self.owner = owner
    }

    /// The page holds this note as it is now, read: what Edit, in place,
    /// starts from. Nil when it doesn't, and Edit loads it.
    var inPlace: EditorText? {
        guard EditorPage.shared.holds(owner), phase == .shown, source == model.text else { return nil }
        return loaded
    }

    /// Show the note in the page, read, drawn in its view: opened in it,
    /// unless the page holds it as it is now, when only a view that
    /// changed is drawn again. Asked again while it opens, it looks again
    /// once that is done, rather than open the note twice at once.
    func show() async {
        guard !opening else {
            again = true
            return
        }
        opening = true
        defer { opening = false }
        repeat {
            again = false
            await showOnce()
        } while again
    }

    private func showOnce() async {
        let page = EditorPage.shared
        guard let now = model.text else { return }
        if page.holds(owner), phase == .shown, source == now {
            if drawn != model.view {
                drawn = model.view
                page.view(model.view, shown: true)
            }
            return
        }
        // Another screen's editing lets go of the page first. The screen
        // went meanwhile, and nothing asked again: nothing to open.
        await page.free(for: owner)
        guard !Task.isCancelled || again, let text = model.text else { return }
        phase = .opening
        source = text
        drawn = model.view
        loaded = nil
        let workspace = model.workspace
        let meta = try? workspace.files.text(DocLinks.metaFile(of: model.path))
        await workspace.loadDirectory()
        let (people, readers) = NoteEditing.whom(model)
        await page.open(
            text, meta: meta, path: model.path, name: model.title, workspace: workspace.name,
            documents: workspace.documents.documents, recent: workspace.recent?.files.map(\.path) ?? [], people: people,
            readers: readers, shares: Sections.named(in: workspace.status), files: workspace.files, block: top?.block,
            prefix: top?.prefix, naming: false, tags: workspace.tagList, drive: workspace, view: model.view, shown: true,
            reading: true, for: owner
        ) { [weak self] said in self?.hear(said) }
    }

    /// The page is given to an editing that opens the note in it anew, or
    /// is left as an editing had it while the note is shown plain: the note
    /// is opened again when it is next read in it.
    func letGo() {
        phase = .opening
        source = nil
        loaded = nil
    }

    /// Done, after editing in the page while the note is read in it: the
    /// page reads the note again, as the editing left it (`text`), where it
    /// is.
    func resume(after text: EditorText?) {
        let page = EditorPage.shared
        guard page.holds(owner) else {
            phase = .opening
            return
        }
        page.take(owner) { [weak self] said in self?.hear(said) }
        page.read()
        source = model.text
        if let text { loaded = text }
        phase = .shown
    }

    /// The note's view changed while it was edited in place, or this device
    /// chose the plain note or the view: drawn again in the page that holds
    /// it, edited or read.
    func redraw(shown: Bool) {
        guard EditorPage.shared.holder == owner else { return }
        drawn = shown ? model.view : nil
        EditorPage.shared.view(model.view, shown: shown)
    }

    /// The workspace's documents changed: the note's links show where their
    /// files are now.
    func documentsChanged() {
        guard EditorPage.shared.holds(owner), phase == .shown else { return }
        EditorPage.shared.documents(model.workspace.documents.documents)
    }

    /// Its people, who can open the note, or the shares changed: the
    /// note's mentions are named as they are now.
    func peopleChanged() {
        guard EditorPage.shared.holds(owner), phase == .shown else { return }
        let (people, readers) = NoteEditing.whom(model)
        EditorPage.shared.people(people, readers: readers, shares: Sections.named(in: model.workspace.status))
    }

    /// The outline: a heading, `block` of the note's top-level blocks, at
    /// the top of the screen.
    func scroll(to block: Int, prefix: String) {
        guard EditorPage.shared.holds(owner) else { return }
        top = (block, prefix)
        EditorPage.shared.scroll(to: block, prefix: prefix)
    }

    private func hear(_ said: EditorPage.Said) {
        switch said {
        case .loaded(let text):
            loaded = text
            phase = .shown
        case .relinked(let text):
            loaded = text
        case .changed, .title:
            // A note read here is never written, nor renamed.
            break
        case .failed(let message):
            phase = .failed(message)
        case .notice(let message, _):
            model.problem = message
        case .follow(let href, let closed):
            asked = Asked(ask: .follow(href, closed: closed))
        case .thread(let id):
            asked = Asked(ask: .thread(id))
        case .edit:
            asked = Asked(ask: .edit)
        case .top(let block, let prefix):
            top = (block, prefix)
        case .driveShow(let target, let folder):
            asked = Asked(ask: .drive(DriveShowing(target: target, folder: folder)))
        }
    }
}

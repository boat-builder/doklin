import DoklinKit
import SwiftUI
import UIKit

/// One document, open for reading: its title, which is its name; its tags;
/// where it is and who can open it, who made it or changed it last, and —
/// when it changed since this person last read it here — what changed, marked. *Edit*, or a double tap
/// on a paragraph, edits it right here, and a double tap on the title edits
/// that: a new title renames the file. Its comments, its link, its page on
/// the web and its history are in the bar along the bottom. A note with a
/// custom view is read in the editor's page, drawn in its view
/// (NoteReading.swift), unless this device shows it plain, and edited
/// there in place; *More* switches between the two.
struct DocumentView: View {
    @Binding var route: [Route]
    @State private var model: DocumentModel
    @State private var comments: CommentsModel
    /// The note being edited here, while it is.
    @State private var session: NoteEditing?
    /// This screen, as the editor's page knows it: the page holds this
    /// screen's note while `EditorPage.holder` is it.
    @State private var pageOwner: UUID
    /// The note read in the editor's page, drawn in its custom view.
    @State private var noteReading: NoteReading
    /// What the page said of the note's view: whether Doklin reads it, and
    /// what of it no longer fits the note.
    @State private var fitted: Fitted?
    /// The screen is the one shown in its stack.
    @State private var inFront = false
    /// *Remove the view…*, while it is asked.
    @State private var removingView = false
    /// *Aa*: the panel that turns a block into another kind, in place of the keyboard.
    @State private var turning = false
    /// The top-level block at the top of the screen, by id: where Edit starts.
    @State private var topBlock: Int?
    @State private var showingPage = false
    @State private var scrollTarget: Int?
    /// The comments sheet, and what it opens on: a thread, or words for a new one.
    @State private var commentStart: CommentStart?
    @State private var publishing = false
    /// *Share*, while its sheet is up.
    @State private var sharing: ShareTarget?
    /// The path this screen was opened with: the document's own moves under
    /// it, by a new title or by sync.
    private let opened: String
    /// *New tag* or *Edit*, while one is up.
    @State private var tagSheet: TagSheet?
    /// *Pick a day…* for a date tag: the calendar, over the note.
    @State private var dayPick: DayPick?
    /// *Pick a person…* for a person tag: the people, over the note.
    @State private var personPick: PersonPick?
    /// Somebody just put in a person tag who cannot open the note: the
    /// sentence that says so, with the way to share it with them.
    @State private var taggedUnshared: Unshared?
    /// The words a search found, while the find bar is up.
    @State private var find: String?
    @State private var found: FindResult?
    @State private var foundIndex = 0
    /// The source line a search found, for when its words span markup.
    private let foundLine: Int?
    /// A note just made: it opens in the editor, to be named.
    @State private var naming: Bool
    /// *Info*, while its sheet is up.
    @State private var showingInfo = false
    /// The changes since it was read, while they are marked.
    @State private var changesShown = true
    @State private var changeIndex: Int?
    @Environment(\.openURL) private var openInSystem
    @Environment(Workspaces.self) private var device
    @Environment(Toaster.self) private var toaster
    @Environment(Shell.self) private var shell
    @Environment(\.scenePhase) private var scenePhase
    /// A link to a Drive file, tapped in the note: its viewer rises here.
    @State private var driveLink: DriveLinkAsk?
    /// What the + above the keyboard was asked for (`NoteAdding`).
    @State private var adding: NoteAdd?

    init(workspace: Workspace, path: String, route: Binding<[Route]>, find: String? = nil, line: Int? = nil, naming: Bool = false) {
        _route = route
        let model = DocumentModel(workspace: workspace, path: path)
        let owner = UUID()
        _model = State(initialValue: model)
        _pageOwner = State(initialValue: owner)
        _noteReading = State(initialValue: NoteReading(model: model, owner: owner))
        _comments = State(initialValue: CommentsModel(workspace: workspace, path: path))
        _find = State(initialValue: find)
        _naming = State(initialValue: naming)
        foundLine = line
        opened = path
    }

    private var workspace: Workspace { model.workspace }

    // In three parts: one chain of every modifier is more than the compiler
    // type-checks in reasonable time.
    var body: some View {
        linking
            .alert("Not saved", isPresented: Binding(get: { session?.failure != nil }, set: { if !$0 { session?.failure = nil } })) {
                Button("OK", role: .cancel) { session?.failure = nil }
            } message: {
                Text(session?.failure ?? "")
            }
            .sheet(item: $commentStart) { start in
                // A link in a comment opens its document on this note's
                // stack, the comments put away; so does the webhook of an
                // agent whose key was refused.
                CommentsView(model: comments, start: start, mayComment: mayComment, openDocument: { path in
                    commentStart = nil
                    route.append(.document(path))
                }, openWebhook: { agent in
                    commentStart = nil
                    route.append(.webhook(agent, .key))
                })
            }
            .sheet(isPresented: $publishing) {
                PublishView(workspace: workspace, path: model.path) { route.append(.publishedPages) }
            }
            .sheet(item: $sharing) { target in
                ShareSheet(workspace: workspace, target: target)
            }
            .sheet(item: $tagSheet) { TagSheetView(sheet: $0, workspace: workspace, toaster: toaster) }
            .sheet(isPresented: $showingInfo) { InfoSheet(model: model) }
            .sheet(item: $dayPick) { pick in
                DaySheet(name: pick.name, held: pick.held) { day in Task { await model.setTag(pick.name, to: day) } }
            }
            .sheet(item: $personPick) { pick in
                PersonSheet(
                    name: pick.name, current: pick.current, people: workspace.mentionable, readers: workspace.readers(of: model.path)
                ) { person in tagPerson(pick.name, person) }
            }
            .alert("Doklin", isPresented: Binding(get: { taggedUnshared != nil }, set: { if !$0 { taggedUnshared = nil } }),
                   presenting: taggedUnshared) { unshared in
                Button("Share") {
                    sharing = ShareTarget(path: model.path, isFolder: false, pick: unshared.person.id)
                }
                Button("Not now", role: .cancel) {}
            } message: { unshared in
                Text(unshared.message)
            }
            .alert("Doklin", isPresented: problemShown) {
                Button("OK", role: .cancel) { model.problem = nil }
            } message: {
                Text(model.problem ?? "")
            }
            // Somebody just mentioned can't open the note: the sentence
            // that says so, with the way to share it with them.
            .alert("Doklin", isPresented: unsharedShown, presenting: session?.unshared) { unshared in
                Button("Share") {
                    sharing = ShareTarget(path: model.path, isFolder: false, pick: unshared.person.id)
                }
                .accessibilityIdentifier("mention-share")
                Button("Not now", role: .cancel) {}
            } message: { unshared in
                Text(unshared.message)
            }
            .modifier(FindQuestion(asking: $askingFind, words: $findWords) { words in
                let wanted = words.trimmingCharacters(in: .whitespacesAndNewlines)
                guard !wanted.isEmpty else { return }
                find = wanted
                foundIndex = 0
                markFound()
            })
    }

    /// The note, the viewer a link to a Drive file in it opens, and what
    /// the editor's + raises.
    private var linking: some View {
        viewed
            .modifier(DriveLinkOpening(workspace: workspace, ask: $driveLink, back: model.title))
            .modifier(NoteAdding(workspace: workspace, ask: $adding) { model.problem = $0 })
            .onChange(of: session?.showing) { _, asked in
                if let asked { show(asked) }
            }
    }

    /// A note's custom view: whether Doklin reads it, asked of the page
    /// whenever the view or the note changes; the note read in the page
    /// while it is drawn there; what the page asks while it is read; and
    /// *Remove the view…*, asked.
    private var viewed: some View {
        following
            .task(id: FitAsk(view: model.isNote ? model.view : nil, note: model.text, name: model.title)) {
                guard model.isNote, let view = model.view, let text = model.text else {
                    fitted = nil
                    return
                }
                let fit = await EditorPage.shared.fit(view, note: text, name: model.title)
                guard !Task.isCancelled else { return }
                fitted = Fitted(view: view, fit: fit)
            }
            // Read in the page whenever it shows here: opened in it again
            // when another screen opened its note in it meanwhile, or its
            // web content started again.
            .task(id: PageAsk(on: inPage && session == nil && inFront, note: model.text, view: model.view, lost: EditorPage.shared.holder != pageOwner)) {
                guard inPage, session == nil, inFront else { return }
                await noteReading.show()
            }
            .onChange(of: noteReading.asked) { _, asked in
                guard let asked else { return }
                noteReading.asked = nil
                switch asked.ask {
                case .follow(let href, let closed):
                    if closed {
                        model.problem = LinkProblem.closed(in: workspace.name)
                    } else if DocLinks.driveLink(href) != nil {
                        followDrive(href)
                    } else {
                        follow(href)
                    }
                case .thread(let id):
                    commentStart = CommentStart(version: .md, thread: id)
                case .edit:
                    startEditing(at: nil)
                case .drive(let showing):
                    show(showing)
                }
            }
            // Its view written elsewhere while it is edited: drawn again,
            // in place.
            .onChange(of: model.view) {
                if session != nil { noteReading.redraw(shown: !showsPlain) }
            }
            .alert(ViewWords.removeViewTitle, isPresented: $removingView) {
                Button(ViewWords.removeViewConfirm, role: .destructive) { removeView() }
                    .accessibilityIdentifier("remove-view-confirm")
                Button("Cancel", role: .cancel) {}
            } message: {
                Text(ViewWords.removeViewBody(trash: false))
            }
    }

    /// Where this device keeps its choice of the note's view or the plain
    /// note (`ViewChoice`): where the note is on this iPhone.
    private var viewChoiceKey: String { workspace.files.absolute(model.path) }

    /// This device shows the note plain, though it has a view.
    private var showsPlain: Bool { ViewChoice.shared.showsPlain(viewChoiceKey) }

    /// The note has a view that this device shows, and nothing asks for the
    /// plain note now (a search, whose words the reader marks).
    private var wantsView: Bool {
        model.isNote && model.view != nil && !showsPlain && !showingPage && find == nil
    }

    /// The page is still to say whether Doklin reads the note's view.
    private var deciding: Bool { wantsView && fitted == nil }

    /// The note is read in the editor's page, drawn in its view: it has a
    /// view this device shows, Doklin reads it, and the page can show the
    /// note. Otherwise the reader shows it plain. A view written anew is
    /// taken as the last one was until the page has said (the page draws
    /// only one it reads), so the note does not leave the page meanwhile.
    private var inPage: Bool {
        guard wantsView, fitted?.fit?.reads == true else { return false }
        if case .failed = noteReading.phase { return false }
        return true
    }

    /// The first thing of the note's view that no longer fits the note (or
    /// why Doklin can't read it); nil while it fits.
    private var misfit: String? {
        guard let fitted, fitted.view == model.view else { return nil }
        return fitted.fit?.problems.first
    }

    /// *Copy a prompt…*: one an agent is handed to make the note's view,
    /// change it, or fix what no longer fits.
    private func copyPrompt(_ kind: ViewWords.Prompt, agentPath: String) {
        let problems = kind == .fix ? fitted?.fit?.problems ?? [] : []
        UIPasteboard.general.string = ViewWords.prompt(kind, name: model.title, path: agentPath, problems: problems)
        toaster.show(ViewWords.promptCopied)
    }

    /// *Remove view*, confirmed: the view file goes, and the note shows
    /// plain everywhere.
    private func removeView() {
        Task {
            do {
                try await model.removeView()
                toaster.show(ViewWords.viewRemoved)
            } catch {
                let why = (error as? DoklinError)?.message ?? error.localizedDescription
                toaster.show(ViewWords.viewNotRemoved(why.hasSuffix(".") ? String(why.dropLast()) : why), tone: .error)
            }
        }
    }

    /// Bring the reader's block `id` to the top of the page that reads the
    /// note: the same block, counted as the editor counts them.
    private func scrollPage(to id: Int) {
        guard let blocks = model.document?.blocks, let index = blocks.firstIndex(where: { $0.id == id }) else { return }
        noteReading.scroll(to: index, prefix: String(blocks[index].plainText.prefix(40)))
    }

    /// What + asks for, while the note's workspace has a Drive to put a
    /// file in.
    private var add: ((NoteAdd) -> Void)? {
        NoteEditorDrive.home(workspace) == nil ? nil : { adding = $0 }
    }

    /// The note being edited asked for a Drive file to be shown: in the
    /// viewer over the note, or (*Show in Drive*) in its folder of the
    /// Drive, once what was typed is in the file.
    private func show(_ asked: DriveShowing) {
        session?.showing = nil
        let target = asked.target
        guard asked.folder else {
            driveLink = DriveLinkAsk(space: target.space, file: target.file, version: target.version)
            return
        }
        let drive = workspace.drive
        Task {
            do {
                let info = try await drive.find(target.file, in: target.space)
                if drive.places == nil { await drive.load() }
                let way = DriveLinkOpening.way(to: info, in: drive)
                guard !way.isEmpty else {
                    model.problem = DriveWords.linkCantOpen
                    return
                }
                await session?.save()
                shell.showDrive()
                shell.drive = way
            } catch let refused as DriveRefused where [403, 404, 410].contains(refused.status) {
                model.problem = DriveWords.linkCantOpen
            } catch {
                model.problem = DriveModel.words(error)
            }
        }
    }

    /// The note, its bars and its title.
    private var framed: some View {
        content
            .background(Theme.sheet)
            .navigationTitle(session == nil ? model.title : "")
            .navigationBarTitleDisplayMode(.inline)
            .navigationBarBackButtonHidden(session != nil)
            .toolbar { editingToolbar }
            .toolbar(.hidden, for: .tabBar)
            .safeAreaInset(edge: .bottom, spacing: 0) { bottom }
            // *Linked from*, and when it was made and changed and by whom:
            // asked of the engine when the document shows, and again
            // whenever a file of the workspace changes, by sync or by a
            // save here. Not while it is edited: the reader, whose end the
            // list is at, is away then, and a save is on its way.
            .task(id: LinkedFromAsk(path: model.path, changes: workspace.changes, reading: session == nil)) {
                guard session == nil else { return }
                await model.loadLinkedFrom()
                await model.loadFacts()
            }
    }

    /// What the note follows while it is shown: its files, its lease, the
    /// tag list, the app going to the background.
    private var following: some View {
        framed
            .onAppear {
                shell.documents += 1
                inFront = true
                model.load()
                comments.load()
                // Edited here, and another screen opened its note in the
                // page meanwhile: this note is opened in it again.
                if let session, session.phase == .editing, !session.unsaved, EditorPage.shared.holder != pageOwner {
                    Task { await session.start(at: nil, prefix: nil) }
                }
            }
            .task {
                await workspace.loadDocuments()
                await workspace.loadDirectory()
            }
            .onChange(of: workspace.documents) {
                model.relink()
                session?.documentsChanged()
                if session == nil { noteReading.documentsChanged() }
            }
            // Who is in the workspace, and who can open the note (a share
            // just made): its mentions, and whom it offers, follow.
            .onChange(of: workspace.directory) {
                model.relink()
                peopleChanged()
            }
            .onChange(of: workspace.readers(of: model.path)) { peopleChanged() }
            // A share or a private library made, renamed, or with other
            // people in it: what is said of who can open a document follows.
            .onChange(of: Sections.named(in: workspace.status)) { peopleChanged() }
            .task(id: model.phase == .loaded) {
                guard model.phase == .loaded else { return }
                if naming {
                    naming = false
                    startEditing(at: nil, naming: true)
                }
                markFound()
                await model.shown()
            }
            .onChange(of: model.path) { was, now in
                // A page a note came beside is that note's now: it stays on
                // the page, with the note a pick away.
                if FileKind.of(was) == .html, FileKind.of(now) == .markdown { showingPage = true }
                // Renamed by its title, or moved by sync: its comments are
                // its sidecar's, under the new name.
                shell.follow(opened, to: model.path)
                comments = CommentsModel(workspace: workspace, path: model.path)
                comments.load()
            }
            .onChange(of: workspace.changes) {
                // Sync moved it, or renamed it as somebody renamed it: it is
                // read, and edited, where it is now.
                if let moved = workspace.relocated, model.follow(moved) { session?.relocated() }
                if let session {
                    // The note's page came, went or was written: the menu
                    // offers it, or not, once editing is done. Its view is
                    // drawn again as it is now.
                    if model.isAffected(by: workspace.lastChanged) {
                        model.readPage()
                        model.readView()
                    }
                    Task {
                        if await session.heardChange() { close() }
                    }
                } else if model.isAffected(by: workspace.lastChanged) {
                    // Sync, or a restore, wrote this document: read it again.
                    model.load()
                    markFound()
                }
                if comments.isAffected(by: workspace.lastChanged) { comments.load() }
            }
            .onChange(of: model.lease) { session?.leaseChanged() }
            .onChange(of: workspace.tagList) { session?.tagsChanged() }
            .onChange(of: scenePhase) { _, phase in
                if phase != .active, let session { Task { await session.save() } }
            }
            .onDisappear {
                shell.documents = max(0, shell.documents - 1)
                inFront = false
                if let session { Task { await session.leave() } }
            }
            .onChange(of: model.html == nil) { _, gone in
                // The page went (removed, or moved off on another device):
                // what is shown, edited and outlined is the markdown again.
                if gone { showingPage = false }
            }
    }

    /// Who the note can mention or open changed: its editing, or the page
    /// reading it, names them as they are now.
    private func peopleChanged() {
        if let session {
            session.peopleChanged()
        } else {
            noteReading.peopleChanged()
        }
    }

    private var unsharedShown: Binding<Bool> {
        Binding(get: { session?.unshared != nil }, set: { if !$0 { session?.unshared = nil } })
    }

    private var problemShown: Binding<Bool> {
        Binding(get: { model.problem != nil }, set: { if !$0 { model.problem = nil } })
    }

    /* ---------- What is shown ---------- */

    @ViewBuilder private var content: some View {
        if case .failed(let message) = model.phase {
            ContentUnavailableView {
                Label("Could not open this", systemImage: "exclamationmark.triangle")
            } description: {
                Text(message)
            } actions: {
                Button("Try again") { model.load() }
            }
        } else if model.phase != .loaded {
            ProgressView()
                .frame(maxWidth: .infinity, maxHeight: .infinity)
        } else if model.kind == .html || (showingPage && model.html != nil) {
            HTMLView(html: model.html ?? "")
        } else if let document = model.document {
            VStack(spacing: 0) {
                if let session {
                    editingBanners(session)
                    // A table open as a sheet (an iPad with a keyboard):
                    // its bar is over it.
                    if session.phase == .editing, let sheet = EditorPage.shared.sheet {
                        SheetBarView(sheet: sheet, note: model.title, readOnly: session.lease != nil || session.changedElsewhere)
                    }
                } else if let lease = model.lease {
                    NoticeBar(text: LeaseWords.line(lease))
                }
                ZStack {
                    // A note read in the page has no reader: the page is
                    // the note, edited or read.
                    if !inPage, !deciding {
                        reader(document)
                            .opacity(session?.phase == .editing ? 0 : 1)
                    }
                    if let session, case .failed(let message) = session.phase {
                        ContentUnavailableView("Can't edit this note here", systemImage: "pencil.slash", description: Text(message))
                            .background(Theme.sheet)
                    } else if inPage || session != nil {
                        EditorSurface(held: EditorPage.shared.holder == pageOwner)
                            .opacity(pageShown ? 1 : 0)
                            .accessibilityIdentifier(session == nil ? "note-page" : "editor")
                    }
                    if deciding || (inPage && !pageShown && !editingFailed) {
                        ProgressView()
                    }
                }
                .animation(.easeInOut(duration: 0.2), value: session?.phase)
            }
        } else if let data = model.data {
            FileView(path: model.path, data: data)
        }
    }

    /// The note can't be edited here, and says why.
    private var editingFailed: Bool {
        guard let session, case .failed = session.phase else { return false }
        return true
    }

    /// The editor's page shows: the note edited in it, or read in it.
    private var pageShown: Bool {
        if let session { return session.phase == .editing }
        return noteReading.phase == .shown
    }

    private var marks: ReaderMarks {
        ReaderMarks(
            find: find == nil ? nil : found,
            current: find == nil ? nil : foundIndex,
            changes: changesShown ? model.sinceRead : nil
        )
    }

    private func reader(_ document: MarkdownDocument) -> some View {
        ScrollViewReader { proxy in
            ReaderScroll(top: $topBlock) {
                VStack(alignment: .leading, spacing: 10) {
                    VStack(alignment: .leading, spacing: 10) {
                        Breadcrumb(workspace: workspace, path: model.path)
                        AudienceLine(workspace: workspace, path: model.path, share: shareTarget.map { target in { sharing = target } })
                        title
                    }
                    .readerRow()
                    MarkdownView(
                        document: document, file: model.path, workspace: workspace, actions: actions,
                        underTitle: AnyView(underTitle), showsFrontmatter: false
                    )
                    if !model.linkedFrom.isEmpty {
                        LinkedFromSection(notes: model.linkedFrom, open: open)
                            .readerRow()
                    }
                }
                .padding(.vertical, 16)
                .environment(\.readerMarks, marks)
                .environment(\.tableWidths, model.tableWidths)
                .environment(\.readerTitle, model.title)
            }
            .refreshable { await workspace.syncNow() }
            .onChange(of: scrollTarget) { _, target in
                guard let target else { return }
                withAnimation { proxy.scrollTo(target, anchor: .top) }
                scrollTarget = nil
            }
        }
        .environment(\.openURL, OpenURLAction { url in
            guard let tap = NoteLink.tap(url) else { return .systemAction }
            switch tap {
            case .thread(let id): commentStart = CommentStart(version: .md, thread: id)
            case .href(let href): follow(href)
            case .drive(let href): followDrive(href)
            case .closed:
                model.problem = LinkProblem.closed(in: workspace.name)
            }
            return .handled
        })
    }

    /// Follow a link to a Drive file (docs/drive.md, *Links*): one of
    /// this workspace's opens in the viewer over the note, and Back returns
    /// to the note; any other is followed as a link from outside is.
    private func followDrive(_ href: String) {
        guard let ref = DocLinks.driveLink(href) else { return }
        if ref.workspace == workspace.status?.wsId {
            driveLink = DriveLinkAsk(ref)
        } else if let url = URL(string: href) {
            Task { await device.follow(url) }
        }
    }

    /// What *Share* is offered on: this document, when it is somewhere a
    /// document is shared from.
    private var shareTarget: ShareTarget? {
        let target = ShareTarget(path: model.path, isFolder: false)
        return workspace.shareable(target) ? target : nil
    }

    /// The note's name. One nobody gave ("Untitled") shows as the editor's
    /// empty title does, in grey.
    private var title: some View {
        Text(model.title)
            .font(.docHeading(1))
            .foregroundStyle(DocTitle.isUnnamed(model.title) ? Theme.text3 : Theme.text1)
            .accessibilityAddTraits(.isHeader)
            .accessibilityIdentifier("title")
            .contentShape(Rectangle())
            .onTapGesture(count: 2) {
                if actions.edit != nil { startEditing(at: nil, naming: true) }
            }
    }

    /// Under the title: the note's tags, then who made it or changed it last
    /// and what changed, then the rest of the block at its top.
    private var underTitle: some View {
        VStack(alignment: .leading, spacing: 16) {
            TagsRow(tags: model.tags, list: workspace.tagList, actions: mayTag ? tagActions : nil, auto: { autoValue($0) }) { tag in
                guard workspace.tag(named: tag.name)?.kind == .person else { return nil }
                let shown = model.person(of: tag)
                return (shown.name, shown.gone)
            }
            header
            if let block = model.otherFrontmatter {
                FrontmatterView(text: block)
            }
        }
    }

    /// Tags are changed here when the note is: no other device holds it,
    /// and the editor, which puts its own block back as it saves, is closed.
    private var mayTag: Bool { model.canEdit && model.lease == nil && session == nil && !showingPage }

    private var tagActions: TagActions {
        TagActions(
            set: { name, value in Task { await model.setTag(name, to: value) } },
            pickDay: { name in dayPick = DayPick(name: name, held: model.tags.first { $0.name == name && $0.known }?.value) },
            setPerson: { name, person in tagPerson(name, person) },
            pickPerson: { name in
                personPick = PersonPick(name: name, current: model.tags.first { $0.name == name }.flatMap { model.person(of: $0).id })
                // Somebody invited a minute ago is among them.
                Task { await workspace.loadDirectory(fresh: true) }
            },
            me: workspace.mentionable.first { $0.id == workspace.status?.meId && !$0.gone },
            newTag: { tagSheet = .new(note: model.path) },
            edit: { tagSheet = workspace.tag(named: $0).map(TagSheet.edit) }
        )
    }

    /// An automatic tag's value on the note's chip, nil when its facts
    /// don't say.
    private func autoValue(_ def: TagDef) -> String? {
        def.kind.flatMap { FactWords.chip($0, model.facts, workspace: workspace) }
    }

    /// A person tag set to `person`: what that tells the author first, as a
    /// comment's pick does, then the tag, with their record.
    private func tagPerson(_ name: String, _ person: MentionPerson) {
        let notice = model.notice(onTagging: person)
        Task {
            await model.setTag(name, to: person.name, person: person)
            guard model.problem == nil, let notice else { return }
            if notice.share {
                taggedUnshared = Unshared(person: person, message: notice.text)
            } else {
                toaster.show(notice.text, tone: .info)
            }
        }
    }

    /// Who made it or changed it last, which is the way into its version
    /// history, and what changed since it was read here.
    @ViewBuilder private var header: some View {
        VStack(alignment: .leading, spacing: 12) {
            lastEdit
            if let changes = model.sinceRead {
                Button {
                    if changesShown {
                        changeIndex = 0
                        scrollTarget = changes.stops.first
                    } else {
                        changesShown = true
                    }
                } label: {
                    HStack {
                        Label(changedWords(changes), systemImage: "clock")
                        Spacer()
                        if changesShown {
                            Text("Hide")
                                .fontWeight(.medium)
                                .onTapGesture { hideChanges() }
                        }
                    }
                    .font(.subheadline.weight(.semibold))
                    .foregroundStyle(Theme.accent)
                    .padding(.horizontal, 14)
                    .frame(height: 44)
                    .background(Theme.accentWash, in: RoundedRectangle(cornerRadius: 12))
                }
                .buttonStyle(.plain)
                .accessibilityIdentifier("changes-since-read")
            } else if model.changedUnmarked {
                Label("Changed since you read it", systemImage: "clock")
                    .font(.subheadline.weight(.semibold))
                    .foregroundStyle(Theme.accent)
            }
        }
    }

    /// Who edited it last, and when: what a reader glances at to know
    /// whether something changed, and the way to its versions when something
    /// did. Where nobody knows, only the way there.
    private var lastEdit: some View {
        Button {
            route.append(.history(.note(model.path)))
        } label: {
            HStack(spacing: 10) {
                if let item = workspace.recentItem(model.path) {
                    let agent = workspace.maker(item.by).flatMap { $0.agent ? $0 : nil }
                    WhoBadge(item: item, size: 34)
                    VStack(alignment: .leading, spacing: 1) {
                        HStack(spacing: 6) {
                            Text(agent?.name ?? item.who)
                                .font(.subheadline.weight(.semibold))
                                .foregroundStyle(Theme.text1)
                                .lineLimit(1)
                            if agent != nil { AgentBadge() }
                        }
                        Text("\(item.created ? "Created" : "Edited") \(Date(timeIntervalSince1970: Double(item.changed) / 1000).formatted(.relative(presentation: .named)))")
                            .font(.footnote)
                            .foregroundStyle(Theme.text2)
                    }
                } else {
                    Text(HistoryWords.title)
                        .font(.subheadline.weight(.semibold))
                        .foregroundStyle(Theme.text1)
                        .padding(.vertical, 6)
                }
                Spacer(minLength: 0)
                if model.newToYou { NewBadge() }
                HStack(spacing: 4) {
                    Image(systemName: "clock.arrow.circlepath")
                    if workspace.recentItem(model.path) != nil { Text("History") }
                    Image(systemName: "chevron.right")
                        .font(.caption.weight(.semibold))
                }
                .font(.subheadline.weight(.medium))
                .foregroundStyle(Theme.accent)
                .fixedSize()
            }
            .padding(.horizontal, 12)
            .padding(.vertical, 8)
            .background(Theme.sunken, in: RoundedRectangle(cornerRadius: 12))
            .contentShape(Rectangle())
        }
        .buttonStyle(.plain)
        .accessibilityHint("Opens its version history")
        .accessibilityIdentifier("last-edit")
    }

    private func changedWords(_ changes: ChangeMarks) -> String {
        let count = "\(changes.count) change\(changes.count == 1 ? "" : "s") since you read it"
        guard let at = model.readAt else { return count }
        return "\(count) \(HistoryDates().day(at) == "Today" ? "today" : "on " + HistoryDates().day(at))"
    }

    private func hideChanges() {
        changesShown = false
        changeIndex = nil
    }

    private var actions: MarkdownActions {
        var actions = MarkdownActions()
        if model.canEdit, model.lease == nil {
            actions.toggleTask = { line in
                Task { await model.toggleTask(line: line) }
            }
            actions.edit = { index in startEditing(at: index) }
        }
        if mayComment, model.isNote {
            actions.comment = { line in
                let words = model.text.flatMap { MarkdownEditing.commentAnchor(in: $0, line: line) } ?? ""
                commentStart = CommentStart(version: .md, words: words, composing: true)
            }
        }
        return actions
    }

    /// Edit the note right here, at top-level block `index` — or, from the
    /// bar, at the block at the top of the screen; or, `naming`, at its title.
    private func startEditing(at index: Int?, naming: Bool = false) {
        // Another device's hold opens the editor view-only, with Take over.
        guard session == nil, model.canEdit, let document = model.document else { return }
        let editing = NoteEditing(model: model, owner: pageOwner, showsView: !showsPlain)
        if inPage {
            // Read in the page: edited there, in place, once it shows.
            if let loaded = noteReading.inPlace {
                turning = false
                session = editing
                Task { await editing.start(inPlace: loaded) }
                return
            }
            guard noteReading.phase == .shown else { return }
        }
        // Where it starts: the block asked for, else the one at the top of
        // the page or the reader.
        var block = index
        var prefix: String?
        if block == nil, inPage, let top = noteReading.top {
            block = top.block
            prefix = top.prefix
        } else {
            block = block ?? topBlock.flatMap { id in document.blocks.firstIndex { $0.id == id } }
            prefix = block.flatMap { document.blocks[safe: $0]?.plainText }.map { String($0.prefix(40)) }
        }
        turning = false
        session = editing
        // The page is the editing's now: a reading opens the note again.
        noteReading.letGo()
        Task { await editing.start(at: block, prefix: prefix, naming: naming) }
    }

    /// Done: what was typed is in the file, and the note reads again.
    private func finish() {
        guard let session else { return }
        Task {
            if await session.finish() { close(resuming: session.text) }
        }
    }

    /// Editing is over. The note read in the page is read there again as the
    /// editing left it (`resuming`, what the editor held), in place;
    /// otherwise the page is let go of, and the note is opened in it anew
    /// when it is next read there.
    private func close(resuming text: EditorText? = nil) {
        if text != nil, inPage {
            noteReading.resume(after: text)
        } else {
            noteReading.letGo()
        }
        withAnimation(.easeInOut(duration: 0.2)) {
            session = nil
            turning = false
        }
        markFound()
    }

    @ToolbarContentBuilder private var editingToolbar: some ToolbarContent {
        if let session {
            ToolbarItem(placement: .principal) {
                Text(editingWords(session))
                    .font(.footnote)
                    .foregroundStyle(Theme.text2)
                    .lineLimit(1)
                    .accessibilityIdentifier("editing-status")
            }
            ToolbarItem(placement: .confirmationAction) {
                Button("Done") { finish() }
                    .fontWeight(.semibold)
                    .accessibilityIdentifier("done")
            }
        }
    }

    private func editingWords(_ session: NoteEditing) -> String {
        if session.lease != nil || session.changedElsewhere { return "Not saved" }
        if session.saving { return "Saving…" }
        if session.phase == .opening { return "Opening…" }
        return "Saved · other devices see it view-only while you edit"
    }

    /// Why what is typed here can't be saved right now, and what to do.
    @ViewBuilder private func editingBanners(_ session: NoteEditing) -> some View {
        if let lease = session.lease {
            banner(LeaseWords.line(lease), symbol: "lock") {
                Button(session.takingOver ? "Taking over…" : "Take over") { session.takeOver() }
                    .disabled(session.takingOver)
                    .accessibilityHint(LeaseWords.takeOverHint(lease))
            }
        }
        if session.changedElsewhere {
            banner("This note changed on another device while you were typing.", symbol: "exclamationmark.triangle") {
                Button("Reload") { Task { await session.reload() } }
                Button("Keep mine") { Task { await session.keepMine() } }
            }
        }
    }

    private func banner<Actions: View>(_ words: String, symbol: String, @ViewBuilder actions: () -> Actions) -> some View {
        VStack(alignment: .leading, spacing: 8) {
            Label(words, systemImage: symbol)
                .font(.footnote)
                .foregroundStyle(Theme.text1)
            HStack(spacing: 16) { actions() }
                .font(.footnote.weight(.semibold))
        }
        .frame(maxWidth: .infinity, alignment: .leading)
        .padding(.horizontal, 16)
        .padding(.vertical, 10)
        .background(Theme.sunken)
    }

    /// The words a search found, marked, and the find bar on the first.
    private func markFound() {
        guard let find, let document = model.document else { return }
        found = Find.occurrences(of: find, in: document)
        foundIndex = min(foundIndex, max(0, (found?.count ?? 1) - 1))
        if let first = found?.occurrences[safe: foundIndex] {
            scrollTarget = first.top
        } else if let line = foundLine, let block = Find.block(atLine: line, in: document) {
            scrollTarget = block
        }
    }

    private func step(_ by: Int) {
        guard let found, found.count > 0 else { return }
        foundIndex = (foundIndex + by + found.count) % found.count
        scrollTarget = found.occurrences[foundIndex].top
    }

    private func stepChange(_ by: Int) {
        guard let changes = model.sinceRead, !changes.isEmpty else { return }
        let next = ((changeIndex ?? -1) + by + changes.count) % changes.count
        changeIndex = next
        scrollTarget = changes.stops[next]
    }

    /// Comments are written here: this person may work, and no other device
    /// holds the document.
    private var mayComment: Bool { workspace.may("work") && model.lease == nil }

    /// The form being read, whose threads the comments sheet shows.
    private var shownVersion: CommentVersion { model.kind == .html || showingPage ? .html : .md }

    /// The publish entry in words: the page's state and address, as the
    /// Mac's chip says them.
    private func publishWords(_ status: CloudStatus) -> String? {
        guard let page = Publishing.page(for: model.path, in: status) else {
            return workspace.mayPublish ? "Publish…" : nil
        }
        let state = Publishing.state(of: page, in: status, pending: workspace.changedSinceSync(model.path))
        return "\(state.label) · /\(page.slug)"
    }

    /// Follow a link written in the note, the way the Mac app does: another
    /// document opens, a heading scrolls into view, the web opens in the system.
    private func follow(_ href: String) {
        switch DocLinks.target(of: href, from: model.path) {
        case .document(let path):
            if workspace.files.exists(path) {
                route.append(.document(path))
            } else {
                model.problem = LinkProblem.notHere(path)
            }
        case .heading(let fragment):
            let wanted = DocLinks.slug(fragment)
            if let heading = model.document?.headings.first(where: { DocLinks.slug($0.title) == wanted }) {
                if inPage, session == nil {
                    scrollPage(to: heading.id)
                } else {
                    scrollTarget = heading.id
                }
            }
        case .external(let address):
            guard let url = URL(string: address) else { return }
            // A link to a page opens here, not in a browser that would only
            // hand it back: one of this workspace's on this note's stack,
            // as a link by its path does; any other as from outside.
            if Workspaces.isPageLink(url) {
                Task {
                    if let path = await workspace.page(url) {
                        route.append(.document(path))
                    } else {
                        await device.follow(url)
                    }
                }
            } else {
                openInSystem(url)
            }
        case .nowhere:
            model.problem = LinkProblem.outside
        }
    }

    /// Open a note picked in *Linked from* on this document's stack, as a
    /// link to it does. One that is gone since the list was read is not
    /// there to open: the list is read again, and no longer names it.
    private func open(_ note: LinkedNote) {
        if workspace.files.exists(note.path) {
            route.append(.document(note.path))
        } else {
            Task { await model.loadLinkedFrom() }
        }
    }

    /* ---------- The bar ---------- */

    @ViewBuilder private var bottom: some View {
        if session != nil {
            if turning {
                TurnIntoPanel { turning = false }
                    .transition(.move(edge: .bottom))
            } else if let panel = EditorPage.shared.tablePanel {
                // A table's panel is where the keyboard was, under the bar.
                VStack(spacing: 6) {
                    EditorBar(turning: $turning, add: add)
                        .padding(.horizontal, 12)
                    TablePanelView(panel: panel)
                }
                .transition(.move(edge: .bottom))
            } else {
                EditorBar(turning: $turning, add: add)
                    .padding(.horizontal, 12)
                    .padding(.bottom, 6)
            }
        } else {
            reading
        }
    }

    @ViewBuilder private var reading: some View {
        VStack(spacing: 8) {
            ToastBar(toaster: toaster)
                .clipShape(RoundedRectangle(cornerRadius: 14))
            if model.phase == .loaded {
                if let find, let found, model.document != nil {
                    FindBar(query: find, index: foundIndex, count: found.count, step: step) {
                        self.find = nil
                    }
                } else if changeIndex != nil, let changes = model.sinceRead, changesShown {
                    ChangeStepper(index: changeIndex ?? 0, count: changes.count, step: stepChange) {
                        hideChanges()
                    }
                } else {
                    bar
                }
            }
        }
        .padding(.horizontal, 16)
        .padding(.bottom, 8)
        .animation(.default, value: toaster.shown?.id)
    }

    private var bar: some View {
        HStack(spacing: 10) {
            if model.isNote || model.kind == .html {
                let threads = comments.threads(on: shownVersion).count
                Button {
                    commentStart = CommentStart(version: shownVersion)
                } label: {
                    Label(threads == 0 ? "Comments" : "\(threads)", systemImage: threads == 0 ? "bubble.left" : "bubble.left.fill")
                        .labelStyle(.titleAndIcon)
                }
                .buttonStyle(.glass)
                .accessibilityLabel(threads == 0 ? "Comments" : "Comments, \(threads)")
                .accessibilityIdentifier("comments")
            }
            Spacer()
            Menu {
                menu
            } label: {
                Label("More", systemImage: "ellipsis")
                    .labelStyle(.iconOnly)
                    .frame(width: 24, height: 24)
                    // The note's view no longer fits it: a dot, as on the
                    // Mac's switch, and the menu says what.
                    .overlay(alignment: .topTrailing) {
                        if misfit != nil {
                            Circle()
                                .fill(Theme.warnInk)
                                .frame(width: 8, height: 8)
                                .offset(x: 5, y: -5)
                        }
                    }
            }
            .buttonStyle(.glass)
            .accessibilityIdentifier("more")
            .accessibilityValue(misfit == nil ? "" : ViewWords.viewMisfit)
            if model.canEdit, !showingPage {
                Button {
                    startEditing(at: nil)
                } label: {
                    Text("Edit")
                        .fontWeight(.semibold)
                        .padding(.horizontal, 6)
                }
                .buttonStyle(.glassProminent)
                .disabled(inPage && noteReading.phase != .shown)
                .accessibilityIdentifier("edit")
            }
        }
        .controlSize(.large)
    }

    @ViewBuilder private var menu: some View {
        if model.html != nil, model.isNote {
            Picker("Show", selection: $showingPage) {
                Text("Note").tag(false)
                Text("Page").tag(true)
            }
        }
        if model.isNote, model.view != nil, !showingPage {
            viewItems
        }
        if let headings = model.document?.headings, headings.count > 1, !showingPage {
            Menu {
                ForEach(headings) { heading in
                    Button(String(repeating: "  ", count: max(0, heading.level - 1)) + heading.title) {
                        if inPage {
                            scrollPage(to: heading.id)
                        } else {
                            scrollTarget = heading.id
                        }
                    }
                }
            } label: {
                Label("Outline", systemImage: "list.bullet.indent")
            }
        }
        if model.isNote, find == nil, model.document != nil {
            Button {
                startFinding()
            } label: {
                Label("Find in note", systemImage: "text.magnifyingglass")
            }
        }
        // A page scrolls by itself and has no end the app draws: the notes
        // that link to it are listed here.
        if model.kind == .html || showingPage || inPage, !model.linkedFrom.isEmpty {
            Menu {
                ForEach(model.linkedFrom) { note in
                    Button {
                        open(note)
                    } label: {
                        Text(note.name)
                        if !note.place.isEmpty { Text(note.place) }
                    }
                }
            } label: {
                Label("Linked from \(LinkedFrom.count(model.linkedFrom.count))", systemImage: "arrow.turn.up.left")
            }
        }
        // A note with no chips has no row of them: its first tag is added
        // here.
        if mayTag, model.isNote, model.tags.isEmpty, !workspace.tagList.contains(where: { $0.isAutomatic && autoValue($0) != nil }) {
            Menu {
                TagMenus.add(workspace.tagList, actions: tagActions)
            } label: {
                Label("Add tag", systemImage: "tag")
            }
        }
        if let text = model.text {
            // A copy out of the app reads clean: no comment markers.
            ShareLink(item: CriticMarkup.stripComments(text)) {
                Label("Share the text", systemImage: "square.and.arrow.up")
            }
        }
        if model.isNote || model.kind == .html {
            CopyItems(workspace: workspace, path: model.path)
        }
        // A note with no view: an agent is handed the making of one. A
        // document that still has an html page from before custom views is
        // handed its move to a view instead, under what became of such
        // pages (the html that is left: docs/custom-views-plan.md).
        if model.view == nil, let agentPath = workspace.agentPath(of: model.path, isFolder: false) {
            if model.html != nil {
                Section {
                    Button {
                        copyPrompt(.move, agentPath: agentPath)
                    } label: {
                        Label(ViewWords.copyMovePrompt, systemImage: "wand.and.stars")
                    }
                    .accessibilityIdentifier("copy-move-prompt")
                } header: {
                    Text(ViewWords.htmlLeaving)
                }
            } else if model.isNote {
                Button {
                    copyPrompt(.make, agentPath: agentPath)
                } label: {
                    Label(ViewWords.copyMakePrompt, systemImage: "wand.and.stars")
                }
                .accessibilityIdentifier("copy-make-prompt")
            }
        }
        if let shareTarget {
            Button {
                sharing = shareTarget
            } label: {
                Label("Share…", systemImage: "person.crop.circle.badge.plus")
            }
        }
        Button {
            shell.showInBrowse(model.path)
        } label: {
            Label("Show in Browse", systemImage: "folder")
        }
        if [.markdown, .html, .text].contains(model.kind) {
            Button {
                route.append(.history(.note(model.path)))
            } label: {
                Label(HistoryWords.title, systemImage: "clock.arrow.circlepath")
            }
        }
        if model.isNote || model.kind == .html {
            Button {
                showingInfo = true
            } label: {
                Label("Info", systemImage: "info.circle")
            }
        }
        if let status = workspace.status, model.isNote || model.kind == .html, let words = publishWords(status) {
            Section {
                Button {
                    publishing = true
                } label: {
                    Label(words, systemImage: "globe")
                }
            }
        }
    }

    /// A note with a custom view: the switch between the view and the plain
    /// note, on this device; a prompt for an agent to change the view, or
    /// to fix what no longer fits, which the section's header says; and
    /// *Remove the view…* where the note can be changed here.
    private var viewItems: some View {
        Section {
            Button {
                ViewChoice.shared.show(viewChoiceKey, plain: !showsPlain)
            } label: {
                Label(showsPlain ? ViewWords.showView : ViewWords.showPlain, systemImage: showsPlain ? "rectangle.on.rectangle" : "doc.plaintext")
            }
            .accessibilityIdentifier("view-switch")
            if let agentPath = workspace.agentPath(of: model.path, isFolder: false) {
                Button {
                    copyPrompt(misfit == nil ? .change : .fix, agentPath: agentPath)
                } label: {
                    Label(misfit == nil ? ViewWords.copyChangePrompt : ViewWords.copyFixPrompt, systemImage: "wand.and.stars")
                }
                .accessibilityIdentifier("copy-view-prompt")
            }
            if model.canEdit, model.lease == nil {
                Button(role: .destructive) {
                    removingView = true
                } label: {
                    Label(ViewWords.removeView, systemImage: "trash")
                }
                .accessibilityIdentifier("remove-view")
            }
        } header: {
            if let misfit {
                Text("\(ViewWords.viewMisfit) \(misfit)")
            }
        }
    }

    /// *Find in note*: what the last search was for, or a word to type.
    @State private var askingFind = false
    @State private var findWords = ""

    private func startFinding() {
        findWords = ""
        askingFind = true
    }
}

extension DocumentView {
    /// What the page said of a note's view (`view`): nil when it couldn't
    /// say.
    struct Fitted: Equatable {
        let view: String
        let fit: ViewFit?
    }

    /// What the page is asked whether Doklin reads, and what of it fits.
    struct FitAsk: Equatable {
        let view: String?
        let note: String?
        let name: String
    }

    /// When the note is read in the page: it is (`on`), the note and its
    /// view as they are now, and whether the page holds another screen's
    /// note, or none.
    struct PageAsk: Equatable {
        let on: Bool
        let note: String?
        let view: String?
        let lost: Bool
    }

    /// What *Linked from* was last asked for: the document, the workspace's
    /// files as they then stood, and whether the reader was showing.
    struct LinkedFromAsk: Equatable {
        let path: String
        let changes: Int
        let reading: Bool
    }

    /// The find question, asked over the reader.
    struct FindQuestion: ViewModifier {
        @Binding var asking: Bool
        @Binding var words: String
        let found: (String) -> Void

        func body(content: Content) -> some View {
            content.alert("Find in note", isPresented: $asking) {
                TextField("Words", text: $words)
                Button("Cancel", role: .cancel) {}
                Button("Find") { found(words) }
            }
        }
    }
}

/// Where a document is: the workspace, then its folders.
struct Breadcrumb: View {
    let workspace: Workspace
    let path: String

    var body: some View {
        let folders = DocLinks.directory(of: path).split(separator: "/").map(String.init)
        HStack(spacing: 6) {
            Image(systemName: "folder")
                .font(.caption)
            Text(([workspace.name] + folders).joined(separator: " › "))
                .lineLimit(1)
                .truncationMode(.head)
        }
        .font(.footnote)
        .foregroundStyle(Theme.text2)
        .accessibilityElement(children: .combine)
        .accessibilityLabel("In " + ([workspace.name] + folders).joined(separator: ", "))
    }
}

/// Who can open a document, in a few words — "Everyone in Acme", "Only
/// you", "You and 2 others" — beside the way to share it.
struct AudienceLine: View {
    let workspace: Workspace
    let path: String
    /// Opens *Share*, where the document can be shared.
    let share: (() -> Void)?

    var body: some View {
        if let words = workspace.audience(of: path) {
            HStack(spacing: 10) {
                Label(words, systemImage: symbol)
                    .labelStyle(.titleAndIcon)
                    .lineLimit(1)
                    .accessibilityIdentifier("audience")
                if let share {
                    Button("Share", action: share)
                        .font(.footnote.weight(.semibold))
                        .accessibilityIdentifier("share")
                }
            }
            .font(.footnote)
            .foregroundStyle(Theme.text2)
        }
    }

    private var symbol: String {
        switch workspace.place(of: path) {
        case .library: return "person.3"
        case .mine: return "person"
        case .team: return "lock"
        case .share: return "person.2"
        case .nowhere: return "icloud.slash"
        }
    }
}

/// The find bar: the words, which of the places they are this is, and the
/// way to the next.
struct FindBar: View {
    let query: String
    let index: Int
    let count: Int
    let step: (Int) -> Void
    let close: () -> Void

    var body: some View {
        HStack(spacing: 4) {
            Text(query)
                .font(.subheadline.weight(.semibold))
                .lineLimit(1)
                .padding(.leading, 12)
            Text(count == 0 ? "Not in what shows" : "\(index + 1) of \(count)")
                .font(.subheadline)
                .foregroundStyle(Theme.text2)
                .monospacedDigit()
                .padding(.leading, 4)
                .accessibilityIdentifier("find-count")
            Spacer(minLength: 8)
            Button { step(-1) } label: { Image(systemName: "chevron.up") }
                .accessibilityLabel("Previous")
                .disabled(count < 2)
            Button { step(1) } label: { Image(systemName: "chevron.down") }
                .accessibilityLabel("Next")
                .disabled(count < 2)
            Button(action: close) { Image(systemName: "xmark") }
                .accessibilityLabel("Close find")
        }
        .buttonStyle(.glass)
        .controlSize(.large)
    }
}

/// Walking what changed since the note was read.
struct ChangeStepper: View {
    let index: Int
    let count: Int
    let step: (Int) -> Void
    let done: () -> Void

    var body: some View {
        HStack(spacing: 6) {
            Text("Change \(index + 1) of \(count)")
                .font(.subheadline.weight(.semibold))
                .monospacedDigit()
                .padding(.leading, 12)
            Spacer(minLength: 8)
            Button { step(-1) } label: { Image(systemName: "chevron.up") }
                .accessibilityLabel("Previous change")
            Button { step(1) } label: { Image(systemName: "chevron.down") }
                .accessibilityLabel("Next change")
            Button("Done", action: done)
                .buttonStyle(.glassProminent)
        }
        .buttonStyle(.glass)
        .controlSize(.large)
    }
}

extension Array {
    subscript(safe index: Int) -> Element? {
        indices.contains(index) ? self[index] : nil
    }
}

/// Another device holds a document: what the reader and the editor say.
enum LeaseWords {
    static func line(_ lease: LeaseHolder) -> String {
        lease.own ? "Open on your other device, \(lease.device) — view only" : "\(lease.name) is editing — view only"
    }

    static func takeOverHint(_ lease: LeaseHolder) -> String {
        lease.own ? "Edit here instead — the other device goes view-only." : "Edit here instead — \(lease.name)'s copy goes view-only."
    }
}

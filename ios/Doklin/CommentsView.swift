import DoklinKit
import SwiftUI

/// What the comments sheet opens on.
struct CommentStart: Identifiable {
    let id = UUID()
    /// The form of the document being read: its markdown, or its page.
    var version: CommentVersion
    /// A thread to show first.
    var thread: String?
    /// Words offered for a new thread.
    var words = ""
    /// Open straight into writing a new comment.
    var composing = false
}

/// What one comment field holds: its text, and what it picked. A document's
/// comments and a Drive file's write in one.
struct CommentDraft {
    /// Text cut back into what was picked takes `settled` back with it, so
    /// an `@` typed where it now ends opens the list.
    var text = "" {
        didSet { settled = min(settled, text.utf16.count) }
    }
    /// The records the picks file: each person under the name the field
    /// wrote, each document under the destination it wrote.
    var picked: [PersonRecord] = []
    var links: [LinkRecord] = []
    /// Where what was picked last ends, in UTF-16 units: an `@` before it
    /// is settled, and asks the list for nothing.
    var settled = 0

    var isBlank: Bool { text.trimmingCharacters(in: .whitespaces).isEmpty }

    /// Write `words` where the field's `@` is, at UTF-16 offset `at`, in
    /// place of it and what was typed after it. False when the text moved
    /// on since the list was drawn: nothing to write into.
    mutating func write(_ words: String, at: Int) -> Bool {
        let units = Array(text.utf16)
        guard at <= units.count else { return false }
        text = String(decoding: units[0..<at], as: UTF16.self) + words
        settled = text.utf16.count
        return true
    }

    /// A person picked: `@Name`, and whom the name means.
    mutating func write(_ person: MentionPerson, at: Int) -> Bool {
        guard write("@\(person.name) ", at: at) else { return false }
        let record = CommentsModel.record(of: person)
        if !picked.contains(where: { $0.id == record.id }) { picked.append(record) }
        return true
    }
}

/// The field being written in: the list an `@` opens is that field's.
private enum Field: Hashable {
    case comment
    case reply
}

/// What the sheet tells the person: what a pick told the author (somebody
/// who can't open the document, whom this person may share it with when
/// `share` says who; a name the document already means somebody else by; a
/// document not everyone who reads this one can open), or why a link in a
/// comment opened nothing.
private struct PickNotice: Identifiable {
    let id = UUID()
    let text: String
    let share: MentionPerson?
}

/// The threads on a document: reading them, answering, starting one on
/// words of the note, removing one. Everything is written to the note's
/// files on this iPhone, and syncs from there. An `@` in a comment's field
/// is the note's own: the list it opens sits above the keyboard and
/// narrows as more is typed, and a pick writes a date as words, a mention,
/// or a link to a document. A comment shows its links as a note does, and
/// a tap opens the document; a link to a Drive file is a chip, and a tap
/// opens the file in the viewer over the comments, Back returning to them.
///
/// The list offers the reader's own agents too, those that have a webhook:
/// tagging one calls it, and a line under the comment, which only its author
/// sees, says what became of that.
struct CommentsView: View {
    let model: CommentsModel
    let start: CommentStart
    /// This person may write here now: their role allows it, and no other
    /// device holds the document.
    let mayComment: Bool
    /// Open the document at a path of the workspace: where a link in a
    /// comment leads.
    let openDocument: (String) -> Void
    /// Open where the key of an agent's webhook is put right.
    let openWebhook: (WebhookAgent) -> Void

    @Environment(\.dismiss) private var dismiss
    @Environment(Workspaces.self) private var device
    /// A Drive file a comment's link asked to see (`DriveLinkOpening`).
    @State private var driveLink: DriveLinkAsk?
    @State private var composing: Bool
    @State private var words: String
    @State private var comment = CommentDraft()
    @State private var replyingTo: String?
    @State private var reply = CommentDraft()
    @State private var removing: CommentThread?
    @State private var failure: String?
    @State private var notice: PickNotice?
    /// *Share*, opened from a notice, over this sheet.
    @State private var sharing: ShareTarget?
    @FocusState private var focus: Field?

    init(
        model: CommentsModel, start: CommentStart, mayComment: Bool,
        openDocument: @escaping (String) -> Void, openWebhook: @escaping (WebhookAgent) -> Void
    ) {
        self.model = model
        self.start = start
        self.mayComment = mayComment
        self.openDocument = openDocument
        self.openWebhook = openWebhook
        _composing = State(initialValue: start.composing && mayComment && start.version == .md)
        _words = State(initialValue: start.words)
    }

    /// Only a note's markdown takes a new thread here: one on a page is
    /// anchored to an element, which is chosen on a Mac.
    private var mayStart: Bool { mayComment && start.version == .md }

    /// The thread the sheet was opened for comes first.
    private var threads: [CommentThread] {
        let all = model.threads(on: start.version)
        guard let first = start.thread, let found = all.first(where: { $0.id == first }) else { return all }
        return [found] + all.filter { $0.id != first }
    }

    /// The threads, with the list an `@` opens above the keyboard. Apart
    /// from the sheet's bars and alerts: one chain of every modifier is
    /// more than the compiler type-checks in reasonable time.
    private var list: some View {
        List {
            if composing { composer }
            ForEach(threads) { thread in
                section(thread)
            }
        }
        .accessibilityIdentifier("comments-list")
        .overlay {
            if threads.isEmpty, !composing {
                ContentUnavailableView("No comments", systemImage: "bubble.left", description: Text(emptyWords))
            }
        }
        .safeAreaInset(edge: .bottom, spacing: 0) { offered }
        // A link in a comment: its document opens, or the sheet says why
        // it opens nothing.
        .environment(\.openURL, OpenURLAction { url in
            guard let tap = NoteLink.tap(url) else { return .systemAction }
            switch tap {
            case .href(let href): follow(href)
            case .closed: notice = PickNotice(text: model.closedProblem, share: nil)
            case .drive(let href): followDrive(href)
            case .thread: break
            }
            return .handled
        })
        .modifier(DriveLinkOpening(workspace: model.workspace, ask: $driveLink, back: "Comments"))
        // A chip is named by its file, which is asked for once.
        .task(id: driveRefs) { await model.workspace.drive.know(driveRefs) }
        .modifier(TagsFollowed(model: model))
    }

    /// The Drive files of this workspace the comments link to.
    private var driveRefs: [DriveDestination] {
        CommentRuns.driveRefs(
            in: model.threads(on: start.version).flatMap { $0.comments.map(\.body.string) }, of: model.workspace.status?.wsId
        )
    }

    /// Follow a link to a Drive file (docs/drive.md, *Links*): one of
    /// this workspace's opens in the viewer over the comments; any other is
    /// followed as a link from outside is, the comments put away.
    private func followDrive(_ href: String) {
        guard let ref = DocLinks.driveLink(href) else { return }
        if ref.workspace == model.workspace.status?.wsId {
            driveLink = DriveLinkAsk(ref)
        } else if let url = URL(string: href) {
            dismiss()
            Task { await device.follow(url) }
        }
    }

    var body: some View {
        NavigationStack {
            list
                .navigationTitle("Comments")
                .navigationBarTitleDisplayMode(.inline)
                .toolbar {
                    ToolbarItem(placement: .cancellationAction) {
                        Button("Done") { dismiss() }
                    }
                    if mayStart {
                        ToolbarItem(placement: .primaryAction) {
                            Button {
                                composing.toggle()
                            } label: {
                                Label("New comment", systemImage: "plus")
                            }
                            .accessibilityIdentifier("new-comment")
                        }
                    }
                }
                .confirmationDialog("Remove this thread?", isPresented: removingShown, titleVisibility: .visible) {
                    Button("Remove", role: .destructive) { remove() }
                    Button("Cancel", role: .cancel) { removing = nil }
                } message: {
                    Text("The whole conversation goes; the words it was on stay.")
                }
                .alert("That did not work", isPresented: failureShown) {
                    Button("OK", role: .cancel) { failure = nil }
                } message: {
                    Text(failure ?? "")
                }
                .alert("Doklin", isPresented: noticeShown, presenting: notice) { notice in
                    if let person = notice.share {
                        Button("Share") {
                            sharing = ShareTarget(path: model.path, isFolder: false, pick: person.id)
                        }
                        .accessibilityIdentifier("mention-share")
                        Button("Not now", role: .cancel) {}
                    } else {
                        Button("OK", role: .cancel) {}
                    }
                } message: { notice in
                    Text(notice.text)
                }
                .sheet(item: $sharing) { target in
                    ShareSheet(workspace: model.workspace, target: target)
                }
                // Somebody invited a minute ago can be mentioned: the domain is
                // asked who is here, when what this device holds is old.
                .task {
                    if mayComment { await model.workspace.loadDirectory(fresh: true) }
                }
        }
        .presentationDetents([.medium, .large])
    }

    private var emptyWords: String {
        if start.version == .html { return "Nobody has commented on this page. A comment on a page is started on a Mac." }
        return mayStart ? "Start one with the plus above, or press and hold a paragraph of the note." : "Nobody has commented on this."
    }

    /* ---------- Writing a new one ---------- */

    private var composer: some View {
        Section {
            TextField("The words it is about", text: $words, axis: .vertical)
                .textInputAutocapitalization(.never)
                .autocorrectionDisabled()
                .accessibilityIdentifier("comment-words")
            TextField("Comment", text: $comment.text, axis: .vertical)
                .lineLimit(2...8)
                .focused($focus, equals: .comment)
                .accessibilityIdentifier("comment-body")
            Button("Add comment") { startThread() }
                .disabled(model.busy || words.trimmingCharacters(in: .whitespaces).isEmpty || comment.isBlank)
                .accessibilityIdentifier("add-comment")
        } header: {
            Text("New comment")
        } footer: {
            Text("Quote a few plain words from one line of the note, exactly as they are written — enough of them that they are there once.")
        }
    }

    /* ---------- The list an `@` opens ---------- */

    /// What the field being written in asks the list for, shown above the
    /// keyboard as the note's list is: there from the moment an `@` is
    /// typed, narrower with each character after it.
    @ViewBuilder private var offered: some View {
        if let field = focus {
            let binding = field == .comment ? $comment : $reply
            if let asking = model.asking(in: binding.wrappedValue.text, from: binding.wrappedValue.settled, on: writing(in: field)) {
                AtRows(
                    asking: asking, section: model.section, workspace: model.workspace.name,
                    shares: Sections.named(in: model.workspace.status)
                ) { row in
                    pick(row, at: asking.at, in: binding)
                }
            }
        }
    }

    /// The form of the document a field's comment is on: a new thread is on
    /// the note, a reply where its thread is.
    private func writing(in field: Field) -> CommentVersion { field == .comment ? .md : start.version }

    /// Write what was picked where the field's `@` is, at UTF-16 offset
    /// `at`: a date as words and with no `@` (it is text, and tells
    /// nobody), a person or an agent as `@Name`, a document as a link to it.
    /// Whom a person's name means, and the file the link means, are kept for
    /// the comment's write.
    private func pick(_ row: AtRow, at: Int, in draft: Binding<CommentDraft>) {
        var next = draft.wrappedValue
        var told: PickNotice?
        switch row {
        case .date(let offer):
            guard next.write("\(offer.words) ", at: at) else { return }
        case .person(let person, _):
            let said = model.notice(onPicking: person, picked: next.picked)
            guard next.write(person, at: at) else { return }
            if let said { told = PickNotice(text: said.text, share: said.share ? person : nil) }
        case .agent(let agent):
            // Whom it means is told by its name alone (`Agents`), so no
            // record is filed.
            guard next.write("@\(agent.name) ", at: at) else { return }
        case .document(let document):
            let made = model.link(to: document)
            guard next.write("\(made.words) ", at: at) else { return }
            if let record = made.record {
                next.links.removeAll { $0.id == record.id }
                next.links.append(record)
            }
            if let said = model.notice(onPicking: document) { told = PickNotice(text: said, share: nil) }
        }
        draft.wrappedValue = next
        if let told { notice = told }
    }

    /// Follow the address of a link in a comment.
    private func follow(_ href: String) {
        switch model.follow(href) {
        case .open(let path)?: openDocument(path)
        case .problem(let why)?: notice = PickNotice(text: why, share: nil)
        case nil: break
        }
    }

    /* ---------- A thread ---------- */

    private func heading(_ thread: CommentThread) -> String {
        if thread.orphaned { return thread.version == .md ? "On words that are gone" : "On part of the page that is gone" }
        return thread.on.isEmpty ? "On the page" : "On “\(thread.on)”"
    }

    /// One comment, and under it what became of the agents it tags.
    private func row(_ entry: CommentEntry, at index: Int, of thread: CommentThread) -> some View {
        let said = model.parts(of: entry, on: thread.version)
        return VStack(alignment: .leading, spacing: 6) {
            CommentRow(entry: entry, said: said, agent: model.byAgent(entry), from: model.path, files: model.workspace.drive.linked)
                // One thing to read, unless it links a document: then its
                // words are apart, and the link in them is reached.
                .accessibilityElement(children: CommentRuns.links(said) ? .contain : .combine)
                .accessibilityIdentifier(index == 0 ? "thread-\(thread.id)" : "reply-\(thread.id)-\(index)")
            ForEach(model.tagLines(in: thread, at: index), id: \.agent) { line in
                TagLineRow(line: line) { act(on: line, of: entry, in: thread) }
            }
        }
        .swipeActions(edge: .trailing, allowsFullSwipe: false) {
            if mayComment {
                if index == 0 {
                    Button(role: .destructive) {
                        removing = thread
                    } label: {
                        Label("Remove", systemImage: "trash")
                    }
                } else {
                    Button(role: .destructive) {
                        deleteReply(entry, at: index, of: thread)
                    } label: {
                        Label("Delete reply", systemImage: "trash")
                    }
                }
            }
        }
    }

    private func section(_ thread: CommentThread) -> some View {
        Section {
            ForEach(Array(thread.comments.enumerated()), id: \.offset) { index, entry in
                row(entry, at: index, of: thread)
            }
            if mayComment {
                if replyingTo == thread.id {
                    TextField("Reply", text: $reply.text, axis: .vertical)
                        .lineLimit(1...6)
                        .focused($focus, equals: .reply)
                        .accessibilityIdentifier("reply-field")
                    Button("Send") { send(to: thread) }
                        .disabled(model.busy || reply.isBlank)
                        .accessibilityIdentifier("send-reply")
                } else {
                    Button("Reply") {
                        reply = CommentDraft()
                        replyingTo = thread.id
                    }
                    .accessibilityIdentifier("reply-to-\(thread.id)")
                }
            }
        } header: {
            Text(heading(thread))
                .textCase(nil)
        }
    }

    /* ---------- Doing ---------- */

    private var removingShown: Binding<Bool> {
        Binding(get: { removing != nil }, set: { if !$0 { removing = nil } })
    }

    private var failureShown: Binding<Bool> {
        Binding(get: { failure != nil }, set: { if !$0 { failure = nil } })
    }

    private var noticeShown: Binding<Bool> {
        Binding(get: { notice != nil }, set: { if !$0 { notice = nil } })
    }

    private func run(_ work: @escaping () async throws -> Void, then done: @escaping () -> Void = {}) {
        Task {
            do {
                try await work()
                done()
            } catch {
                failure = (error as? DoklinError)?.message ?? error.localizedDescription
            }
        }
    }

    private func startThread() {
        let on = words
        let said = comment
        run({ try await model.start(on: on, saying: said.text, picked: said.picked, links: said.links) }) {
            composing = false
            words = ""
            comment = CommentDraft()
        }
    }

    private func send(to thread: CommentThread) {
        let said = reply
        run({ try await model.reply(to: thread.id, saying: said.text, picked: said.picked, links: said.links) }) {
            replyingTo = nil
            reply = CommentDraft()
        }
    }

    private func deleteReply(_ entry: CommentEntry, at index: Int, of thread: CommentThread) {
        run { try await model.deleteReply(of: thread.id, entry: entry, at: index) }
    }

    /// The button of a line about an agent: call it again now, or show where
    /// its key is put right.
    private func act(on line: TagLine, of entry: CommentEntry, in thread: CommentThread) {
        switch line.act?.does {
        case .again: Task { await model.tag(line.agent, thread: thread.id, at: entry.at) }
        case .key: openWebhook(WebhookAgent(id: line.agent, name: model.workspace.directory.first { $0.id == line.agent }?.name ?? ""))
        case nil: break
        }
    }

    private func remove() {
        guard let thread = removing else { return }
        removing = nil
        run { try await model.remove(thread.id) }
    }
}

/// A comment's words as the runs its line of text is drawn from, for a
/// document's comments and a Drive file's alike: each mention a pill, each
/// link to a document its words, and each link to a Drive file a chip, as a
/// note draws one (`InlineText.attributed`), which a tap opens in the app.
///
/// A Drive file's link is found where the words write it as a link,
/// `[logo.svg](https://doklin.cc/open#…)`, and where they hold it bare, as
/// *Copy link* pasted leaves it: that one is called by its file's name once
/// the file is known (`files`, `DriveModel.linked`).
enum CommentRuns {
    static func runs(_ said: [WordsPart], from: String, files: [String: DriveFile] = [:]) -> [InlineRun] {
        said.flatMap { part -> [InlineRun] in
            switch part {
            case .text(let text):
                return driveLinks(in: text, files: files)
            case .person(_, let name, let gone):
                var run = InlineRun("@" + name)
                run.person = true
                run.gone = gone
                return [run]
            case .agent(_, let name):
                var run = InlineRun("@" + name)
                run.agent = true
                return [run]
            case .link(let link):
                var run = InlineRun(link.words)
                if link.closed { run.closed = true } else { run.link = Words.follow(link, from: from) }
                return [run]
            }
        }
    }

    /// The runs as one text, with a bot before each agent's name.
    @MainActor static func text(_ runs: [InlineRun]) -> Text {
        guard runs.contains(where: \.agent) else { return Text(InlineText.attributed(runs)) }
        var text = Text(verbatim: "")
        var rest: [InlineRun] = []
        for run in runs {
            if run.agent {
                text = text + Text(InlineText.attributed(rest)) + AgentMark.inline().foregroundColor(Theme.link) + Text(verbatim: "\u{00A0}")
                rest = []
            }
            rest.append(run)
        }
        return text + Text(InlineText.attributed(rest))
    }

    /// Whether what a comment says links something a tap opens: a
    /// document, or a Drive file.
    static func links(_ said: [WordsPart]) -> Bool {
        said.contains { part in
            switch part {
            case .link: return true
            case .text(let text): return driveLinks(in: text, files: [:]).contains { $0.link != nil }
            case .person, .agent: return false
            }
        }
    }

    /// The Drive files of the workspace `wsId` that `bodies` link to.
    static func driveRefs(in bodies: [String], of wsId: String?) -> [DriveDestination] {
        var refs: [DriveDestination] = []
        for body in bodies where body.contains("open") {
            for run in driveLinks(in: body, files: [:]) {
                guard let href = run.link, let ref = DocLinks.driveLink(href), ref.workspace == wsId, !refs.contains(ref) else { continue }
                refs.append(ref)
            }
        }
        return refs
    }

    /// `text` with each Drive file's link in it a run of its own.
    private static func driveLinks(in text: String, files: [String: DriveFile]) -> [InlineRun] {
        let units = Array(text.utf16)
        var runs: [InlineRun] = []
        func plain(_ from: Int, _ to: Int) {
            guard to > from else { return }
            runs.append(contentsOf: bare(String(decoding: units[from..<to], as: UTF16.self), files: files))
        }
        var from = 0
        for found in DocLinks.links(inWords: text) where found.at >= from && DocLinks.driveLink(found.href) != nil {
            plain(from, found.at)
            var run = InlineRun(found.words)
            run.link = found.href
            runs.append(run)
            from = found.end
        }
        plain(from, units.count)
        return runs
    }

    /// How a Drive file's link starts (`DocLinks.driveLink` reads the rest).
    private static let heads = ["https://doklin.cc/open", "http://doklin.cc/open", "doklin://open"]

    /// `text` with each Drive link written bare a run of its own: from its
    /// start to the next space, without the punctuation of the sentence
    /// around it.
    private static func bare(_ text: String, files: [String: DriveFile]) -> [InlineRun] {
        var runs: [InlineRun] = []
        var plain = ""
        var rest = Substring(text)
        while let start = heads.compactMap({ rest.range(of: $0)?.lowerBound }).min() {
            var end = rest[start...].firstIndex(where: { $0.isWhitespace }) ?? rest.endIndex
            while end > start, let last = rest[start..<end].last, ".,;:!?)".contains(last) { end = rest.index(before: end) }
            let href = String(rest[start..<end])
            plain.append(contentsOf: rest[..<start])
            if let ref = DocLinks.driveLink(href) {
                if !plain.isEmpty { runs.append(InlineRun(plain)) }
                plain = ""
                var run = InlineRun(files[ref.file]?.name ?? href)
                run.link = href
                runs.append(run)
            } else {
                plain.append(contentsOf: href)
            }
            rest = rest[end...]
        }
        plain.append(contentsOf: rest)
        if !plain.isEmpty { runs.append(InlineRun(plain)) }
        return runs
    }
}

/// One comment of a thread: who, when, what — each mention in it a pill
/// with its person's name now, each link to a document its words, a named
/// one's its document's name now; one whose file this person can't open is
/// grey. A link to a Drive file is a chip.
private struct CommentRow: View {
    let entry: CommentEntry
    let said: [WordsPart]
    /// An agent wrote it.
    let agent: Bool
    /// The document the comment is on: where its links lead from.
    let from: String
    /// The Drive files known here, by id: what a bare link is called by.
    let files: [String: DriveFile]

    var body: some View {
        VStack(alignment: .leading, spacing: 4) {
            HStack(spacing: 6) {
                Text(entry.authorWords)
                    .font(.footnote.weight(.semibold))
                    .foregroundStyle(Theme.text1)
                if agent { Tag("Agent") }
                if let when = CommentTime.words(entry.at, now: Date().timeIntervalSince1970 * 1000) {
                    Text(when)
                        .font(.footnote)
                        .foregroundStyle(Theme.text3)
                }
            }
            CommentRuns.text(CommentRuns.runs(said, from: from, files: files))
                .foregroundStyle(Theme.text1)
        }
        .padding(.vertical, 2)
    }
}

/// What became of the agents the reader's comments tag, asked while the
/// comments show: once, while a call is on its way, and when they are looked
/// at again, the sheet opened or the app come back to.
private struct TagsFollowed: ViewModifier {
    let model: CommentsModel

    @Environment(\.scenePhase) private var phase

    func body(content: Content) -> some View {
        content
            .task(id: model.tagsAsked) { await model.followTags(model.tagsAsked) }
            .task(id: phase == .active) {
                if phase == .active { await model.lookAtTags() }
            }
    }
}

/// Under a comment that tags an agent of its author's: what became of the
/// call, and what there is to do about it. Nobody else sees it.
private struct TagLineRow: View {
    let line: TagLine
    let act: () -> Void

    private var symbol: String {
        switch line.icon {
        case .sent: return "checkmark"
        case .wait: return "clock"
        case .warn: return "exclamationmark.circle"
        }
    }

    var body: some View {
        HStack(alignment: .firstTextBaseline, spacing: 6) {
            Label {
                Text(line.text)
            } icon: {
                Image(systemName: symbol)
                    .accessibilityHidden(true)
            }
            .labelStyle(.titleAndIcon)
            .foregroundStyle(line.icon == .warn ? Theme.warnInk : Theme.text3)
            .accessibilityElement(children: .combine)
            .accessibilityIdentifier("tag-line")
            if let does = line.act {
                Button(does.label, action: act)
                    .buttonStyle(.borderless)
                    .accessibilityIdentifier("tag-line-act")
            }
        }
        .font(.footnote)
    }
}

/// The list an `@` opens, as the note's is (`AtListView`,
/// src/atListView.ts: change both): what it offers under the names of its
/// groups, the people who can open the document above a line and the rest
/// below it, a document with where it is; or one line when it offers
/// nothing. It grows with its rows, and scrolls past a few. A Drive file's
/// comments open the same list over their own composer (`DriveComments`).
struct AtRows: View {
    let asking: AtList.Asking
    /// The section of the document the field is on (nil: Library), and the
    /// workspace's name: what a document's row says of where it is goes by
    /// them.
    let section: String?
    let workspace: String
    /// The shares and the private libraries this person can open, by
    /// section: the one a document is in is named in who can open it.
    let shares: [String: DocLinks.ShareNamed]
    let pick: (AtRow) -> Void

    var body: some View {
        VStack(spacing: 0) {
            Divider()
            ScrollView {
                VStack(alignment: .leading, spacing: 0) {
                    if let none = asking.none {
                        Text(none)
                            .font(.footnote)
                            .foregroundStyle(Theme.text3)
                            .frame(maxWidth: .infinity, alignment: .leading)
                            .padding(.horizontal, 16)
                            .padding(.vertical, 12)
                            .accessibilityIdentifier("at-none")
                    }
                    ForEach(Array(asking.rows.enumerated()), id: \.offset) { index, row in
                        lead(index, row)
                        Button {
                            pick(row)
                        } label: {
                            label(row)
                        }
                        .buttonStyle(.plain)
                        .accessibilityIdentifier(Self.identifier(row))
                    }
                }
            }
            .frame(maxHeight: 232)
            .fixedSize(horizontal: false, vertical: true)
        }
        .background(Theme.sheet)
    }

    /// What a test, and VoiceOver's rotor, finds a row by.
    private static func identifier(_ row: AtRow) -> String {
        switch row {
        case .date(let offer): return "date-\(offer.label)"
        case .person(let person, _): return "mention-\(person.name)"
        case .agent(let agent): return "agent-\(agent.name)"
        case .document(let document): return "document-\(DocLinks.documentName(document.path))"
        }
    }

    /// What stands before a row: its group's name, where a group starts,
    /// and the line between the people who can open the document and the
    /// rest.
    @ViewBuilder private func lead(_ index: Int, _ row: AtRow) -> some View {
        let before = index > 0 ? asking.rows[index - 1] : nil
        if before?.group != row.group {
            Text(row.group)
                .font(.caption.weight(.semibold))
                .foregroundStyle(Theme.text3)
                .frame(maxWidth: .infinity, alignment: .leading)
                .padding(.horizontal, 16)
                .padding(.top, 10)
                .padding(.bottom, 2)
                .accessibilityAddTraits(.isHeader)
        } else if case .person(_, false) = row, case .person(_, true)? = before {
            Divider()
                .padding(.leading, 16)
        }
    }

    @ViewBuilder private func label(_ row: AtRow) -> some View {
        switch row {
        case .date(let offer):
            line("calendar", offer.label, beside: offer.hint == offer.label ? "" : offer.hint)
        case .person(let person, let opens):
            line("at", person.name, beside: opens ? "" : "Can’t open this")
        case .agent(let agent):
            line(nil, agent.name, beside: "")
        case .document(let document):
            line("doc.text", AtList.words(of: document, among: section, workspace: workspace, shares: shares))
        }
    }

    private func line(_ icon: String, _ said: AtList.DocumentWords) -> some View {
        line(icon, said.name, beside: [said.folder, said.section ?? ""].filter { !$0.isEmpty }.joined(separator: " · "), below: said.who)
    }

    /// `icon`: the symbol before the name, nil for the bot, which is none of
    /// the system's.
    private func line(_ icon: String?, _ name: String, beside: String, below: String? = nil) -> some View {
        VStack(alignment: .leading, spacing: 2) {
            HStack(spacing: 8) {
                Group {
                    if let icon { Image(systemName: icon) } else { AgentMark.inline(.footnote) }
                }
                .font(.footnote)
                .foregroundStyle(Theme.text3)
                .frame(width: 20)
                .accessibilityHidden(true)
                Text(name)
                    .foregroundStyle(Theme.text1)
                    .lineLimit(1)
                if !beside.isEmpty {
                    Spacer(minLength: 8)
                    Text(beside)
                        .font(.footnote)
                        .foregroundStyle(Theme.text3)
                        .lineLimit(1)
                }
            }
            if let below {
                Text(below)
                    .font(.caption)
                    .foregroundStyle(Theme.text3)
                    .padding(.leading, 28)
            }
        }
        .frame(maxWidth: .infinity, alignment: .leading)
        .padding(.horizontal, 16)
        .padding(.vertical, 10)
        .contentShape(Rectangle())
    }
}

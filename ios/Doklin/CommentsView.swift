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

/// What one comment field holds: its text, and what it picked.
private struct Draft {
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
/// a tap opens the document.
struct CommentsView: View {
    let model: CommentsModel
    let start: CommentStart
    /// This person may write here now: their role allows it, and no other
    /// device holds the document.
    let mayComment: Bool
    /// Open the document at a path of the workspace: where a link in a
    /// comment leads.
    let openDocument: (String) -> Void

    @Environment(\.dismiss) private var dismiss
    @State private var composing: Bool
    @State private var words: String
    @State private var comment = Draft()
    @State private var replyingTo: String?
    @State private var reply = Draft()
    @State private var removing: CommentThread?
    @State private var failure: String?
    @State private var notice: PickNotice?
    /// *Share*, opened from a notice, over this sheet.
    @State private var sharing: ShareTarget?
    @FocusState private var focus: Field?

    init(model: CommentsModel, start: CommentStart, mayComment: Bool, openDocument: @escaping (String) -> Void) {
        self.model = model
        self.start = start
        self.mayComment = mayComment
        self.openDocument = openDocument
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
            case .thread, .drive: break
            }
            return .handled
        })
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
            if let asking = model.asking(in: binding.wrappedValue.text, from: binding.wrappedValue.settled) {
                AtRows(
                    asking: asking, section: model.section, workspace: model.workspace.name,
                    shares: Sections.named(in: model.workspace.status)
                ) { row in
                    pick(row, at: asking.at, in: binding)
                }
            }
        }
    }

    /// Write what was picked where the field's `@` is, at UTF-16 offset
    /// `at`: a date as words and with no `@` (it is text, and tells
    /// nobody), a person as `@Name`, a document as a link to it. Whom the
    /// name means, and the file the link means, are kept for the comment's
    /// write.
    private func pick(_ row: AtRow, at: Int, in draft: Binding<Draft>) {
        var next = draft.wrappedValue
        let units = Array(next.text.utf16)
        // The text moved on since the list was drawn: nothing to write into.
        guard at <= units.count else { return }
        let before = String(decoding: units[0..<at], as: UTF16.self)
        var told: PickNotice?
        switch row {
        case .date(let offer):
            next.text = before + "\(offer.words) "
        case .person(let person, _):
            if let said = model.notice(onPicking: person, picked: next.picked) {
                told = PickNotice(text: said.text, share: said.share ? person : nil)
            }
            next.text = before + "@\(person.name) "
            let record = CommentsModel.record(of: person)
            if !next.picked.contains(where: { $0.id == record.id }) { next.picked.append(record) }
        case .document(let document):
            let made = model.link(to: document)
            next.text = before + "\(made.words) "
            if let record = made.record {
                next.links.removeAll { $0.id == record.id }
                next.links.append(record)
            }
            if let said = model.notice(onPicking: document) { told = PickNotice(text: said, share: nil) }
        }
        next.settled = next.text.utf16.count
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

    private func section(_ thread: CommentThread) -> some View {
        Section {
            ForEach(Array(thread.comments.enumerated()), id: \.offset) { index, entry in
                let said = model.parts(of: entry)
                CommentRow(entry: entry, said: said, from: model.path)
                    // One thing to read, unless it links a document: then
                    // its words are apart, and the link in them is reached.
                    .accessibilityElement(children: CommentRow.links(said) ? .contain : .combine)
                    .accessibilityIdentifier(index == 0 ? "thread-\(thread.id)" : "reply-\(thread.id)-\(index)")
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
                        reply = Draft()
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
            comment = Draft()
        }
    }

    private func send(to thread: CommentThread) {
        let said = reply
        run({ try await model.reply(to: thread.id, saying: said.text, picked: said.picked, links: said.links) }) {
            replyingTo = nil
            reply = Draft()
        }
    }

    private func deleteReply(_ entry: CommentEntry, at index: Int, of thread: CommentThread) {
        run { try await model.deleteReply(of: thread.id, entry: entry, at: index) }
    }

    private func remove() {
        guard let thread = removing else { return }
        removing = nil
        run { try await model.remove(thread.id) }
    }
}

/// One comment of a thread: who, when, what — each mention in it a pill
/// with its person's name now, each link to a document its words, a named
/// one's its document's name now; one whose file this person can't open is
/// grey.
private struct CommentRow: View {
    let entry: CommentEntry
    let said: [WordsPart]
    /// The document the comment is on: where its links lead from.
    let from: String

    /// Whether what a comment says links a document.
    static func links(_ said: [WordsPart]) -> Bool {
        said.contains { part in
            if case .link = part { return true }
            return false
        }
    }

    private var runs: [InlineRun] {
        said.map { part in
            switch part {
            case .text(let text):
                return InlineRun(text)
            case .person(_, let name, let gone):
                var run = InlineRun("@" + name)
                run.person = true
                run.gone = gone
                return run
            case .link(let link):
                var run = InlineRun(link.words)
                if link.closed { run.closed = true } else { run.link = Words.follow(link, from: from) }
                return run
            }
        }
    }

    var body: some View {
        VStack(alignment: .leading, spacing: 4) {
            HStack(spacing: 6) {
                Text(entry.authorWords)
                    .font(.footnote.weight(.semibold))
                    .foregroundStyle(Theme.text1)
                if let when = CommentTime.words(entry.at, now: Date().timeIntervalSince1970 * 1000) {
                    Text(when)
                        .font(.footnote)
                        .foregroundStyle(Theme.text3)
                }
            }
            Text(InlineText.attributed(runs))
                .foregroundStyle(Theme.text1)
        }
        .padding(.vertical, 2)
    }
}

/// The list an `@` opens, as the note's is (`AtListView`,
/// src/atListView.ts: change both): what it offers under the names of its
/// groups, the people who can open the document above a line and the rest
/// below it, a document with where it is; or one line when it offers
/// nothing. It grows with its rows, and scrolls past a few.
private struct AtRows: View {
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
        case .document(let document):
            line("doc.text", AtList.words(of: document, among: section, workspace: workspace, shares: shares))
        }
    }

    private func line(_ icon: String, _ said: AtList.DocumentWords) -> some View {
        line(icon, said.name, beside: [said.folder, said.section ?? ""].filter { !$0.isEmpty }.joined(separator: " · "), below: said.who)
    }

    private func line(_ icon: String, _ name: String, beside: String, below: String? = nil) -> some View {
        VStack(alignment: .leading, spacing: 2) {
            HStack(spacing: 8) {
                Image(systemName: icon)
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

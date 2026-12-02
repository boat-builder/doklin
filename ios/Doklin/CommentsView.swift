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

/// What one comment field holds: its text, and whom it picked.
private struct Draft {
    var text = ""
    /// The records the picks file, each under the name the field wrote.
    var picked: [PersonRecord] = []
    /// Where what was picked last ends, in UTF-16 units: an `@` before it
    /// is settled, and asks the list for nobody.
    var settled = 0

    var isBlank: Bool { text.trimmingCharacters(in: .whitespaces).isEmpty }
}

/// What picking somebody told the author: they can't open the document
/// (`share`: this person may share it with them), or the document already
/// means somebody else by that name.
private struct PickNotice: Identifiable {
    let id = UUID()
    let text: String
    let share: MentionPerson?
}

/// The threads on a document: reading them, answering, starting one on
/// words of the note, removing one. Everything is written to the note's
/// files on this iPhone, and syncs from there. A comment mentions somebody
/// as a note does: `@`, and a person chosen from the rows under the field.
struct CommentsView: View {
    let model: CommentsModel
    let start: CommentStart
    /// This person may write here now: their role allows it, and no other
    /// device holds the document.
    let mayComment: Bool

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

    init(model: CommentsModel, start: CommentStart, mayComment: Bool) {
        self.model = model
        self.start = start
        self.mayComment = mayComment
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

    var body: some View {
        NavigationStack {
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
                .accessibilityIdentifier("comment-body")
            people(for: $comment)
            Button("Add comment") { startThread() }
                .disabled(model.busy || words.trimmingCharacters(in: .whitespaces).isEmpty || comment.isBlank)
                .accessibilityIdentifier("add-comment")
        } header: {
            Text("New comment")
        } footer: {
            Text("Quote a few plain words from one line of the note, exactly as they are written — enough of them that they are there once.")
        }
    }

    /* ---------- Mentioning somebody ---------- */

    /// The people a field offers while its text ends with an `@` and what
    /// was typed after it: who can open the document first, the rest
    /// marked. A tap writes the name.
    @ViewBuilder private func people(for draft: Binding<Draft>) -> some View {
        if let asking = Mentions.asking(in: draft.wrappedValue.text, from: draft.wrappedValue.settled) {
            ForEach(Array(model.offered(for: asking.query).prefix(CommentsModel.offeredAtOnce)), id: \.person.id) { row in
                Button {
                    pick(row.person, at: asking.at, in: draft)
                } label: {
                    HStack(spacing: 8) {
                        Image(systemName: "at")
                            .font(.footnote)
                            .foregroundStyle(Theme.text3)
                            .accessibilityHidden(true)
                        Text(row.person.name)
                            .foregroundStyle(Theme.text1)
                        if !row.opens {
                            Spacer(minLength: 8)
                            Text("Can’t open this")
                                .font(.footnote)
                                .foregroundStyle(Theme.text3)
                        }
                    }
                }
                .accessibilityIdentifier("mention-\(row.person.name)")
            }
        }
    }

    /// Write `person` where the field's `@` is, at UTF-16 offset `at`, and
    /// keep whom the name means for the comment's write.
    private func pick(_ person: MentionPerson, at: Int, in draft: Binding<Draft>) {
        var next = draft.wrappedValue
        let said = model.notice(onPicking: person, picked: next.picked)
        next.text = String(decoding: Array(next.text.utf16)[0..<at], as: UTF16.self) + "@\(person.name) "
        next.settled = next.text.utf16.count
        let record = CommentsModel.record(of: person)
        if !next.picked.contains(where: { $0.id == record.id }) { next.picked.append(record) }
        draft.wrappedValue = next
        if let said { notice = PickNotice(text: said.text, share: said.share ? person : nil) }
    }

    /* ---------- A thread ---------- */

    private func heading(_ thread: CommentThread) -> String {
        if thread.orphaned { return thread.version == .md ? "On words that are gone" : "On part of the page that is gone" }
        return thread.on.isEmpty ? "On the page" : "On “\(thread.on)”"
    }

    private func section(_ thread: CommentThread) -> some View {
        Section {
            ForEach(Array(thread.comments.enumerated()), id: \.offset) { index, entry in
                CommentRow(entry: entry, said: model.parts(of: entry))
                    .accessibilityElement(children: .combine)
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
                        .accessibilityIdentifier("reply-field")
                    people(for: $reply)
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
        run({ try await model.start(on: on, saying: said.text, picked: said.picked) }) {
            composing = false
            words = ""
            comment = Draft()
        }
    }

    private func send(to thread: CommentThread) {
        let said = reply
        run({ try await model.reply(to: thread.id, saying: said.text, picked: said.picked) }) {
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
/// with its person's name now.
private struct CommentRow: View {
    let entry: CommentEntry
    let said: [MentionPart]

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

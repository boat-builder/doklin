import DoklinKit
import SwiftUI

/// The Comments half of what the viewer says of a file (docs/drive.md,
/// *Comments*, the panel): its threads oldest first, each a card with its
/// replies, "on version 4" once the file has moved on, **Reply** and
/// **Resolve**; resolved threads leave the list and are counted above it
/// ("1 resolved"), where they can be shown again, each with **Reopen**. A
/// thread is deleted from its menu, asked first. The composer is fixed at
/// the bottom, "Comment, or @ to mention": an `@` opens the documents' own
/// list above it (`AtRows`), a pick is written as `@Name` and sent as whom
/// the name means, and a comment shows each mention as a pill, as a
/// document's comments do (`CommentRuns`). A link to a Drive file is a
/// chip, and opens in the viewer over this one.
///
/// The threads are read when the half shows a file and when it is pulled
/// down (rule 9). What is being written is kept while the viewer is open
/// (`DriveCommenting`): a look at Details, or at the file beside this one,
/// loses nothing.
struct DriveComments: View {
    let state: DriveCommenting
    let file: DriveFile
    /// The composer took the keys, or gave them back: the phone's sheet
    /// grows for the keyboard.
    let writing: (Bool) -> Void
    /// Show a version of the file in place: what "on version 4" leads to.
    let showVersion: (Int) -> Void
    /// A link to another workspace's file: the viewer closes for it.
    let follow: (URL) -> Void

    @FocusState private var focused: Bool
    /// Delete thread, waiting for its answer.
    @State private var removing: DriveThread?
    /// The thread a change is on its way for.
    @State private var acting: String?
    /// A thread to bring into view: the one just written in.
    @State private var scrollTo: String?
    /// A Drive file a comment's link asked to see (`DriveLinkOpening`).
    @State private var driveLink: DriveLinkAsk?

    private var model: DriveCommentsModel { state.model }
    private var workspace: Workspace { model.workspace }

    var body: some View {
        VStack(spacing: 0) {
            threads
                .frame(maxWidth: .infinity, maxHeight: .infinity)
            if !model.gone { foot }
        }
        .background(Theme.canvas)
        .accessibilityIdentifier("drive-comments")
        .task(id: file.id) { await read() }
        .task(id: driveRefs) { await workspace.drive.know(driveRefs) }
        .onChange(of: focused) { _, now in writing(now) }
        .alert(
            DriveWords.deleteThreadTitle,
            isPresented: Binding(get: { removing != nil }, set: { if !$0 { removing = nil } }),
            presenting: removing
        ) { thread in
            Button(DriveWords.cancel, role: .cancel) {}
            Button(DriveWords.deleteThread, role: .destructive) { remove(thread) }
        } message: { _ in
            Text(DriveWords.deleteThreadBody)
        }
        // A link in a comment: a Drive file's opens in the app, any other
        // is the system's to open.
        .environment(\.openURL, OpenURLAction { url in
            guard let tap = NoteLink.tap(url) else { return .systemAction }
            if case .drive(let href) = tap { followDrive(href) }
            return .handled
        })
        .modifier(DriveLinkOpening(workspace: workspace, ask: $driveLink, back: file.name))
    }

    /* ---------- The threads ---------- */

    @ViewBuilder private var threads: some View {
        if model.threads != nil {
            ScrollViewReader { proxy in
                ScrollView {
                    VStack(alignment: .leading, spacing: 12) {
                        if let problem = model.problem {
                            Text(problem)
                                .font(.footnote)
                                .foregroundStyle(Theme.errorInk)
                                .fixedSize(horizontal: false, vertical: true)
                                .accessibilityIdentifier("drive-comments-error")
                        }
                        let resolved = model.resolved
                        if !resolved.isEmpty {
                            resolvedLine(resolved.count)
                            if state.showingResolved {
                                ForEach(resolved) { card($0) }
                            }
                        }
                        let open = model.open
                        ForEach(open) { card($0) }
                        if open.isEmpty { nothing(resolved: !resolved.isEmpty) }
                    }
                    .padding(.horizontal, 16)
                    .padding(.vertical, 14)
                    .frame(maxWidth: .infinity, alignment: .leading)
                    // A thread resolved, reopened or deleted leaves and
                    // joins the list gently.
                    .animation(.easeInOut(duration: 0.2), value: model.threads)
                }
                .scrollDismissesKeyboard(.interactively)
                .refreshable { await model.load() }
                .onChange(of: scrollTo) { _, thread in
                    guard let thread else { return }
                    withAnimation { proxy.scrollTo(thread, anchor: .bottom) }
                    scrollTo = nil
                }
            }
        } else if let problem = model.problem {
            VStack(spacing: 12) {
                Text(problem)
                    .font(.subheadline)
                    .foregroundStyle(Theme.text2)
                    .multilineTextAlignment(.center)
                    .fixedSize(horizontal: false, vertical: true)
                    .accessibilityIdentifier("drive-comments-error")
                if !model.gone {
                    Button(DriveWords.tryAgain) {
                        Task { await model.load() }
                    }
                    .font(.subheadline.weight(.semibold))
                    .frame(minHeight: 44)
                }
            }
            .padding(24)
        } else {
            VStack(spacing: 10) {
                ProgressView()
                Text(DriveWords.commentsReading)
                    .font(.subheadline)
                    .foregroundStyle(Theme.text3)
            }
            .accessibilityElement(children: .combine)
        }
    }

    /// Nothing open: nobody has commented, or every thread is resolved.
    private func nothing(resolved: Bool) -> some View {
        VStack(spacing: 6) {
            Image(systemName: resolved ? "checkmark.bubble" : "bubble.left")
                .font(.title)
                .foregroundStyle(Theme.text3)
                .padding(.bottom, 4)
                .accessibilityHidden(true)
            Text(resolved ? DriveWords.allResolved : DriveWords.noComments)
                .font(.subheadline.weight(.semibold))
                .foregroundStyle(Theme.text1)
            if !resolved {
                Text(DriveWords.noCommentsHint)
                    .font(.footnote)
                    .foregroundStyle(Theme.text3)
            }
        }
        .multilineTextAlignment(.center)
        .frame(maxWidth: .infinity)
        .padding(.top, 28)
        .padding(.horizontal, 12)
        .accessibilityElement(children: .combine)
        .accessibilityIdentifier("drive-comments-empty")
    }

    /// "1 resolved", and the way to see them.
    private func resolvedLine(_ count: Int) -> some View {
        Button {
            withAnimation(.easeInOut(duration: 0.2)) { state.showingResolved.toggle() }
        } label: {
            HStack(spacing: 8) {
                Image(systemName: "checkmark.circle")
                    .foregroundStyle(Theme.text3)
                    .accessibilityHidden(true)
                Text(DriveWords.resolvedCount(count))
                    .foregroundStyle(Theme.text2)
                    .monospacedDigit()
                Spacer(minLength: 8)
                Text(state.showingResolved ? DriveWords.hideResolved : DriveWords.showResolved)
                    .fontWeight(.semibold)
                    .foregroundStyle(Theme.link)
            }
            .font(.footnote)
            .frame(maxWidth: .infinity, minHeight: 36)
            .contentShape(Rectangle())
        }
        .buttonStyle(.plain)
        .accessibilityIdentifier("drive-comments-resolved")
    }

    /* ---------- A thread ---------- */

    private func card(_ thread: DriveThread) -> some View {
        let names = DriveNames(workspace)
        let replying = state.replyingTo == thread.id
        return VStack(alignment: .leading, spacing: 12) {
            ForEach(Array(thread.comments.enumerated()), id: \.element.id) { at, comment in
                let said = model.parts(of: comment)
                DriveCommentRow(
                    who: names.name(comment.by),
                    initials: WhoWords.initials(names.plain(comment.by)),
                    at: comment.at,
                    text: InlineText.attributed(CommentRuns.runs(said, from: "", files: workspace.drive.linked)),
                    links: CommentRuns.links(said),
                    // A thread is on the version its first comment was written on.
                    version: at == 0 && thread.version < file.version ? thread.version : nil,
                    showVersion: showVersion
                )
                .accessibilityIdentifier(at == 0 ? "drive-comment-\(thread.id)" : "drive-reply-\(thread.id)-\(at)")
            }
            if let done = thread.resolved {
                Label(DriveWords.resolvedBy(names.name(done.by)), systemImage: "checkmark.circle.fill")
                    .font(.footnote)
                    .foregroundStyle(Theme.text3)
            }
            actions(thread)
        }
        .padding(.horizontal, 12)
        .padding(.top, 12)
        .padding(.bottom, 4)
        .frame(maxWidth: .infinity, alignment: .leading)
        .background(Theme.sheet, in: RoundedRectangle(cornerRadius: 12))
        .overlay(RoundedRectangle(cornerRadius: 12).strokeBorder(replying ? Theme.accent : Theme.border, lineWidth: replying ? 1.5 : 1))
        .contentShape(.contextMenuPreview, RoundedRectangle(cornerRadius: 12))
        .contextMenu { menu(thread) }
        .id(thread.id)
        .accessibilityIdentifier("drive-thread-\(thread.id)")
    }

    /// Under a thread: Reply and Resolve, or Reopen, and its menu.
    private func actions(_ thread: DriveThread) -> some View {
        HStack(spacing: 18) {
            if thread.resolved == nil {
                action(DriveWords.reply, "arrowshape.turn.up.left") { reply(to: thread) }
                    .accessibilityIdentifier("drive-thread-reply")
                action(DriveWords.resolve, "checkmark.circle") { resolve(thread, true) }
                    .accessibilityIdentifier("drive-thread-resolve")
            } else {
                action(DriveWords.reopen, "arrow.uturn.backward.circle") { resolve(thread, false) }
                    .accessibilityIdentifier("drive-thread-reopen")
            }
            Spacer(minLength: 0)
            Menu {
                menu(thread)
            } label: {
                Image(systemName: "ellipsis")
                    .font(.footnote.weight(.semibold))
                    .foregroundStyle(Theme.text3)
                    .frame(minWidth: 44, minHeight: 40)
                    .contentShape(Rectangle())
            }
            .accessibilityLabel(DriveWords.threadMenu)
            .accessibilityIdentifier("drive-thread-menu")
        }
        .disabled(acting == thread.id)
    }

    private func action(_ title: String, _ symbol: String, _ run: @escaping () -> Void) -> some View {
        Button(action: run) {
            Label(title, systemImage: symbol)
                .font(.footnote.weight(.semibold))
                .foregroundStyle(Theme.link)
                .frame(minHeight: 40)
                .contentShape(Rectangle())
        }
        .buttonStyle(.plain)
    }

    @ViewBuilder private func menu(_ thread: DriveThread) -> some View {
        Button(role: .destructive) {
            removing = thread
        } label: {
            Label(DriveWords.deleteThread, systemImage: "trash")
        }
    }

    /* ---------- The composer ---------- */

    private var replyingThread: DriveThread? {
        state.replyingTo.flatMap { id in model.threads?.first { $0.id == id } }
    }

    private var blank: Bool {
        state.draft.text.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty
    }

    /// Fixed at the bottom: the list an `@` opens, what the last comment
    /// told its author, the thread a reply is to, and the field.
    private var foot: some View {
        let replying = replyingThread
        return VStack(spacing: 0) {
            if focused, let asking = model.asking(in: state.draft.text, from: state.draft.settled) {
                AtRows(asking: asking, section: nil, workspace: workspace.name, shares: [:]) { row in
                    pick(row, at: asking.at)
                }
            } else {
                Rectangle().fill(Theme.border).frame(height: 0.5)
            }
            if let note = state.note {
                Text(note.text)
                    .font(.footnote)
                    .foregroundStyle(note.problem ? Theme.errorInk : Theme.text2)
                    .fixedSize(horizontal: false, vertical: true)
                    .frame(maxWidth: .infinity, alignment: .leading)
                    .padding(.horizontal, 16)
                    .padding(.top, 8)
                    .accessibilityIdentifier("drive-comment-note")
            }
            if let replying { replyingLine(replying) }
            HStack(alignment: .bottom, spacing: 8) {
                TextField(
                    replying == nil ? DriveWords.commentPlaceholder : DriveWords.reply,
                    text: Bindable(state).draft.text, axis: .vertical
                )
                .lineLimit(1...6)
                .focused($focused)
                .padding(.horizontal, 12)
                .padding(.vertical, 9)
                .background(Theme.canvas, in: RoundedRectangle(cornerRadius: 18))
                .overlay(RoundedRectangle(cornerRadius: 18).strokeBorder(Theme.border, lineWidth: 1))
                .accessibilityIdentifier("drive-comment-field")
                Button {
                    send()
                } label: {
                    Image(systemName: "arrow.up.circle.fill")
                        .font(.title)
                        .foregroundStyle(blank || model.busy ? Theme.text3 : Theme.accent)
                        .frame(minWidth: 40, minHeight: 40)
                        .contentShape(Rectangle())
                }
                .buttonStyle(.plain)
                .disabled(blank || model.busy)
                .accessibilityLabel(replying == nil ? DriveWords.commentSend : DriveWords.reply)
                .accessibilityIdentifier("drive-comment-send")
            }
            .padding(.leading, 12)
            .padding(.trailing, 8)
            .padding(.vertical, 8)
        }
        .background(Theme.sheet)
    }

    /// The thread a reply is to: who began it and how it starts, with the
    /// way out of replying.
    private func replyingLine(_ thread: DriveThread) -> some View {
        let names = DriveNames(workspace)
        let first = thread.comments.first
        let who = first.map { names.name($0.by) } ?? ""
        return HStack(spacing: 10) {
            RoundedRectangle(cornerRadius: 1.5)
                .fill(Theme.accent)
                .frame(width: 3)
            VStack(alignment: .leading, spacing: 1) {
                Text(who)
                    .font(.footnote.weight(.semibold))
                    .foregroundStyle(Theme.text1)
                    .lineLimit(1)
                Text(first?.body ?? "")
                    .font(.footnote)
                    .foregroundStyle(Theme.text3)
                    .lineLimit(1)
            }
            .frame(maxWidth: .infinity, alignment: .leading)
            .accessibilityElement(children: .ignore)
            .accessibilityLabel(DriveWords.replyTo(who))
            Button {
                state.replyingTo = nil
            } label: {
                Image(systemName: "xmark.circle.fill")
                    .foregroundStyle(Theme.text3)
                    .frame(minWidth: 44, minHeight: 36)
                    .contentShape(Rectangle())
            }
            .buttonStyle(.plain)
            .accessibilityLabel(DriveWords.cancel)
            .accessibilityIdentifier("drive-comment-reply-cancel")
        }
        .fixedSize(horizontal: false, vertical: true)
        .padding(.leading, 16)
        .padding(.trailing, 4)
        .padding(.top, 8)
        .accessibilityIdentifier("drive-comment-replying")
    }

    /// Write what was picked where the composer's `@` is: a date as words
    /// (it is text, and tells nobody), a person as `@Name`, kept with whom
    /// the name means for the comment's write.
    private func pick(_ row: AtRow, at: Int) {
        var next = state.draft
        switch row {
        case .date(let offer):
            guard next.write("\(offer.words) ", at: at) else { return }
        case .person(let person, _):
            guard next.write(person, at: at) else { return }
        case .agent, .document:
            // Not offered here.
            return
        }
        state.draft = next
    }

    /* ---------- Doing ---------- */

    /// The threads, and the names they are signed with: somebody invited a
    /// minute ago can be mentioned, so the domain is asked who is here.
    private func read() async {
        await model.load()
        await workspace.loadDirectory(fresh: true)
        if workspace.drive.places == nil { await workspace.drive.load() }
    }

    private func reply(to thread: DriveThread) {
        state.replyingTo = thread.id
        focused = true
    }

    private func send() {
        let draft = state.draft
        let body = draft.text.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !body.isEmpty, !model.busy else { return }
        let thread = replyingThread?.id
        // A pick's record is filed under its name, folded: what the domain
        // files it under too.
        let people = draft.picked.map { DrivePerson(name: $0.id.string, id: $0.member.string) }
        state.say(nil)
        Task {
            do {
                let said = try await model.send(body, to: thread, people: people)
                // What was typed meanwhile stays.
                if state.draft.text == draft.text { state.draft = CommentDraft() }
                state.replyingTo = nil
                scrollTo = said.thread
                if let told = DriveCommentWords.told(said) { state.say(told.text, problem: told.problem) }
            } catch {
                state.say(DriveModel.words(error), problem: true)
            }
        }
    }

    private func resolve(_ thread: DriveThread, _ resolved: Bool) {
        acting = thread.id
        state.say(nil)
        Task {
            defer { acting = nil }
            do {
                try await model.resolve(thread.id, resolved)
                if resolved, state.replyingTo == thread.id { state.replyingTo = nil }
            } catch {
                state.say(DriveModel.words(error), problem: true)
            }
        }
    }

    private func remove(_ thread: DriveThread) {
        acting = thread.id
        state.say(nil)
        Task {
            defer { acting = nil }
            do {
                try await model.remove(thread.id)
                if state.replyingTo == thread.id { state.replyingTo = nil }
            } catch {
                state.say(DriveModel.words(error), problem: true)
            }
        }
    }

    /* ---------- Links ---------- */

    /// The Drive files of this workspace the comments link to: a chip is
    /// named by its file, which is asked for once.
    private var driveRefs: [DriveDestination] {
        CommentRuns.driveRefs(in: (model.threads ?? []).flatMap { $0.comments.map(\.body) }, of: workspace.status?.wsId)
    }

    /// Follow a link to a Drive file: this file's own shows the version it
    /// pins, another of this workspace's opens in a viewer over this one,
    /// and any other is followed as a link from outside is.
    private func followDrive(_ href: String) {
        guard let ref = DocLinks.driveLink(href) else { return }
        if ref.workspace != workspace.status?.wsId {
            if let url = URL(string: href) { follow(url) }
        } else if ref.file == file.id {
            if let version = ref.version { showVersion(version) }
        } else {
            driveLink = DriveLinkAsk(ref)
        }
    }
}

/* ---------- One comment ---------- */

/// One comment of a thread: who, when and what, its mentions pills and its
/// Drive links chips; on a thread's first, "on version 4" once the file has
/// moved on, which shows that version.
private struct DriveCommentRow: View {
    let who: String
    let initials: String
    let at: Int
    let text: AttributedString
    /// What it says links something a tap opens.
    let links: Bool
    let version: Int?
    let showVersion: (Int) -> Void

    @ScaledMetric(relativeTo: .footnote) private var avatar: CGFloat = 26

    var body: some View {
        HStack(alignment: .top, spacing: 10) {
            Text(initials)
                .font(.caption2.weight(.semibold))
                .foregroundStyle(Theme.text2)
                .minimumScaleFactor(0.6)
                .lineLimit(1)
                .frame(width: avatar, height: avatar)
                .background(Theme.sunken, in: Circle())
                .accessibilityHidden(true)
            VStack(alignment: .leading, spacing: 4) {
                VStack(alignment: .leading, spacing: 3) {
                    head
                    Text(text)
                        .font(.callout)
                        .foregroundStyle(Theme.text1)
                        .fixedSize(horizontal: false, vertical: true)
                }
                // One thing to read, unless it links something: then its
                // words are apart, and the link in them is reached.
                .accessibilityElement(children: links ? .contain : .combine)
                if let version {
                    Button {
                        showVersion(version)
                    } label: {
                        Text(DriveWords.onVersion(version))
                            .font(.caption.weight(.medium))
                            .foregroundStyle(Theme.text2)
                            .monospacedDigit()
                            .padding(.horizontal, 8)
                            .padding(.vertical, 3)
                            .background(Theme.sunken, in: Capsule())
                            .frame(minHeight: 32)
                            .contentShape(Rectangle())
                    }
                    .buttonStyle(.plain)
                    .accessibilityHint(DriveWords.showVersions)
                    .accessibilityIdentifier("drive-comment-version")
                }
            }
            .frame(maxWidth: .infinity, alignment: .leading)
        }
    }

    /// Who and when, as one run of text: it wraps at the largest sizes.
    private var head: Text {
        let name = Text(who)
            .font(.footnote.weight(.semibold))
            .foregroundColor(Theme.text1)
        guard let when = CommentTime.words(Double(at), now: Date().timeIntervalSince1970 * 1000) else { return name }
        return name + Text(verbatim: "  \(when)").font(.footnote).foregroundColor(Theme.text3)
    }
}

/* ---------- Kept while the viewer is open ---------- */

/// What the Comments half of one file holds while the viewer is open: its
/// threads, what is being written and to which thread, whether the resolved
/// ones show, and what the last comment told its author.
@MainActor
@Observable
final class DriveCommenting {
    struct Note: Equatable {
        let id = UUID()
        let text: String
        let problem: Bool
    }

    let model: DriveCommentsModel
    var draft = CommentDraft()
    /// The thread the composer replies to; nil writes a new one.
    var replyingTo: String?
    var showingResolved = false
    private(set) var note: Note?

    init(workspace: Workspace, file: DriveFile) {
        model = DriveCommentsModel(workspace: workspace, space: file.space, file: file.id)
    }

    /// Say `text` above the composer, read out to someone who cannot see
    /// it: a refusal stays until the next thing is done, anything else
    /// leaves on its own. Nil takes what is said away.
    func say(_ text: String?, problem: Bool = false) {
        guard let text else {
            note = nil
            return
        }
        let said = Note(text: text, problem: problem)
        note = said
        AccessibilityNotification.Announcement(text).post()
        guard !problem else { return }
        Task {
            try? await Task.sleep(nanoseconds: 5_000_000_000)
            if note == said { note = nil }
        }
    }
}

import DoklinKit
import SwiftUI

/// One old version of a note, read-only, as the note reads: with what
/// putting it back would change marked in it, what comes back and what goes
/// away. Restoring puts it back as the note, and keeps the note as it was
/// before as a version, so nothing is asked first and the toast's Undo takes
/// it back. For a deleted document this is what it last held, and restoring
/// brings it back.
struct VersionView: View {
    @Binding var route: [Route]
    @State private var reader: VersionReader
    @State private var marking = true
    @State private var naming: VersionAt?
    @State private var restoring = false
    @State private var copying = false
    @State private var failure: String?
    @State private var scrollTarget: Int?
    /// A link to a Drive file, tapped in the version: its viewer rises here.
    @State private var driveLink: DriveLinkAsk?
    @Environment(Toaster.self) private var toaster
    @Environment(\.openURL) private var openInSystem

    init(workspace: Workspace, opened: OpenVersion, route: Binding<[Route]>) {
        _route = route
        _reader = State(initialValue: VersionReader(workspace: workspace, opened: opened))
    }

    private var workspace: Workspace { reader.workspace }
    private var opened: OpenVersion { reader.opened }
    private var mayChange: Bool { workspace.may("work") }

    var body: some View {
        let dates = HistoryDates()
        VStack(spacing: 0) {
            banner(dates)
            content
                .frame(maxWidth: .infinity, maxHeight: .infinity)
        }
        .safeAreaInset(edge: .bottom, spacing: 0) {
            if mayChange { restoreBar(dates) }
        }
        .background(Theme.sheet)
        .navigationTitle(DocLinks.stem(of: DocLinks.name(of: opened.path)))
        .navigationBarTitleDisplayMode(.inline)
        .toolbar { toolbar(dates) }
        .task { await reader.load() }
        .onChange(of: workspace.changes) {
            // The note was written under this: what a restore changes is
            // another thing now.
            if workspace.lastChanged.contains(opened.path.lowercased()) { Task { await reader.compare() } }
        }
        .modifier(VersionNaming(naming: $naming, called: reader.label) { _, name in
            do {
                try await reader.name(name)
            } catch {
                failure = HistoryWords.failed("That version could not be named", error)
            }
        })
        .alert("That did not work", isPresented: failureShown) {
            Button("OK", role: .cancel) { failure = nil }
        } message: {
            Text(failure ?? "")
        }
        .modifier(DriveLinkOpening(workspace: workspace, ask: $driveLink, back: DocLinks.stem(of: DocLinks.name(of: opened.path))))
    }

    private var failureShown: Binding<Bool> {
        Binding(get: { failure != nil }, set: { if !$0 { failure = nil } })
    }

    /* ---------- What is shown ---------- */

    /// Which version this is, and what the marks in it mean.
    private func banner(_ dates: HistoryDates) -> some View {
        let then = DocLinks.name(of: opened.version.path)
        let renamed = opened.deleted == nil && then != DocLinks.name(of: opened.path) ? Text(", then called \(then)") : Text("")
        let called = opened.deleted == nil ? "\(HistoryWords.name(reader.label, opened.maker)) from " : "Deleted. Last seen "
        return VStack(alignment: .leading, spacing: 8) {
            (Text(called) + Text(dates.inWords(opened.version.ts)).bold() + renamed)
                .font(.subheadline)
                .foregroundStyle(Theme.text1)
                .accessibilityIdentifier("version-banner")
            legend
        }
        .frame(maxWidth: .infinity, alignment: .leading)
        .padding(.horizontal, 16)
        .padding(.vertical, 12)
        .background(Theme.accentWash)
    }

    @ViewBuilder private var legend: some View {
        if let found = reader.comparison?.found, marking || found == .same {
            Group {
                switch found {
                case .same: Text("The note says the same now.")
                case .unseen: Text("Only things a note doesn’t show changed, such as its comments.")
                case .tooMany: Text("Too much changed since to mark it.")
                case .marked:
                    HStack(spacing: 14) {
                        key("comes back", Theme.backKey)
                        key("goes away", Theme.goneKey)
                    }
                }
            }
            .font(.footnote)
            .foregroundStyle(Theme.text2)
            .accessibilityElement(children: .combine)
            .accessibilityIdentifier("version-legend")
        }
    }

    private func key(_ words: String, _ colour: Color) -> some View {
        HStack(spacing: 6) {
            RoundedRectangle(cornerRadius: 3)
                .fill(colour)
                .frame(width: 12, height: 12)
            Text(words)
        }
    }

    /// Putting it back, under the thumb.
    private func restoreBar(_ dates: HistoryDates) -> some View {
        Button {
            restore(dates)
        } label: {
            Text(restoreWords)
                .font(.body.weight(.semibold))
                .frame(maxWidth: .infinity)
                .padding(.vertical, 4)
        }
        .buttonStyle(.borderedProminent)
        .buttonBorderShape(.capsule)
        .controlSize(.large)
        .disabled(reader.text == nil || restoring || reader.comparison?.found == .same)
        .accessibilityIdentifier("restore-version")
        .frame(maxWidth: 480)
        .frame(maxWidth: .infinity)
        .padding(.horizontal, 16)
        .padding(.vertical, 10)
        .background(Theme.sheet)
        .overlay(alignment: .top) { Divider() }
    }

    @ViewBuilder private var content: some View {
        switch reader.phase {
        case .failed(let message):
            ContentUnavailableView("Could not open that version", systemImage: "exclamationmark.triangle", description: Text(message))
        case .loaded:
            version
        default:
            ProgressView("Opening that version…")
        }
    }

    /// What is marked in it, once that is known and while it is wanted.
    private var marked: Comparison? { marking ? reader.comparison : nil }

    /// The rest of the version's block, when it holds more than its tags.
    private var frontmatterShown: Bool {
        reader.text.map { workspace.otherFrontmatter(of: $0, reader: reader.document?.frontmatter) != nil } ?? true
    }

    /// Tags as a text of the note has them, read with the list as it is
    /// now: shown, never changed here.
    private func tags(_ text: String?) -> [NoteTag] {
        text.map { Tags.noteTags($0, list: workspace.tagList) } ?? []
    }

    /// The version's tags; where the note's differ now, these would come
    /// back and the note's would go.
    private var head: AnyView? {
        let then = tags(reader.text), now = tags(marked?.head)
        guard marked?.head != nil, then != now else {
            return then.isEmpty ? nil : AnyView(TagsRow(tags: then, list: workspace.tagList))
        }
        return AnyView(VStack(alignment: .leading, spacing: 8) {
            if !then.isEmpty { headPanel(then, Theme.backTint, "Comes back") }
            if !now.isEmpty { headPanel(now, Theme.goneTint, "Goes away") }
        })
    }

    private func headPanel(_ tags: [NoteTag], _ tint: Color, _ fate: String) -> some View {
        TagsRow(tags: tags, list: workspace.tagList)
            .frame(maxWidth: .infinity, alignment: .leading)
            .padding(.vertical, 6)
            .background { RoundedRectangle(cornerRadius: 8).fill(tint).padding(.horizontal, -14) }
            .accessibilityElement(children: .contain)
            .accessibilityLabel(fate)
    }

    /// The version, woven with what would go away while that is marked.
    private var shown: MarkdownDocument? { marked?.changes?.document ?? reader.document }

    @ViewBuilder private var version: some View {
        if let document = shown {
            ScrollViewReader { proxy in
                ReaderScroll {
                    MarkdownView(
                        document: document, file: opened.path, workspace: workspace, underTitle: head, showsFrontmatter: frontmatterShown
                    )
                        .padding(.vertical, 16)
                        .environment(\.readerTitle, DocLinks.stem(of: DocLinks.name(of: opened.path)))
                        .environment(\.readerMarks, ReaderMarks(version: marked?.changes?.marks))
                }
                .onChange(of: scrollTarget) { _, target in
                    guard let target else { return }
                    withAnimation { proxy.scrollTo(target, anchor: .top) }
                    scrollTarget = nil
                }
            }
            .environment(\.openURL, OpenURLAction { url in
                guard let tap = NoteLink.tap(url) else { return .systemAction }
                switch tap {
                case .href(let href): follow(href)
                case .drive(let href):
                    // A Drive file opens as it is now, as a document does.
                    if let ref = DocLinks.driveLink(href), ref.workspace == workspace.status?.wsId { driveLink = DriveLinkAsk(ref) }
                case .thread, .closed: break
                }
                return .handled
            })
        } else if reader.kind == .html {
            HTMLView(html: reader.text ?? "")
        } else {
            ScrollView {
                Text(reader.text ?? "")
                    .font(.docCode)
                    .foregroundStyle(Theme.text1)
                    .textSelection(.enabled)
                    .frame(maxWidth: .infinity, alignment: .leading)
                    .padding(16)
            }
        }
    }

    /// Follow a link written in the version as the note follows one:
    /// another document opens as it is now, a heading of this version
    /// scrolls into view, the web opens in the system. A tap on words under
    /// a comment does nothing here — the threads are the note's, not the
    /// version's.
    private func follow(_ href: String) {
        switch DocLinks.target(of: href, from: opened.path) {
        case .document(let path):
            if workspace.files.exists(path) {
                route.append(.document(path))
            } else {
                failure = LinkProblem.notHere(path)
            }
        case .heading(let fragment):
            let wanted = DocLinks.slug(fragment)
            if let heading = shown?.headings.first(where: { DocLinks.slug($0.title) == wanted }) {
                scrollTarget = heading.id
            }
        case .external(let address):
            if let url = URL(string: address) { openInSystem(url) }
        case .nowhere:
            failure = LinkProblem.outside
        }
    }

    /* ---------- What can be done ---------- */

    @ToolbarContentBuilder private func toolbar(_ dates: HistoryDates) -> some ToolbarContent {
        if opened.deleted == nil {
            ToolbarItem(placement: .topBarTrailing) {
                Menu {
                    if mayChange {
                        Button {
                            copy(dates)
                        } label: {
                            Label(copying ? "Copying…" : "Make a copy", systemImage: "doc.on.doc")
                        }
                        .disabled(reader.text == nil || copying)
                        if opened.nameable {
                            Button {
                                naming = opened.version
                            } label: {
                                Label(reader.label == nil ? "Name this version…" : "Rename this version…", systemImage: "pin")
                            }
                        }
                    }
                    if reader.kind == .markdown {
                        Button {
                            marking.toggle()
                        } label: {
                            Label(marking ? "Hide changes" : "Show changes", systemImage: marking ? "eye.slash" : "eye")
                        }
                    }
                } label: {
                    Label("More", systemImage: "ellipsis.circle")
                }
            }
        }
    }

    private var restoreWords: String {
        if opened.deleted != nil { return restoring ? "Bringing it back…" : "Restore" }
        return restoring ? "Restoring…" : "Restore this version"
    }

    private func restore(_ dates: HistoryDates) {
        restoring = true
        Task {
            defer { restoring = false }
            if let deleted = opened.deleted {
                do {
                    let path = try await deleted.bringBack(in: workspace)
                    // Only this screen, if it is still on top: the person
                    // may have gone back while the restore ran.
                    if route.last == .history(.version(opened)) { route.removeLast() }
                    toaster.show("\(deleted.name) is back.", action: Toaster.Action(label: "Open") { [$route] in
                        $route.wrappedValue.append(.document(path))
                    })
                } catch {
                    failure = HistoryWords.failed("Couldn't bring that file back", error)
                }
                return
            }
            do {
                let (words, replaced) = try await reader.restore(dates)
                route.backToTheNote(opened.path)
                let opened = opened
                let workspace = workspace
                let toaster = toaster
                toaster.show(words, action: replaced.map { replaced in
                    Toaster.Action(label: "Undo") {
                        Task {
                            do {
                                try await VersionReader.undo(replaced, of: opened, in: workspace)
                            } catch {
                                toaster.show(HistoryWords.failed("Couldn't undo that restore", error), tone: .error)
                            }
                        }
                    }
                })
            } catch {
                failure = HistoryWords.failed("Couldn't restore that version", error)
            }
        }
    }

    private func copy(_ dates: HistoryDates) {
        copying = true
        Task {
            defer { copying = false }
            do {
                let path = try await reader.copy(dates)
                route.append(.document(path))
            } catch {
                failure = HistoryWords.failed("Couldn't make a copy", error)
            }
        }
    }
}

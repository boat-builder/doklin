import DoklinKit
import SwiftUI
import UIKit
import UniformTypeIdentifiers

/// What a tap or a long press inside a note can ask for. Nil means the
/// person may not, and the control is not offered.
struct MarkdownActions {
    /// Tick or untick the task on a line of the source.
    var toggleTask: ((Int) -> Void)?
    /// Start a comment on the block that begins on a line of the source.
    var comment: ((Int) -> Void)?
    /// Edit the note here, at the top-level block of this index: a double tap.
    var edit: ((Int) -> Void)?
}

/// What is laid over a note as it is read: the words a search found, with
/// the one the find bar is on, and what changed since it was last read; or,
/// over an old version, what putting it back would change.
struct ReaderMarks {
    var find: FindResult?
    var current: Int?
    var changes: ChangeMarks?
    var version: VersionChanges.Marks?

    func marks(_ container: String) -> [(range: Range<Int>, mark: RunMark)] {
        (find?.marks(in: container, current: current) ?? []) + (changes?.words[container]?.marks ?? [])
            + (version?.words[container] ?? []).map { ($0.range, $0.mark) }
    }

    func removals(_ container: String) -> [Removal] {
        changes?.words[container]?.removed ?? []
    }
}

extension EnvironmentValues {
    @Entry var readerMarks = ReaderMarks()
    /// The Drive whose files a note's Drive links lead to: set, a link's
    /// chip has its file's icon (`InlineText`).
    @Entry var driveChips: DriveChips? = nil
}

/// What a Drive link's chip is drawn from: the note's workspace's Drive,
/// which knows the files that were asked for (`DriveModel.linked`), and the
/// workspace's id, since a link to another workspace's file asks nothing.
struct DriveChips {
    let drive: DriveModel
    let wsId: String?
}

/// A link inside a note, as the URL a tap on it carries. A web address is
/// itself; anything else — a path to another note, a `#heading`, the words a
/// comment is on, a link that opens nothing here, a link to a Drive file,
/// which opens in the app and never in a browser — rides in a URL of the
/// app's own, read back by `tap`.
enum NoteLink {
    private static let scheme = "doklin-note"

    enum Tap {
        case href(String)
        case thread(String)
        case closed
        /// A Copy link of a Drive file, as the note wrote it.
        case drive(String)
    }

    static func url(href: String) -> URL? {
        if DocLinks.driveLink(href) != nil { return make("drive", href) }
        if let url = URL(string: href), let scheme = url.scheme?.lowercased(), ["http", "https", "mailto", "tel"].contains(scheme) {
            return url
        }
        return make("link", href)
    }

    static func url(thread: String) -> URL? {
        make("thread", thread)
    }

    /// A link to a document this person can't open (`Inline.closedLink`).
    static var closed: URL? { make("closed", "") }

    private static func make(_ host: String, _ value: String) -> URL? {
        var parts = URLComponents()
        parts.scheme = scheme
        parts.host = host
        parts.queryItems = [URLQueryItem(name: "v", value: value)]
        return parts.url
    }

    static func tap(_ url: URL) -> Tap? {
        guard url.scheme == scheme, let parts = URLComponents(url: url, resolvingAgainstBaseURL: false) else { return nil }
        let value = parts.queryItems?.first?.value ?? ""
        switch parts.host {
        case "thread": return .thread(value)
        case "closed": return .closed
        case "drive": return .drive(value)
        default: return .href(value)
        }
    }
}

/// A note, read: the blocks the parser found, drawn natively, as the rows
/// of the scroller it is read in (`ReaderScroll`).
struct MarkdownView: View {
    let document: MarkdownDocument
    /// The file the markdown is from: links and pictures are relative to it.
    let file: String
    let workspace: Workspace
    var actions = MarkdownActions()
    /// Shown under the note's title, which is its name, above the rest: its
    /// tags, who made it, what changed.
    var underTitle: AnyView?
    /// The block at the top, as a closed disclosure. A screen that shows the
    /// note's tags shows the rest of it in `underTitle` instead.
    var showsFrontmatter = true

    @Environment(\.readerMarks) private var marks

    var body: some View {
        LazyVStack(alignment: .leading, spacing: 16) {
            if let underTitle { underTitle.readerRow() }
            if showsFrontmatter, let frontmatter = document.frontmatter {
                FrontmatterView(text: frontmatter).readerRow()
            }
            ForEach(Array(document.blocks.enumerated()), id: \.element.id) { index, node in
                block(node, at: index).readerRow()
            }
            if let gone = marks.changes?.removedAtEnd, !gone.isEmpty {
                RemovedBlocks(texts: gone).readerRow()
            }
        }
        // Its rows are what the scroller's place names (`ReaderScroll`): each
        // as wide as the scroller, never set in by anything around them.
        .scrollTargetLayout()
        // Over the note, and held here: a row is dropped when the note moves
        // on, and what it presents goes with it.
        .modifier(TableScreens(document: document, actions: actions))
        .environment(\.driveChips, DriveChips(drive: workspace.drive, wsId: workspace.status?.wsId))
    }

    private func block(_ node: BlockNode, at index: Int) -> some View {
        VStack(alignment: .leading, spacing: 12) {
            if let gone = marks.changes?.removedBefore[node.id] {
                RemovedBlocks(texts: gone)
            }
            BlockView(node: node, file: file, workspace: workspace, actions: actions, top: index)
                .overlay(alignment: .leading) {
                    if let kind = marks.changes?.blocks[node.id] {
                        ChangeBar(kind: kind)
                    }
                }
                .background { FatePanel(block: index, of: document.blocks, in: marks.version, gap: 16) }
        }
        .id(node.id)
        .contentShape(Rectangle())
        .simultaneousGesture(TapGesture(count: 2).onEnded { actions.edit?(index) }, including: actions.edit == nil ? .subviews : .all)
        .modifier(BlockMenu(node: node, index: index, actions: actions))
    }
}

/// What a long press on a block of a note offers. A table offers its own,
/// by the cell pressed (`TableBlockView`).
private struct BlockMenu: ViewModifier {
    let node: BlockNode
    let index: Int
    let actions: MarkdownActions

    func body(content: Content) -> some View {
        if case .table = node.block {
            content
        } else {
            content.contextMenu {
                Button {
                    UIPasteboard.general.hold(node.copied)
                } label: {
                    Label("Copy", systemImage: "doc.on.doc")
                }
                if let comment = actions.comment {
                    Button {
                        comment(node.line)
                    } label: {
                        Label("Comment", systemImage: "bubble.left")
                    }
                }
                if let edit = actions.edit {
                    Button {
                        edit(index)
                    } label: {
                        Label("Edit", systemImage: "pencil")
                    }
                }
            }
        }
    }
}

extension UIPasteboard {
    /// A copied block (`BlockNode.copied`): its text, and beside it the
    /// formatted version where it has one, for the app pasted into to pick.
    func hold(_ copy: BlockCopy) {
        var item: [String: Any] = [UTType.utf8PlainText.identifier: copy.text]
        if let html = copy.html { item[UTType.html.identifier] = html }
        setItems([item])
    }
}

/// The bar beside a block that changed since the note was last read.
private struct ChangeBar: View {
    let kind: ChangeMarks.Kind

    var body: some View {
        RoundedRectangle(cornerRadius: 2)
            .fill(kind == .inserted ? Theme.accent : Theme.accent.opacity(0.6))
            .frame(width: 4)
            .padding(.vertical, 2)
            .offset(x: -12)
            .accessibilityLabel(kind == .inserted ? "New since you read it" : "Changed since you read it")
    }
}

/// Behind a part of an old version that a restore would bring back, or one
/// of the note now that it would take away: a tint past the text's edges.
/// Parts of one fate next to each other are one panel.
private struct FatePanel: View {
    private let fate: VersionChanges.Fate?
    private let above: Bool
    private let below: Bool
    /// Between two of these parts, and how far past its own edges each is
    /// tinted up and down.
    private let gap: CGFloat
    private let reach: CGFloat
    /// What a part leaves empty at its top.
    private let room: CGFloat

    private init(_ fate: VersionChanges.Fate?, after: VersionChanges.Fate?, before: VersionChanges.Fate?, gap: CGFloat, reach: CGFloat, room: CGFloat = 0) {
        self.fate = fate
        above = fate == after
        below = fate == before
        self.gap = gap
        self.reach = reach
        self.room = room
    }

    init(block index: Int, of nodes: [BlockNode], in marks: VersionChanges.Marks?, gap: CGFloat) {
        let fate = { (at: Int) in nodes.indices.contains(at) ? marks?.blocks[nodes[at].id] : nil }
        self.init(
            fate(index), after: fate(index - 1), before: fate(index + 1), gap: gap, reach: gap < 12 ? 3 : 6,
            room: BlockView.room(over: nodes[index], first: index == 0)
        )
    }

    init(item index: Int, of list: ListBlock, in marks: VersionChanges.Marks?, gap: CGFloat) {
        let fate = { (at: Int) in list.items.indices.contains(at) ? marks?.items[list.items[at].line] : nil }
        self.init(fate(index), after: fate(index - 1), before: fate(index + 1), gap: gap, reach: gap < 12 ? 2 : 4)
    }

    var body: some View {
        if let fate {
            UnevenRoundedRectangle(
                topLeadingRadius: above ? 0 : 8, bottomLeadingRadius: below ? 0 : 8, bottomTrailingRadius: below ? 0 : 8,
                topTrailingRadius: above ? 0 : 8
            )
            .fill(fate == .comesBack ? Theme.backTint : Theme.goneTint)
            // Where two meet, each ends where the other starts: tinted twice
            // would show.
            .padding(.top, above ? reach - gap : max(0, room - reach) - reach)
            .padding(.bottom, -reach)
            .padding(.horizontal, -14)
            .accessibilityElement()
            .accessibilityLabel(fate == .comesBack ? "Comes back" : "Goes away")
        }
    }
}

/// Blocks gone since the note was last read: a line saying so, which opens
/// to show what they said.
private struct RemovedBlocks: View {
    let texts: [String]
    @State private var open = false

    var body: some View {
        VStack(alignment: .leading, spacing: 8) {
            Button {
                withAnimation { open.toggle() }
            } label: {
                HStack(spacing: 10) {
                    dash
                    Text("\(texts.count) \(texts.count == 1 ? "paragraph" : "paragraphs") removed · \(open ? "Hide" : "Show")")
                        .font(.footnote)
                        .foregroundStyle(Theme.text2)
                        .fixedSize()
                    dash
                }
            }
            .buttonStyle(.plain)
            if open {
                ForEach(Array(texts.enumerated()), id: \.offset) { _, text in
                    Text(text)
                        .strikethrough()
                        .foregroundStyle(Theme.text2)
                        .frame(maxWidth: .infinity, alignment: .leading)
                }
            }
        }
    }

    private var dash: some View {
        Rectangle()
            .fill(Theme.accent.opacity(0.45))
            .frame(height: 1.5)
            .frame(maxWidth: .infinity)
    }
}

/// The YAML block at the top of a note, as it is, closed: what Doklin reads
/// of it is the note's tags, shown as chips.
struct FrontmatterView: View {
    let text: String
    @State private var open = false

    var body: some View {
        DisclosureGroup(isExpanded: $open) {
            Text(text)
                .font(.docCode)
                .foregroundStyle(Theme.text2)
                .frame(maxWidth: .infinity, alignment: .leading)
                .padding(.top, 6)
        } label: {
            Text("Frontmatter")
                .font(.footnote)
                .foregroundStyle(Theme.text3)
        }
        .padding(12)
        .background(Theme.sunken, in: RoundedRectangle(cornerRadius: 8))
    }
}

struct BlockView: View {
    let node: BlockNode
    let file: String
    let workspace: Workspace
    let actions: MarkdownActions
    /// Which of the note's own blocks it is, when it is one and not a block
    /// inside another.
    var top: Int?

    var body: some View {
        switch node.block {
        case .heading(let level, let content):
            InlineText(content, container: Find.container(node.id))
                .font(.docHeading(level))
                .padding(.top, BlockView.room(over: node, first: top == 0))
        case .paragraph(let content):
            InlineText(content, container: Find.container(node.id))
                .font(.body)
                .lineSpacing(3)
        case .blockquote(let blocks):
            InnerBlocks(nodes: blocks, file: file, workspace: workspace, actions: actions, gap: 10)
                .padding(.leading, 15)
                .overlay(alignment: .leading) {
                    RoundedRectangle(cornerRadius: 1.5)
                        .fill(Theme.quoteBar)
                        .frame(width: 3)
                }
        case .callout(let kind, let blocks):
            CalloutView(kind: kind) {
                InnerBlocks(nodes: blocks, file: file, workspace: workspace, actions: actions, gap: 10)
            }
        case .list(let list):
            ListView(list: list, file: file, workspace: workspace, actions: actions)
        case .code(let language, let text):
            switch language?.lowercased() {
            case "mermaid":
                FlowchartBlock(source: text, container: Find.container(node.id))
            case "svg":
                // A drawing is drawn on a Mac and on its public page; here it is its source.
                CodeView(note: "A drawing, shown here as its source", text: text, container: Find.container(node.id))
            default:
                CodeView(text: text, container: Find.container(node.id))
            }
        case .table(let table):
            TableBlockView(
                table: table, id: node.id, grows: top != nil, cells: TableCellMenu(table, of: node, top: top, actions: actions)
            )
        case .image(let source, let alt):
            DocImage(source: source, alt: alt, file: file, workspace: workspace)
        case .driveEmbed(let embed):
            DriveEmbedView(embed: embed, workspace: workspace)
        case .html(let text):
            Text(text)
                .font(.docCode)
                .foregroundStyle(Theme.text3)
                .frame(maxWidth: .infinity, alignment: .leading)
        case .thematicBreak:
            Divider()
                .padding(.vertical, 4)
        }
    }

    /// Room above a heading, none over the note's first block: as the
    /// editor's sheet sets it (src/ios-editor/editor.css).
    static func room(over node: BlockNode, first: Bool) -> CGFloat {
        guard !first, case .heading(let level, _) = node.block else { return 0 }
        return level <= 2 ? 18 : 10
    }
}

/// The blocks inside another: a quote's, a callout's, a list item's.
private struct InnerBlocks: View {
    let nodes: [BlockNode]
    let file: String
    let workspace: Workspace
    let actions: MarkdownActions
    let gap: CGFloat

    @Environment(\.readerMarks) private var marks

    var body: some View {
        VStack(alignment: .leading, spacing: gap) {
            ForEach(Array(nodes.enumerated()), id: \.element.id) { index, inner in
                BlockView(node: inner, file: file, workspace: workspace, actions: actions)
                    .background { FatePanel(block: index, of: nodes, in: marks.version, gap: gap) }
            }
        }
    }
}

/// A callout (`> [!NOTE]`), as the Mac draws it: a tinted box with a hairline
/// edge in its kind's colour, the kind's icon and name over the body, which
/// keeps the text's own size and colour. The editor's sheet draws the same box
/// (src/ios-editor/editor.css — change both).
private struct CalloutView<Content: View>: View {
    let kind: CalloutKind
    @ViewBuilder let content: Content

    var body: some View {
        VStack(alignment: .leading, spacing: 8) {
            HStack(spacing: 6) {
                Image(systemName: kind.symbol)
                Text(kind.name)
            }
            .font(.subheadline.weight(.semibold))
            .foregroundStyle(Theme.calloutInk(kind))
            .accessibilityElement(children: .combine)
            .accessibilityAddTraits(.isHeader)
            content
        }
        .padding(.horizontal, 14)
        .padding(.top, 12)
        .padding(.bottom, 13)
        .frame(maxWidth: .infinity, alignment: .leading)
        .background(Theme.calloutTint(kind), in: RoundedRectangle(cornerRadius: 10))
        .overlay {
            RoundedRectangle(cornerRadius: 10)
                .strokeBorder(Theme.calloutInk(kind).opacity(0.13), lineWidth: 1)
        }
    }
}

private extension CalloutKind {
    /// The SF Symbol of the Mac's icon (src/calloutTypes.ts): the same shapes.
    var symbol: String {
        switch self {
        case .note: return "info.circle"
        case .tip: return "lightbulb"
        case .important: return "exclamationmark.bubble"
        case .warning: return "exclamationmark.triangle"
        case .caution: return "exclamationmark.octagon"
        }
    }
}

/// A run of styled text. Links are live: a web address opens in the system,
/// the rest reach the document view through `openURL`. What the reader's
/// marks say of its container — a word found, a word written since it was
/// read — is drawn over it.
///
/// A link to a Drive file is a chip (docs/drive.md, *What the apps
/// show*): the file's icon, its name as the note says it, and "v1" when the
/// link is pinned. The icon is the file's kind, which is the worker's to
/// say (rule 8): the file is asked for once when its chip first shows, and
/// until then, and for a file this person can't open, it is a plain file's.
struct InlineText: View {
    let content: [Inline]
    var container: String?

    @Environment(\.readerMarks) private var marks
    @Environment(\.driveChips) private var chips

    init(_ content: [Inline], container: String? = nil) {
        self.content = content
        self.container = container
    }

    var body: some View {
        let runs = content.runs
        let text = InlineText.attributed(runs, marks: container.map(marks.marks) ?? [], removals: container.map(marks.removals) ?? [])
        let refs = chips.map { InlineText.driveRefs(runs, of: $0.wsId) } ?? []
        let drive = chips?.drive
        return shown(text)
            .foregroundStyle(Theme.text1)
            .frame(maxWidth: .infinity, alignment: .leading)
            .fixedSize(horizontal: false, vertical: true)
            .task(id: refs) {
                if !refs.isEmpty { await drive?.know(refs) }
            }
    }

    /// The Drive files of this workspace the runs link to.
    private static func driveRefs(_ runs: [InlineRun], of wsId: String?) -> [DriveDestination] {
        var refs: [DriveDestination] = []
        for run in runs {
            guard let href = run.link, let ref = DocLinks.driveLink(href), ref.workspace == wsId, !refs.contains(ref) else { continue }
            refs.append(ref)
        }
        return refs
    }

    /// The text, with its file's icon before each Drive link.
    private func shown(_ text: AttributedString) -> Text {
        guard let chips else { return Text(text) }
        var out: Text?
        var from = text.startIndex
        var last: URL?
        for run in text.runs {
            let url = run.link
            defer { last = url }
            guard let url, url != last, case .drive(let href)? = NoteLink.tap(url), let ref = DocLinks.driveLink(href) else { continue }
            let symbol = DriveLook.symbol(chips.drive.linked[ref.file]?.kind ?? .file)
            let before = Text(AttributedString(text[from..<run.range.lowerBound]))
            let icon = Text(Image(systemName: symbol)).foregroundColor(Theme.link) + Text(verbatim: "\u{00A0}")
            out = (out.map { $0 + before } ?? before) + icon
            from = run.range.lowerBound
        }
        guard let chipped = out else { return Text(text) }
        return chipped + Text(AttributedString(text[from...]))
    }

    static func attributed(
        _ runs: [InlineRun], marks: [(range: Range<Int>, mark: RunMark)] = [], removals: [Removal] = []
    ) -> AttributedString {
        var out = AttributedString()
        let all = RunMarks.apply(runs, marks: marks, removals: removals)
        for (at, marked) in all.enumerated() {
            let run = marked.run
            let drive = run.link.flatMap { DocLinks.driveLink($0) }
            var piece = AttributedString(run.text)
            var intent: InlinePresentationIntent = []
            if run.bold { intent.insert(.stronglyEmphasized) }
            if run.italic { intent.insert(.emphasized) }
            if run.strike { intent.insert(.strikethrough) }
            if run.code { intent.insert(.code) }
            if !intent.isEmpty { piece.inlinePresentationIntent = intent }
            if run.code { piece.backgroundColor = Theme.codeInlineBg }
            if let href = run.link, let url = NoteLink.url(href: href) {
                piece.link = url
            }
            if drive != nil {
                // A link to a Drive file: a chip, as a mention is a pill.
                piece.backgroundColor = Theme.accentWash
                piece.foregroundColor = Theme.link
            }
            if run.closed {
                // A link to a document this person can't open: its words,
                // greyed, and a tap says so.
                piece.link = NoteLink.closed
                piece.foregroundColor = Theme.text3
            }
            if run.highlighted {
                // Words under a comment: marked, and a tap opens the thread.
                piece.backgroundColor = Theme.mark
                if run.link == nil, !run.closed, let thread = run.thread, let url = NoteLink.url(thread: thread) {
                    piece.link = url
                    piece.foregroundColor = Theme.text1
                }
            }
            if run.person || run.agent {
                // A mention: its person's name now, as the editor's pill
                // (`.person-pill`, src/styles/docLinks.css: change both).
                // Somebody removed is grey.
                piece.backgroundColor = run.gone ? Theme.hover : Theme.accentWash
                piece.foregroundColor = run.gone ? Theme.text3 : Theme.link
            }
            switch marked.mark {
            case .found?:
                piece.backgroundColor = Theme.mark
            case .current?:
                piece.backgroundColor = Theme.mark
                piece.underlineStyle = Text.LineStyle(pattern: .solid, color: Theme.warnInk)
            case .added?:
                piece.backgroundColor = Theme.accentWash
            case .removed?:
                piece.strikethroughStyle = Text.LineStyle(pattern: .solid, color: Theme.text2)
                piece.foregroundColor = Theme.text2
            case .comesBack?:
                piece.backgroundColor = Theme.backKey
            case .goesAway?, .struck?:
                // All of a part that goes is on its panel already.
                if marked.mark == .goesAway { piece.backgroundColor = Theme.goneTint }
                piece.strikethroughStyle = Text.LineStyle(pattern: .solid, color: Theme.errorInk)
                piece.foregroundColor = Theme.errorInk
            case nil:
                break
            }
            out.append(piece)
            // A pinned link says its version after the name, once: where
            // the link's words end.
            if let drive, let version = drive.version, at + 1 == all.count || all[at + 1].run.link != run.link {
                var pinned = AttributedString(" \(DriveWords.pinnedMark(version))")
                pinned.link = piece.link
                pinned.backgroundColor = Theme.accentWash
                pinned.foregroundColor = Theme.text2
                pinned.font = Font.footnote.weight(.semibold)
                out.append(pinned)
            }
        }
        return out
    }
}

private struct ListView: View {
    let list: ListBlock
    let file: String
    let workspace: Workspace
    let actions: MarkdownActions

    @Environment(\.readerMarks) private var marks

    private var gap: CGFloat { list.tight ? 6 : 12 }

    var body: some View {
        VStack(alignment: .leading, spacing: gap) {
            ForEach(Array(list.items.enumerated()), id: \.element.id) { index, item in
                HStack(alignment: .firstTextBaseline, spacing: 8) {
                    marker(item, index)
                    InnerBlocks(nodes: item.blocks, file: file, workspace: workspace, actions: actions, gap: 8)
                }
                .overlay(alignment: .leading) {
                    if let kind = marks.changes?.items[item.line] {
                        ChangeBar(kind: kind)
                    }
                }
                .background { FatePanel(item: index, of: list, in: marks.version, gap: gap) }
            }
        }
    }

    @ViewBuilder private func marker(_ item: ListItem, _ index: Int) -> some View {
        if let done = item.task {
            Button {
                actions.toggleTask?(item.line)
            } label: {
                Image(systemName: done ? "checkmark.square.fill" : "square")
                    .font(.title3)
                    .foregroundStyle(done ? Theme.accent : Theme.text3)
                    // A box is small; what a thumb has to hit is not.
                    .frame(width: 30, height: 30)
                    .contentShape(Rectangle())
            }
            .buttonStyle(.plain)
            .disabled(actions.toggleTask == nil)
            .accessibilityLabel(done ? "Done" : "Not done")
        } else if list.ordered {
            Text("\(list.start + index).")
                .font(.body)
                .monospacedDigit()
                .foregroundStyle(Theme.text2)
        } else {
            Text("•")
                .font(.body)
                .foregroundStyle(Theme.text2)
        }
    }
}

struct CodeView: View {
    /// A line over the code, when it stands for a figure: why it is shown as its source.
    var note: String?
    let text: String
    let container: String

    @Environment(\.readerMarks) private var marks

    var body: some View {
        VStack(alignment: .leading, spacing: 6) {
            if let note {
                Label(note, systemImage: "rectangle.3.group")
                    .font(.caption)
                    .foregroundStyle(Theme.text3)
            }
            ScrollView(.horizontal, showsIndicators: false) {
                Text(InlineText.attributed([InlineRun(text)], marks: marks.marks(container)))
                    .font(.docCode)
                    .foregroundStyle(Theme.text1)
                    .padding(12)
            }
            .frame(maxWidth: .infinity, alignment: .leading)
            .background(Theme.codeBg, in: RoundedRectangle(cornerRadius: 8))
        }
    }
}

/// A picture a note shows: one of the workspace's own files on this iPhone,
/// or one on the web.
private struct DocImage: View {
    let source: String
    let alt: String
    let file: String
    let workspace: Workspace

    @State private var image: UIImage?
    @State private var failed = false

    var body: some View {
        Group {
            if let image {
                Image(uiImage: image)
                    .resizable()
                    .scaledToFit()
                    .frame(maxWidth: image.size.width)
                    .clipShape(RoundedRectangle(cornerRadius: 6))
                    .accessibilityLabel(alt)
            } else if failed {
                Label(alt.isEmpty ? source : alt, systemImage: "photo")
                    .font(.footnote)
                    .foregroundStyle(Theme.text3)
            } else {
                ProgressView()
                    .frame(maxWidth: .infinity, minHeight: 80)
            }
        }
        .task(id: source) { await load() }
    }

    private func load() async {
        do {
            let data: Data
            switch DocLinks.target(of: source, from: file) {
            case .document(let path):
                data = try workspace.files.read(path)
            case .external(let address):
                guard let url = URL(string: address), url.scheme == "https" else {
                    failed = true
                    return
                }
                data = try await URLSession.shared.data(from: url).0
            case .heading, .nowhere:
                failed = true
                return
            }
            if let decoded = UIImage(data: data) {
                image = decoded
            } else {
                failed = true
            }
        } catch {
            failed = true
        }
    }
}

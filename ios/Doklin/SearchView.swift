import DoklinKit
import SwiftUI

/// The Search tab: documents by their names, then notes by their words,
/// on this iPhone's copy. A note found by its words opens at them; a press
/// and hold shows the document without leaving.
///
/// Where the workspace has a Drive, what is found is in two groups,
/// Documents and then Drive (docs/drive-plan.md, *Tags, descriptions and
/// search*), with All, Documents and Drive to keep to one. A Drive file is
/// found by the domain, by its name, its description and its tags; it shows
/// its thumbnail and its place, and opens in the viewer, whose Back says
/// Search. Offline the Drive's group says it can't be searched.
struct SearchView: View {
    let workspace: Workspace
    @Binding var path: [Route]

    @Environment(Shell.self) private var shell
    @State private var model: SearchModel
    @State private var query = ""
    @State private var recents: [String] = []
    /// A Drive file found, to open in the viewer over this screen.
    @State private var driveLink: DriveLinkAsk?
    @Environment(Toaster.self) private var toaster

    init(workspace: Workspace, path: Binding<[Route]>) {
        self.workspace = workspace
        _path = path
        _model = State(initialValue: SearchModel(workspace: workspace))
    }

    private var remembered: RecentSearches { RecentSearches(wsId: workspace.status?.wsId ?? workspace.root) }

    var body: some View {
        List {
            if query.trimmingCharacters(in: .whitespaces).isEmpty {
                if !recents.isEmpty {
                    Section {
                        ForEach(recents, id: \.self) { recent in
                            Button {
                                query = recent
                            } label: {
                                Label(recent, systemImage: "clock.arrow.circlepath")
                                    .foregroundStyle(Theme.text1)
                            }
                        }
                    } header: {
                        HStack {
                            Text("Recent searches")
                            Spacer()
                            Button("Clear") {
                                remembered.clear()
                                recents = []
                            }
                            .font(.footnote)
                        }
                    }
                }
            } else {
                Section {
                    scopes
                        .listRowSeparator(.hidden)
                        .listRowInsets(EdgeInsets(top: 4, leading: 0, bottom: 4, trailing: 0))
                }
                if model.showsDocuments, !model.isEmpty {
                    documents
                }
                if model.showsDrive {
                    driveGroup
                }
            }
        }
        .listStyle(.insetGrouped)
        .overlay { state }
        .navigationTitle("Search")
        .navigationBarTitleDisplayMode(.inline)
        .searchable(text: $query, prompt: workspace.tagList.isEmpty ? "A name, or words in a note" : "A name, words, or a tag")
        .textInputAutocapitalization(.never)
        .autocorrectionDisabled()
        .onSubmit(of: .search) { remember() }
        .onAppear { recents = remembered.all }
        .task(id: query) {
            // Not a search a keystroke: wait until the typing pauses.
            try? await Task.sleep(nanoseconds: 250_000_000)
            guard !Task.isCancelled else { return }
            await model.run(query)
        }
        .onChange(of: workspace.changes) { Task { await model.run(query) } }
        // A found file's place names its section, which the Drive lists.
        .task(id: model.drive.isEmpty) {
            if !model.drive.isEmpty, workspace.drive.places == nil { await workspace.drive.load() }
        }
        .modifier(DriveLinkOpening(workspace: workspace, ask: $driveLink, back: DriveWords.searchBack))
    }

    /* ---------- The groups ---------- */

    /// The documents found. With a Drive beside them they are one group,
    /// names first; alone they are headed by how each was found, as ever.
    @ViewBuilder private var documents: some View {
        if model.hasDrive {
            Section("\(DriveWords.searchDocuments) · \(model.tagged.count + model.named.count + model.inText.count)") {
                taggedRows
                namedRows
                textRows
            }
        } else {
            if !model.tagged.isEmpty {
                Section("With \(TagWords.filters(model.tags)) · \(model.tagged.count)") { taggedRows }
            }
            if !model.named.isEmpty {
                Section("Names · \(model.named.count)") { namedRows }
            }
            if !model.inText.isEmpty {
                Section("In the text of notes · \(model.inText.count)") { textRows }
            }
        }
    }

    private var taggedRows: some View {
        ForEach(model.tagged) { result in
            row(result, opens: .document(result.path)) {
                NameResult(result: result, workspace: workspace, created: model.order.byCreated)
            }
        }
    }

    private var namedRows: some View {
        ForEach(model.named) { result in
            row(result, opens: .document(result.path)) {
                NameResult(result: result, workspace: workspace, created: model.order.byCreated)
            }
        }
    }

    private var textRows: some View {
        ForEach(model.inText) { result in
            row(result, opens: .match(result.path, query: model.query, line: result.hits.first?.line)) {
                TextResult(result: result, query: model.query, workspace: workspace, created: model.order.byCreated)
            }
        }
    }

    /// The Drive files found: each opens in the viewer. Why there are none
    /// when the domain could not be asked; nothing at all when it found none.
    @ViewBuilder private var driveGroup: some View {
        if let problem = model.driveProblem {
            Section(DriveWords.searchDrive) {
                Text(problem)
                    .font(.subheadline)
                    .foregroundStyle(Theme.text2)
                    .accessibilityIdentifier("search-drive-problem")
            }
        } else if !model.drive.isEmpty {
            Section {
                ForEach(model.drive) { found in
                    Button {
                        remember()
                        driveLink = DriveLinkAsk(space: found.file.space, file: found.file.id, version: nil)
                    } label: {
                        DriveResult(found: found, query: model.query, workspace: workspace)
                    }
                    .buttonStyle(.plain)
                    .accessibilityIdentifier("result-\(found.file.name)")
                }
                if model.driveMore > 0 {
                    Button(DriveWords.showMoreFiles(model.driveMore)) {
                        Task { await moreDrive() }
                    }
                    .accessibilityIdentifier("search-drive-more")
                }
            } header: {
                Text("\(DriveWords.searchDrive) · \(model.driveCount)")
            } footer: {
                Text(DriveWords.searchDriveNote)
            }
        } else if model.drivePhase == .loading {
            Section(DriveWords.searchDrive) {
                HStack(spacing: 10) {
                    ProgressView()
                    Text(DriveWords.searching)
                        .font(.subheadline)
                        .foregroundStyle(Theme.text2)
                }
            }
        }
    }

    private func moreDrive() async {
        do {
            try await model.moreDrive()
        } catch {
            toaster.show(DriveModel.words(error), tone: .error)
        }
    }

    private func remember() {
        remembered.add(query)
        recents = remembered.all
    }

    private func row<Label: View>(_ result: SearchResult, opens route: Route, @ViewBuilder label: () -> Label) -> some View {
        Button {
            remember()
            path.append(route)
        } label: {
            label()
        }
        .buttonStyle(.plain)
        .accessibilityIdentifier("result-\(result.name)")
        .contextMenu {
            Button {
                remember()
                path.append(route)
            } label: {
                SwiftUI.Label("Open", systemImage: "doc.text")
            }
            CopyItems(workspace: workspace, path: result.path)
            Button {
                shell.showInBrowse(result.path)
            } label: {
                SwiftUI.Label("Show in Browse", systemImage: "folder")
            }
        } preview: {
            DocumentPeek(workspace: workspace, path: result.path, find: route == .document(result.path) ? nil : model.query)
        }
    }

    /// The chips under the box: which side to list, where a Drive is; then,
    /// for the documents, which of them and in what order.
    private var scopes: some View {
        ScrollView(.horizontal, showsIndicators: false) {
            HStack(spacing: 8) {
                if model.hasDrive {
                    ForEach(SearchOnly.allCases, id: \.self) { only in
                        chip(only.label, on: model.only == only) { model.only = only }
                            .accessibilityIdentifier("search-only-\(only.rawValue)")
                    }
                } else {
                    ForEach([SearchScope.all, .notes, .pages], id: \.self) { scope in
                        chip(scope.label, on: model.scope == scope) { model.scope = scope }
                    }
                }
                if model.showsDocuments {
                    Menu {
                        Button("Anywhere") { model.scope = .all }
                        if model.hasDrive {
                            // All is taken by both sides: which documents is here.
                            Button(SearchScope.notes.label) { model.scope = .notes }
                            Button(SearchScope.pages.label) { model.scope = .pages }
                            Divider()
                        }
                        ForEach(workspace.files.everyFolder().filter { workspace.place(of: $0) != .nowhere }, id: \.self) { folder in
                            Button(folder) { model.scope = .folder(folder) }
                        }
                    } label: {
                        if case .folder(let folder) = model.scope {
                            chipLabel("In \(DocLinks.name(of: folder))", on: true, chevron: true)
                        } else if model.hasDrive, model.scope != .all {
                            chipLabel(model.scope.label, on: true, chevron: true)
                        } else {
                            chipLabel("Anywhere", on: false, chevron: true)
                        }
                    }
                    .accessibilityIdentifier("scope-folder")
                    // Only what says when it was made or changed can be put in
                    // that order.
                    if model.hasFacts {
                        Menu {
                            Picker("Order", selection: $model.order) {
                                ForEach(SearchOrder.allCases, id: \.self) { order in
                                    Text(order.label).tag(order)
                                }
                            }
                        } label: {
                            chipLabel(model.order.label, on: model.order != .found, chevron: true)
                        }
                        .accessibilityLabel("Order results, \(model.order.label)")
                        .accessibilityIdentifier("search-order")
                    }
                }
            }
            .padding(.horizontal, 16)
        }
    }

    private func chip(_ label: String, on: Bool, run: @escaping () -> Void) -> some View {
        Button(action: run) { chipLabel(label, on: on, chevron: false) }
            .buttonStyle(.plain)
            .accessibilityAddTraits(on ? .isSelected : [])
    }

    private func chipLabel(_ label: String, on: Bool, chevron: Bool) -> some View {
        HStack(spacing: 4) {
            Text(label)
            if chevron { Image(systemName: "chevron.down").font(.caption2.weight(.semibold)) }
        }
        .font(.subheadline.weight(.medium))
        .padding(.horizontal, 14)
        .padding(.vertical, 7)
        .foregroundStyle(on ? Theme.sheet : Theme.text1)
        .background(on ? Theme.text1 : Theme.sunken, in: Capsule())
    }

    @ViewBuilder private var state: some View {
        if query.trimmingCharacters(in: .whitespaces).isEmpty {
            if recents.isEmpty {
                ContentUnavailableView(
                    "Search \(workspace.name)",
                    systemImage: "magnifyingglass",
                    description: Text(TagWords.searchHint(workspace.tagList))
                )
            }
        } else {
            if model.phase == .loading, model.results.isEmpty, model.drive.isEmpty {
                ProgressView()
            } else if model.foundNothing {
                ContentUnavailableView.search(text: query)
            }
        }
    }
}

/// A document found by its name.
private struct NameResult: View {
    let result: SearchResult
    let workspace: Workspace
    /// Whether the list goes by when documents were made: its line says that.
    let created: Bool

    var body: some View {
        HStack(spacing: 12) {
            Image(systemName: FileKind.of(result.path) == .html ? "doc.richtext" : "doc.text")
                .font(.title3)
                .foregroundStyle(Theme.text2)
                .frame(width: 28)
                .accessibilityHidden(true)
            VStack(alignment: .leading, spacing: 2) {
                HStack(spacing: 6) {
                    Text(result.name)
                        .foregroundStyle(Theme.text1)
                    if FileKind.of(result.path) == .html {
                        Text("Page")
                            .font(.caption2.weight(.semibold))
                            .foregroundStyle(Theme.text2)
                            .padding(.horizontal, 6)
                            .padding(.vertical, 1)
                            .background(Theme.sunken, in: Capsule())
                    }
                }
                Text(place)
                    .font(.footnote)
                    .foregroundStyle(Theme.text3)
                    .lineLimit(1)
            }
            Spacer(minLength: 0)
        }
        .contentShape(Rectangle())
    }

    private var place: String {
        let folder = DocLinks.directory(of: result.path).replacingOccurrences(of: "/", with: " › ")
        return ([folder] + [FactWords.line(result.facts, created: created, workspace: workspace)].compactMap { $0 })
            .filter { !$0.isEmpty }
            .joined(separator: " · ")
    }
}

/// A Drive file found: its thumbnail, its name, the line of its
/// description the words are in, and where it is, "Library / Brand · v5 ·
/// 24 KB".
private struct DriveResult: View {
    let found: DriveFound
    let query: String
    let workspace: Workspace

    @Environment(DriveDesk.self) private var desk

    var body: some View {
        HStack(spacing: 12) {
            DriveSmallThumb(file: found.file)
            VStack(alignment: .leading, spacing: 2) {
                Text(found.file.name)
                    .foregroundStyle(Theme.text1)
                    .lineLimit(1)
                    .truncationMode(.middle)
                if let line = found.line, !line.isEmpty {
                    let snippet = SearchSnippet.around(query, in: line)
                    (Text(snippet.before) + Text(snippet.match).bold().foregroundColor(Theme.text1) + Text(snippet.after))
                        .font(.footnote)
                        .foregroundStyle(Theme.text2)
                        .lineLimit(2)
                }
                Text(DrivePlaceWords.line(found, workspace: workspace, desk: desk))
                    .font(.footnote)
                    .foregroundStyle(Theme.text3)
                    .lineLimit(1)
                    .truncationMode(.head)
            }
            Spacer(minLength: 0)
        }
        .padding(.vertical, 2)
        .contentShape(Rectangle())
        .accessibilityElement(children: .combine)
    }
}

/// A note found by its words: the words around the first place they are.
private struct TextResult: View {
    let result: SearchResult
    let query: String
    let workspace: Workspace
    /// Whether the list goes by when documents were made: its line says that.
    let created: Bool

    var body: some View {
        VStack(alignment: .leading, spacing: 4) {
            HStack(alignment: .firstTextBaseline) {
                Text(result.name)
                    .foregroundStyle(Theme.text1)
                Spacer()
                Text("\(result.hits.count) match\(result.hits.count == 1 ? "" : "es")")
                    .font(.footnote)
                    .foregroundStyle(Theme.text3)
            }
            let folder = DocLinks.directory(of: result.path).replacingOccurrences(of: "/", with: " › ")
            let place = ([folder] + [FactWords.line(result.facts, created: created, workspace: workspace)].compactMap { $0 })
                .filter { !$0.isEmpty }
                .joined(separator: " · ")
            if !place.isEmpty {
                Text(place)
                    .font(.caption)
                    .foregroundStyle(Theme.text3)
            }
            if let hit = result.hits.first {
                let snippet = SearchSnippet.around(query, in: hit.preview)
                (Text(snippet.before) + Text(snippet.match).bold().foregroundColor(Theme.text1) + Text(snippet.after))
                    .font(.footnote)
                    .foregroundStyle(Theme.text2)
                    .lineLimit(2)
            }
        }
        .padding(.vertical, 2)
        .contentShape(Rectangle())
    }
}

/// A document's first screen, for a press and hold: the note as it reads,
/// or the page.
struct DocumentPeek: View {
    let workspace: Workspace
    let path: String
    var find: String?

    var body: some View {
        Group {
            if FileKind.of(path) == .html {
                HTMLView(html: (try? workspace.files.text(path)) ?? "")
            } else if let text = try? workspace.files.text(path) {
                let document = MarkdownDocument.parse(text)
                ReaderScroll {
                    MarkdownView(document: document, file: path, workspace: workspace)
                        .padding(.vertical, 20)
                        .environment(\.readerMarks, ReaderMarks(find: find.map { Find.occurrences(of: $0, in: document) }))
                }
                .background(Theme.sheet)
            } else {
                ContentUnavailableView("Could not read this", systemImage: "exclamationmark.triangle")
            }
        }
        .frame(width: 360, height: 520)
    }
}

/// Tags in the search's words.
enum TagWords {
    /// What a search's tags are, as a heading says them: "status: Doing",
    /// "due: <2026-12-20".
    static func filters(_ tags: [TagFilter]) -> String {
        tags.map { tag in tag.value.map { "\(tag.name): \(tag.op?.rawValue ?? "")\($0)" } ?? tag.name }.joined(separator: ", ")
    }

    /// What can be searched for, with a tag the workspace has to show how.
    static func searchHint(_ list: [TagDef]) -> String {
        guard let def = list.first(where: { !$0.values.isEmpty }), let value = def.values.first else {
            return "Type part of a name, or a few words that are in a note."
        }
        let quote = { (s: String) in s.contains(" ") ? "\"\(s)\"" : s }
        return "Type part of a name, a few words that are in a note, or a tag, as \(quote(def.name)):\(quote(value))."
    }
}

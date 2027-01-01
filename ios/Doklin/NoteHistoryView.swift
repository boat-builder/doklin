import DoklinKit
import SwiftUI

/// Every version of one note, newest first: who made it and when, today's
/// and yesterday's open, each earlier day one row that opens. A version
/// opens read-only, with what putting it back would change. The list itself
/// changes nothing but a version's name, which keeps that version for good.
struct NoteHistoryView: View {
    @Binding var route: [Route]
    @State private var model: NoteHistory
    @State private var expanded: Set<Date> = []
    @State private var naming: FileVersion?
    @State private var failure: String?

    init(workspace: Workspace, path: String, route: Binding<[Route]>) {
        _route = route
        _model = State(initialValue: NoteHistory(workspace: workspace, path: path))
    }

    private var workspace: Workspace { model.workspace }

    var body: some View {
        let dates = HistoryDates()
        let groups = dates.groups(model.versions)
        let earlier = groups.filter { !$0.recent }
        List {
            if !model.versions.isEmpty {
                line(HistoryWords.promise)
                    .accessibilityIdentifier("history-promise")
                ForEach(groups.filter(\.recent)) { group in
                    Section {
                        ForEach(group.items) { row($0, dates) }
                    } header: {
                        heading(group.label)
                    }
                }
                if !earlier.isEmpty {
                    Section {
                        ForEach(earlier) { day($0, dates) }
                    } header: {
                        heading("Earlier")
                    }
                }
                foot(dates)
            }
        }
        .listStyle(.insetGrouped)
        .overlay { emptiness }
        .navigationTitle(HistoryWords.title)
        .navigationBarTitleDisplayMode(.inline)
        .task {
            await workspace.loadDirectory()
            await model.load()
        }
        .refreshable { await model.load() }
        .onChange(of: workspace.changes) {
            // Sync, or a restore, wrote the note: it has a new version.
            if workspace.lastChanged.contains(model.path.lowercased()) { Task { await model.load() } }
        }
        .modifier(VersionNaming(naming: $naming, called: naming?.label) { version, name in
            do {
                try await model.name(version, name)
            } catch {
                failure = HistoryWords.failed("That version could not be named", error)
            }
        })
        .alert("That did not work", isPresented: failureShown) {
            Button("OK", role: .cancel) { failure = nil }
        } message: {
            Text(failure ?? "")
        }
    }

    private var failureShown: Binding<Bool> {
        Binding(get: { failure != nil }, set: { if !$0 { failure = nil } })
    }

    /* ---------- Its rows ---------- */

    /// A sentence on the list's own ground.
    private func line(_ words: String) -> some View {
        Text(words)
            .font(.footnote)
            .foregroundStyle(Theme.text2)
            .listRowBackground(Color.clear)
            .listRowInsets(EdgeInsets(top: 0, leading: 16, bottom: 0, trailing: 16))
            .listRowSeparator(.hidden)
    }

    private func heading(_ words: String) -> some View {
        Text(words)
            .font(.footnote.weight(.semibold))
            .foregroundStyle(Theme.text2)
            .textCase(nil)
    }

    /// A version, or the note as it is now: that one leads back to it.
    @ViewBuilder private func row(_ version: FileVersion, _ dates: HistoryDates, day: String? = nil) -> some View {
        let words = VersionRow(version: version, maker: workspace.maker(version.by), plain: model.plain, dates: dates, day: day)
        Group {
            if version.current {
                Button {
                    route.backToTheNote(model.path)
                } label: {
                    words
                }
            } else if let opened = model.open(version) {
                NavigationLink(value: Route.history(.version(opened))) { words }
            }
        }
        .accessibilityIdentifier("version-row")
        .swipeActions { nameButton(version) }
        .contextMenu { nameButton(version) }
    }

    @ViewBuilder private func nameButton(_ version: FileVersion) -> some View {
        if workspace.may("work"), version.source != .cloud {
            Button {
                naming = version
            } label: {
                Label(version.label == nil ? "Name" : "Rename", systemImage: "pin")
            }
            .tint(Theme.accent)
        }
    }

    /// An earlier day: its one version, or how many it has, which a tap
    /// shows.
    @ViewBuilder private func day(_ group: DayGroup<FileVersion>, _ dates: HistoryDates) -> some View {
        if group.items.count == 1 {
            row(group.items[0], dates, day: group.label)
        } else {
            let open = expanded.contains(group.day)
            Button {
                withAnimation { expanded.flip(group.day) }
            } label: {
                DayRow(
                    label: group.label, count: group.items.count, makers: makers(of: group.items), plain: model.plain, open: open
                )
            }
            .accessibilityIdentifier("version-day")
            .accessibilityValue(open ? "Open" : "Folded")
            if open {
                ForEach(group.items) { row($0, dates) }
            }
        }
    }

    /// Whoever made the versions of a day, each once, the latest first.
    private func makers(of versions: [FileVersion]) -> [Maker] {
        var out: [Maker] = []
        for version in versions {
            let maker = VersionRow.shown(workspace.maker(version.by), version)
            if !out.contains(maker) { out.append(maker) }
        }
        return out
    }

    @ViewBuilder private func foot(_ dates: HistoryDates) -> some View {
        Section {
            if !model.whole { line("Looking for versions made elsewhere…") }
            if model.history?.partial == true {
                line(HistoryWords.partial)
                    .accessibilityIdentifier("history-partial")
            }
            if let oldest = model.versions.last {
                line(dates.goesBack(to: oldest.ts))
                    .accessibilityIdentifier("history-foot")
            }
        }
    }

    @ViewBuilder private var emptiness: some View {
        if model.versions.isEmpty {
            switch model.phase {
            case .failed(let message):
                ContentUnavailableView("Could not read this note's history", systemImage: "clock.badge.exclamationmark", description: Text(message))
            case .loaded:
                ContentUnavailableView("No versions yet", systemImage: "clock", description: Text(HistoryWords.empty))
            case .idle, .loading:
                ProgressView()
            }
        }
    }
}

/// One version in a list: whoever made it, and when. A named one leads with
/// its name.
private struct VersionRow: View {
    let version: FileVersion
    let maker: Maker?
    /// Nobody is named in this whole list, which is one device's own.
    let plain: Bool
    let dates: HistoryDates
    /// The day it was made on, where no heading says it.
    let day: String?

    /// Who a version's row shows: whoever made it, else the device that
    /// kept it.
    static func shown(_ maker: Maker?, _ version: FileVersion) -> Maker {
        maker ?? Maker(name: HistoryWords.who(version, nil), agent: false, me: false)
    }

    private var who: String { HistoryWords.who(version, maker) }
    private var when: String { [day, dates.time(version.ts)].compactMap { $0 }.joined(separator: ", ") }

    var body: some View {
        HStack(spacing: 12) {
            if !plain { WhoBadge(Self.shown(maker, version), size: 32) }
            VStack(alignment: .leading, spacing: 2) {
                HStack(spacing: 6) {
                    if version.label != nil {
                        Image(systemName: "pin.fill")
                            .font(.caption2)
                            .foregroundStyle(Theme.accent)
                            .accessibilityLabel("Named, so it is always kept")
                    }
                    Text(version.label ?? (plain ? when : who))
                        .font(version.label == nil ? Font.body : Font.body.weight(.medium))
                        .foregroundStyle(Theme.text1)
                        .lineLimit(2)
                    if version.current { WordBadge("Now", ink: Theme.liveInk, wash: Theme.backTint) }
                    if maker?.agent == true, version.label == nil { AgentBadge() }
                }
                if version.label != nil, !plain { detail(who) }
                if version.label != nil || !plain { detail(when) }
                if let again = HistoryWords.restoredFrom(version, dates) { detail(again) }
            }
        }
        .padding(.vertical, 2)
        .accessibilityElement(children: .combine)
    }

    private func detail(_ words: String) -> some View {
        Text(words)
            .font(.footnote)
            .foregroundStyle(Theme.text2)
    }
}

/// An earlier day's versions, as one row.
private struct DayRow: View {
    let label: String
    let count: Int
    let makers: [Maker]
    let plain: Bool
    let open: Bool

    var body: some View {
        HStack(spacing: 12) {
            if !plain, let first = makers.first { WhoBadge(first, size: 32) }
            VStack(alignment: .leading, spacing: 2) {
                Text(plain ? label : makers.map { $0.me ? "You" : $0.name }.joined(separator: ", "))
                    .foregroundStyle(Theme.text1)
                    .lineLimit(1)
                Text(plain ? HistoryWords.versions(count) : "\(label) · \(HistoryWords.versions(count))")
                    .font(.footnote)
                    .foregroundStyle(Theme.text2)
            }
            Spacer(minLength: 0)
            Image(systemName: "chevron.right")
                .font(.footnote.weight(.semibold))
                .foregroundStyle(Theme.text3)
                .rotationEffect(.degrees(open ? 90 : 0))
                .accessibilityHidden(true)
        }
        .padding(.vertical, 2)
        .contentShape(Rectangle())
        .accessibilityElement(children: .combine)
    }
}

/// Asks what to call a version, over whichever screen shows it.
struct VersionNaming<Version>: ViewModifier {
    /// The version being named.
    @Binding var naming: Version?
    /// What it is called already.
    let called: String?
    /// "" takes its name away.
    let save: @MainActor (Version, String) async -> Void

    @State private var name = ""

    func body(content: Content) -> some View {
        content
            .alert(
                called == nil ? "Name this version" : "Rename this version",
                isPresented: Binding(get: { naming != nil }, set: { if !$0 { naming = nil } }), presenting: naming
            ) { version in
                TextField("Before the rewrite", text: $name)
                    .accessibilityIdentifier("version-name")
                Button("Save") {
                    let name = name
                    Task { await save(version, name) }
                }
                if called != nil {
                    Button("Remove its name", role: .destructive) { Task { await save(version, "") } }
                }
                Button("Cancel", role: .cancel) {}
            } message: { _ in
                Text("A named version is kept for good, however old it gets.")
            }
            .onChange(of: naming != nil) { _, asking in
                if asking { name = called ?? "" }
            }
    }
}

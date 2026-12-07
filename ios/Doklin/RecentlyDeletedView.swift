import DoklinKit
import SwiftUI

/// Every file the workspace's history holds and its folders do not — removed
/// here, on another device, or by a restore. A note comes back with its page
/// and its comments, where it was, or beside it when that name is taken now.
/// Above them, what was shared and deleted for everyone, for whoever can
/// bring it back: it returns whole, with its people and its history. Above
/// those, the private libraries: one that was deleted, for the people who
/// were in it, any of whom restores it; and, for the workspace's superadmin,
/// one left with nobody — its last person was removed from the workspace —
/// which they take over. The Mac's list (src/RecentlyDeleted.tsx).
struct RecentlyDeletedView: View {
    @Binding var route: [Route]
    @Environment(Workspaces.self) private var device
    @Environment(Toaster.self) private var toaster
    @Environment(Shell.self) private var shell
    @State private var model: RecentlyDeleted
    @State private var restoring: String?
    @State private var failure: String?
    @State private var now = Clock.now

    init(workspace: Workspace, route: Binding<[Route]>) {
        _route = route
        _model = State(initialValue: RecentlyDeleted(workspace: workspace))
    }

    private var workspace: Workspace { model.workspace }

    var body: some View {
        let dates = HistoryDates()
        let shares = DeletedShare.listed(in: workspace.status)
        let libraries = DeletedShare.libraries(in: workspace.status)
        List {
            if !model.unowned.isEmpty {
                Section {
                    ForEach(model.unowned) { library in
                        row(library)
                    }
                } header: {
                    Text("Left with nobody")
                } footer: {
                    Text(LibraryWords.takingOver)
                }
            }
            if !libraries.isEmpty {
                Section {
                    ForEach(libraries) { library in
                        row(library)
                    }
                } header: {
                    Text("Private libraries")
                } footer: {
                    Text(LibraryWords.restoring)
                }
            }
            if !shares.isEmpty {
                Section {
                    ForEach(shares) { share in
                        row(share)
                    }
                } header: {
                    Text("Shared")
                } footer: {
                    Text(DeletedShare.restoring)
                }
            }
            if !model.documents.isEmpty {
                Section {
                    ForEach(model.documents) { document in
                        row(document, dates)
                    }
                } footer: {
                    Text("Deleted recently, since this iPhone joined. Something deleted comes back where it was, or beside it when that name is taken.")
                }
            }
        }
        .listStyle(.insetGrouped)
        .overlay { if shares.isEmpty, libraries.isEmpty, model.unowned.isEmpty { emptiness } }
        .navigationTitle("Recently deleted")
        .navigationBarTitleDisplayMode(.inline)
        .ticking($now)
        .task { await load() }
        .refreshable { await load() }
        .onChange(of: workspace.changes) { Task { await loadDocuments() } }
        // Once the domain has said this person takes libraries over.
        .onChange(of: workspace.recoversLibraries) { Task { await model.loadUnowned() } }
        .alert("That did not work", isPresented: failureShown) {
            Button("OK", role: .cancel) { failure = nil }
        } message: {
            Text(failure ?? "")
        }
    }

    private var failureShown: Binding<Bool> {
        Binding(get: { failure != nil }, set: { if !$0 { failure = nil } })
    }

    /// What was deleted, and — asked of the domain, which alone knows —
    /// the libraries left with nobody.
    private func load() async {
        let asked = Task { await model.loadUnowned() }
        await loadDocuments()
        await asked.value
    }

    private func loadDocuments() async {
        await model.load(stores: device.stores(of: workspace))
    }

    /// A private library left with nobody: the superadmin's to take over.
    private func row(_ library: UnownedLibrary) -> some View {
        VStack(alignment: .leading, spacing: 8) {
            VStack(alignment: .leading, spacing: 2) {
                Text(library.name)
                    .foregroundStyle(Theme.text1)
                    .lineLimit(2)
                Text(library.words(now: now))
                    .font(.footnote)
                    .foregroundStyle(Theme.text3)
            }
            .accessibilityElement(children: .combine)
            .accessibilityIdentifier("unowned-\(library.name)")
            Button(restoring == library.id ? "Taking it over…" : "Take over") { takeOver(library) }
                .disabled(restoring != nil)
                .buttonStyle(.bordered)
                .controlSize(.small)
                .accessibilityIdentifier("take-over-\(library.name)")
        }
        .padding(.vertical, 4)
    }

    /// Once it is theirs, the next thing is usually its people.
    private func takeOver(_ library: UnownedLibrary) {
        restoring = library.id
        Task {
            defer { restoring = nil }
            do {
                try await model.takeOver(library)
                toaster.show(LibraryWords.takenOver(library.name), action: Toaster.Action(label: "Add people") { [shell] in
                    shell.library = .people(library.id)
                })
            } catch {
                failure = HistoryWords.failed("Couldn't take “\(library.name)” over", error)
            }
        }
    }

    /// Something shared, or a private library, deleted for everyone: it
    /// comes back as it was.
    private func row(_ share: DeletedShare) -> some View {
        VStack(alignment: .leading, spacing: 8) {
            VStack(alignment: .leading, spacing: 2) {
                Text(share.space.name)
                    .foregroundStyle(Theme.text1)
                    .lineLimit(2)
                Text(share.words(now: now))
                    .font(.footnote)
                    .foregroundStyle(Theme.text3)
            }
            .accessibilityElement(children: .combine)
            .accessibilityIdentifier("deleted-share-\(share.space.name)")
            if workspace.may("work") {
                Button(restoring == share.id ? "Bringing it back…" : "Restore") { bringBack(share) }
                    .disabled(restoring != nil)
                    .buttonStyle(.bordered)
                    .controlSize(.small)
                    .accessibilityIdentifier("restore-share-\(share.space.name)")
            }
        }
        .padding(.vertical, 4)
    }

    private func bringBack(_ share: DeletedShare) {
        restoring = share.id
        Task {
            defer { restoring = nil }
            do {
                try await workspace.restore(share)
                toaster.show(share.restored)
            } catch {
                failure = HistoryWords.failed("Couldn't bring “\(share.space.name)” back", error)
            }
        }
    }

    private func row(_ document: DeletedDocument, _ dates: HistoryDates) -> some View {
        VStack(alignment: .leading, spacing: 8) {
            VStack(alignment: .leading, spacing: 2) {
                Text(document.name)
                    .foregroundStyle(Theme.text1)
                    .lineLimit(2)
                Text("\(model.place(of: document)) · last seen \(Clock.ago(document.lastSeenMs))")
                    .font(.footnote)
                    .foregroundStyle(Theme.text3)
            }
            .accessibilityElement(children: .combine)
            .accessibilityIdentifier("deleted-\(document.name)")
            HStack(spacing: 10) {
                if workspace.may("work") {
                    Button(restoring == document.id ? "Bringing it back…" : "Restore") { bringBack(document) }
                        .disabled(restoring != nil)
                        .accessibilityIdentifier("restore-\(document.name)")
                }
                Button("Open") { route.append(.history(.version(model.open(document)))) }
                    .accessibilityIdentifier("open-\(document.name)")
            }
            .buttonStyle(.bordered)
            .controlSize(.small)
        }
        .padding(.vertical, 4)
    }

    @ViewBuilder private var emptiness: some View {
        switch model.phase {
        case .failed(let message):
            ContentUnavailableView("Could not read what was deleted", systemImage: "exclamationmark.triangle", description: Text(message))
        case .loaded where model.documents.isEmpty:
            ContentUnavailableView(
                "Nothing deleted",
                systemImage: "trash",
                description: Text("Nothing has been deleted from this workspace.")
            )
        case .idle, .loading:
            ProgressView()
        default:
            EmptyView()
        }
    }

    private func bringBack(_ document: DeletedDocument) {
        restoring = document.id
        Task {
            defer { restoring = nil }
            do {
                let path = try await document.bringBack(in: workspace)
                await load()
                toaster.show("\(document.name) is back.", action: Toaster.Action(label: "Open") { [$route] in
                    $route.wrappedValue.append(.document(path))
                })
            } catch {
                failure = HistoryWords.failed("Couldn't bring that file back", error)
            }
        }
    }
}

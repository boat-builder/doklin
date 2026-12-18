import DoklinKit
import SwiftUI

/// *Share* on a folder or a document: who can open it, and what is done
/// about that — sharing it with somebody, stopping, leaving it, deleting it
/// for everyone. One sheet, whether or not it is shared yet, in the words of
/// the Mac's Share dialog (`ShareWords`). What it shows is read from the
/// workspace's status, so a change shows as soon as the engine has it; when
/// what is shared leaves this iPhone — left, deleted, or no longer shared
/// with this person — the sheet closes.
struct ShareSheet: View {
    @State private var model: ShareModel
    @State private var picked: Set<String> = []
    @State private var question: Question?
    @Environment(\.dismiss) private var dismiss

    init(workspace: Workspace, target: ShareTarget) {
        _model = State(initialValue: ShareModel(workspace: workspace, target: target))
        _picked = State(initialValue: target.pick.map { [$0] } ?? [])
    }

    private var workspace: Workspace { model.workspace }

    var body: some View {
        NavigationStack {
            Group {
                if model.space != nil {
                    shared
                } else {
                    unshared
                }
            }
            .navigationTitle(model.title)
            .navigationBarTitleDisplayMode(.inline)
            .interactiveDismissDisabled(model.busy)
            .toolbar {
                ToolbarItem(placement: .cancellationAction) {
                    Button(model.space == nil ? "Cancel" : "Done") { dismiss() }
                        .disabled(model.busy)
                        .accessibilityIdentifier("share-close")
                }
            }
            .task { await model.load() }
            .onChange(of: model.gone) { _, gone in
                if gone { dismiss() }
            }
            .asking($question)
            .refusal($model.problem)
        }
    }

    /* ---------- Not shared yet ---------- */

    private var unshared: some View {
        Form {
            Section {
            } header: {
                VStack(alignment: .leading, spacing: 8) {
                    Intro(model.unsharedHint)
                    if let inside = model.insideHint { Intro(inside) }
                }
            }
            Section("Share with") {
                if let others = model.others {
                    if others.isEmpty {
                        Hint(ShareWords.alone(in: workspace.name))
                    }
                    ForEach(others) { member in
                        Toggle(isOn: Binding(
                            get: { picked.contains(member.id) },
                            set: { on in if on { picked.insert(member.id) } else { picked.remove(member.id) } }
                        )) {
                            person(member)
                        }
                        .disabled(model.busy)
                        .accessibilityIdentifier("share-pick-\(member.email)")
                    }
                } else if model.problem == nil {
                    ProgressView()
                }
            }
            Section {
                Button {
                    Task {
                        await model.share(with: Array(picked))
                        picked = []
                    }
                } label: {
                    HStack {
                        Text(model.busy ? "Sharing…" : "Share")
                        if model.busy {
                            Spacer()
                            ProgressView()
                        }
                    }
                }
                .disabled(picked.isEmpty || model.busy)
                .accessibilityIdentifier("share-submit")
            }
        }
    }

    /* ---------- Shared ---------- */

    private var shared: some View {
        List {
            Section {
            } header: {
                Intro(model.sharedHint)
            }

            Section(ShareWords.count(model.people.count)) {
                ForEach(model.people) { person in
                    HStack {
                        NameLine(name: person.name, tags: person.tags)
                        Spacer(minLength: 8)
                        if person.direct, !person.you {
                            Button("Stop sharing") {
                                question = Question(
                                    "Stop sharing “\(model.name)” with \(person.name)?", ShareWords.stopping, button: "Stop sharing"
                                ) { await model.stop(person.id) }
                            }
                            .buttonStyle(.borderless)
                            .disabled(model.busy)
                        }
                    }
                    .accessibilityIdentifier("share-member-\(person.name)")
                }
            }

            Section("Share with more people") {
                if model.everyone != nil {
                    if model.addable.isEmpty {
                        Hint(ShareWords.everyoneOn(in: workspace.name))
                    }
                    // Somebody the sheet was opened for is first.
                    let pick = model.target.pick
                    ForEach(model.addable.filter { $0.id == pick } + model.addable.filter { $0.id != pick }) { member in
                        HStack {
                            person(member)
                            Spacer(minLength: 8)
                            Button("Share") { Task { await model.add(member.id) } }
                                .buttonStyle(.borderless)
                                .disabled(model.busy)
                                .accessibilityIdentifier("share-add-\(member.email)")
                        }
                    }
                } else if model.problem == nil {
                    ProgressView()
                }
            }

            if model.mayLeave || model.mayDelete {
                Section {
                    if model.mayLeave {
                        Button("Leave this \(model.what)") {
                            question = Question("Leave “\(model.name)”?", ShareWords.leaving, button: "Leave") { await model.giveUp() }
                        }
                        .disabled(model.busy)
                        .accessibilityIdentifier("share-leave")
                    }
                    if let asked = model.deleteQuestion {
                        Button("Delete it for everyone", role: .destructive) {
                            question = Question(asked.title, asked.body, button: asked.button) { await model.giveUp() }
                        }
                        .disabled(model.busy)
                        .accessibilityIdentifier("share-delete")
                    }
                } header: {
                    HStack {
                        Text("This \(model.what)")
                        if model.busy { ProgressView().controlSize(.mini) }
                    }
                }
            }
        }
        .listStyle(.insetGrouped)
    }

    private func person(_ member: MemberRecord) -> some View {
        VStack(alignment: .leading, spacing: 2) {
            Text(member.name.isEmpty ? member.email : member.name)
                .foregroundStyle(Theme.text1)
            if !member.name.isEmpty { Hint(member.email) }
        }
    }
}

/* ---------- The Drive's Share sheet ---------- */

/// *Share…* on a Drive folder or file (docs/drive-plan.md, *Sharing a folder
/// or a file*): the documents' sheet with the Drive's words. It stays where
/// it is, and the people picked find it under Shared with me in their
/// Drive. One sheet, whether or not it is shared yet: the people to pick,
/// then who it is shared with, the owner tagged, each other person with
/// **Stop sharing**, asked first. The Mac's dialog says the same
/// (`DriveShareDialog`, src/ShareDialog.tsx): change both.
struct DriveShareSheet: View {
    let workspace: Workspace
    let target: DriveShareTarget
    /// It was shared with these people, by name: a new share, or more
    /// people on one.
    let onShared: ([String]) -> Void
    /// Somebody was taken off it.
    let onStopped: () -> Void

    /// The people on it, as this sheet left them.
    @State private var on: [String]
    @State private var picked: Set<String> = []
    @State private var busy = false
    @State private var problem: String?
    @State private var question: Question?
    @Environment(\.dismiss) private var dismiss

    init(workspace: Workspace, target: DriveShareTarget, onShared: @escaping ([String]) -> Void, onStopped: @escaping () -> Void) {
        self.workspace = workspace
        self.target = target
        self.onShared = onShared
        self.onStopped = onStopped
        _on = State(initialValue: target.share?.people ?? [])
    }

    private var owner: String { target.share?.owner ?? target.owner }

    var body: some View {
        let names = DriveNames(workspace)
        let others = names.people.filter { $0.id != names.me }
        let addable = others.filter { $0.id != owner && !on.contains($0.id) }
        NavigationStack {
            Form {
                Section {
                } header: {
                    Intro(DriveWords.shareHint)
                }
                Section(DriveWords.shareWith) {
                    if names.people.isEmpty {
                        ProgressView()
                    } else if others.isEmpty {
                        Hint(DriveWords.shareNobody(workspace.name))
                    } else if addable.isEmpty {
                        Hint(DriveWords.shareEveryoneOn)
                    }
                    ForEach(addable, id: \.id) { person in
                        Toggle(isOn: Binding(
                            get: { picked.contains(person.id) },
                            set: { isOn in if isOn { picked.insert(person.id) } else { picked.remove(person.id) } }
                        )) {
                            HStack(spacing: 6) {
                                Text(person.name)
                                    .foregroundStyle(Theme.text1)
                                if picked.contains(person.id) { Tag(DriveWords.shareNew) }
                            }
                        }
                        .disabled(busy)
                        .accessibilityIdentifier("drive-share-pick-\(person.name)")
                    }
                }
                if !owner.isEmpty || !on.isEmpty {
                    Section {
                        if !owner.isEmpty {
                            NameLine(name: names.plain(owner), tags: [owner == names.me ? DriveWords.shareOwnerYou : DriveWords.shareOwner])
                        }
                        ForEach(on.filter { $0 != owner }, id: \.self) { id in
                            HStack {
                                NameLine(name: names.plain(id), tags: id == names.me ? [DriveWords.shareYou] : [])
                                Spacer(minLength: 8)
                                if let share = target.share, id != names.me {
                                    Button(DriveWords.stopSharing) {
                                        question = Question(
                                            DriveWords.stopTitle(target.name, names.plain(id)), DriveWords.stopBody,
                                            button: DriveWords.stopSharing
                                        ) { await stop(id, on: share) }
                                    }
                                    .buttonStyle(.borderless)
                                    .disabled(busy)
                                    .accessibilityIdentifier("drive-share-stop-\(names.plain(id))")
                                }
                            }
                        }
                    }
                }
            }
            .navigationTitle(DriveWords.shareTitle(target.name))
            .navigationBarTitleDisplayMode(.inline)
            .interactiveDismissDisabled(busy)
            .toolbar {
                ToolbarItem(placement: .cancellationAction) {
                    Button(DriveWords.cancel) { dismiss() }
                        .disabled(busy)
                        .accessibilityIdentifier("drive-share-close")
                }
                ToolbarItem(placement: .confirmationAction) {
                    Button(busy ? DriveWords.sharing : DriveWords.shareButton) {
                        Task { await share(names: names) }
                    }
                    .disabled(picked.isEmpty || busy)
                    .accessibilityIdentifier("drive-share-submit")
                }
            }
            .task { await workspace.loadDirectory(fresh: true) }
            .asking($question)
            .refusal($problem)
        }
    }

    private func share(names: DriveNames) async {
        // In the order the list shows them.
        let people = names.people.map(\.id).filter { picked.contains($0) }
        guard !people.isEmpty else { return }
        busy = true
        defer { busy = false }
        let client = workspace.drive.client
        do {
            if let share = target.share {
                for id in people { try await client.shareMember(id: share.id, memberId: id, add: true) }
            } else {
                try await client.share(parent: target.parent, folder: target.folder, file: target.file, members: people)
            }
            onShared(people.map(names.plain))
            dismiss()
        } catch {
            problem = DriveModel.words(error)
        }
    }

    private func stop(_ id: String, on share: DriveShare) async {
        busy = true
        defer { busy = false }
        do {
            try await workspace.drive.client.shareMember(id: share.id, memberId: id, add: false)
            on.removeAll { $0 == id }
            onStopped()
        } catch {
            problem = DriveModel.words(error)
        }
    }
}

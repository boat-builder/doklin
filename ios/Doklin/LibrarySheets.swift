import DoklinKit
import SwiftUI

/// Which of a private library's two sheets is up: one to make, or the
/// people of one this person is in, by its id. Any screen of a workspace
/// raises one (`Shell.library`); the workspace's screens host it. The Mac's
/// `LibraryTarget` (src/LibraryDialog.tsx).
enum LibrarySheet: Identifiable, Hashable {
    case new
    case people(String)

    var id: String {
        switch self {
        case .new: return "new"
        case .people(let id): return "people:\(id)"
        }
    }
}

/// *New private library…*: a name and the people picked to be in it, and
/// any workspace agents to be on it, in the words of the Mac's dialog
/// (`LibraryWords`). Once it is made, Browse shows its heading, where the
/// first note in it is made.
struct NewLibrarySheet: View {
    @State private var model: NewLibraryModel
    @Environment(\.dismiss) private var dismiss
    @Environment(Shell.self) private var shell
    @FocusState private var naming: Bool

    init(workspace: Workspace) {
        _model = State(initialValue: NewLibraryModel(workspace: workspace))
    }

    private var workspace: Workspace { model.workspace }

    var body: some View {
        NavigationStack {
            Form {
                Section {
                } header: {
                    Intro(LibraryWords.newHint)
                }
                Section("Name") {
                    TextField(LibraryWords.namePlaceholder, text: $model.name)
                        .focused($naming)
                        .textInputAutocapitalization(.words)
                        .autocorrectionDisabled()
                        .submitLabel(.done)
                        .disabled(model.busy)
                        .accessibilityIdentifier("library-name")
                }
                Section("People") {
                    if let others = model.others {
                        if others.isEmpty {
                            Hint(LibraryWords.alone(in: workspace.name))
                        }
                        ForEach(others) { member in
                            Toggle(isOn: picking(member.id)) {
                                LibraryMemberLabel(member: member)
                            }
                            .disabled(model.busy)
                            .accessibilityIdentifier("library-pick-\(member.email)")
                        }
                    } else if model.problem == nil {
                        ProgressView()
                    }
                }
                if !model.workspaceAgents.isEmpty {
                    Section {
                        ForEach(model.workspaceAgents) { agent in
                            Toggle(isOn: picking(agent.id)) {
                                NameLine(name: agent.name, tags: agent.tags)
                            }
                            .disabled(model.busy)
                            .accessibilityIdentifier("library-pick-agent-\(agent.name)")
                        }
                    } header: {
                        Text(LibraryWords.workspaceAgents)
                    } footer: {
                        if let warning = model.agentsWarning { Text(warning) }
                    }
                }
                Section {
                    Button {
                        make()
                    } label: {
                        HStack {
                            Text(model.busy ? LibraryWords.creating : LibraryWords.create)
                            if model.busy {
                                Spacer()
                                ProgressView()
                            }
                        }
                    }
                    .disabled(!model.ready)
                    .accessibilityIdentifier("library-submit")
                }
            }
            .navigationTitle(LibraryWords.newTitle)
            .navigationBarTitleDisplayMode(.inline)
            .interactiveDismissDisabled(model.busy)
            .toolbar {
                ToolbarItem(placement: .cancellationAction) {
                    Button("Cancel") { dismiss() }
                        .disabled(model.busy)
                        .accessibilityIdentifier("library-close")
                }
            }
            .task { await model.load() }
            .onAppear { naming = true }
            .refusal($model.problem)
        }
    }

    /// Whether somebody, or a workspace agent, is picked.
    private func picking(_ id: String) -> Binding<Bool> {
        Binding(
            get: { model.picked.contains(id) },
            set: { on in if on { model.picked.insert(id) } else { model.picked.remove(id) } }
        )
    }

    private func make() {
        Task {
            guard let made = await model.make() else { return }
            dismiss()
            // Its list, in view: where the first note in it is made.
            if !made.path.isEmpty { shell.showInBrowse(made.path) }
        }
    }
}

/// *People…* on a private library's heading: who is in it, adding somebody,
/// taking somebody out, leaving it, and putting a workspace agent on it or
/// taking one off — in the words of the Mac's dialog
/// (`LibraryWords`). What it shows is read from the workspace's status, so a
/// change shows as soon as the engine has it; when the library leaves this
/// iPhone — left, deleted, or this person taken out of it — the sheet
/// closes.
struct LibraryPeopleSheet: View {
    @State private var model: LibraryModel
    @State private var question: Question?
    @Environment(\.dismiss) private var dismiss

    init(workspace: Workspace, id: String) {
        _model = State(initialValue: LibraryModel(workspace: workspace, id: id))
    }

    private var workspace: Workspace { model.workspace }

    var body: some View {
        NavigationStack {
            List {
                Section {
                } header: {
                    Intro(LibraryWords.peopleHint(model.name))
                }

                Section(LibraryWords.count(model.people.count)) {
                    ForEach(model.people) { person in
                        HStack {
                            NameLine(name: person.name, tags: person.tags)
                                .accessibilityElement(children: .combine)
                                .accessibilityIdentifier("library-member-\(person.name)")
                            Spacer(minLength: 8)
                            if !person.you {
                                Button("Take out") {
                                    let asked = LibraryWords.takingOut(person.name, of: model.name)
                                    question = Question(asked.title, asked.body, button: asked.button) { await model.takeOut(person.id) }
                                }
                                .buttonStyle(.borderless)
                                .disabled(model.busy)
                                .accessibilityIdentifier("library-take-out-\(person.name)")
                            }
                        }
                    }
                    ForEach(model.agents) { agent in
                        HStack {
                            NameLine(name: agent.name, tags: agent.tags)
                                .accessibilityElement(children: .combine)
                                .accessibilityIdentifier("library-member-\(agent.name)")
                            Spacer(minLength: 8)
                            Button("Take out") {
                                let asked = LibraryWords.takingOutAgent(agent.name, of: model.name)
                                question = Question(asked.title, asked.body, button: asked.button) { await model.takeOut(agent.id) }
                            }
                            .buttonStyle(.borderless)
                            .disabled(model.busy)
                            .accessibilityIdentifier("library-take-out-\(agent.name)")
                        }
                    }
                }

                Section("Add people") {
                    if model.everyone != nil {
                        if model.addable.isEmpty {
                            Hint(LibraryWords.everyoneIn(workspace.name))
                        }
                        ForEach(model.addable) { member in
                            HStack {
                                LibraryMemberLabel(member: member)
                                Spacer(minLength: 8)
                                Button("Add") { Task { await model.add(member.id) } }
                                    .buttonStyle(.borderless)
                                    .disabled(model.busy)
                                    .accessibilityIdentifier("library-add-\(member.email)")
                            }
                        }
                    } else if model.problem == nil {
                        ProgressView()
                    }
                }

                if !model.agentsAddable.isEmpty {
                    Section(LibraryWords.addWorkspaceAgent) {
                        ForEach(model.agentsAddable) { agent in
                            HStack {
                                NameLine(name: agent.name, tags: agent.tags)
                                Spacer(minLength: 8)
                                Button("Add") {
                                    let asked = LibraryWords.addingAgent(agent.name, to: model.name)
                                    question = Question(asked.title, asked.body, button: asked.button, destructive: false) {
                                        await model.add(agent.id)
                                    }
                                }
                                .buttonStyle(.borderless)
                                .disabled(model.busy)
                                .accessibilityIdentifier("library-add-agent-\(agent.name)")
                            }
                        }
                    }
                }

                Section {
                    Button(LibraryWords.leave) {
                        leave()
                    }
                    .disabled(model.busy)
                    .accessibilityIdentifier("library-leave")
                } header: {
                    HStack {
                        Text("This library")
                        if model.busy { ProgressView().controlSize(.mini) }
                    }
                }
            }
            .listStyle(.insetGrouped)
            .navigationTitle(LibraryWords.peopleTitle(model.name))
            .navigationBarTitleDisplayMode(.inline)
            .interactiveDismissDisabled(model.busy)
            .toolbar {
                ToolbarItem(placement: .cancellationAction) {
                    Button("Done") { dismiss() }
                        .disabled(model.busy)
                        .accessibilityIdentifier("library-close")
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

    /// Alone in it there is nothing to confirm: the domain's sentence is
    /// the answer.
    private func leave() {
        if model.alone {
            Task { await model.leave() }
        } else {
            let asked = LibraryWords.leaving(model.name)
            question = Question(asked.title, asked.body, button: asked.button) { await model.leave() }
        }
    }
}

/// Somebody of the workspace, in a list to pick from: their name, and their
/// email under it.
private struct LibraryMemberLabel: View {
    let member: MemberRecord

    var body: some View {
        VStack(alignment: .leading, spacing: 2) {
            Text(member.name.isEmpty ? member.email : member.name)
                .foregroundStyle(Theme.text1)
            if !member.name.isEmpty { Hint(member.email) }
        }
    }
}

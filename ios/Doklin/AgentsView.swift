import DoklinKit
import SwiftUI

/// The agents of the workspace — bots on other computers that work with it
/// through the `doklin` command line — on a line each, which leads to the
/// agent's own screen (`AgentView`). This person's own, and to an owner two
/// lists more: the workspace agents, which are nobody's, and other people's,
/// under whose they are. One is added from the top, and its screen opens
/// with the prompt that logs it in. What the screen says is DoklinKit's
/// `AccessWords`. The Mac's page (src/CloudAgents.tsx: change both).
struct AgentsView: View {
    let workspace: Workspace
    /// Whose part of other people's to bring into view.
    private let asked: String?
    @Binding private var path: [Route]
    @State private var whose: Whose
    @State private var adding = false
    /// The agent just added, whose screen opens once the sheet has gone.
    @State private var added: AgentRef?
    @State private var now = Clock.now

    init(workspace: Workspace, of person: String?, path: Binding<[Route]>) {
        self.workspace = workspace
        asked = person
        _path = path
        _whose = State(initialValue: person == nil ? .mine : .others)
    }

    private var model: AgentsModel { workspace.agentAccess }

    /// The lists there are: one's own, an owner's workspace agents, and other
    /// people's once there is one.
    private var choices: [Whose] {
        [.mine] + (model.workspace == nil ? [] : [.workspace]) + (model.others.isEmpty ? [] : [.others])
    }

    private var shown: Whose { choices.contains(whose) ? whose : .mine }

    var body: some View {
        Group {
            if model.lists != nil {
                ScrollViewReader { proxy in
                    list
                        .showing(asked, in: proxy)
                }
            } else {
                Asking(phase: model.phase, words: "Asking \(workspace.domain) about its agents…") { await model.load() }
            }
        }
        .navigationTitle("Agents")
        .navigationBarTitleDisplayMode(.inline)
        .toolbar {
            if model.lists != nil {
                ToolbarItem(placement: .topBarTrailing) {
                    Button {
                        adding = true
                    } label: {
                        Label("Add an agent", systemImage: "plus")
                    }
                    .accessibilityIdentifier("agent-open")
                }
            }
        }
        .task { await model.load() }
        .ticking($now)
        .sheet(isPresented: $adding, onDismiss: open) {
            NewAgentSheet(model: model, whose: model.workspace == nil ? nil : shown == .workspace ? .workspace : .mine) { agent in
                whose = agent.isWorkspace ? .workspace : .mine
                added = AgentRef(id: agent.id, name: agent.name)
            }
        }
    }

    private func open() {
        guard let added else { return }
        self.added = nil
        path.append(.agent(added))
    }

    private var list: some View {
        List {
            Section {
            } header: {
                Intro(AccessWords.agentsLede(workspace.name))
            }
            if choices.count > 1 { WhosePicker(choices: choices, whose: $whose, id: "agents-whose") }
            switch shown {
            case .mine:
                rows(model.mine, none: "No agents yet", id: "agents-empty", footer: model.mine.isEmpty ? AccessWords.noAgentsText : nil)
            case .workspace:
                rows(model.workspace ?? [], none: "No workspace agents yet", id: "workspace-agents-empty", footer: AccessWords.workspaceText)
            case .others:
                if let people = model.people {
                    let groups = AccessWords.byPerson(people, model.others, whose: \.memberId)
                    ForEach(groups, id: \.person.id) { person, agents in
                        Section {
                            ForEach(agents) { row($0) }
                        } header: {
                            PersonHeading(person: person)
                        } footer: {
                            if person.id == groups.last?.person.id { Text(AccessWords.othersText) }
                        }
                        .id(person.id)
                    }
                }
            }
        }
        .listStyle(.insetGrouped)
        .refreshable { await model.load() }
    }

    private func rows(_ agents: [AgentRecord], none: String, id: String, footer: String?) -> some View {
        Section {
            ForEach(agents) { row($0) }
            if agents.isEmpty {
                Text(none)
                    .foregroundStyle(Theme.text2)
                    .accessibilityIdentifier(id)
            }
        } footer: {
            if let footer { Text(footer) }
        }
    }

    private func row(_ agent: AgentRecord) -> some View {
        NavigationLink(value: Route.agent(AgentRef(id: agent.id, name: agent.name))) {
            AccessLine(
                name: agent.name,
                line: "\(AccessWords.scopes(of: agent)) · \(AccessWords.standing(of: agent, now: now))",
                called: WebhookWords.row(agent.webhook)
            ) {
                AgentMark(name: agent.name, size: 30)
            }
        }
        .accessibilityElement(children: .combine)
        .accessibilityIdentifier("agent-\(agent.name)")
    }
}

/// A new agent: its name, whose it is, which is an owner's to choose, and
/// what it may do.
private struct NewAgentSheet: View {
    let model: AgentsModel
    /// Nil for whoever may add only their own.
    @State var whose: Whose?
    let done: (AgentRecord) -> Void

    @Environment(\.dismiss) private var dismiss
    @State private var name = ""
    @State private var scopes = AgentScope.usual
    @State private var busy = false
    @State private var failure: String?

    var body: some View {
        NavigationStack {
            Form {
                Section {
                    TextField("Research bot", text: $name)
                        .autocorrectionDisabled()
                        .accessibilityIdentifier("agent-name")
                } header: {
                    Text("Its name")
                } footer: {
                    Text("What its comments and changes are signed with.")
                }
                if whose != nil {
                    Section("Whose it is") {
                        choice(.mine)
                        choice(.workspace)
                    }
                }
                Section("What it may do") {
                    AgentBoxes(scopes: $scopes)
                }
                Section {
                    Button {
                        Task { await add() }
                    } label: {
                        HStack {
                            Text(busy ? "Adding…" : "Add, and make a login")
                            if busy {
                                Spacer()
                                ProgressView()
                            }
                        }
                    }
                    .disabled(busy || name.isBlank)
                    .accessibilityIdentifier("agent-save")
                } footer: {
                    if let failure { Text(failure).foregroundStyle(Theme.errorInk) }
                }
            }
            .navigationTitle("Add an agent")
            .navigationBarTitleDisplayMode(.inline)
            .interactiveDismissDisabled(busy)
            .toolbar {
                ToolbarItem(placement: .cancellationAction) {
                    Button("Cancel") { dismiss() }
                        .disabled(busy)
                }
            }
        }
    }

    private func choice(_ one: Whose) -> some View {
        let words = AccessWords.whoseAgent(workspace: one == .workspace)
        return Button {
            whose = one
        } label: {
            HStack {
                VStack(alignment: .leading, spacing: 2) {
                    Text(words.label)
                        .foregroundStyle(Theme.text1)
                    Hint(words.what)
                }
                Spacer(minLength: 8)
                if whose == one {
                    Image(systemName: "checkmark")
                        .fontWeight(.semibold)
                        .foregroundStyle(Theme.accent)
                }
            }
        }
        .accessibilityElement(children: .combine)
        .accessibilityAddTraits(whose == one ? .isSelected : [])
        .accessibilityIdentifier("agent-whose-\(one.rawValue)")
    }

    private func add() async {
        busy = true
        defer { busy = false }
        failure = await refused {
            done(try await model.add(name: name, scopes: scopes, workspace: whose == .workspace))
        }
        if failure == nil { dismiss() }
    }
}

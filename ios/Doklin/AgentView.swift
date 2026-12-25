import DoklinKit
import SwiftUI

/// An agent, for the screens that are of one.
struct AgentRef: Hashable {
    let id: String
    let name: String
}

/// One agent: what it may do, where it is logged in, and whether Doklin
/// calls it. Whoever keeps it changes all of that here, gives it another
/// name, logs it in on another machine, and removes it. An owner looking at
/// somebody else's can log it out or remove it, and nothing more. What the
/// screen says is DoklinKit's `AccessWords`. The Mac's page
/// (src/CloudAgents.tsx: change both).
struct AgentView: View {
    let ref: AgentRef
    let workspace: Workspace

    @Environment(\.dismiss) private var dismiss
    @State private var now = Clock.now
    @State private var question: Question?
    @State private var problem: String?
    @State private var busy = false
    /// The agent as it was when it was removed: what shows while the screen
    /// goes.
    @State private var removed: AgentRecord?
    /// The boxes as just ticked here, until the domain has answered.
    @State private var ticked: Set<AgentScope>?
    @State private var renaming = false
    @State private var newName = ""

    private var model: AgentsModel { workspace.agentAccess }

    var body: some View {
        Group {
            if let agent = model.agent(ref.id) ?? removed {
                ScrollViewReader { proxy in
                    screen(agent)
                        .revealing(model.login(of: agent.id, now: now)?.line, in: proxy)
                }
            } else if model.lists != nil {
                ContentUnavailableView("That agent isn’t here any more", systemImage: "terminal")
            } else {
                Asking(phase: model.phase, words: "Asking \(workspace.domain) about its agents…") { await model.load() }
            }
        }
        .navigationTitle(model.agent(ref.id)?.name ?? ref.name)
        .navigationBarTitleDisplayMode(.inline)
        // The name is on the screen, under the agent's mark.
        .toolbar(removing: .title)
        .task { await model.load() }
        .ticking($now)
        .asking($question)
        .refusal($problem)
        .alert("Rename this agent", isPresented: $renaming) {
            TextField("Its name", text: $newName)
                .autocorrectionDisabled()
                .accessibilityIdentifier("agent-name")
            Button("Cancel", role: .cancel) {}
            Button("Save") { rename() }
                .disabled(newName.isBlank)
        } message: {
            Text("What its comments and changes are signed with.")
        }
    }

    private func screen(_ agent: AgentRecord) -> some View {
        List {
            head(agent)
            if let login = model.login(of: agent.id, now: now) { card(login, of: agent) }
            boxes(agent)
            machines(agent)
            webhook(agent)
            Section {
                if agent.kept {
                    Button("Rename") {
                        newName = agent.name
                        renaming = true
                    }
                    .accessibilityIdentifier("agent-rename")
                }
                Button("Remove \(agent.name)", role: .destructive) {
                    question = Question("Remove \(agent.name)?", AccessWords.removeAgentText(agent), button: "Remove") {
                        removed = agent
                        if await act({ try await model.remove(agent) }) { dismiss() } else { removed = nil }
                    }
                }
                .accessibilityIdentifier("agent-remove")
            }
        }
        .listStyle(.insetGrouped)
        .refreshable { await model.load() }
    }

    private func head(_ agent: AgentRecord) -> some View {
        Section {
            VStack(spacing: 6) {
                AgentMark(name: agent.name, size: 64)
                    .padding(.bottom, 6)
                Text(agent.name)
                    .font(.title2.weight(.bold))
                    .foregroundStyle(Theme.text1)
                    .multilineTextAlignment(.center)
                    .accessibilityAddTraits(.isHeader)
                    .accessibilityIdentifier("agent-title")
                Text(AccessWords.agentLede(agent, people: model.people, now: now))
                    .font(.subheadline)
                    .foregroundStyle(Theme.text2)
                    .multilineTextAlignment(.center)
            }
            .frame(maxWidth: .infinity)
            .listRowInsets(EdgeInsets())
            .listRowBackground(Color.clear)
        }
    }

    /// What logs it in: one prompt, copied by one button, shown once.
    private func card(_ login: AgentLogin, of agent: AgentRecord) -> some View {
        OnceCard(
            title: "Give this to \(agent.name)",
            lead: "Paste it into its chat and it logs itself in, or run the two commands on the machine it works from.",
            shown: AgentPrompt.login(domain: workspace.domain, line: login.line, expiresAt: login.expiresAt, workspace: agent.isWorkspace),
            long: true,
            copyLabel: "Copy prompt",
            words: [
                "The code in it works once, on one machine, for \(Clock.left(login.expiresAt, now: now)). This is the only time it is shown: \(workspace.domain) kept nothing but its fingerprint.",
            ]
        ) { model.putAway(loginOf: agent.id) }
    }

    /* ---------- What it may do ---------- */

    @ViewBuilder private func boxes(_ agent: AgentRecord) -> some View {
        if agent.kept {
            Section {
                AgentBoxes(scopes: Binding(
                    get: { ticked ?? agent.picked },
                    set: { scopes in
                        ticked = scopes
                        Task {
                            await act { try await model.allow(agent, scopes) }
                            ticked = nil
                        }
                    }
                ))
                .disabled(busy)
            } header: {
                Text("What it may do")
            } footer: {
                Text(AccessWords.scopesText)
            }
        } else {
            Section {
                Text(AccessWords.scopes(of: agent))
                    .foregroundStyle(Theme.text1)
            } header: {
                Text("What it may do")
            } footer: {
                Text(AccessWords.othersAgentText(agent, people: model.people))
            }
        }
    }

    /* ---------- Where it is logged in ---------- */

    private func machines(_ agent: AgentRecord) -> some View {
        Section {
            ForEach(agent.machines) { machine in
                HStack(spacing: 4) {
                    AccessLine(name: machine.host, line: "Logged in \(Clock.agoOrDay(machine.createdAt, now: now))") {
                        Image(systemName: "laptopcomputer")
                            .foregroundStyle(Theme.text2)
                    }
                    .accessibilityElement(children: .combine)
                    .accessibilityIdentifier("agent-machine-\(machine.host)")
                    Button("Log out") {
                        question = Question("Log \(agent.name) out of \(machine.host)?", AccessWords.logOutText, button: "Log out") {
                            await act { try await model.logOut(agent, from: machine) }
                        }
                    }
                    .buttonStyle(.borderless)
                    .disabled(busy)
                }
            }
            if agent.machines.isEmpty {
                Hint(AccessWords.nowhere(agent, now: now))
                    .accessibilityIdentifier("agent-nowhere")
            }
            if agent.kept, model.login(of: agent.id, now: now) == nil {
                Button("New login code") {
                    Task { await act { try await model.newLogin(for: agent) } }
                }
                .disabled(busy)
                .accessibilityIdentifier("agent-code")
            }
        } header: {
            Text("Logged in on")
        } footer: {
            if let waiting = AccessWords.waiting(agent, now: now) { Text(waiting) }
        }
    }

    /* ---------- Whether Doklin calls it ---------- */

    /// Its person's to set up; an owner is told of somebody else's.
    @ViewBuilder private func webhook(_ agent: AgentRecord) -> some View {
        let called = WebhookWords.row(agent.webhook)
        if agent.mine {
            Section {
                NavigationLink(value: Route.webhook(AgentRef(id: agent.id, name: agent.name))) {
                    if let called { Called(text: called.text, warns: called.warns) } else { Text("Set up webhook") }
                }
                .accessibilityIdentifier("agent-webhook")
            } header: {
                Text("Webhook")
            } footer: {
                if called == nil { Text("Doklin doesn’t call it. Set one up for Doklin to call it when you tag it in a comment, or when files change.") }
            }
        } else if let called {
            Section("Webhook") { Called(text: called.text, warns: called.warns) }
        }
    }

    /* ---------- Doing it ---------- */

    private func rename() {
        guard let agent = model.agent(ref.id) else { return }
        let name = newName
        Task { await act { try await model.rename(agent, to: name) } }
    }

    /// Change something, and say why when it was refused. Whether it was done.
    @discardableResult private func act(_ change: @MainActor () async throws -> Void) async -> Bool {
        busy = true
        defer { busy = false }
        problem = await refused(change)
        return problem == nil
    }
}

/// What an agent may do, to tick. Reading always is.
struct AgentBoxes: View {
    @Binding var scopes: Set<AgentScope>

    var body: some View {
        ForEach(AgentScope.allCases) { scope in
            Toggle(isOn: ticked(scope)) {
                VStack(alignment: .leading, spacing: 2) {
                    Text(scope.label)
                        .foregroundStyle(Theme.text1)
                    Hint(scope.what)
                }
            }
            .disabled(scope == .read)
            .accessibilityIdentifier("agent-scope-\(scope.rawValue)")
        }
    }

    private func ticked(_ scope: AgentScope) -> Binding<Bool> {
        Binding(
            get: { scope == .read || scopes.contains(scope) },
            set: { on in
                if on { scopes.insert(scope) } else { scopes.remove(scope) }
            }
        )
    }
}

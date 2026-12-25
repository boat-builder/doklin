import DoklinKit
import SwiftUI

/// Everyone in the workspace, on a line each: who they are, when they were
/// last here, and their role. An owner invites somebody from the top, and has
/// a menu on each of the others: their devices and their agents, which are
/// screens of their own, their role, a code, and taking their access away.
/// Whoever is invited and has not come is listed apart. What is offered is
/// what the domain said this person may do, asked as the screen opens; what
/// it says is DoklinKit's `AccessWords`. The Mac's page
/// (src/CloudPeople.tsx: change both).
struct PeopleView: View {
    @Binding private var path: [Route]
    @State private var model: PeopleModel
    @State private var inviting: InviteDraft?
    @State private var question: Question?
    @State private var now = Clock.now

    init(workspace: Workspace, path: Binding<[Route]>) {
        _path = path
        _model = State(initialValue: PeopleModel(workspace: workspace))
    }

    private var workspace: Workspace { model.workspace }

    var body: some View {
        Group {
            if let people = model.people {
                list(people)
            } else {
                Asking(phase: model.phase, words: "Asking \(workspace.domain) who is here…") { await model.load() }
            }
        }
        .navigationTitle("People")
        .navigationBarTitleDisplayMode(.inline)
        .toolbar {
            if model.people?.may("people.invite") == true {
                ToolbarItem(placement: .topBarTrailing) {
                    Button {
                        inviting = InviteDraft()
                    } label: {
                        Label("Invite someone", systemImage: "person.badge.plus")
                    }
                    .accessibilityIdentifier("invite-open")
                }
            }
        }
        .task { await model.load() }
        // How many agents each has, which their menu says.
        .task { await workspace.agentAccess.load() }
        .ticking($now)
        .sheet(item: $inviting) { draft in
            InviteSheet(model: model, draft: draft)
        }
        .asking($question)
        .refusal($model.problem)
    }

    private func list(_ people: People) -> some View {
        ScrollViewReader { proxy in
            rows(people)
                .revealing(model.invited?.code, in: proxy)
        }
    }

    private func rows(_ people: People) -> some View {
        let (here, invited) = AccessWords.roster(of: people)
        return List {
            Section {
            } header: {
                Intro(AccessWords.peopleLede(workspace.name))
            }
            if let made = model.invited {
                OnceCard(
                    title: "Send this line to \(made.invite.name.isEmpty ? made.invite.email : made.invite.name)",
                    shown: made.blob,
                    copyLabel: "Copy the line",
                    alsoCopy: ("Copy the code alone", made.code),
                    words: [
                        "They paste it whole in Doklin, under Join a workspace. It works once, for \(Clock.left(made.invite.expiresAt, now: now)), and this is the only time it is shown: \(workspace.domain) kept nothing but its fingerprint.",
                    ]
                ) { model.invited = nil }
            }
            Section {
                ForEach(here) { row($0, in: people) }
            } header: {
                Text("\(here.count) \(here.count == 1 ? "person" : "people")")
            } footer: {
                if people.members.count == 1 { Text("Nobody but you yet.") }
            }
            if !invited.isEmpty {
                Section("Invited, not here yet") {
                    ForEach(invited) { row($0, in: people) }
                }
            }
        }
        .listStyle(.insetGrouped)
        .refreshable { await model.load() }
    }

    /* ---------- A person ---------- */

    private func row(_ member: MemberRecord, in people: People) -> some View {
        let name = AccessWords.nameOf(member)
        return HStack(spacing: 4) {
            HStack(spacing: 4) {
                AccessLine(name: name, tags: people.isYou(member) ? ["you"] : [], line: AccessWords.personLine(member, in: people, now: now)) {
                    PersonMark(name: name, size: 30)
                }
                Text(AccessWords.role(member))
                    .font(.footnote)
                    .foregroundStyle(Theme.text2)
            }
            .accessibilityElement(children: .combine)
            .accessibilityIdentifier("person-\(member.email)")
            menu(member, called: name, in: people)
        }
    }

    /// What can be done with a person, behind one button at the row's end.
    @ViewBuilder private func menu(_ member: MemberRecord, called name: String, in people: People) -> some View {
        let can = AccessWords.actions(on: member, in: people)
        // One's own devices and agents are the first list on both screens.
        let devices = people.isYou(member) ? 0 : people.devices.filter { $0.memberId == member.id }.count
        let agents = people.isYou(member) ? 0 : workspace.agentAccess.count(of: member)
        if !can.none || devices > 0 || agents > 0 {
            Menu {
                Section {
                    if devices > 0 {
                        Button("See \(devices) device\(devices == 1 ? "" : "s")") { path.append(.devices(of: member.id)) }
                    }
                    if agents > 0 {
                        Button("See \(agents) agent\(agents == 1 ? "" : "s")") { path.append(.agents(of: member.id)) }
                    }
                }
                Section {
                    if can.role {
                        Button(member.role == "owner" ? "Make a member…" : "Make an owner…") { question = roleQuestion(member, called: name) }
                    }
                    if can.code {
                        Button(codeLabel(member, in: people)) { inviting = InviteDraft(email: member.email, name: member.name) }
                    }
                    if can.withdraw, let code = AccessWords.code(of: member, in: people) {
                        Button("Withdraw the code…") {
                            question = Question("Withdraw the code for \(name)?", AccessWords.withdrawText, button: "Withdraw the code") {
                                await model.withdraw(code)
                            }
                        }
                    }
                }
                Section {
                    if can.remove {
                        Button("Remove from \(workspace.name)…", role: .destructive) {
                            question = Question(
                                "Remove \(name) from \(workspace.name)?",
                                AccessWords.removePersonText(workspace.name, owner: member.role == "owner"),
                                button: "Remove \(name)"
                            ) { await model.remove(member) }
                        }
                    }
                }
            } label: {
                Image(systemName: "ellipsis")
                    .foregroundStyle(Theme.text2)
                    .frame(width: 32, height: 32)
                    .contentShape(Rectangle())
            }
            .buttonStyle(.borderless)
            .disabled(model.busy)
            .accessibilityLabel("What can be done with \(name)")
            .accessibilityIdentifier("person-more-\(member.email)")
        } else if people.may("people.remove") {
            // As wide with a menu as without, so the roles stay in line.
            Color.clear.frame(width: 32, height: 32)
        }
    }

    private func codeLabel(_ member: MemberRecord, in people: People) -> String {
        if AccessWords.hasJoined(member) { return "Make a sign-in code…" }
        return AccessWords.code(of: member, in: people) == nil ? "Make a code…" : "Make a new code…"
    }

    private func roleQuestion(_ member: MemberRecord, called name: String) -> Question {
        let owner = member.role != "owner"
        let label = owner ? "Make an owner" : "Make a member"
        return Question("Make \(name) \(owner ? "an owner" : "a member")?", AccessWords.roleText(owner: owner), button: label, destructive: false) {
            await model.flipRole(of: member)
        }
    }
}

/// What an invite is being made for.
struct InviteDraft: Identifiable {
    let id = UUID()
    var email = ""
    var name = ""
    var days = InviteDays.usual
}

/// Inviting someone: their email, their name, and how long the code is good
/// for. What it ends in is the line to send them, shown once on the People
/// screen.
private struct InviteSheet: View {
    let model: PeopleModel
    @State var draft: InviteDraft

    @Environment(\.dismiss) private var dismiss
    @State private var failure: String?

    /// What an invite to the address typed comes to.
    private var note: InviteNote? {
        model.people.map { AccessWords.inviteNote($0, name: model.workspace.name, email: draft.email) }
    }

    var body: some View {
        NavigationStack {
            Form {
                Section("Their email") {
                    TextField("them@example.com", text: $draft.email)
                        .keyboardType(.emailAddress)
                        .textContentType(.emailAddress)
                        .textInputAutocapitalization(.never)
                        .autocorrectionDisabled()
                        .accessibilityIdentifier("invite-email")
                }
                Section("Their name (optional)") {
                    TextField("Name", text: $draft.name)
                        .textContentType(.name)
                        .accessibilityIdentifier("invite-name")
                }
                Section {
                    Picker("The code is good for", selection: $draft.days) {
                        ForEach(InviteDays.choices, id: \.self) { days in
                            Text(InviteDays.words(days)).tag(days)
                        }
                    }
                } footer: {
                    if let note {
                        Text(note.text)
                            .accessibilityIdentifier("invite-note")
                    }
                }
                Section {
                    Button {
                        Task { await send() }
                    } label: {
                        HStack {
                            Text(model.busy ? "Making the line…" : "Make the line to send")
                            if model.busy {
                                Spacer()
                                ProgressView()
                            }
                        }
                    }
                    .disabled(model.busy || draft.email.isBlank || note?.may == false)
                    .accessibilityIdentifier("invite-send")
                } footer: {
                    if let failure { Text(failure).foregroundStyle(Theme.errorInk) }
                }
            }
            .navigationTitle("Invite someone")
            .navigationBarTitleDisplayMode(.inline)
            .interactiveDismissDisabled(model.busy)
            .toolbar {
                ToolbarItem(placement: .cancellationAction) {
                    Button("Cancel") { dismiss() }
                        .disabled(model.busy)
                }
            }
        }
    }

    /// Make the code; what the engine refused is said here, under the form.
    private func send() async {
        failure = nil
        if await model.invite(email: draft.email, name: draft.name, days: draft.days) {
            dismiss()
        } else {
            failure = model.problem
            model.problem = nil
        }
    }
}

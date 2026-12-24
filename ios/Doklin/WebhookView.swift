import DoklinKit
import SwiftUI

// The webhook of one agent: where Doklin calls it, and what about. Reached
// from its row under Agents, and by a notification of one that stopped. What
// the screens say is DoklinKit's `WebhookWords`; what each service calls
// things, and what its person does there, is the domain's (`WebhookSetup`).
// The Mac's page (src/CloudWebhook.tsx: change both).
//
// Only for an agent of one's own. The address and the key are never shown
// again, here or anywhere.

/// The agent a webhook's screens are of.
struct WebhookAgent: Hashable {
    let id: String
    let name: String
}

/// What a row of the webhook's screen leads to.
enum WebhookPart: Hashable {
    case folder(IntegrationFolder)
    case addFolder, recent, key, login
}

/* ---------- The webhook's screen ---------- */

struct WebhookView: View {
    let agent: WebhookAgent
    let workspace: Workspace
    @Binding var path: [Route]

    @Environment(Toaster.self) private var toaster
    @State private var setting: Setting?
    /// The service that just took its test call.
    @State private var taken: String?
    @State private var question: Question?
    @State private var problem: String?
    @State private var busy = false
    /// How many calls a day, as just chosen here, until the domain has
    /// answered.
    @State private var chosen: Int?

    /// The set-up sheet: for a new webhook, or for another address of one.
    private struct Setting: Identifiable {
        let id = UUID()
        let service: String?
    }

    /// How often a screen that shows a call being tried looks how it went.
    private static let look: UInt64 = 15_000_000_000

    private var model: WebhooksModel { workspace.webhooks }
    private var answer: WebhookAnswer? { model.answer(agent.id) }

    var body: some View {
        Group {
            if let answer {
                screen(answer)
            } else {
                Asking(phase: model.phase(agent.id), words: "Asking \(workspace.domain)…") { await model.load(agent.id) }
            }
        }
        .navigationTitle(agent.name)
        .navigationBarTitleDisplayMode(.inline)
        // The name is on the screen, under the agent's mark.
        .toolbar(removing: .title)
        .task { await model.load(agent.id) }
        .task(id: model.trying(agent.id)) {
            while model.trying(agent.id) {
                try? await Task.sleep(nanoseconds: Self.look)
                guard !Task.isCancelled else { return }
                await model.load(agent.id)
            }
        }
        .sheet(item: $setting) { setting in
            WebhookSheet(agent: agent, workspace: workspace, service: setting.service) { taken = $0 }
        }
        .asking($question)
        .refusal($problem)
    }

    private func screen(_ answer: WebhookAnswer) -> some View {
        List {
            head(answer.webhook)
            if let webhook = answer.webhook {
                let setup = answer.services.first { $0.id == webhook.service }
                if let taken {
                    Section {
                        Label("\(taken) answered", systemImage: "checkmark.circle.fill")
                            .foregroundStyle(Theme.liveInk)
                            .accessibilityIdentifier("webhook-taken")
                    } footer: {
                        Text("You can tag \(agent.name) in a comment on any note now. Add a folder below for it to hear of files too.")
                    }
                }
                trouble(webhook, waiting: answer.waiting)
                when(webhook)
                most(webhook)
                rest(webhook, setup)
                leave
            }
        }
        .refreshable { await model.load(agent.id) }
    }

    private func head(_ webhook: Webhook?) -> some View {
        Section {
            VStack(spacing: 6) {
                AgentMark(name: agent.name, size: 64)
                    .padding(.bottom, 6)
                Text(agent.name)
                    .font(.title2.weight(.bold))
                    .foregroundStyle(Theme.text1)
                    .multilineTextAlignment(.center)
                    .accessibilityAddTraits(.isHeader)
                Text(webhook.map { "Called at \($0.name)" } ?? WebhookWords.setUpLede(agent.name))
                    .font(.subheadline)
                    .foregroundStyle(Theme.text2)
                    .multilineTextAlignment(.center)
                if let webhook {
                    let badge = WebhookWords.badge(webhook)
                    Standing(text: badge.text, warns: badge.warns)
                        .accessibilityIdentifier("webhook-badge")
                } else {
                    MainButton(title: "Set up webhook") { setting = Setting(service: nil) }
                        .padding(.top, 12)
                        .accessibilityIdentifier("webhook-set-up")
                }
            }
            .frame(maxWidth: .infinity)
            .listRowInsets(EdgeInsets())
            .listRowBackground(Color.clear)
        }
    }

    /// Why it is not called, or not about files, and what puts it right.
    @ViewBuilder private func trouble(_ webhook: Webhook, waiting: Int) -> some View {
        if let words = WebhookWords.trouble(agent.name, webhook, waiting: waiting) {
            Section {
                Trouble(title: words.title, text: words.text)
                    .accessibilityIdentifier("webhook-trouble")
                Button(words.act == .key ? "Update \(field(webhook))" : words.act.label) {
                    switch words.act {
                    case .key: path.append(.webhook(agent, .key))
                    case .resume: ask(.resume)
                    case .test: ask(.test)
                    }
                }
                .disabled(busy)
                .accessibilityIdentifier("webhook-fix")
            }
        }
    }

    /// What it is called about: a tag, always, and the folders its person
    /// adds.
    private func when(_ webhook: Webhook) -> some View {
        Section("Call it when") {
            LabeledContent("You tag it in a comment", value: "Always")
                .accessibilityIdentifier("webhook-tags")
            ForEach(webhook.folders, id: \.at) { folder in
                let words = WebhookFolderWords(folder, in: workspace)
                NavigationLink(value: Route.webhook(agent, .folder(folder.at))) {
                    LabeledContent {
                        if !words.lost { Text(folder.words) }
                    } label: {
                        Text(words.name)
                        Text(words.under)
                    }
                }
                .accessibilityIdentifier("webhook-folder")
            }
            NavigationLink(value: Route.webhook(agent, .addFolder)) {
                Text("Add a folder")
                    .foregroundStyle(.tint)
            }
            .accessibilityIdentifier("webhook-add-folder")
        }
    }

    private func most(_ webhook: Webhook) -> some View {
        Section {
            Picker("Calls about files in a day", selection: Binding(get: { chosen ?? webhook.most }, set: { choose($0) })) {
                ForEach(WebhookWords.mostChoices(chosen ?? webhook.most), id: \.self) { Text($0.formatted()).tag($0) }
            }
            .disabled(busy)
            .accessibilityIdentifier("webhook-most")
        } footer: {
            Text("At this number they pause until you resume them. Tags still work. \(webhook.today.formatted()) today.")
        }
    }

    private func rest(_ webhook: Webhook, _ setup: WebhookSetup?) -> some View {
        Section {
            NavigationLink("Recent calls", value: Route.webhook(agent, .recent))
                .accessibilityIdentifier("webhook-recent")
            if let setup {
                NavigationLink("Update \(setup.key)", value: Route.webhook(agent, .key))
                    .accessibilityIdentifier("webhook-key-open")
            }
            Button("Change address") { setting = Setting(service: webhook.service) }
                .accessibilityIdentifier("webhook-move")
            if setup?.login != nil {
                NavigationLink("New login", value: Route.webhook(agent, .login))
                    .accessibilityIdentifier("webhook-login-open")
            }
            Button("Send a test") {
                ask(.test) { if let refusal = $0 { problem = refusal } else { toaster.show("\(webhook.name) answered.") } }
            }
                .disabled(busy)
                .accessibilityIdentifier("webhook-test")
        } footer: {
            Text("\(webhook.host). The address and the \(field(webhook)) are stored encrypted.")
        }
    }

    private var leave: some View {
        Section {
            Button("Remove webhook", role: .destructive) {
                question = Question("Remove \(agent.name)’s webhook?", WebhookWords.remove(agent.name), button: "Remove webhook") {
                    taken = nil
                    busy = true
                    problem = await refused { try await model.ask(agent.id, .remove) }
                    busy = false
                    await workspace.loadDirectory(fresh: true)
                }
            }
            .disabled(busy)
            .accessibilityIdentifier("webhook-remove")
        }
    }

    /// What its service calls the key.
    private func field(_ webhook: Webhook) -> String {
        answer?.services.first { $0.id == webhook.service }?.key ?? "key"
    }

    private func choose(_ most: Int) {
        chosen = most
        ask(.most(most)) {
            problem = $0
            chosen = nil
        }
    }

    private func ask(_ what: WebhookAsk, then: ((String?) -> Void)? = nil) {
        busy = true
        Task {
            let refusal = await refused { try await model.ask(agent.id, what) }
            busy = false
            if let then { then(refusal) } else { problem = refusal }
        }
    }
}

/// A folder an agent is called about, as its row says it: its own name, and
/// under it where it is, or for the whole of a section who opens it.
private struct WebhookFolderWords {
    let name: String
    let under: String
    /// It can't be opened any more, or is not on this device.
    let lost: Bool

    @MainActor
    init(_ folder: WebhookFolder, in workspace: Workspace) {
        let path = workspace.status.flatMap { IntegrationFolders.path(of: folder.at, in: $0) }
        let parts = path?.split(separator: "/").map(String.init) ?? []
        name = parts.last ?? "A folder that isn’t here"
        lost = folder.lost == true || path == nil
        if lost {
            under = "You can’t open it any more, so nothing in it is told."
        } else if parts.count > 1 {
            under = parts.dropLast().joined(separator: " / ")
        } else {
            under = workspace.status.flatMap { status in path.map { IntegrationFolders.whoOpens($0, in: status) } } ?? ""
        }
    }
}

/* ---------- Setting it up ---------- */

/// Where the bot runs, what it is told, and its address and key, which are
/// kept once a test call was taken. `service`: the one it has, where only
/// the address changes.
private struct WebhookSheet: View {
    let agent: WebhookAgent
    let workspace: Workspace
    let done: (String) -> Void

    @Environment(\.dismiss) private var dismiss
    @State private var service: String?
    @State private var url = ""
    @State private var key = ""
    @State private var problem: String?
    @State private var busy = false

    init(agent: WebhookAgent, workspace: Workspace, service: String?, done: @escaping (String) -> Void) {
        self.agent = agent
        self.workspace = workspace
        self.done = done
        _service = State(initialValue: service)
    }

    private var services: [WebhookSetup] { workspace.webhooks.answer(agent.id)?.services ?? [] }
    private var setup: WebhookSetup? { services.first { $0.id == service } }

    private var ready: Bool {
        guard let setup else { return false }
        return !url.isBlank && (setup.keyless || !key.isBlank)
    }

    var body: some View {
        NavigationStack {
            Form {
                Section("Where does your bot run?") {
                    ForEach(services) { row($0) }
                }
                if let setup {
                    WebhookReady(setup: setup)
                    if let login = setup.login {
                        WebhookLogin(agent: agent, workspace: workspace, words: login)
                    }
                    paste(setup)
                }
                Section {
                } footer: {
                    Text("**\(WebhookWords.sends.what)** \(WebhookWords.sends.text)")
                }
            }
            .navigationTitle("Set up a webhook")
            .navigationBarTitleDisplayMode(.inline)
            .interactiveDismissDisabled(busy || !key.isEmpty)
            .toolbar {
                ToolbarItem(placement: .cancellationAction) {
                    Button("Cancel") { Task { await close() } }
                        .disabled(busy)
                }
                ToolbarItem(placement: .confirmationAction) {
                    if busy {
                        ProgressView()
                    } else {
                        Button("Save", action: save)
                            .disabled(!ready)
                            .accessibilityIdentifier("webhook-save")
                    }
                }
            }
        }
    }

    private func row(_ setup: WebhookSetup) -> some View {
        Button {
            service = setup.id
            problem = nil
        } label: {
            HStack {
                VStack(alignment: .leading, spacing: 2) {
                    Text(setup.label)
                        .foregroundStyle(Theme.text1)
                    Hint(setup.note)
                }
                .multilineTextAlignment(.leading)
                Spacer(minLength: 8)
                if setup.id == service {
                    Image(systemName: "checkmark")
                        .fontWeight(.semibold)
                }
            }
        }
        .disabled(busy)
        .accessibilityAddTraits(setup.id == service ? .isSelected : [])
        .accessibilityIdentifier("webhook-service-\(setup.id)")
    }

    private func paste(_ setup: WebhookSetup) -> some View {
        Section {
            PasteField("https://", title: "Address", text: $url, secret: false, id: "webhook-url", submit: save)
            PasteField("Paste it here", title: setup.field, text: $key, secret: true, id: "webhook-key", submit: save)
        } header: {
            Text(setup.pastes)
        } footer: {
            if let problem {
                Text(problem)
                    .foregroundStyle(Theme.errorInk)
                    .accessibilityIdentifier("webhook-problem")
            } else if busy {
                Text("Calling \(setup.name.isEmpty ? "your bot" : setup.name)…")
            } else {
                Text("\(setup.find) Save sends a test. \(agent.name) can be tagged once it answers.")
            }
        }
        // What was said of the line before is not said of this one.
        .onChange(of: [url, key]) { problem = nil }
        .disabled(busy)
    }

    private func save() {
        guard !busy, ready, let setup else { return }
        busy = true
        problem = nil
        Task {
            problem = await refused { try await workspace.webhooks.ask(agent.id, .set(service: setup.id, url: url, key: key)) }
            guard problem == nil else {
                busy = false
                return
            }
            done(setup.name.isEmpty ? "Your bot" : setup.name)
            await close()
            await workspace.loadDirectory(fresh: true)
        }
    }

    /// Leave, with the key's field empty by then. An address and a key that
    /// go with their screen look like a sign-in to iOS, which offers to keep
    /// the key as a password, whatever content type the fields say they are.
    /// It reads them as the screen goes, so they are empty on it first. A
    /// swipe would take the sheet away with the key in it: there is none
    /// while there is a key.
    private func close() async {
        busy = true
        url = ""
        key = ""
        try? await Task.sleep(nanoseconds: 100_000_000)
        dismiss()
    }
}

/// What the bot is told once: the lines, to copy and to read, and what to do
/// with them. They are longer than a phone's screen, so they are a screen of
/// their own.
private struct WebhookReady: View {
    let setup: WebhookSetup

    var body: some View {
        Section {
            CopyButton("Copy the lines", setup.lines)
                .accessibilityIdentifier("webhook-copy-lines")
            NavigationLink("Read the lines") { WebhookLines(lines: setup.lines) }
                .accessibilityIdentifier("webhook-read-lines")
            if let page = setup.page {
                SiteButton(title: "Open \(setup.label)", url: page)
                    .accessibilityIdentifier("webhook-open-page")
            }
        } header: {
            Text(setup.ready)
        } footer: {
            Text(setup.paste)
        }
    }
}

private struct WebhookLines: View {
    let lines: String

    var body: some View {
        Form {
            Text(lines)
                .font(.system(.caption, design: .monospaced))
                .foregroundStyle(Theme.text2)
                .textSelection(.enabled)
                .accessibilityIdentifier("webhook-lines")
        }
        .navigationTitle("The lines")
        .navigationBarTitleDisplayMode(.inline)
        .toolbar {
            ToolbarItem(placement: .topBarTrailing) { CopyButton("Copy", lines) }
        }
    }
}

/// A login to be kept as a secret where the agent runs. Shown this once.
/// `words`: where it goes, as the domain says it.
private struct WebhookLogin: View {
    let agent: WebhookAgent
    let workspace: Workspace
    let words: String

    @State private var login: String?
    @State private var problem: String?
    @State private var busy = false

    var body: some View {
        Section {
            if let login {
                Text(login)
                    .font(.system(.caption, design: .monospaced))
                    .foregroundStyle(Theme.text2)
                    .textSelection(.enabled)
                    .accessibilityIdentifier("webhook-login")
                CopyButton("Copy the login", login)
                    .accessibilityIdentifier("webhook-login-copy")
            } else {
                Button("Make a login", action: make)
                    .disabled(busy)
                    .accessibilityIdentifier("webhook-login-make")
            }
        } header: {
            Text("A login to keep as a secret")
        } footer: {
            if let problem {
                Text(problem)
                    .foregroundStyle(Theme.errorInk)
            } else if login != nil {
                Text("This is the only time it is shown. It is one of \(agent.name)’s machines under Agents, where you can log it out.")
            } else {
                Text(words)
            }
        }
    }

    private func make() {
        busy = true
        Task {
            problem = await refused { login = try await workspace.webhooks.login(agent.id) }
            busy = false
        }
    }
}

/* ---------- What the webhook's rows lead to ---------- */

/// A login for an agent whose runs start on a new computer each time.
struct WebhookLoginView: View {
    let agent: WebhookAgent
    let workspace: Workspace

    private var words: String? {
        guard let answer = workspace.webhooks.answer(agent.id), let webhook = answer.webhook else { return nil }
        return answer.services.first { $0.id == webhook.service }?.login
    }

    var body: some View {
        Form {
            if let words { WebhookLogin(agent: agent, workspace: workspace, words: words) }
        }
        .navigationTitle("New login")
        .navigationBarTitleDisplayMode(.inline)
        .task { if workspace.webhooks.answer(agent.id) == nil { await workspace.webhooks.load(agent.id) } }
    }
}

/// A new key for the address there is.
struct WebhookKeyView: View {
    let agent: WebhookAgent
    let workspace: Workspace

    @Environment(\.dismiss) private var dismiss
    @State private var key = ""
    @State private var problem: String?
    @State private var busy = false

    private var model: WebhooksModel { workspace.webhooks }

    private var setup: WebhookSetup? {
        guard let answer = model.answer(agent.id), let webhook = answer.webhook else { return nil }
        return answer.services.first { $0.id == webhook.service }
    }

    var body: some View {
        Group {
            if let setup {
                form(setup)
            } else if model.answer(agent.id) != nil {
                ContentUnavailableView("\(agent.name) has no webhook", systemImage: "bolt.horizontal")
            } else {
                Asking(phase: model.phase(agent.id), words: "Asking \(workspace.domain)…") { await model.load(agent.id) }
            }
        }
        .navigationTitle(setup.map { "Update \($0.key)" } ?? "Update key")
        .navigationBarTitleDisplayMode(.inline)
        .task { if model.answer(agent.id) == nil { await model.load(agent.id) } }
    }

    private func form(_ setup: WebhookSetup) -> some View {
        Form {
            Section {
                if let page = setup.page {
                    SiteButton(title: "Open \(setup.label)", url: page)
                        .accessibilityIdentifier("webhook-open-page")
                }
                PasteField("Paste it here", title: setup.field, text: $key, secret: true, id: "webhook-key", submit: { save(setup) })
                Button(busy ? "Calling \(setup.name.isEmpty ? "your bot" : setup.name)…" : "Save and send a test") { save(setup) }
                    .disabled(busy || (!setup.keyless && key.isBlank))
                    .accessibilityIdentifier("webhook-key-save")
            } footer: {
                if let problem {
                    Text(problem)
                        .foregroundStyle(Theme.errorInk)
                        .accessibilityIdentifier("webhook-problem")
                } else {
                    Text("\(setup.find) \(workspace.name) keeps it encrypted, and nobody can see it again.")
                }
            }
        }
        // What was said of the key before is not said of this one.
        .onChange(of: key) { problem = nil }
    }

    private func save(_ setup: WebhookSetup) {
        guard !busy, setup.keyless || !key.isBlank else { return }
        busy = true
        problem = nil
        Task {
            problem = await refused { try await model.ask(agent.id, .set(service: setup.id, url: nil, key: key)) }
            busy = false
            if problem == nil { dismiss() }
        }
    }
}

/// The last calls, and what became of each.
struct WebhookCallsView: View {
    let agent: WebhookAgent
    let workspace: Workspace
    @Binding var path: [Route]

    @Environment(Workspaces.self) private var device

    private var model: WebhooksModel { workspace.webhooks }

    var body: some View {
        List {
            if let recent = model.answer(agent.id)?.recent {
                if recent.isEmpty { Hint("None yet. Tag \(agent.name) in a comment to call it.") }
                let dates = HistoryDates()
                ForEach(recent) { row($0, dates) }
            }
        }
        .navigationTitle("Recent calls")
        .navigationBarTitleDisplayMode(.inline)
        .task {
            if workspace.knownDocuments == nil { await workspace.loadDocuments() }
        }
        .task { await model.load(agent.id) }
        .refreshable { await model.load(agent.id) }
    }

    @ViewBuilder private func row(_ call: WebhookCall, _ dates: HistoryDates) -> some View {
        let note = call.note.flatMap { workspace.knownDocuments?.document(id: $0.file) }.map { DocLinks.documentName($0.path) }
        let folder = call.folder.flatMap { folder in workspace.status.flatMap { IntegrationFolders.path(of: folder, in: $0) } }
        let said = WebhookWords.call(call, note: note, folder: folder.map(IntegrationFolders.words), dates: dates)
        let words = VStack(alignment: .leading, spacing: 2) {
            Text(said.title)
                .foregroundStyle(Theme.text1)
                .multilineTextAlignment(.leading)
            Text(said.state)
                .font(.footnote)
                .foregroundStyle(said.warns ? Theme.warnInk : Theme.text3)
        }
        if let to = call.note, note != nil {
            Button { to.open(in: workspace, on: device, over: $path) } label: {
                HStack {
                    words
                    Spacer(minLength: 8)
                    Image(systemName: "chevron.right")
                        .font(.footnote.weight(.semibold))
                        .foregroundStyle(Theme.text3)
                        .accessibilityHidden(true)
                }
            }
            .accessibilityIdentifier("webhook-call")
        } else {
            words
                .accessibilityElement(children: .combine)
                .accessibilityIdentifier("webhook-call")
        }
    }
}

/* ---------- A folder ---------- */

/// How many files were added to a folder lately: what being called about it
/// comes to.
private struct WebhookAdded: View {
    let agent: WebhookAgent
    let workspace: Workspace
    let folder: IntegrationFolder?

    @State private var line: String?

    var body: some View {
        Text(line ?? " ")
            .accessibilityIdentifier("webhook-added")
            .task(id: folder) {
                line = nil
                guard let folder, let n = try? await workspace.webhooks.added(agent.id, in: folder), !Task.isCancelled else { return }
                line = WebhookWords.added(n)
            }
    }
}

/// What an agent is called about in a folder: a switch for each. `fixed`:
/// the one that is not to be turned off.
private struct WebhookKinds: View {
    let agent: WebhookAgent
    let service: String
    let folder: WebhookFolder
    let fixed: FolderKind?
    let turn: (FolderKind, Bool) -> Void

    var body: some View {
        Section {
            ForEach(FolderKind.allCases) { kind in
                Toggle(isOn: Binding(get: { folder[keyPath: kind.path] }, set: { turn(kind, $0) })) {
                    Text(kind.label)
                    Text(kind.what)
                }
                .disabled(kind == fixed)
                .accessibilityIdentifier("webhook-kind-\(kind.rawValue)")
            }
        } header: {
            Text("Call \(agent.name) when a file is")
        } footer: {
            Text(WebhookWords.folderHint(service))
        }
    }
}

/// A folder the agent is called about: each switch holds from the moment it
/// is turned.
struct WebhookFolderView: View {
    let agent: WebhookAgent
    let workspace: Workspace
    let at: IntegrationFolder

    @Environment(\.dismiss) private var dismiss
    /// As just turned here, until the domain has answered.
    @State private var turned: WebhookFolder?
    @State private var problem: String?
    @State private var busy = false

    private var model: WebhooksModel { workspace.webhooks }
    private var webhook: Webhook? { model.answer(agent.id)?.webhook }

    var body: some View {
        Form {
            if let webhook, let folder = turned ?? webhook.folders.first(where: { $0.at == at }) {
                let words = WebhookFolderWords(folder, in: workspace)
                Section {
                    LabeledContent("Folder") {
                        Text(path.map(IntegrationFolders.words) ?? words.name)
                            .multilineTextAlignment(.trailing)
                    }
                } footer: {
                    if words.lost {
                        Text(words.under)
                    } else {
                        WebhookAdded(agent: agent, workspace: workspace, folder: at)
                    }
                }
                WebhookKinds(agent: agent, service: webhook.name, folder: folder, fixed: folder.last, turn: turn)
                    .disabled(busy || words.lost)
                Section {
                    Button("Stop calling about this folder", role: .destructive, action: stop)
                        .disabled(busy)
                        .accessibilityIdentifier("webhook-folder-remove")
                }
            }
        }
        .navigationTitle(path?.split(separator: "/").last.map(String.init) ?? "Folder")
        .navigationBarTitleDisplayMode(.inline)
        .refusal($problem)
    }

    private var path: String? { workspace.status.flatMap { IntegrationFolders.path(of: at, in: $0) } }

    private func turn(_ kind: FolderKind, _ on: Bool) {
        guard !busy, var folder = webhook?.folders.first(where: { $0.at == at }) else { return }
        folder[keyPath: kind.path] = on
        turned = folder
        busy = true
        Task {
            problem = await refused { try await model.ask(agent.id, .follow(folder)) }
            turned = nil
            busy = false
        }
    }

    private func stop() {
        busy = true
        Task {
            problem = await refused { try await model.ask(agent.id, .unfollow(at)) }
            busy = false
            if problem == nil { dismiss() }
        }
    }
}

/// A folder to be called about: which, and what about.
struct WebhookAddFolderView: View {
    let agent: WebhookAgent
    let workspace: Workspace

    @Environment(\.dismiss) private var dismiss
    @State private var path: String?
    @State private var kinds = WebhookFolder(space: "", dir: "", added: true, changed: false, removed: false)
    @State private var picking = false
    @State private var problem: String?
    @State private var busy = false

    private var model: WebhooksModel { workspace.webhooks }

    private var folder: IntegrationFolder? {
        workspace.status.flatMap { status in path.flatMap { IntegrationFolders.folder(at: $0, in: status) } }
    }

    var body: some View {
        Form {
            Section {
                Button { picking = true } label: {
                    LabeledContent("Folder") {
                        Text(path.map(IntegrationFolders.words) ?? "Choose")
                            .foregroundStyle(path == nil ? AnyShapeStyle(.tint) : AnyShapeStyle(Theme.text2))
                            .multilineTextAlignment(.trailing)
                    }
                    .foregroundStyle(Theme.text1)
                }
                .accessibilityIdentifier("webhook-folder-choose")
            } footer: {
                if path != nil { WebhookAdded(agent: agent, workspace: workspace, folder: folder) }
            }
            WebhookKinds(agent: agent, service: model.answer(agent.id)?.webhook?.name ?? agent.name, folder: kinds, fixed: nil) { kind, on in
                kinds[keyPath: kind.path] = on
            }
            Section {
                MainButton(title: "Add folder", busy: busy, act: save)
                    .disabled(folder == nil || kinds.kinds.isEmpty)
                    .listRowInsets(EdgeInsets())
                    .listRowBackground(Color.clear)
                    .accessibilityIdentifier("webhook-folder-save")
            } footer: {
                if let problem {
                    Text(problem)
                        .foregroundStyle(Theme.errorInk)
                        .accessibilityIdentifier("webhook-problem")
                }
            }
        }
        .navigationTitle("Add a folder")
        .navigationBarTitleDisplayMode(.inline)
        .sheet(isPresented: $picking) {
            NavigationStack {
                FolderFinder(name: nil, workspace: workspace, chosen: path, id: "webhook") {
                    path = $0
                    picking = false
                }
                .toolbar {
                    ToolbarItem(placement: .cancellationAction) {
                        Button("Cancel") { picking = false }
                    }
                }
            }
        }
    }

    private func save() {
        guard !busy, let folder else { return }
        busy = true
        let what = WebhookFolder(space: folder.space, dir: folder.dir, added: kinds.added, changed: kinds.changed, removed: kinds.removed)
        Task {
            problem = await refused { try await model.ask(agent.id, .follow(what)) }
            busy = false
            if problem == nil { dismiss() }
        }
    }
}

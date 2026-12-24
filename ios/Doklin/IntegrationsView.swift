import AuthenticationServices
import DoklinKit
import SwiftUI
import UIKit

/// Integrations: the services that can bring their things in as notes, and
/// how each stands. A person connects their own account from here, by hand.
/// The Mac's Integrations page (src/CloudIntegrations.tsx: change both).
struct IntegrationsView: View {
    let workspace: Workspace

    private var model: IntegrationsModel { workspace.integrations }

    private var categories: [String] {
        IntegrationService.all.map(\.category).reduce(into: []) { if !$0.contains($1) { $0.append($1) } }
    }

    var body: some View {
        Group {
            if model.lists != nil {
                list
            } else {
                Asking(phase: model.phase, words: "Asking \(workspace.domain)…") { await model.load() }
            }
        }
        .navigationTitle(IntegrationWords.title)
        .navigationBarTitleDisplayMode(.inline)
        .task { await model.load() }
    }

    private var list: some View {
        List {
            Section {
            } header: {
                Intro(IntegrationWords.lede(workspace.name))
            }
            ForEach(categories, id: \.self) { category in
                Section(category) {
                    ForEach(IntegrationService.all.filter { $0.category == category }) { service in
                        NavigationLink(value: Route.integration(service.id)) {
                            HStack(spacing: 12) {
                                IntegrationLogo(service: service, size: 36)
                                VStack(alignment: .leading, spacing: 2) {
                                    Text(service.name)
                                        .foregroundStyle(Theme.text1)
                                    Hint(service.about)
                                }
                                Spacer(minLength: 8)
                                IntegrationBadge(connection: model.mine(service))
                            }
                        }
                        .accessibilityIdentifier("integration-\(service.id)")
                    }
                }
            }
        }
        .refreshable { await model.load() }
    }
}

/// What a row of a service's screen leads to.
enum IntegrationPart: Hashable {
    case folder, only, key, webhook
}

/* ---------- Small parts ---------- */

/// A service's own mark, on the white it is drawn for.
struct IntegrationLogo: View {
    let service: IntegrationService
    let size: CGFloat

    var body: some View {
        let tile = RoundedRectangle(cornerRadius: size * 0.24, style: .continuous)
        Image(service.id)
            .resizable()
            .scaledToFit()
            .padding(size * 0.2)
            .frame(width: size, height: size)
            .background(.white, in: tile)
            .overlay(tile.strokeBorder(Theme.border, lineWidth: 0.5))
            .accessibilityHidden(true)
    }
}

/// How a connection stands, beside its service's name; nothing for a
/// service that is not connected.
struct IntegrationBadge: View {
    let connection: IntegrationConnection?

    var body: some View {
        if let badge = IntegrationWords.badge(connection) {
            Standing(text: badge.text, warns: badge.warns)
                .accessibilityIdentifier("integration-badge")
        }
    }
}

/* ---------- Signing in ---------- */

/// A service's own page to sign in on, in iOS's sheet for it, which has the
/// sign-ins Safari has. What comes of it goes to the domain, and nothing
/// comes back from the sheet: the app asks the domain while it is up
/// (`SigningIn`), and closes it once the account is there.
@MainActor
@Observable
final class SignInSheet: NSObject, ASWebAuthenticationPresentationContextProviding {
    /// The page is being asked for, or is up.
    private(set) var busy = false
    private(set) var showing = false
    /// It was up since its person was last signed in: closed by hand, the
    /// domain may have heard all the same.
    private(set) var opened = false
    var problem: String?

    @ObservationIgnored private var session: ASWebAuthenticationSession?

    func open(_ service: IntegrationService, _ model: IntegrationsModel) {
        guard !busy else { return }
        busy = true
        problem = nil
        Task {
            do {
                show(try await model.signIn(service), model)
            } catch {
                problem = (error as? DoklinError)?.message ?? error.localizedDescription
                busy = false
            }
        }
    }

    private func show(_ page: URL, _ model: IntegrationsModel) {
        // Nothing goes to an address of the app's: iOS asks for one.
        let session = ASWebAuthenticationSession(url: page, callback: .customScheme("doklin")) { @Sendable [weak self] _, _ in
            Task { @MainActor in
                guard let self, self.showing else { return }
                self.over()
                await model.load()
            }
        }
        session.presentationContextProvider = self
        self.session = session
        showing = session.start()
        opened = showing
        if !showing {
            over()
            problem = "The page to sign in on couldn’t be opened. Try again."
        }
    }

    /// Its person is signed in.
    func done() {
        opened = false
        let page = session
        over()
        page?.cancel()
    }

    private func over() {
        session = nil
        showing = false
        busy = false
    }

    func presentationAnchor(for session: ASWebAuthenticationSession) -> ASPresentationAnchor {
        let scenes = UIApplication.shared.connectedScenes.compactMap { $0 as? UIWindowScene }
        let scene = scenes.first { $0.activationState == .foregroundActive } ?? scenes[0]
        return scene.keyWindow ?? ASPresentationAnchor(windowScene: scene)
    }
}

/// While `sheet` is up the domain is asked whether it has the account, and
/// once it does the sheet closes. It is asked at once on the way back from
/// another app, where a code to sign in with may have been.
private struct SigningIn: ViewModifier {
    let service: IntegrationService
    let model: IntegrationsModel
    let sheet: SignInSheet
    let done: () -> Void

    @Environment(\.scenePhase) private var phase

    func body(content: Content) -> some View {
        content
            .task(id: sheet.showing && phase == .active) {
                guard sheet.showing, phase == .active else { return }
                await model.watchForSignIn(service)
            }
            .onChange(of: model.signedIn(service)) { _, signedIn in
                guard signedIn, sheet.opened else { return }
                sheet.done()
                done()
            }
    }
}

/* ---------- A service's screen ---------- */

/// One service: what it does and *Connect*, or, once it is connected, its
/// settings, the connection and what it brought in. To an owner, whose
/// accounts are connected beside their own.
struct IntegrationView: View {
    let service: IntegrationService
    let workspace: Workspace
    @Binding var path: [Route]

    @Environment(Workspaces.self) private var device
    @Environment(\.openURL) private var openURL
    @Environment(\.scenePhase) private var phase
    @State private var connecting = false
    @State private var question: Question?
    @State private var problem: String?
    /// What a setting was just set to here, until the domain has answered.
    @State private var flipped: Bool?
    @State private var every: Int?
    @State private var busy = false
    @State private var signIn = SignInSheet()

    private var model: IntegrationsModel { workspace.integrations }
    private var mine: IntegrationConnection? { model.mine(service) }

    var body: some View {
        Group {
            if model.lists != nil {
                screen
            } else {
                Asking(phase: model.phase, words: "Asking \(workspace.domain)…") { await model.load() }
            }
        }
        .navigationTitle(service.name)
        .navigationBarTitleDisplayMode(.inline)
        // The name is on the screen, under the logo.
        .toolbar(removing: .title)
        // Asked at once on the way back to the app too.
        .task(id: phase == .active) {
            guard phase == .active else { return }
            await model.load()
            await model.catchUp(service)
            await model.follow(service)
        }
        .task { await workspace.loadDirectory() }
        .sheet(isPresented: $connecting) {
            ConnectSheet(service: service, workspace: workspace)
        }
        .modifier(SigningIn(service: service, model: model, sheet: signIn) {
            // What came while its person was signed out comes in now. One
            // that is being connected has its folder to choose first.
            if mine?.folder != nil { check() }
        })
        .asking($question)
        .refusal($problem)
        .refusal($signIn.problem)
    }

    private var screen: some View {
        List {
            head
            if let mine, IntegrationStage.of(mine) == .connected {
                trouble(mine)
                settings(mine)
                connection(mine)
                recent(mine)
                others
                leave(mine)
            } else {
                others
                about
                if let mine { leave(mine) }
            }
        }
        .refreshable {
            await model.load()
            await model.catchUp(service)
        }
    }

    private var head: some View {
        Section {
            VStack(spacing: 6) {
                IntegrationLogo(service: service, size: 64)
                    .padding(.bottom, 6)
                Text(service.name)
                    .font(.title2.weight(.bold))
                    .foregroundStyle(Theme.text1)
                    .accessibilityAddTraits(.isHeader)
                Text(mine == nil ? service.does : service.about)
                    .font(.subheadline)
                    .foregroundStyle(Theme.text2)
                    .multilineTextAlignment(.center)
                IntegrationBadge(connection: mine)
                if IntegrationStage.of(mine) != .connected {
                    MainButton(title: mine == nil ? "Connect" : "Continue") { connecting = true }
                        .padding(.top, 12)
                        .accessibilityIdentifier("integration-connect")
                }
            }
            .frame(maxWidth: .infinity)
            .listRowInsets(EdgeInsets())
            .listRowBackground(Color.clear)
        }
    }

    /* ---------- Before it is connected ---------- */

    @ViewBuilder private var about: some View {
        Section {
            ForEach(service.features, id: \.title) { feature in
                Label {
                    VStack(alignment: .leading, spacing: 2) {
                        Text(feature.title)
                            .foregroundStyle(Theme.text1)
                        Hint(feature.text)
                    }
                } icon: {
                    Image(systemName: Self.symbol(feature.icon))
                }
                .padding(.vertical, 2)
            }
        }
        Section {
            Button {
                if let url = URL(string: service.website.url) { openURL(url) }
            } label: {
                LabeledContent("Website") {
                    HStack(spacing: 6) {
                        Text(service.website.label)
                        Image(systemName: "arrow.up.right.square")
                            .imageScale(.small)
                    }
                    .foregroundStyle(Theme.text2)
                }
                .foregroundStyle(Theme.text1)
            }
            VStack(alignment: .leading, spacing: 2) {
                Text("You need")
                Hint(service.needs)
            }
            VStack(alignment: .leading, spacing: 2) {
                Text("What it can do")
                Hint(service.may)
            }
        }
    }

    private static func symbol(_ icon: IntegrationService.Icon) -> String {
        switch icon {
        case .list: return "list.bullet"
        case .folder: return "folder"
        case .lock: return "lock"
        case .wait: return "clock"
        }
    }

    /* ---------- Connected ---------- */

    /// Why nothing arrives, and what puts it right.
    @ViewBuilder private func trouble(_ mine: IntegrationConnection) -> some View {
        if let words = IntegrationWords.trouble(service, mine) {
            Section {
                Trouble(title: words.title, text: words.text)
                    .accessibilityIdentifier("integration-trouble")
                Button(words.button) {
                    switch IntegrationTrouble.of(mine) {
                    case .key: open(.key)
                    case .signin: signIn.open(service, model)
                    case .down: check()
                    case .secret: open(.webhook)
                    case .folder, .full, nil: open(.folder)
                    }
                }
                .disabled(signIn.busy || model.checking(service))
                .accessibilityIdentifier("integration-fix")
            }
        }
    }

    @ViewBuilder private func settings(_ mine: IntegrationConnection) -> some View {
        Section {
            NavigationLink(value: Route.integration(service.id, .folder)) {
                LabeledContent("Folder") {
                    VStack(alignment: .trailing, spacing: 2) {
                        if let folder = folder(mine), let status = workspace.status {
                            Text(IntegrationFolders.words(folder))
                            Hint(IntegrationFolders.whoOpens(folder, in: status))
                        } else {
                            Text("Choose a folder")
                            Hint("You can’t open it here.")
                        }
                    }
                    .multilineTextAlignment(.trailing)
                }
            }
            .accessibilityIdentifier("integration-folder")
            Toggle(service.extra.label, isOn: Binding(get: { flipped ?? mine.has(service.extra) }, set: { flip(to: $0) }))
                .disabled(busy)
                .accessibilityIdentifier("integration-\(service.extra.what.rawValue)")
        } header: {
            Text("Settings")
        } footer: {
            Text(service.extra.hint)
        }
        let trouble = IntegrationTrouble.of(mine)
        let shut = trouble == .signin || trouble == .key
        if let checks = mine.checks {
            Section {
                Picker(IntegrationWords.checkLabel, selection: Binding(get: { every ?? checks.every }, set: { ask(every: $0) })) {
                    ForEach(IntegrationWords.everyChoices, id: \.self) { Text(IntegrationWords.every($0)).tag($0) }
                }
                .disabled(busy)
                .accessibilityIdentifier("integration-every")
                Button { check() } label: {
                    HStack {
                        Text(model.checking(service) ? "Checking…" : "Check now")
                        if model.checking(service) {
                            Spacer()
                            ProgressView()
                        }
                    }
                }
                .disabled(model.checking(service) || shut || folder(mine) == nil)
                .accessibilityIdentifier("integration-check")
            } footer: {
                Text(IntegrationWords.checked(checks))
                    .accessibilityIdentifier("integration-checked")
            }
        }
        if service.limits {
            Section {
                NavigationLink(value: Route.integration(service.id, .only)) {
                    LabeledContent(IntegrationWords.onlyLabel(service), value: IntegrationWords.only(mine.only))
                }
                .disabled(shut)
                .accessibilityIdentifier("integration-only")
            } footer: {
                Text(IntegrationWords.onlyHint(service, mine))
            }
        }
    }

    /// Where its notes go, while its person can open that here.
    private func folder(_ mine: IntegrationConnection) -> String? {
        guard IntegrationTrouble.of(mine) != .folder, let status = workspace.status else { return nil }
        return mine.folder.flatMap { IntegrationFolders.path(of: $0, in: status) }
    }

    private func flip(to on: Bool) {
        flipped = on
        change(.extra(service.extra.what, on))
    }

    private func ask(every minutes: Int) {
        every = minutes
        change(.every(minutes))
    }

    private func change(_ what: IntegrationChange) {
        busy = true
        Task {
            problem = await refused { try await model.change(service, what) }
            flipped = nil
            every = nil
            busy = false
        }
    }

    /// *Check now*.
    private func check() {
        guard let before = mine else { return }
        Task {
            problem = await refused {
                guard let after = try await model.check(service), IntegrationWords.unanswered(before, after) else { return }
                throw DoklinError(IntegrationWords.unanswered(service))
            }
        }
    }

    private func connection(_ mine: IntegrationConnection) -> some View {
        let account = LabeledContent("Account", value: [mine.account.name, mine.account.email].first { !$0.isEmpty } ?? "Yours")
        return Section("Connection") {
            if mine.signedInTo {
                account
                    .accessibilityElement(children: .combine)
                    .accessibilityIdentifier("integration-account")
                if let better = service.key?.better {
                    NavigationLink(value: Route.integration(service.id, .key)) {
                        VStack(alignment: .leading, spacing: 2) {
                            Text(IntegrationWords.keyInstead)
                            Hint(better)
                        }
                    }
                    .accessibilityIdentifier("integration-use-key")
                }
            } else {
                NavigationLink(value: Route.integration(service.id, .key)) { account }
                    .accessibilityIdentifier("integration-account")
                if service.webhook != nil {
                    NavigationLink(value: Route.integration(service.id, .webhook)) {
                        LabeledContent("Webhook", value: mine.heardAt.map { IntegrationWords.row($0) } ?? "")
                    }
                    .accessibilityIdentifier("integration-webhook")
                } else {
                    VStack(alignment: .leading, spacing: 2) {
                        Text("Webhook")
                        Hint(IntegrationWords.made(service, mine))
                    }
                    .accessibilityElement(children: .combine)
                    .accessibilityIdentifier("integration-webhook")
                }
            }
        }
    }

    private func recent(_ mine: IntegrationConnection) -> some View {
        let dates = HistoryDates()
        return Section("Recent meetings") {
            if mine.recent.isEmpty {
                Hint(IntegrationWords.none(service, mine))
            }
            ForEach(Array(mine.recent.enumerated()), id: \.offset) { _, item in
                let words = IntegrationWords.item(item)
                let sub = [IntegrationWords.row(item.at, dates: dates), words.note].compactMap { $0 }.joined(separator: " · ")
                if let note = item.note {
                    Button { note.open(in: workspace, on: device, over: $path) } label: {
                        HStack {
                            meeting(words.title, sub, ink: Theme.text1)
                            Spacer(minLength: 8)
                            Image(systemName: "chevron.right")
                                .font(.footnote.weight(.semibold))
                                .foregroundStyle(Theme.text3)
                                .accessibilityHidden(true)
                        }
                    }
                    .accessibilityIdentifier("integration-item")
                } else {
                    meeting(words.title, sub, ink: Theme.text2)
                        .accessibilityElement(children: .combine)
                        .accessibilityIdentifier("integration-item")
                }
            }
        }
    }

    private func meeting(_ title: String, _ sub: String, ink: Color) -> some View {
        VStack(alignment: .leading, spacing: 2) {
            Text(title)
                .foregroundStyle(ink)
                .multilineTextAlignment(.leading)
            Hint(sub)
        }
    }

    private func open(_ part: IntegrationPart) {
        path.append(.integration(service.id, part))
    }

    private func leave(_ mine: IntegrationConnection) -> some View {
        Section {
            Button("Disconnect", role: .destructive) {
                question = Question(
                    "Disconnect \(service.name)?",
                    IntegrationWords.leave(service, how: mine.how, workspace.name),
                    button: "Disconnect"
                ) { await disconnect(nil) }
            }
            .disabled(busy)
            .accessibilityIdentifier("integration-disconnect")
        } footer: {
            Text(mine.signedInTo ? "The notes stay. \(workspace.name) signs out of \(service.name)." : "The notes stay. The key is deleted.")
        }
    }

    private func disconnect(_ member: String?) async {
        busy = true
        problem = await refused { try await model.disconnect(service, member: member) }
        busy = false
    }

    /* ---------- Other people's, to an owner ---------- */

    @ViewBuilder private var others: some View {
        let others = model.others(service)
        if !others.isEmpty {
            Section {
                ForEach(others) { other in
                    let name = workspace.directory.first { $0.id == other.member }?.name ?? "Somebody"
                    HStack {
                        VStack(alignment: .leading, spacing: 2) {
                            Text(name)
                                .foregroundStyle(Theme.text1)
                            Hint(folder(of: other))
                        }
                        .accessibilityElement(children: .combine)
                        .accessibilityIdentifier("integration-other-\(name)")
                        Spacer(minLength: 8)
                        Button("Disconnect", role: .destructive) {
                            question = Question(
                                "Disconnect \(IntegrationWords.whose(name)) \(service.name)?",
                                "Their meetings stop arriving. The notes stay.",
                                button: "Disconnect"
                            ) { await disconnect(other.member) }
                        }
                        .buttonStyle(.borderless)
                        .disabled(busy)
                    }
                }
            } header: {
                Text("Connected by others in \(workspace.name)")
            } footer: {
                Text("Everybody connects their own \(service.name). As an owner you can disconnect anyone’s; the notes stay.")
            }
        }
    }

    private func folder(of other: OthersConnection) -> String {
        if other.hidden == true { return "A folder you can’t open" }
        guard let folder = other.folder else { return "No folder chosen yet" }
        guard let status = workspace.status, let path = IntegrationFolders.path(of: folder, in: status) else { return "A folder that isn’t here" }
        return IntegrationFolders.words(path)
    }
}

/* ---------- Connecting, a step at a time ---------- */

/// The account, the folder, and for a service whose key makes none, the
/// webhook, each a screen. It opens at the step the connection waits on, and
/// closes by itself when the last is done. What is done stays done: closed
/// early, *Continue* comes back to it.
private struct ConnectSheet: View {
    enum Step: Hashable { case folder, webhook }

    let service: IntegrationService
    let workspace: Workspace

    @Environment(\.dismiss) private var dismiss
    @State private var steps: [Step]
    /// The way to the account that the first step shows.
    @State private var byKey: Bool

    init(service: IntegrationService, workspace: Workspace) {
        self.service = service
        self.workspace = workspace
        _byKey = State(initialValue: workspace.integrations.mine(service).map { !$0.signedInTo } ?? (service.signIn == nil))
        switch IntegrationStage.of(workspace.integrations.mine(service)) {
        case .account: _steps = State(initialValue: [])
        case .folder: _steps = State(initialValue: [.folder])
        case .webhook, .connected: _steps = State(initialValue: [.folder, .webhook])
        }
    }

    private var stage: IntegrationStage { .of(workspace.integrations.mine(service)) }

    var body: some View {
        NavigationStack(path: $steps) {
            Group {
                if byKey, let key = service.key {
                    KeyStep(service: service, where: key, workspace: workspace, signInInstead: service.signIn == nil ? nil : { byKey = false }) { steps = [.folder] }
                } else {
                    SignInStep(service: service, workspace: workspace, keyInstead: { byKey = true }) { steps = [.folder] }
                }
            }
            .navigationTitle("Connect \(service.name)")
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .cancellationAction) {
                    Button("Cancel") { dismiss() }
                }
            }
            .navigationDestination(for: Step.self) { step in
                Group {
                    switch step {
                    case .folder:
                        // The last step where there is no webhook to add: the
                        // sheet closes on it.
                        FolderStep(service: service, workspace: workspace) { if service.webhook != nil { steps = [.folder, .webhook] } }
                    case .webhook:
                        if let webhook = service.webhook { WebhookStep(service: service, webhook: webhook, workspace: workspace) }
                    }
                }
                .navigationTitle("Connect \(service.name)")
                .navigationBarTitleDisplayMode(.inline)
                .toolbar {
                    ToolbarItem(placement: .topBarTrailing) {
                        Button("Close") { dismiss() }
                    }
                }
            }
        }
        .onChange(of: stage) { _, now in
            if now == .connected { dismiss() }
        }
    }
}

/// "Step 1 of 2 · Sign in".
private func stepWords(_ step: Int, _ service: IntegrationService, _ what: String) -> String {
    "Step \(step) of \(service.webhook == nil ? 2 : 3) · \(what)"
}

/// Signing in to the service, on its own page.
private struct SignInStep: View {
    let service: IntegrationService
    let workspace: Workspace
    let keyInstead: () -> Void
    let next: () -> Void

    @State private var sheet = SignInSheet()

    /// The account signed in to before: it stays.
    private var account: IntegrationAccount? {
        workspace.integrations.signedIn(service) ? workspace.integrations.mine(service)?.account : nil
    }

    var body: some View {
        Form {
            Section {
                if let account {
                    Label(IntegrationWords.account(service, account), systemImage: "checkmark.circle.fill")
                } else {
                    Text(IntegrationWords.signInHint(service, workspace.name))
                        .foregroundStyle(Theme.text1)
                }
            } header: {
                Text(stepWords(1, service, "Sign in"))
            } footer: {
                if let problem = sheet.problem {
                    Text(problem)
                        .foregroundStyle(Theme.errorInk)
                        .accessibilityIdentifier("integration-problem")
                }
            }
            Section {
                Group {
                    if account == nil {
                        MainButton(title: "Sign in to \(service.name)", busy: sheet.busy) { sheet.open(service, workspace.integrations) }
                            .accessibilityIdentifier("integration-sign-in")
                    } else {
                        MainButton(title: "Continue", act: next)
                            .accessibilityIdentifier("integration-signed-in")
                    }
                }
                .listRowInsets(EdgeInsets())
                .listRowBackground(Color.clear)
            }
            if let better = service.key?.better {
                Section {
                    Button(IntegrationWords.keyInstead, action: keyInstead)
                        .accessibilityIdentifier("integration-way-key")
                } footer: {
                    Text(better)
                }
            }
        }
        .modifier(SigningIn(service: service, model: workspace.integrations, sheet: sheet, done: next))
    }
}

/// The API key, pasted.
private struct KeyFields: View {
    let service: IntegrationService
    let `where`: IntegrationService.Key
    @Binding var key: String
    let submit: () -> Void

    var body: some View {
        SiteButton(title: "Get your key from \(service.name)", url: `where`.url)
            .accessibilityIdentifier("integration-get-key")
        PasteField("Paste it here", text: $key, secret: true, id: "integration-key", submit: submit)
    }
}

/// Under them: what was wrong with it, or where to find it and what is done
/// with it.
private struct KeyFooter: View {
    let `where`: IntegrationService.Key
    let workspace: Workspace
    let problem: String?

    var body: some View {
        if let problem {
            Text(problem)
                .foregroundStyle(Theme.errorInk)
                .accessibilityIdentifier("integration-problem")
        } else {
            Text("\(`where`.where) \(IntegrationWords.keyKept(workspace.name))")
        }
    }
}

private struct KeyStep: View {
    let service: IntegrationService
    let `where`: IntegrationService.Key
    let workspace: Workspace
    /// Nil where a key is the one way.
    let signInInstead: (() -> Void)?
    let next: () -> Void

    @State private var key = ""
    @State private var problem: String?
    @State private var busy = false

    /// The account a key given before is for: it stays unless another is
    /// pasted.
    private var account: IntegrationAccount? {
        guard let mine = workspace.integrations.mine(service), !mine.signedInTo, mine.trouble != "key" else { return nil }
        return mine.account
    }

    var body: some View {
        Form {
            if let account {
                Section {
                    Label(IntegrationWords.account(service, account), systemImage: "checkmark.circle.fill")
                }
            }
            if let better = `where`.better { Section { Text(better) } }
            Section {
                KeyFields(service: service, where: `where`, key: $key, submit: save)
            } header: {
                Text(stepWords(1, service, "API key"))
            } footer: {
                KeyFooter(where: `where`, workspace: workspace, problem: problem)
            }
            Section {
                MainButton(title: busy ? "Asking \(service.name)…" : "Continue", busy: busy, act: save)
                    .disabled(key.isBlank && account == nil)
                    .listRowInsets(EdgeInsets())
                    .listRowBackground(Color.clear)
                    .accessibilityIdentifier("integration-key-save")
            }
            if let signInInstead {
                Section {
                    Button(IntegrationWords.signInInstead(service), action: signInInstead)
                        .disabled(busy)
                        .accessibilityIdentifier("integration-way-signin")
                }
            }
        }
        // What was said of the key before is not said of this one.
        .onChange(of: key) { problem = nil }
        .interactiveDismissDisabled(busy)
    }

    private func save() {
        guard !busy else { return }
        if key.isBlank {
            if account != nil { next() }
            return
        }
        busy = true
        Task {
            problem = await refused { try await workspace.integrations.key(service, key) }
            busy = false
            if problem == nil {
                key = ""
                next()
            }
        }
    }
}

/// The folder, and what else comes into it.
private struct FolderStep: View {
    let service: IntegrationService
    let workspace: Workspace
    let next: () -> Void

    @State private var folder: String?
    @State private var extra: Bool
    @State private var folders: [String] = []
    @State private var problem: String?
    @State private var busy = false
    @State private var picking = false

    init(service: IntegrationService, workspace: Workspace, next: @escaping () -> Void) {
        self.service = service
        self.workspace = workspace
        self.next = next
        let mine = workspace.integrations.mine(service)
        _extra = State(initialValue: mine?.has(service.extra) ?? false)
        _folder = State(initialValue: workspace.status.flatMap { status in
            mine?.folder.flatMap { IntegrationFolders.path(of: $0, in: status) } ?? IntegrationFolders.offered(service.folder, in: status)
        })
    }

    /// How many folders stand here to tick; the rest are found.
    private static let few = 3

    /// The first of what the finder offers, with the one chosen among them.
    private func choices(_ status: CloudStatus) -> [IntegrationFolderChoice] {
        let all = IntegrationFolders.choices(folders, name: service.folder, typed: "", in: status)
        let first = Array(all.prefix(Self.few))
        guard let folder, !first.contains(where: { $0.path == folder }) else { return first }
        let chosen = all.first { $0.path == folder } ?? IntegrationFolderChoice(path: folder, fresh: true)
        return [chosen] + first.prefix(Self.few - 1)
    }

    var body: some View {
        Form {
            if let status = workspace.status {
                Section {
                    ForEach(choices(status)) { choice in
                        FolderRow(choice: choice, status: status, chosen: choice.path == folder, id: "integration") { folder = choice.path }
                    }
                    Button("Another folder…") { picking = true }
                        .accessibilityIdentifier("integration-folder-other")
                } header: {
                    Text(stepWords(2, service, "Folder"))
                } footer: {
                    Text(IntegrationWords.folderHint)
                }
            }
            Section {
                Toggle(service.extra.label, isOn: $extra)
                    .accessibilityIdentifier("integration-\(service.extra.what.rawValue)")
            } footer: {
                Text(service.extra.hint)
            }
            Section {
                MainButton(title: "Continue", busy: busy, act: save)
                    .disabled(folder == nil)
                    .listRowInsets(EdgeInsets())
                    .listRowBackground(Color.clear)
                    .accessibilityIdentifier("integration-folder-save")
            } footer: {
                if let problem {
                    Text(problem)
                        .foregroundStyle(Theme.errorInk)
                        .accessibilityIdentifier("integration-problem")
                }
            }
        }
        .onAppear { folders = workspace.files.everyFolder() }
        .interactiveDismissDisabled(busy)
        .sheet(isPresented: $picking) {
            NavigationStack {
                FolderFinder(name: service.folder, workspace: workspace, chosen: folder, id: "integration") { path in
                    folder = path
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
        guard !busy, let status = workspace.status, let to = folder.flatMap({ IntegrationFolders.folder(at: $0, in: status) }) else { return }
        busy = true
        Task {
            problem = await refused { try await workspace.integrations.change(service, .folder(to), .extra(service.extra.what, extra)) }
            busy = false
            if problem == nil { next() }
        }
    }
}

/// What the service is given to call the domain by, and its first call,
/// which this screen waits for.
private struct WebhookStep: View {
    let service: IntegrationService
    let webhook: IntegrationService.Webhook
    let workspace: Workspace

    @Environment(\.scenePhase) private var phase

    private var unsigned: Bool { workspace.integrations.mine(service)?.unsigned == true }

    var body: some View {
        Form {
            Section {
                SiteButton(title: "Open \(IntegrationWords.whose(service.name)) webhook page", url: webhook.url)
                    .accessibilityIdentifier("integration-open-webhook")
                WebhookFields(service: service, workspace: workspace)
            } header: {
                Text(stepWords(3, service, "Webhook"))
            } footer: {
                Text("On that page, paste these two, tick \(webhook.events.joined(separator: " and ")), save, then press **Send Test Event**.")
            }
            Section {
                HStack(spacing: 12) {
                    if !unsigned { ProgressView() }
                    VStack(alignment: .leading, spacing: 2) {
                        Text(unsigned ? "\(service.name) called, signed with another secret." : "Waiting for \(IntegrationWords.whose(service.name)) test…")
                            .foregroundStyle(unsigned ? Theme.warnInk : Theme.text1)
                        Hint(
                            unsigned
                                ? "Copy the signing secret above into the webhook again, save, and send the test once more."
                                : "This screen moves on by itself."
                        )
                    }
                }
                .accessibilityElement(children: .combine)
                .accessibilityIdentifier("integration-waiting")
            }
        }
        // Asked at once on the way back from the service's own page.
        .task(id: phase) {
            if phase == .active { await workspace.integrations.watchForCall(service) }
        }
    }
}

/// The webhook's address and its signing secret, each to copy.
private struct WebhookFields: View {
    let service: IntegrationService
    let workspace: Workspace

    @State private var webhook: IntegrationWebhook?
    @State private var problem: String?
    @State private var copied: String?

    var body: some View {
        if let problem {
            Text(problem)
                .foregroundStyle(Theme.errorInk)
        } else {
            // Asked for by one row, for both.
            field("Webhook URL", webhook?.url, id: "integration-url")
                .task {
                    problem = await refused { webhook = try await workspace.integrations.webhook(service) }
                }
            field("Signing secret", webhook?.secret, id: "integration-secret")
        }
    }

    private func field(_ title: String, _ value: String?, id: String) -> some View {
        HStack {
            VStack(alignment: .leading, spacing: 2) {
                Text(title)
                    .foregroundStyle(Theme.text1)
                Text(value ?? " ")
                    .font(.system(.caption, design: .monospaced))
                    .foregroundStyle(Theme.text3)
                    .lineLimit(1)
                    .truncationMode(.middle)
            }
            .accessibilityElement(children: .combine)
            .accessibilityIdentifier(id)
            Spacer(minLength: 8)
            Button(copied == title ? "Copied ✓" : "Copy") {
                UIPasteboard.general.string = value
                copied = title
                Task {
                    try? await Task.sleep(nanoseconds: 1_600_000_000)
                    if copied == title { copied = nil }
                }
            }
            .buttonStyle(.borderless)
            .disabled(value == nil)
            .accessibilityLabel("Copy \(title)")
        }
    }
}

/* ---------- What a connected service's rows lead to ---------- */

/// Another folder for what arrives from now on.
struct IntegrationFolderView: View {
    let service: IntegrationService
    let workspace: Workspace

    @Environment(\.dismiss) private var dismiss
    @State private var problem: String?
    @State private var busy = false

    private var chosen: String? {
        guard let status = workspace.status else { return nil }
        return workspace.integrations.mine(service)?.folder.flatMap { IntegrationFolders.path(of: $0, in: status) }
    }

    var body: some View {
        FolderFinder(name: service.folder, workspace: workspace, chosen: chosen, id: "integration", choose: choose)
            .disabled(busy)
            .refusal($problem)
    }

    private func choose(_ path: String) {
        guard let status = workspace.status, let folder = IntegrationFolders.folder(at: path, in: status) else { return }
        busy = true
        Task {
            problem = await refused { try await workspace.integrations.change(service, .folder(folder)) }
            busy = false
            if problem == nil { dismiss() }
        }
    }
}

/// The folders this person has at the service, to limit what comes in to
/// some of them.
struct IntegrationOnlyView: View {
    let service: IntegrationService
    let workspace: Workspace

    @State private var there: [OutsideFolder]?
    @State private var asking: LoadPhase = .loading
    @State private var problem: String?
    @State private var busy = false

    private var only: [OutsideFolder] { workspace.integrations.mine(service)?.only ?? [] }

    var body: some View {
        Group {
            if let there {
                list(IntegrationWords.onlyChoices(there, only))
            } else {
                Asking(phase: asking, words: "Asking \(service.name)…") { await load() }
            }
        }
        .navigationTitle(IntegrationWords.onlyLabel(service))
        .navigationBarTitleDisplayMode(.inline)
        .task { await load() }
        .refusal($problem)
    }

    private func list(_ choices: [OutsideFolder]) -> some View {
        List {
            Section {
                row(IntegrationWords.onlyAll, id: "all", chosen: only.isEmpty) { change([]) }
            }
            Section {
                ForEach(choices) { one in
                    let chosen = only.contains { $0.id == one.id }
                    row(one.name, id: one.name, chosen: chosen) { change(chosen ? only.filter { $0.id != one.id } : only + [one]) }
                        .disabled(!chosen && IntegrationWords.onlyFull(only))
                }
                if choices.isEmpty { Hint("You have no folders in \(service.name).") }
            } footer: {
                if IntegrationWords.onlyFull(only) { Text(IntegrationWords.onlyFull) }
            }
        }
        .disabled(busy)
    }

    private func row(_ name: String, id: String, chosen: Bool, act: @escaping () -> Void) -> some View {
        Button(action: act) {
            HStack {
                Text(name)
                    .foregroundStyle(Theme.text1)
                    .multilineTextAlignment(.leading)
                Spacer(minLength: 8)
                if chosen {
                    Image(systemName: "checkmark")
                        .fontWeight(.semibold)
                }
            }
        }
        .accessibilityAddTraits(chosen ? .isSelected : [])
        .accessibilityIdentifier("integration-only-\(id)")
    }

    private func load() async {
        asking = .loading
        do {
            there = try await workspace.integrations.folders(service)
        } catch {
            asking = .failed((error as? DoklinError)?.message ?? error.localizedDescription)
        }
    }

    private func change(_ to: [OutsideFolder]) {
        busy = true
        Task {
            problem = await refused { try await workspace.integrations.change(service, .only(to)) }
            busy = false
        }
    }
}

/// The account and a new key for it, or signing in to it instead; for one
/// signed in to, a key to go over to.
struct IntegrationKeyView: View {
    let service: IntegrationService
    let `where`: IntegrationService.Key
    let workspace: Workspace

    /// It had a key when this opened. Going over to the other way closes
    /// this, and says nothing new on it first.
    @State private var keyed: Bool
    @Environment(\.dismiss) private var dismiss
    @State private var key = ""
    @State private var problem: String?
    @State private var busy = false
    @State private var signIn = SignInSheet()

    init(service: IntegrationService, where: IntegrationService.Key, workspace: Workspace) {
        self.service = service
        self.where = `where`
        self.workspace = workspace
        _keyed = State(initialValue: workspace.integrations.mine(service)?.signedInTo == false)
    }

    var body: some View {
        Form {
            if !keyed, let better = `where`.better { Section { Text(better) } }
            if keyed, let account = workspace.integrations.mine(service)?.account {
                Section("Account") {
                    if !account.name.isEmpty { LabeledContent("Name", value: account.name) }
                    if !account.email.isEmpty { LabeledContent("Email", value: account.email) }
                }
            }
            Section {
                KeyFields(service: service, where: `where`, key: $key, submit: save)
                Button(busy ? "Asking \(service.name)…" : "Save", action: save)
                    .disabled(busy || key.isBlank)
                    .accessibilityIdentifier("integration-key-save")
            } header: {
                Text(keyed ? "Update key" : "API key")
            } footer: {
                KeyFooter(where: `where`, workspace: workspace, problem: problem)
            }
            if keyed, service.signIn != nil {
                Section {
                    Button(IntegrationWords.signInInstead(service)) { signIn.open(service, workspace.integrations) }
                        .disabled(busy || signIn.busy)
                        .accessibilityIdentifier("integration-way-signin")
                }
            }
        }
        // What was said of the key before is not said of this one.
        .onChange(of: key) { problem = nil }
        .navigationTitle(keyed ? "Account" : "API key")
        .navigationBarTitleDisplayMode(.inline)
        .modifier(SigningIn(service: service, model: workspace.integrations, sheet: signIn) {
            dismiss()
            // What came since the key stopped comes in now. What gets no
            // answer is the domain's to try again.
            Task { _ = try? await workspace.integrations.check(service) }
        })
        .refusal($signIn.problem)
    }

    private func save() {
        guard !busy, !key.isBlank else { return }
        busy = true
        Task {
            problem = await refused { try await workspace.integrations.key(service, key) }
            busy = false
            if problem == nil { dismiss() }
        }
    }
}

/// What the webhook at the service is filled in with.
struct IntegrationWebhookView: View {
    let service: IntegrationService
    let webhook: IntegrationService.Webhook
    let workspace: Workspace

    var body: some View {
        Form {
            Section {
                WebhookFields(service: service, workspace: workspace)
            } footer: {
                Text("What the webhook in \(service.name) is filled in with. Tick \(webhook.events.joined(separator: " and ")).")
            }
            if let heard = workspace.integrations.mine(service)?.heardAt {
                Section {
                    LabeledContent("Last heard from \(service.name)", value: IntegrationWords.row(heard))
                }
            }
        }
        .navigationTitle("Webhook")
        .navigationBarTitleDisplayMode(.inline)
    }
}

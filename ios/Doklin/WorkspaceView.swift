import DoklinKit
import SwiftUI

/// One workspace, in five tabs: Browse (its tree, the first), Recent (what
/// changed), Drive (the files that are not documents: its places, then a
/// folder's grid), Notifications (what this person was told, its unread
/// count the tab's badge) and Search — each with its own screens pushed over
/// it. A followed link's page opens over Browse, whatever tab was showing,
/// so Back always leads to the tree; a followed link's Drive file opens in
/// the viewer over the Drive tab, its folder under it.
/// What sync needs from this person, what was just done, what they were
/// just told and the Drive's uploads sit in one bar above the tabs; the
/// Drive's questions and its list of uploads rise over any tab (`DriveRaised`).
struct WorkspaceView: View {
    let workspace: Workspace

    @Environment(Workspaces.self) private var device
    @State private var shell = Shell()
    @State private var toaster = Toaster()
    @State private var desk = DriveDesk()

    var body: some View {
        @Bindable var shell = shell
        TabView(selection: $shell.tab) {
            Tab("Browse", systemImage: "folder", value: Shell.Tab.browse) {
                BrowseTab(workspace: workspace, path: $shell.browse)
            }
            Tab("Recent", systemImage: "clock", value: Shell.Tab.recent) {
                NavigationStack(path: $shell.recent) {
                    RecentView(workspace: workspace)
                        .destinations(workspace, path: $shell.recent)
                }
            }
            Tab(DriveWords.drive, systemImage: "externaldrive", value: Shell.Tab.drive) {
                NavigationStack(path: $shell.drive) {
                    DrivePlacesView(workspace: workspace)
                        .destinations(workspace, path: $shell.drive)
                }
                // A followed link's Drive file opens over its folder.
                .modifier(DriveLinkOpening(workspace: workspace, ask: $shell.driveLink))
            }
            Tab("Notifications", systemImage: "bell", value: Shell.Tab.notifications) {
                NavigationStack(path: $shell.notifications) {
                    NotificationsView(workspace: workspace)
                        .destinations(workspace, path: $shell.notifications)
                }
            }
            .badge(NotificationWords.badge(workspace.status?.notifications.unread ?? 0).map { Text($0) })
            Tab(value: Shell.Tab.search, role: .search) {
                NavigationStack(path: $shell.search) {
                    SearchView(workspace: workspace, path: $shell.search)
                        .destinations(workspace, path: $shell.search)
                }
            }
        }
        .tabViewStyle(.sidebarAdaptable)
        .tabBarMinimizeBehavior(.onScrollDown)
        .tabViewBottomAccessory(isEnabled: NeedsYouBar.shows(workspace, device: device, toaster: toaster, shell: shell)) {
            NeedsYouBar(workspace: workspace)
        }
        .animation(.default, value: toaster.shown?.id)
        .modifier(SyncQuestions(workspace: workspace))
        .modifier(DriveRaised(workspace: workspace))
        // Uploads left from an earlier launch show above the tabs at once.
        .task(id: workspace.root) { await workspace.drive.loadUploads() }
        .onChange(of: workspace.left) { _, left in
            if let left { close(left) }
        }
        .onChange(of: workspace.relocated) { _, moved in
            if let moved { follow(moved) }
        }
        // A followed link's page opens over Browse.
        .onChange(of: device.opening, initial: true) { _, opening in
            guard let opening, opening.root == workspace.root else { return }
            device.opened(opening)
            shell.tab = .browse
            shell.browse.removeAll { $0 == .arriving }
            if shell.browse.last != .document(opening.path) { shell.browse.append(.document(opening.path)) }
        }
        // A followed link's Drive file opens in the Drive, whatever tab
        // was showing.
        .onChange(of: device.openingDrive, initial: true) { _, asked in
            guard let asked, asked.root == workspace.root else { return }
            device.opened(asked)
            shell.showDrive()
            shell.driveLink = DriveLinkAsk(space: asked.space, file: asked.file, version: asked.version)
        }
        // …and while it is on its way, its place is held there.
        .onChange(of: device.arrivingPage?.id, initial: true) { _, _ in
            guard let arriving = device.arrivingPage, arriving.root == workspace.root else { return }
            shell.tab = .browse
            if shell.browse.last != .arriving { shell.browse = [.arriving] }
        }
        // What this person was just told, in any workspace on this device:
        // one line that leaves on its own. The list keeps it.
        .onChange(of: device.news, initial: true) { _, news in
            if let news { say(news) }
        }
        // A banner about this workspace, chosen while another was on screen.
        .onChange(of: device.listing, initial: true) { _, listing in
            guard listing == workspace.root else { return }
            device.listed(workspace.root)
            shell.showNotifications()
        }
        // A banner of the phone's about this workspace, chosen: the list,
        // and over it what the notification is about.
        .onChange(of: device.chosen, initial: true) { _, chosen in
            guard let chosen, chosen.root == workspace.root else { return }
            device.took(chosen)
            shell.showNotifications()
            Task { await open(notification: chosen.notification) }
        }
        .sheet(isPresented: $shell.switching) {
            WorkspaceSwitcher(workspace: workspace)
        }
        .sheet(isPresented: $shell.joining) {
            NavigationStack {
                SignInView(canCancel: true)
            }
        }
        // A private library's sheet, asked for from any tab.
        .sheet(item: $shell.library) { sheet in
            switch sheet {
            case .new: NewLibrarySheet(workspace: workspace)
            case .people(let id): LibraryPeopleSheet(workspace: workspace, id: id)
            }
        }
        // Outermost, so everything above — the bar over the tabs, the
        // questions, the sheets — finds them.
        .environment(toaster)
        .environment(shell)
        .environment(desk)
    }

    /// Say what is new. One notification is its own sentence, with the way
    /// to what it is about; more are one line, with the way to the list. In
    /// another workspace on this device, the line names it and leads there.
    private func say(_ news: News) {
        device.said(news)
        guard news.root == workspace.root else {
            guard let other = device.statuses.first(where: { $0.root == news.root }) else { return }
            toaster.show(
                NotificationWords.banner(news.items, workspace: other.name), tone: .info,
                action: .init(label: "Show") { device.showNotifications(in: news.root) }, fades: true
            )
            return
        }
        if news.items.count > NotificationWords.each {
            toaster.show(
                NotificationWords.banner(news.items), tone: .info,
                action: .init(label: "Show") { shell.showNotifications() }, fades: true
            )
        } else if let item = news.items.first {
            toaster.show(
                NotificationWords.banner(news.items), tone: .info,
                action: .init(label: "Open") {
                    Task { try? await workspace.readNotifications([item.id]) }
                    shell.open(item, in: workspace, on: device.kind, toaster: toaster)
                },
                fades: true
            )
        }
    }

    /// Open what a chosen banner is about, as its row in the list does, read
    /// from then on. A banner can be chosen before sync has brought what it
    /// is about: the list shows meanwhile, the domain has just been asked
    /// (`Workspaces.chose`), and it opens once it is here, unless the
    /// person has gone somewhere else by then. A private library left with
    /// nobody never comes, a Drive file is never on this iPhone, and an
    /// integration or an agent's webhook is no file, so nothing is waited
    /// for. What is further back than the list's newest pages stays a row in
    /// the list.
    private func open(notification id: String) async {
        var item = await workspace.notification(id)
        if let found = item, found.path == nil, found.kind != .unowned, found.kind != .integration, found.kind != .webhook, found.drive == nil {
            _ = await device.synced(workspace.root, within: Workspaces.arrivalWait)
            item = await workspace.notification(id) ?? found
        }
        guard let item, shell.tab == .notifications, shell.notifications.isEmpty else { return }
        Task { try? await workspace.readNotifications([item.id]) }
        shell.open(item, in: workspace, on: device.kind, toaster: toaster)
    }

    /// Something shared left this iPhone: every screen of it or inside it
    /// closes, as a Mac closes its tabs. The rest stay.
    private func close(_ left: ShareLeft) {
        shell.close { route in
            switch route {
            case .document(let file), .made(let file), .match(let file, _, _):
                return left.holds(shell.now(file))
            case .board(let dir), .history(.note(let dir)):
                return left.holds(dir)
            case .history(.version(let opened)):
                return left.holds(opened.path) || (workspace.relative(opened.store).map(left.holds) ?? false)
            case .history(.moment(let store, _)):
                return workspace.relative(store).map(left.holds) ?? false
            default:
                return false
            }
        }
    }

    /// Something shared is somewhere else on this iPhone now, or called
    /// something else: a board and its history are asked for where it is. A document on
    /// screen follows by itself, under the screen it was opened in
    /// (`DocumentView`).
    private func follow(_ moved: SharesMoved) {
        shell.rewrite { route in
            switch route {
            case .board(let dir):
                return moved.now(dir).map { .board($0) }
            case .history(.note(let note)):
                return moved.now(note).map { .history(.note($0)) }
            case .history(.version(let opened)):
                return opened.following(moved, in: workspace).map { .history(.version($0)) }
            case .history(.moment(let store, let moment)):
                return workspace.store(store, after: moved).map { .history(.moment(store: $0, moment)) }
            default:
                return nil
            }
        }
    }
}

extension View {
    /// Every screen a tab can push, over the tab's own path.
    func destinations(_ workspace: Workspace, path: Binding<[Route]>) -> some View {
        navigationDestination(for: Route.self) { route in
            RouteView(route: route, workspace: workspace, path: path)
        }
    }
}

/// The screen a route leads to.
struct RouteView: View {
    let route: Route
    let workspace: Workspace
    @Binding var path: [Route]

    var body: some View {
        switch route {
        case .document(let file):
            DocumentView(workspace: workspace, path: file, route: $path)
        case .board(let dir):
            BoardView(workspace: workspace, dir: dir, route: $path)
                .id(dir)
        case .made(let file):
            DocumentView(workspace: workspace, path: file, route: $path, naming: true)
        case .match(let file, let query, let line):
            DocumentView(workspace: workspace, path: file, route: $path, find: query, line: line)
        case .arriving:
            ArrivingView(workspace: workspace)
        case .settings:
            SettingsView(workspace: workspace, path: $path)
        case .history(let place):
            HistoryScreen(place: place, workspace: workspace, route: $path)
        case .people:
            PeopleView(workspace: workspace, path: $path)
        case .devices(let person):
            DevicesView(workspace: workspace, of: person)
        case .agents(let person):
            AgentsView(workspace: workspace, of: person, path: $path)
        case .agent(let agent):
            AgentView(ref: agent, workspace: workspace)
        case .integrations:
            IntegrationsView(workspace: workspace)
        case .integration(let id, let part):
            if let service = IntegrationService.named(id) {
                switch part {
                case nil: IntegrationView(service: service, workspace: workspace, path: $path)
                case .folder: IntegrationFolderView(service: service, workspace: workspace)
                case .only: IntegrationOnlyView(service: service, workspace: workspace)
                case .key: if let key = service.key { IntegrationKeyView(service: service, where: key, workspace: workspace) }
                case .webhook: if let webhook = service.webhook { IntegrationWebhookView(service: service, webhook: webhook, workspace: workspace) }
                }
            }
        case .webhook(let agent, let part):
            switch part {
            case nil: WebhookView(agent: agent, workspace: workspace, path: $path)
            case .folder(let folder): WebhookFolderView(agent: agent, workspace: workspace, at: folder)
            case .addFolder: WebhookAddFolderView(agent: agent, workspace: workspace)
            case .recent: WebhookCallsView(agent: agent, workspace: workspace, path: $path)
            case .key: WebhookKeyView(agent: agent, workspace: workspace)
            case .login: WebhookLoginView(agent: agent, workspace: workspace)
            }
        case .hereNow:
            HereNowView(workspace: workspace)
        case .publishedPages:
            PublishedPagesView(workspace: workspace, route: $path)
        case .tags:
            TagsView(workspace: workspace)
        case .worker:
            WorkerUpdateView(workspace: workspace)
        case .usage:
            UsageView(workspace: workspace)
        case .driveStorage:
            DriveStorageView(workspace: workspace)
        case .drive(let spot):
            DriveSpotView(spot: spot, workspace: workspace)
        }
    }
}

/// A followed link's page, not on this iPhone yet: it opens here by itself
/// when sync brings it, or says why it never came.
struct ArrivingView: View {
    let workspace: Workspace

    @Environment(Workspaces.self) private var device
    @Environment(Shell.self) private var shell

    var body: some View {
        VStack(spacing: 14) {
            if let problem = device.arrivingPage?.problem {
                Image(systemName: "questionmark.folder")
                    .font(.largeTitle)
                    .foregroundStyle(Theme.text3)
                Text("Can't open that link")
                    .font(.title3.weight(.semibold))
                Text(problem)
                    .font(.body)
                    .foregroundStyle(Theme.text2)
                    .multilineTextAlignment(.center)
                    .accessibilityIdentifier("arriving-problem")
                Button("Back to Browse") {
                    device.dismissArriving()
                    shell.browse = []
                }
                .buttonStyle(.glass)
                .padding(.top, 6)
            } else {
                ProgressView()
                    .controlSize(.large)
                Text("Getting it from \(workspace.domain)")
                    .font(.title3.weight(.semibold))
                    .multilineTextAlignment(.center)
                Text("This document hasn't reached this \(device.kind) yet. It opens here by itself as soon as it does.")
                    .font(.body)
                    .foregroundStyle(Theme.text2)
                    .multilineTextAlignment(.center)
                    .accessibilityIdentifier("arriving")
                SyncQuietLine(workspace: workspace)
                    .padding(.top, 4)
            }
        }
        .padding(32)
        .frame(maxWidth: 460)
        .frame(maxWidth: .infinity, maxHeight: .infinity)
        .background(Theme.sheet)
        .navigationBarTitleDisplayMode(.inline)
        .onDisappear {
            // Gone back before it came: nothing is waited for any more.
            if shell.browse.last != .arriving { device.dismissArriving() }
        }
    }
}

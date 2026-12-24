import DoklinKit
import SwiftUI

/// Notifications: what was shared with this person and where they were
/// mentioned, newest first, with a dot on what they have not read. A row
/// opens what it is about and is read from then on.
struct NotificationsView: View {
    let workspace: Workspace

    @Environment(Workspaces.self) private var device
    @Environment(Shell.self) private var shell
    @Environment(Toaster.self) private var toaster
    @Environment(Alerts.self) private var alerts
    @State private var model: NotificationsModel
    /// *Show banners*, as the engine last said.
    @State private var banners = true

    init(workspace: Workspace) {
        self.workspace = workspace
        _model = State(initialValue: NotificationsModel(workspace: workspace))
    }

    private var unread: CloudUnread? { workspace.status?.notifications }

    var body: some View {
        List {
            if alerts.permission == .unasked {
                Section {
                    Button {
                        Task { await alerts.ask() }
                    } label: {
                        Label {
                            VStack(alignment: .leading, spacing: 3) {
                                Text(PushWords.ask(tells: tells))
                                Text(PushWords.askHint(tells: tells, device: device.kind))
                                    .font(.footnote)
                                    .foregroundStyle(Theme.text2)
                                    .multilineTextAlignment(.leading)
                            }
                        } icon: {
                            Image(systemName: tells ? "bell.badge" : "app.badge")
                        }
                    }
                    .accessibilityIdentifier("notifications-ask")
                }
            }
            if let error = model.error {
                Section {
                    VStack(alignment: .leading, spacing: 8) {
                        Text(error)
                            .font(.footnote)
                            .foregroundStyle(Theme.errorInk)
                            .accessibilityIdentifier("notifications-error")
                        Button("Try again") {
                            Task { await model.load() }
                        }
                        .font(.footnote.weight(.semibold))
                    }
                }
            }
            Section {
                ForEach(model.items ?? []) { item in
                    Button {
                        model.chose(item)
                        shell.open(item, in: workspace, on: device.kind, toaster: toaster)
                    } label: {
                        NotificationRow(item: item)
                    }
                    .buttonStyle(.plain)
                    .accessibilityIdentifier("notification-\(item.kind.rawValue)")
                }
                if model.next != nil {
                    Button(model.busy == .older ? "Loading…" : "Show older") {
                        Task { await model.older() }
                    }
                    .disabled(model.busy == .older)
                    .accessibilityIdentifier("notifications-older")
                }
            }
        }
        .listStyle(.plain)
        .overlay { emptiness }
        .navigationTitle("Notifications")
        .navigationBarTitleDisplayMode(.large)
        .toolbar {
            ToolbarItem(placement: .primaryAction) {
                Button("Mark all as read") {
                    Task { await model.markAll() }
                }
                .disabled((unread?.unread ?? 0) == 0 || model.busy == .all)
                .accessibilityIdentifier("notifications-read-all")
            }
        }
        .refreshable {
            await workspace.syncNow()
            await model.load()
        }
        // The newest page when the list opens, and again only when the
        // status says something this list did not do itself.
        .task(id: unread) {
            if let unread { await model.follow(unread) }
        }
        .task { banners = await device.banners() }
    }

    /// Whether allowing notifications would have this workspace reach this
    /// device while the app is closed: what the question at the top is
    /// asked with. Where it would not, the answer still shows the count on
    /// the app's icon.
    private var tells: Bool {
        guard let status = workspace.status else { return false }
        return PushState.of(status, banners: banners, permission: alerts.permission, problem: alerts.problem) == .unasked
    }

    @ViewBuilder private var emptiness: some View {
        if model.error == nil {
            if let items = model.items {
                if items.isEmpty {
                    ContentUnavailableView("Nothing yet", systemImage: "bell", description: Text(NotificationWords.empty))
                        .accessibilityIdentifier("notifications-empty")
                }
            } else {
                ProgressView()
            }
        }
    }
}

/// One notification in the list: who, what in a sentence, where and when.
struct NotificationRow: View {
    let item: CloudNotification

    var body: some View {
        HStack(alignment: .top, spacing: 10) {
            if WhoWords.isAgent(item.actor) {
                AgentMark(name: item.by, size: 26)
            } else {
                Text(WhoWords.initials(item.by))
                    .font(.system(size: 11, weight: .semibold))
                    .foregroundStyle(Theme.text2)
                    .frame(width: 26, height: 26)
                    .background(Theme.sunken, in: Circle())
                    .accessibilityHidden(true)
            }
            VStack(alignment: .leading, spacing: 3) {
                Text(item.text)
                    .font(.body.weight(item.read ? .regular : .semibold))
                    .foregroundStyle(Theme.text1)
                    .multilineTextAlignment(.leading)
                Text(NotificationWords.sub(item))
                    .font(.footnote)
                    .foregroundStyle(Theme.text3)
            }
            .frame(maxWidth: .infinity, alignment: .leading)
            Circle()
                .fill(item.read ? Color.clear : Theme.accent)
                .frame(width: 8, height: 8)
                .padding(.top, 7)
                .accessibilityHidden(true)
        }
        .padding(.vertical, 4)
        .contentShape(Rectangle())
        .accessibilityElement(children: .combine)
        .accessibilityValue(item.read ? "" : "Unread")
    }
}

extension Shell {
    /// A notification chosen — its row in the list, or the line that said
    /// it: what it is about opens as a link to it would, a document over the
    /// tab that is showing and a shared folder shown in Browse, and there
    /// is a sentence for what is not here yet. A private library left with
    /// nobody is nowhere to open: it is in Recently deleted, where the
    /// superadmin takes it over, and that is where they are led. A mention
    /// in a comment on a Drive file (`drive`) opens the file in the Drive's
    /// viewer, its folder under it, with its comments showing; a person tag
    /// set on a Drive file (`tagged`, with `drive`) opens the file the same
    /// way, its Details showing, where its tags are; a Drive share opens its
    /// file in the viewer, or shows its folder; one whose
    /// file is gone says so there (`DriveLinkOpening`); an integration that
    /// stopped, or an agent's webhook, opens its own screen, which says why
    /// and has what puts it right. As a Mac opens one
    /// (`openNotification`, src/App.tsx: change both).
    func open(_ item: CloudNotification, in workspace: Workspace, on device: String, toaster: Toaster) {
        if let drive = item.drive {
            guard let file = drive.file else {
                showDrive(.folder(space: drive.space, folder: "", name: item.name ?? ""))
                return
            }
            showDrive()
            driveLink = DriveLinkAsk(space: drive.space, file: file, version: nil, comments: item.kind == .mention, details: item.kind == .tagged)
            return
        }
        if item.kind == .integration {
            open(IntegrationService.by(item.actor).map { Route.integration($0.id) } ?? .integrations)
            return
        }
        if item.kind == .webhook {
            open(.webhook(WebhookAgent(id: item.actor, name: item.by)))
            return
        }
        if item.kind == .unowned, workspace.recoversLibraries {
            open(.history(.deleted))
            return
        }
        guard let path = item.path else {
            toaster.show(NotificationWords.notHere(item, on: device), tone: .info)
            return
        }
        if item.dir {
            showInBrowse(path)
        } else {
            open(.document(path))
        }
    }
}

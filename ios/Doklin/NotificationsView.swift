import DoklinKit
import SwiftUI
import UserNotifications

/// Notifications: what was shared with this person and where they were
/// mentioned, newest first, with a dot on what they have not read. A row
/// opens what it is about and is read from then on.
struct NotificationsView: View {
    let workspace: Workspace

    @Environment(Workspaces.self) private var device
    @Environment(Shell.self) private var shell
    @Environment(Toaster.self) private var toaster
    @Environment(IconBadge.self) private var icon
    @State private var model: NotificationsModel

    init(workspace: Workspace) {
        self.workspace = workspace
        _model = State(initialValue: NotificationsModel(workspace: workspace))
    }

    private var unread: CloudUnread? { workspace.status?.notifications }

    var body: some View {
        List {
            if icon.asks {
                Section {
                    Button {
                        Task { await icon.ask(showing: device.unread) }
                    } label: {
                        Label("Show the count on Doklin’s icon", systemImage: "app.badge")
                    }
                    .accessibilityHint("This \(device.kind) asks you to allow it, once")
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
        .task { await icon.read() }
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
            Text(WhoWords.initials(item.by))
                .font(.system(size: 11, weight: .semibold))
                .foregroundStyle(Theme.text2)
                .frame(width: 26, height: 26)
                .background(Theme.sunken, in: Circle())
                .accessibilityHidden(true)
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
    /// is a sentence for what is not here yet. As a Mac opens one
    /// (`openNotification`, src/App.tsx: change both).
    func open(_ item: CloudNotification, in workspace: Workspace, on device: String, toaster: Toaster) {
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

/// The count on the app's icon: this person's unread notifications in every
/// workspace on this device, as the app last heard while it was open.
/// iOS shows a badge only once the person has allowed notifications, and
/// asks them the first time an app wants to: that is asked from the
/// Notifications list alone, by a tap, never by itself.
@MainActor
@Observable
final class IconBadge {
    /// The person has not been asked yet: the list offers to.
    private(set) var asks = false
    private var allowed = false

    private var center: UNUserNotificationCenter { .current() }

    /// What the person has said so far.
    func read() async {
        let settings = await center.notificationSettings()
        asks = settings.authorizationStatus == .notDetermined
        allowed = settings.badgeSetting == .enabled
    }

    /// Ask to show the count, once, and show it if they say yes.
    func ask(showing count: Int) async {
        _ = try? await center.requestAuthorization(options: [.badge])
        await show(count)
    }

    func show(_ count: Int) async {
        await read()
        guard allowed else { return }
        try? await center.setBadgeCount(count)
    }
}

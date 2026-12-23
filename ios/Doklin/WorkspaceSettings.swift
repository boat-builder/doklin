import DoklinKit
import SwiftUI

/// The workspace's name, tapped: this iPhone's workspaces, how the one in
/// view syncs and who is in it now, and the way to its people and settings.
struct WorkspaceSwitcher: View {
    let workspace: Workspace

    @Environment(Workspaces.self) private var device
    @Environment(Shell.self) private var shell
    @Environment(\.dismiss) private var dismiss

    var body: some View {
        NavigationStack {
            List {
                Section {
                    HStack(spacing: 12) {
                        WorkspaceBadge(name: workspace.name, size: 40)
                        VStack(alignment: .leading, spacing: 3) {
                            Text(workspace.name)
                                .font(.headline)
                            Text(workspace.domain)
                                .font(.footnote)
                                .foregroundStyle(Theme.text3)
                            SyncQuietLine(workspace: workspace)
                        }
                        Spacer(minLength: 8)
                        Button("Sync now") {
                            Task { await device.syncNow(workspace.root) }
                        }
                        .buttonStyle(.glass)
                    }
                    if let here = hereNow {
                        Button {
                            go(.hereNow)
                        } label: {
                            Label(here, systemImage: "dot.radiowaves.left.and.right")
                                .foregroundStyle(Theme.text1)
                        }
                    }
                    Button {
                        go(.people)
                    } label: {
                        Label("People", systemImage: "person.2")
                    }
                    Button {
                        go(.settings)
                    } label: {
                        Label("Settings", systemImage: "gearshape")
                    }
                    .accessibilityIdentifier("workspace-settings")
                }
                let others = device.statuses.filter { $0.root != workspace.root }
                if !others.isEmpty {
                    Section("Also on this \(device.kind)") {
                        ForEach(others) { status in
                            Button {
                                dismiss()
                                device.select(status.root)
                            } label: {
                                HStack(spacing: 12) {
                                    WorkspaceBadge(name: status.name, size: 32)
                                    VStack(alignment: .leading, spacing: 2) {
                                        Text(status.name)
                                            .foregroundStyle(Theme.text1)
                                        Text(SyncWords.line(status))
                                            .font(.footnote)
                                            .foregroundStyle(Theme.text2)
                                    }
                                    // What this person was told there and
                                    // has not read: this tab bar's badge
                                    // counts the workspace on screen alone.
                                    if let unread = NotificationWords.badge(status.notifications.unread) {
                                        Spacer(minLength: 8)
                                        Text(unread)
                                            .font(.caption.weight(.semibold))
                                            .monospacedDigit()
                                            .foregroundStyle(Theme.sheet)
                                            .padding(.horizontal, 7)
                                            .padding(.vertical, 2)
                                            .background(Theme.accent, in: Capsule())
                                            .accessibilityLabel("\(unread) unread notifications")
                                    }
                                }
                            }
                        }
                    }
                }
                Section {
                    Button {
                        dismiss()
                        shell.joining = true
                    } label: {
                        Label("Join another workspace", systemImage: "plus")
                    }
                }
            }
            .navigationTitle("Workspaces")
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .confirmationAction) {
                    Button("Done") { dismiss() }
                }
            }
        }
        .presentationDetents([.medium, .large])
    }

    /// Who else is here now, in a line: "Here now: Maya on her Mac, Tom on iPhone".
    private var hereNow: String? {
        guard let presence = workspace.status?.presence, !presence.isEmpty else { return nil }
        let names = presence.prefix(3).map { "\($0.name) on \($0.device)" }
        let more = presence.count > 3 ? " and \(presence.count - 3) more" : ""
        return "Here now: " + names.joined(separator: ", ") + more
    }

    private func go(_ route: Route) {
        dismiss()
        shell.tab = .browse
        shell.browse.append(route)
    }
}

/// The workspace's name, top left of Browse: it opens the switcher.
struct WorkspaceMenuButton: View {
    let workspace: Workspace

    @Environment(Shell.self) private var shell

    var body: some View {
        Button {
            shell.switching = true
        } label: {
            HStack(spacing: 6) {
                WorkspaceBadge(name: workspace.name, size: 24)
                Text(workspace.name)
                    .font(.headline)
                    .lineLimit(1)
                Image(systemName: "chevron.down")
                    .font(.caption.weight(.semibold))
                    .foregroundStyle(Theme.text3)
            }
        }
        .accessibilityLabel("\(workspace.name), workspaces and settings")
        .accessibilityIdentifier("workspace-menu")
    }
}

/// A workspace's first letter in a rounded square: how the switcher and
/// its button mark one.
struct WorkspaceBadge: View {
    let name: String
    let size: CGFloat

    var body: some View {
        Text(String(name.first.map { String($0).uppercased() } ?? "?"))
            .font(.system(size: size * 0.5, weight: .bold))
            .foregroundStyle(Theme.sheet)
            .frame(width: size, height: size)
            .background(Theme.accent, in: RoundedRectangle(cornerRadius: size * 0.28))
            .accessibilityHidden(true)
    }
}

/// A workspace's settings, grouped as the Mac's Cloud window is
/// (src/CloudPanel.tsx; `CloudPage`, src/cloud.ts — change both): how it
/// syncs and who is here, its pages and history, notifications, its
/// integrations, its people, devices and agents, its tags, its domain
/// (Cloudflare usage, Drive storage and the worker), and taking it off this
/// iPhone.
struct SettingsView: View {
    let workspace: Workspace
    @Binding var path: [Route]

    @Environment(Workspaces.self) private var device
    @Environment(Alerts.self) private var alerts
    @State private var confirmingLeave = false
    /// What has not synced would go with the copy: asked once more.
    @State private var confirmingUnsynced = false
    @State private var leaving = false
    @State private var failure: String?
    /// *Show banners*, as the engine last said: nil until it has.
    @State private var banners: Bool?
    /// The workspace's switch for phones as just set here, until the status
    /// says so too.
    @State private var telling: Bool?
    /// What the worker runs and the latest release's, for the superadmin.
    @State private var worker: WorkerUpdateModel

    init(workspace: Workspace, path: Binding<[Route]>) {
        self.workspace = workspace
        _path = path
        _worker = State(initialValue: WorkerUpdateModel(workspace: workspace))
    }

    /// The superadmin's: the worker, Drive storage, the phones' switch.
    private var manages: Bool { workspace.status?.can.contains("workspace.manage") == true }
    /// Cloudflare usage: the superadmin's and the owners'.
    private var seesUsage: Bool { workspace.status?.can.contains("usage.see") == true }

    var body: some View {
        List {
            Section {
                HStack {
                    SyncQuietLine(workspace: workspace)
                    Spacer()
                    Button("Sync now") {
                        Task { await device.syncNow(workspace.root) }
                    }
                }
                row("Here now", "dot.radiowaves.left.and.right", .hereNow, count: workspace.status?.presence.count)
            } header: {
                Text("Sync · \(workspace.domain)")
            }
            Section("Pages and history") {
                row("Published pages", "globe", .publishedPages, count: workspace.status?.public.count)
                row("Workspace history", "clock.arrow.circlepath", .history(.timeline))
                row("Recently deleted", "trash", .history(.deleted))
            }
            // As the Mac's Notifications page: this device's banners, then
            // the workspace's switch for phones, each with what it does.
            if let banners {
                Section {
                    Toggle(isOn: Binding(get: { banners }, set: { show(banners: $0) })) {
                        Label("Show banners", systemImage: "bell.badge")
                    }
                    .accessibilityIdentifier("settings-banners")
                    whileClosed(banners: banners)
                } header: {
                    Text("Notifications")
                } footer: {
                    Text("Say so on this \(device.kind) when something is shared with you or you are mentioned. The Notifications tab counts either way.")
                }
            }
            if let status = workspace.status, let on = status.push.on {
                Section {
                    tellsPhones
                } footer: {
                    Text((on || manages ? "For everyone in \(status.name). " : "") + PushWords.hint(on: on, manages: manages, superadmin: status.superadmin))
                }
            }
            if workspace.may("integrations.own") {
                Section {
                    integrations
                }
            }
            Section("People") {
                row("People", "person.2", .people)
                if workspace.may("devices.own") { row("Your devices", "laptopcomputer.and.iphone", .devices) }
                if workspace.may("agents.own") { row("Your agents", "terminal", .agents) }
            }
            Section {
                row("Tags", "tag", .tags, count: workspace.tagList.count)
            }
            if seesUsage || manages {
                Section {
                    usage
                    driveStorage
                    updatesWorker
                } header: {
                    Text("Domain")
                } footer: {
                    if seesUsage {
                        Text("The Cloudflare plan is at the top of Cloudflare usage.")
                    }
                }
            }
            Section {
                Button(role: .destructive) {
                    confirmingLeave = true
                } label: {
                    Label("Remove from this \(device.kind)", systemImage: "iphone.slash")
                }
            } header: {
                Text("This \(device.kind)")
            } footer: {
                Text("Signs this \(device.kind) out of \(workspace.name) and deletes its copy here. Nothing changes for anybody else.")
            }
        }
        .navigationTitle(workspace.name)
        .navigationBarTitleDisplayMode(.inline)
        .task { banners = await device.banners() }
        .task(id: workspace.may("integrations.own")) {
            if workspace.may("integrations.own") { await workspace.integrations.load() }
        }
        // Again on the way back from updating it.
        .task(id: "\(manages) \(path.count)") { if manages, path.last != .worker { await worker.load() } }
        .onChange(of: workspace.status?.push.on) { _, _ in telling = nil }
        .confirmationDialog(
            "Remove \(workspace.name) from this \(device.kind)?",
            isPresented: $confirmingLeave,
            titleVisibility: .visible
        ) {
            Button("Remove from this \(device.kind)", role: .destructive) { leave(checked: false) }
        } message: {
            Text("This \(device.kind) is signed out of \(workspace.name) and its copy here is deleted. Nothing changes for anybody else, and nothing is deleted in the cloud.")
        }
        .confirmationDialog(
            "Some changes have not synced",
            isPresented: $confirmingUnsynced,
            titleVisibility: .visible
        ) {
            Button("Remove anyway", role: .destructive) { leave(checked: true) }
        } message: {
            Text("Changes made on this \(device.kind) that have not reached \(workspace.domain) yet are deleted with its copy. To keep them, connect to the internet and let it sync first.")
        }
        .overlay {
            if leaving {
                ProgressView("Syncing before removing…")
                    .padding(20)
                    .background(.regularMaterial, in: RoundedRectangle(cornerRadius: 12))
            }
        }
        .alert("That did not work", isPresented: failureShown) {
            Button("OK", role: .cancel) { failure = nil }
        } message: {
            Text(failure ?? "")
        }
    }

    private func row(_ title: String, _ symbol: String, _ route: Route, count: Int? = nil) -> some View {
        NavigationLink(value: route) {
            HStack {
                Label(title, systemImage: symbol)
                if let count, count > 0 {
                    Spacer()
                    Text("\(count)")
                        .foregroundStyle(Theme.text3)
                        .monospacedDigit()
                }
            }
        }
    }

    /// The integrations: how many are connected, or that one is to be put
    /// right.
    private var integrations: some View {
        NavigationLink(value: Route.integrations) {
            HStack {
                Label(IntegrationWords.title, systemImage: "powerplug")
                Spacer()
                let badge = workspace.integrations.badge
                if badge.fix {
                    Text("Fix")
                        .foregroundStyle(Theme.warnInk)
                } else if badge.connected > 0 {
                    Text("\(badge.connected)")
                        .foregroundStyle(Theme.text3)
                        .monospacedDigit()
                }
            }
        }
        .accessibilityIdentifier("settings-integrations")
    }

    private var failureShown: Binding<Bool> {
        Binding(get: { failure != nil }, set: { if !$0 { failure = nil } })
    }

    /// *Show banners* is the device's, for every workspace on it.
    private func show(banners on: Bool) {
        let before = banners
        banners = on
        Task {
            do {
                try await device.setBanners(on)
            } catch {
                banners = before
                failure = (error as? DoklinError)?.message ?? error.localizedDescription
            }
        }
    }

    /// Cloudflare usage, for the superadmin and the owners: the plan, then
    /// what the account used against it. The plan shows beside it.
    @ViewBuilder private var usage: some View {
        if seesUsage {
            NavigationLink(value: Route.usage) {
                HStack {
                    Label(UsageWords.title, systemImage: "chart.bar.xaxis")
                    if let plan = workspace.status?.usage.plan {
                        Spacer()
                        Text(LimitWords.plan(plan))
                            .foregroundStyle(Theme.text3)
                    }
                }
            }
            .accessibilityIdentifier("settings-usage")
        }
    }

    /// Drive storage, for the superadmin: what the Drive holds, and its limits.
    @ViewBuilder private var driveStorage: some View {
        if manages {
            NavigationLink(value: Route.driveStorage) {
                Label(DriveWords.storageTitle, systemImage: "externaldrive")
            }
            .accessibilityIdentifier("settings-drive-storage")
        }
    }

    /// Whether the workspace tells phones whose app is closed: the
    /// superadmin's switch, for everybody in it; everybody else reads it.
    /// Not there while its worker has none.
    @ViewBuilder private var tellsPhones: some View {
        if let status = workspace.status, let on = status.push.on {
            if status.can.contains("workspace.manage") {
                Toggle(isOn: Binding(get: { telling ?? on }, set: { tell(phones: $0) })) {
                    Label(PushWords.label, systemImage: "iphone.radiowaves.left.and.right")
                }
                .accessibilityIdentifier("settings-push")
            } else {
                LabeledContent {
                    Text(on ? "On" : "Off")
                } label: {
                    Label(PushWords.label, systemImage: "iphone.radiowaves.left.and.right")
                }
                .accessibilityIdentifier("settings-push")
            }
        }
    }

    /// The worker, for the superadmin: what the domain runs and, when a
    /// release brings a newer one, what it would go to.
    @ViewBuilder private var updatesWorker: some View {
        if manages {
            NavigationLink(value: Route.worker) {
                HStack {
                    Label(WorkerWords.title, systemImage: "arrow.triangle.2.circlepath")
                    Spacer()
                    if let answer = worker.answer {
                        Text(worker.target.map { "v\(answer.version) → v\($0.worker)" } ?? "v\(answer.version)")
                            .foregroundStyle(worker.target == nil ? Theme.text3 : Theme.warnInk)
                            .monospacedDigit()
                    }
                }
            }
            .accessibilityIdentifier("settings-worker")
        }
    }

    private func tell(phones on: Bool) {
        telling = on
        Task {
            do {
                try await workspace.setWorkspacePush(on)
            } catch {
                telling = nil
                failure = (error as? DoklinError)?.message ?? error.localizedDescription
            }
        }
    }

    /// Where this device stands while the app is closed, in a sentence, with
    /// the one thing its person can do about it: have iOS ask, or go to
    /// iOS's Settings to take a no back.
    @ViewBuilder private func whileClosed(banners: Bool) -> some View {
        if let status = workspace.status,
           let state = PushState.of(status, banners: banners, permission: alerts.permission, problem: alerts.problem)
        {
            VStack(alignment: .leading, spacing: 6) {
                Label(PushWords.stateLabel, systemImage: "bell.and.waves.left.and.right")
                Text(
                    PushWords.state(
                        state, device: device.kind, domain: status.domain, manages: status.can.contains("workspace.manage"),
                        superadmin: status.superadmin
                    )
                )
                .font(.footnote)
                .foregroundStyle(Theme.text2)
                .accessibilityIdentifier("settings-push-state")
                if state == .unasked {
                    Button(PushWords.ask(tells: true)) {
                        Task { await alerts.ask() }
                    }
                    .font(.footnote.weight(.semibold))
                    .accessibilityIdentifier("settings-push-ask")
                } else if state == .off {
                    Button(PushWords.settings) { alerts.openSettings() }
                        .font(.footnote.weight(.semibold))
                }
            }
            .padding(.vertical, 2)
        }
    }

    /// Remove the workspace — once what was written here has synced, or
    /// after the person said to go ahead without it.
    private func leave(checked: Bool) {
        let (root, name) = (workspace.root, workspace.name)
        Task {
            if !checked {
                leaving = true
                let synced = await device.synced(root)
                leaving = false
                guard synced else {
                    confirmingUnsynced = true
                    return
                }
            }
            do {
                if try await !device.leave(root) {
                    failure = "This \(device.kind) is signed out of \(name), but its copy here could not be deleted. Nothing was deleted in the cloud."
                }
            } catch {
                failure = (error as? DoklinError)?.message ?? error.localizedDescription
            }
        }
    }
}

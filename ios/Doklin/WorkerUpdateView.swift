import DoklinKit
import SwiftUI

/// Update the worker: what the domain runs and the latest release's,
/// connecting Cloudflare once, then the update step by step — the Mac's
/// card (src/WorkerUpdate.tsx). The superadmin's: Settings offers it to
/// nobody else.
struct WorkerUpdateView: View {
    let workspace: Workspace

    @Environment(Workspaces.self) private var device
    @Environment(\.openURL) private var openURL
    @State private var model: WorkerUpdateModel
    @State private var paste = ""
    /// The token form, when the worker holds one already: another token.
    @State private var anotherToken = false

    init(workspace: Workspace) {
        self.workspace = workspace
        _model = State(initialValue: WorkerUpdateModel(workspace: workspace))
    }

    /// This device's changes wait on the update.
    private var waiting: Bool { workspace.status?.phase == .workerOutdated }

    private var askToken: Bool {
        guard let answer = model.answer else { return false }
        return (!answer.connected || anotherToken) && !model.running && model.updated == nil
    }

    var body: some View {
        List {
            Section {
                versionLine
                Text(WorkerWords.explain(model.answer, waiting: waiting, device: device.kind))
                    .font(.footnote)
                    .foregroundStyle(Theme.text2)
            } header: {
                Text(workspace.domain)
                    .textCase(nil)
            }
            if case .failed(let why) = model.phase {
                Section {
                    Text(why)
                        .foregroundStyle(Theme.errorInk)
                        .accessibilityIdentifier("worker-problem")
                }
            } else if askToken {
                connecting
            } else if let updated = model.updated {
                Section {
                    Text(WorkerWords.updated(workspace.domain, version: updated.update?.worker ?? updated.version))
                        .accessibilityIdentifier("worker-updated")
                }
            } else if let progress = model.progress {
                Section {
                    VStack(alignment: .leading, spacing: 8) {
                        Text(WorkerWords.step(progress))
                        ProgressView(value: progress.fraction)
                    }
                    .padding(.vertical, 4)
                    .accessibilityElement(children: .combine)
                    .accessibilityIdentifier("worker-progress")
                }
            } else if model.answer != nil {
                updating
            }
        }
        .navigationTitle(WorkerWords.title)
        .navigationBarTitleDisplayMode(.inline)
        // Nothing leaves while the worker is being switched under this screen.
        .navigationBarBackButtonHidden(model.running)
        .task { await model.load() }
    }

    /// What the domain runs, and what an update brings it to.
    @ViewBuilder private var versionLine: some View {
        if let answer = model.answer {
            HStack(spacing: 8) {
                Text("v\(answer.version)")
                    .foregroundStyle(model.target == nil ? Theme.text1 : Theme.text3)
                if let target = model.target {
                    Image(systemName: "arrow.right")
                        .foregroundStyle(Theme.text3)
                        .accessibilityLabel("to")
                    Text("v\(target.worker)")
                        .fontWeight(.semibold)
                }
            }
            .font(.title3.monospacedDigit())
            .accessibilityElement(children: .combine)
            .accessibilityIdentifier("worker-version")
        } else if model.phase == .loading {
            ProgressView()
        }
    }

    /// Connect Cloudflare, once: the token made on Cloudflare's dashboard,
    /// pasted here, kept by the worker as its own secret.
    @ViewBuilder private var connecting: some View {
        Section {
            Text(WorkerWords.connectWhy)
                .font(.footnote)
                .foregroundStyle(Theme.text2)
        } header: {
            Text(model.answer?.connected == true ? WorkerWords.anotherTitle : WorkerWords.connectTitle)
        }
        .accessibilityIdentifier("worker-token-steps")
        Section {
            step(1, WorkerWords.makeTitle, WorkerWords.makeNote)
            Button("Open Cloudflare") { openURL(WorkerWords.dashboard) }
            step(2, WorkerWords.scopeTitle, WorkerWords.scopeNote(model.answer?.script))
            step(3, WorkerWords.pasteTitle, WorkerWords.pasteNote)
            SecureField("Cloudflare API token", text: $paste)
                .textInputAutocapitalization(.never)
                .autocorrectionDisabled()
                .submitLabel(.go)
                .onSubmit { connect() }
                .accessibilityIdentifier("worker-token")
        } footer: {
            if let problem = model.problem {
                Text(problem)
                    .foregroundStyle(Theme.errorInk)
                    .accessibilityIdentifier("worker-problem")
            }
        }
        Section {
            Button(model.connecting ? "Connecting…" : "Connect") { connect() }
                .disabled(paste.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty || model.connecting)
                .accessibilityIdentifier("worker-connect")
            if model.answer?.connected == true {
                Button("Cancel", role: .cancel) {
                    anotherToken = false
                    paste = ""
                    model.problem = nil
                }
                .disabled(model.connecting)
            }
        }
    }

    /// The update itself, and what went wrong with the last one.
    @ViewBuilder private var updating: some View {
        Section {
            if let problem = model.problem {
                Text(problem)
                    .foregroundStyle(Theme.errorInk)
                    .accessibilityIdentifier("worker-problem")
            } else if let failed = model.lastFailed {
                Text(WorkerWords.lastFailed(failed))
                    .foregroundStyle(Theme.warnInk)
            }
            if model.finishing {
                Text(WorkerWords.finishing)
                    .font(.footnote)
                    .foregroundStyle(Theme.text2)
                Button("Finish the update") {
                    Task { await model.update() }
                }
                .fontWeight(.semibold)
                .accessibilityIdentifier("worker-finish")
            } else if let target = model.target {
                Button("Update to v\(target.worker)") {
                    Task { await model.update() }
                }
                .fontWeight(.semibold)
                .accessibilityIdentifier("worker-update")
            } else if waiting {
                Text(WorkerWords.noReleaseYet)
                    .font(.footnote)
                    .foregroundStyle(Theme.text2)
            }
            Button("Use another token") {
                model.problem = nil
                anotherToken = true
            }
        } footer: {
            if model.target != nil { Text(WorkerWords.howLong) }
        }
    }

    private func step(_ number: Int, _ title: String, _ note: String) -> some View {
        HStack(alignment: .firstTextBaseline, spacing: 10) {
            Text("\(number)")
                .font(.footnote.weight(.semibold).monospacedDigit())
                .foregroundStyle(Theme.text3)
            VStack(alignment: .leading, spacing: 2) {
                Text(title)
                Text(note)
                    .font(.footnote)
                    .foregroundStyle(Theme.text2)
            }
        }
        .accessibilityElement(children: .combine)
    }

    private func connect() {
        let pasted = paste
        guard !pasted.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty, !model.connecting else { return }
        Task {
            if await model.connect(pasted) {
                paste = ""
                anotherToken = false
            }
        }
    }
}

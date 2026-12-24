import DoklinKit
import SwiftUI
import UIKit

// What the screens of a service share: the ones that bring its things in
// (IntegrationsView.swift) and the ones of an agent's webhook
// (WebhookView.swift). The Mac's are src/cloudParts.tsx.

extension String {
    /// Nothing but spaces: nothing was typed or pasted.
    var isBlank: Bool { trimmingCharacters(in: .whitespacesAndNewlines).isEmpty }
}

/// How a service stands, under its name.
struct Standing: View {
    let text: String
    let warns: Bool

    var body: some View {
        Text(text)
            .font(.caption2.weight(.semibold))
            .foregroundStyle(warns ? Theme.warnInk : Theme.liveInk)
            .padding(.horizontal, 8)
            .padding(.vertical, 2)
            .background((warns ? Theme.warnInk : Theme.live).opacity(0.14), in: Capsule())
    }
}

/// What has stopped, and why, over the button that puts it right.
struct Trouble: View {
    let title: String
    let text: String

    var body: some View {
        VStack(alignment: .leading, spacing: 4) {
            Label(title, systemImage: "exclamationmark.triangle.fill")
                .font(.subheadline.weight(.semibold))
                .foregroundStyle(Theme.warnInk)
            Text(text)
                .font(.footnote)
                .foregroundStyle(Theme.text2)
        }
        .padding(.vertical, 2)
        .accessibilityElement(children: .combine)
    }
}

/// A page of a service's, opened in the browser.
struct SiteButton: View {
    let title: String
    let url: String

    @Environment(\.openURL) private var openURL

    var body: some View {
        Button {
            if let url = URL(string: url) { openURL(url) }
        } label: {
            HStack {
                Text(title)
                Spacer()
                Image(systemName: "arrow.up.right.square")
            }
        }
    }
}

/// A field for something copied elsewhere, with the button that pastes it.
/// `title`: what it is, over it, where one field stands beside another.
struct PasteField: View {
    let title: String?
    let prompt: String
    @Binding var text: String
    let secret: Bool
    let id: String
    let submit: () -> Void

    init(_ prompt: String, title: String? = nil, text: Binding<String>, secret: Bool, id: String, submit: @escaping () -> Void) {
        self.title = title
        self.prompt = prompt
        _text = text
        self.secret = secret
        self.id = id
        self.submit = submit
    }

    var body: some View {
        HStack {
            VStack(alignment: .leading, spacing: 2) {
                if let title { Hint(title) }
                field
            }
            PasteButton(payloadType: String.self) { strings in
                let pasted = strings.joined()
                DispatchQueue.main.async { text = pasted }
            }
            .labelStyle(.titleOnly)
            .buttonBorderShape(.capsule)
        }
    }

    private var field: some View {
        Group {
            if secret { SecureField(prompt, text: $text) } else { TextField(prompt, text: $text).keyboardType(.URL) }
        }
        .textInputAutocapitalization(.never)
        .autocorrectionDisabled()
        .submitLabel(.go)
        .onSubmit(submit)
        .accessibilityIdentifier(id)
    }
}

/// The one thing to do on a screen, the width of it.
struct MainButton: View {
    let title: String
    var busy = false
    let act: () -> Void

    var body: some View {
        Button(action: act) {
            HStack(spacing: 8) {
                if busy { ProgressView() }
                Text(title)
            }
            .fontWeight(.semibold)
            .frame(maxWidth: .infinity)
        }
        .buttonStyle(.borderedProminent)
        .buttonBorderShape(.capsule)
        .controlSize(.large)
        .disabled(busy)
    }
}

/// A button that puts `text` on the clipboard, and says that it did.
struct CopyButton: View {
    let title: String
    let text: String

    @State private var copied = false

    init(_ title: String, _ text: String) {
        self.title = title
        self.text = text
    }

    var body: some View {
        Button(copied ? "Copied ✓" : title) {
            UIPasteboard.general.string = text
            copied = true
            Task {
                try? await Task.sleep(nanoseconds: 1_600_000_000)
                copied = false
            }
        }
    }
}

/// What a request said when it was refused, in the engine's words; nil when
/// it went through.
@MainActor
func refused(_ request: @MainActor () async throws -> Void) async -> String? {
    do {
        try await request()
        return nil
    } catch {
        return (error as? DoklinError)?.message ?? error.localizedDescription
    }
}

extension IntegrationNote {
    /// Open the note, as a link to it does: over this screen, or as from
    /// outside when it is not on this device yet.
    @MainActor
    func open(in workspace: Workspace, on device: Workspaces, over path: Binding<[Route]>) {
        guard let status = workspace.status,
              let url = URL(string: DocLinks.pageLink(domain: status.domain, workspace: status.wsId, space: space, file: file))
        else { return }
        Task {
            if let page = await workspace.page(url) {
                path.wrappedValue.append(.document(page))
            } else {
                await device.follow(url)
            }
        }
    }
}

/* ---------- A folder ---------- */

/// A folder to choose, with who can open it. `id`: whose choice it is, for a
/// test to find it by.
struct FolderRow: View {
    let choice: IntegrationFolderChoice
    let status: CloudStatus
    let chosen: Bool
    let id: String
    let choose: () -> Void

    var body: some View {
        Button(action: choose) {
            HStack {
                Label {
                    VStack(alignment: .leading, spacing: 2) {
                        Text(IntegrationFolders.words(choice.path))
                            .foregroundStyle(Theme.text1)
                            .multilineTextAlignment(.leading)
                        Hint(IntegrationFolders.whoOpens(choice.path, in: status) + (choice.fresh ? " · new" : ""))
                    }
                } icon: {
                    Image(systemName: IntegrationFolders.locked(choice.path, in: status) ? "lock" : "folder")
                }
                Spacer(minLength: 8)
                if chosen {
                    Image(systemName: "checkmark")
                        .fontWeight(.semibold)
                }
            }
        }
        .accessibilityAddTraits(chosen ? .isSelected : [])
        .accessibilityIdentifier("\(id)-folder-\(choice.path)")
    }
}

/// Every folder of the workspace, each with who can open it: find one, or
/// name a new one. `name`: what the one offered first is called, which nobody
/// need have made; nil where only a folder that is there will do.
struct FolderFinder: View {
    let name: String?
    let workspace: Workspace
    let chosen: String?
    let id: String
    let choose: (String) -> Void

    @State private var folders: [String] = []
    @State private var typed = ""

    var body: some View {
        List {
            if let status = workspace.status {
                let choices = IntegrationFolders.choices(folders, name: name, typed: typed, in: status)
                ForEach(choices) { choice in
                    FolderRow(choice: choice, status: status, chosen: choice.path == chosen, id: id) { choose(choice.path) }
                }
                if choices.isEmpty { Hint("No folder has that in its name.") }
            }
        }
        .searchable(text: $typed, placement: .navigationBarDrawer(displayMode: .always), prompt: name == nil ? "Find a folder" : "Find a folder, or name a new one")
        .textInputAutocapitalization(.never)
        .autocorrectionDisabled()
        .navigationTitle("Folder")
        .navigationBarTitleDisplayMode(.inline)
        .onAppear { folders = workspace.files.everyFolder() }
    }
}

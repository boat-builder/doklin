import DoklinKit
import SwiftUI
import UIKit

/// Publishing one document: give it an address anyone with the link can
/// read, see where its page stands, change the address, stop it. What the
/// Mac's Live chip offers.
struct PublishView: View {
    let workspace: Workspace
    /// The document, workspace-relative.
    let path: String
    /// Called to show every published page, after the sheet goes.
    var showAll: (() -> Void)?

    @Environment(Workspaces.self) private var device
    @Environment(\.dismiss) private var dismiss
    @Environment(\.openURL) private var openURL
    @State private var slug = ""
    @State private var editing = false
    @State private var busy = false
    @State private var confirmingStop = false
    @State private var copied = false
    @State private var failure: String?

    private var status: CloudStatus? { workspace.status }
    private var page: PublicPage? { status.flatMap { Publishing.page(for: path, in: $0) } }
    private var now: Int { Int(Date().timeIntervalSince1970 * 1000) }

    /// What it is called: the document's name.
    private var name: String { DocLinks.stem(of: DocLinks.name(of: path)) }

    /// Why the typed address cannot be one. A note left without one gets
    /// random letters.
    private var problem: String? {
        Publishing.slug(typed: slug) != nil ? Publishing.slugProblem(slug) : nil
    }

    var body: some View {
        NavigationStack {
            Form {
                if let status {
                    if let page {
                        published(page, status)
                    } else {
                        unpublished(status)
                    }
                    if let failure {
                        Section {
                            Text(failure)
                                .font(.footnote)
                                .foregroundStyle(Theme.errorInk)
                                .accessibilityIdentifier("publish-problem")
                        }
                    }
                }
            }
            .navigationTitle("Publish")
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .cancellationAction) {
                    Button("Done") { dismiss() }
                }
            }
            .onAppear(perform: fill)
            .confirmationDialog("Stop publishing?", isPresented: $confirmingStop, titleVisibility: .visible) {
                Button("Stop", role: .destructive) { stop() }
                Button("Cancel", role: .cancel) {}
            } message: {
                Text("The link stops working.")
            }
        }
    }

    /// A fresh sheet starts from the page as it is.
    private func fill() {
        slug = page?.slug ?? ""
    }

    /* ---------- Not published ---------- */

    @ViewBuilder private func unpublished(_ status: CloudStatus) -> some View {
        Section {
            address(status, placeholder: "random letters")
        } header: {
            Text("Publish “\(name)”")
                .textCase(nil)
        } footer: {
            Text("Anyone with the link can read it. Leave the address empty for a random one.")
        }
        if workspace.mayPublish {
            Section {
                Button(busy ? "Publishing…" : "Publish") { publish() }
                    .disabled(busy || problem != nil)
                    .accessibilityIdentifier("publish-go")
            }
        }
    }

    /// The address field, and under it why what is typed cannot be one.
    @ViewBuilder private func address(_ status: CloudStatus, placeholder: String) -> some View {
        HStack(spacing: 2) {
            Text("\(status.domain)/")
                .foregroundStyle(Theme.text3)
            TextField(placeholder, text: $slug)
                .textInputAutocapitalization(.never)
                .autocorrectionDisabled()
                .keyboardType(.URL)
                .accessibilityIdentifier("publish-slug")
        }
        if let problem {
            Text(problem)
                .font(.footnote)
                .foregroundStyle(Theme.errorInk)
                .accessibilityIdentifier("publish-slug-problem")
        }
    }

    /* ---------- Published ---------- */

    @ViewBuilder private func published(_ page: PublicPage, _ status: CloudStatus) -> some View {
        let url = Publishing.url(of: page, in: status)
        let state = Publishing.state(of: page, in: status, pending: workspace.changedSinceSync(path))
        Section {
            Text(url.replacingOccurrences(of: "^https?://", with: "", options: .regularExpression))
                .font(.callout.monospaced())
                .foregroundStyle(Theme.accent)
                .textSelection(.enabled)
                .accessibilityIdentifier("publish-url")
            Button {
                UIPasteboard.general.string = url
                copied = true
            } label: {
                Label(copied ? "Copied" : "Copy link", systemImage: copied ? "checkmark" : "doc.on.doc")
            }
            .accessibilityIdentifier("publish-copy")
            if let link = URL(string: url) {
                ShareLink(item: link) {
                    Label("Share link", systemImage: "square.and.arrow.up")
                }
                Button {
                    openURL(link)
                } label: {
                    Label("Open", systemImage: "safari")
                }
            }
        } header: {
            HStack(spacing: 8) {
                Circle()
                    .fill(tint(state))
                    .frame(width: 7, height: 7)
                Text("“\(name)” \(state.heading)")
                    .textCase(nil)
                    .accessibilityIdentifier("publish-state")
                if page.root {
                    Text("Home page")
                        .font(.caption2.weight(.semibold))
                        .textCase(nil)
                        .padding(.horizontal, 6)
                        .padding(.vertical, 2)
                        .background(Theme.accentWash, in: Capsule())
                }
            }
        } footer: {
            VStack(alignment: .leading, spacing: 4) {
                if let reason = Publishing.reason(state, in: status, now: now) {
                    Text(reason)
                        .foregroundStyle(state == .offline ? Theme.errorInk : Theme.warnInk)
                }
                Text("\(Publishing.byline(of: page, in: status, now: now)). Anyone with the link can read it; it’s hidden from search engines.")
                    .accessibilityIdentifier("publish-by")
            }
        }
        if workspace.mayPublish {
            Section {
                if editing {
                    address(status, placeholder: page.slug)
                    Button(busy ? "Changing…" : "Change") { publish() }
                        .disabled(busy || problem != nil || Publishing.slug(typed: slug) == nil || Publishing.slug(typed: slug) == page.slug)
                        .accessibilityIdentifier("publish-rename")
                } else {
                    Button("Change address") {
                        slug = page.slug
                        editing = true
                    }
                    .accessibilityIdentifier("publish-change")
                }
            }
            Section {
                Button("Stop publishing", role: .destructive) { confirmingStop = true }
                    .disabled(busy)
                    .accessibilityIdentifier("publish-stop")
            }
        }
        if let showAll {
            Section {
                Button("All published pages") {
                    dismiss()
                    showAll()
                }
                .accessibilityIdentifier("publish-all")
            }
        }
    }

    private func tint(_ state: PageState) -> Color {
        switch state {
        case .live: return Theme.live
        case .updating: return Theme.accent
        case .stale: return Theme.warnInk
        case .offline: return Theme.errorInk
        case .unpublished: return Theme.text3
        }
    }

    /* ---------- Doing ---------- */

    private func publish() {
        let typed = Publishing.slug(typed: slug)
        busy = true
        failure = nil
        Task {
            defer { busy = false }
            do {
                slug = try await workspace.publish(path, slug: typed)
                editing = false
                // The page is in the status as soon as the engine has queued it.
                await device.refresh()
            } catch {
                failure = (error as? DoklinError)?.message ?? error.localizedDescription
            }
        }
    }

    private func stop() {
        guard let page else { return }
        busy = true
        failure = nil
        Task {
            defer { busy = false }
            do {
                try await workspace.unpublish(page.slug)
                await device.refresh()
                fill()
            } catch {
                failure = (error as? DoklinError)?.message ?? error.localizedDescription
            }
        }
    }
}

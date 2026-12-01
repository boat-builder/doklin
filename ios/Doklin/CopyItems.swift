import DoklinKit
import SwiftUI
import UIKit

/// *Copy link* and *Copy path* in a menu, as the Mac's sidebar offers
/// them: for what is in a section of the workspace, never in no section,
/// which nobody else can reach. A document has both; a folder has a path
/// alone. The link opens the document in Doklin for anybody who can see
/// it; the path is what an agent's `doklin` names it by
/// (`Sections.agentPath`).
struct CopyItems: View {
    let workspace: Workspace
    let path: String
    var isFolder = false

    @Environment(Toaster.self) private var toaster

    var body: some View {
        if let agentPath = workspace.agentPath(of: path, isFolder: isFolder) {
            if !isFolder {
                Button {
                    copyLink()
                } label: {
                    Label("Copy link", systemImage: "link")
                }
                .accessibilityIdentifier("copy-link")
            }
            Button {
                UIPasteboard.general.string = agentPath
                toaster.show("Path copied: \(agentPath)")
            } label: {
                Label("Copy path", systemImage: "doc.on.clipboard")
            }
            .accessibilityIdentifier("copy-path")
        }
    }

    /// A file made a moment ago is synced first, so this can take a beat;
    /// who can open it is said as it is copied.
    private func copyLink() {
        let (workspace, path, toaster) = (workspace, path, toaster)
        Task {
            do {
                let link = try await workspace.link(to: path)
                UIPasteboard.general.string = link.url
                toaster.show("Link copied. \(link.who)")
            } catch {
                toaster.show((error as? DoklinError)?.message ?? error.localizedDescription, tone: .error)
            }
        }
    }
}

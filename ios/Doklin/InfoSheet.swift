import DoklinKit
import SwiftUI

/// *Info*: when a document was made and last edited, and by whom — its
/// automatic tags, which Info always shows whether or not the tags row
/// does (the Mac's src/InfoDialog.tsx).
struct InfoSheet: View {
    let model: DocumentModel

    @Environment(\.dismiss) private var dismiss

    var body: some View {
        NavigationStack {
            List {
                fact("Created", FactWords.info(model.facts, created: true, workspace: model.workspace))
                    .accessibilityIdentifier("info-created")
                fact("Edited", FactWords.info(model.facts, created: false, workspace: model.workspace))
                    .accessibilityIdentifier("info-edited")
            }
            .navigationTitle(DocLinks.stem(of: DocLinks.name(of: model.path)))
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .confirmationAction) {
                    Button("Done") { dismiss() }
                        .accessibilityIdentifier("info-done")
                }
            }
        }
        .presentationDetents([.medium])
        .task { await model.loadFacts() }
    }

    private func fact(_ label: String, _ shown: (at: String, sub: String)?) -> some View {
        HStack(alignment: .firstTextBaseline) {
            Text(label)
                .foregroundStyle(Theme.text2)
            Spacer(minLength: 16)
            VStack(alignment: .trailing, spacing: 2) {
                if let shown {
                    Text(shown.at)
                        .foregroundStyle(Theme.text1)
                    Text(shown.sub)
                        .font(.footnote)
                        .foregroundStyle(Theme.text3)
                } else {
                    Text("Not recorded")
                        .foregroundStyle(Theme.text3)
                }
            }
            .multilineTextAlignment(.trailing)
        }
        .accessibilityElement(children: .combine)
    }
}

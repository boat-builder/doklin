import DoklinKit
import SwiftUI

/// *Linked from*, at a note's end: the notes that link to it, by name, each
/// with where it is. A tap opens the note on this note's stack, as a link
/// to it does. The Mac's list (src/LinkedFrom.tsx).
struct LinkedFromSection: View {
    let notes: [LinkedNote]
    let open: (LinkedNote) -> Void
    /// *Show all* was asked for.
    @State private var all = false

    var body: some View {
        let listed = LinkedFrom.listed(notes, all: all)
        VStack(alignment: .leading, spacing: 0) {
            Divider()
            HStack(spacing: 6) {
                Text("Linked from")
                    .fontWeight(.semibold)
                    .foregroundStyle(Theme.text2)
                Text(LinkedFrom.count(notes.count))
                    .foregroundStyle(Theme.text3)
            }
            .font(.footnote)
            .padding(.top, 14)
            .padding(.bottom, 4)
            .accessibilityElement(children: .combine)
            .accessibilityAddTraits(.isHeader)
            ForEach(listed) { note in
                Button {
                    open(note)
                } label: {
                    row(note)
                }
                .buttonStyle(.plain)
                .accessibilityIdentifier("linked-from-\(note.name)")
            }
            if listed.count < notes.count {
                Button("Show all \(notes.count)") { all = true }
                    .font(.footnote.weight(.semibold))
                    .frame(minHeight: 44)
                    .accessibilityIdentifier("linked-from-all")
            }
        }
        .padding(.top, 28)
        .accessibilityElement(children: .contain)
        .accessibilityIdentifier("linked-from")
    }

    private func row(_ note: LinkedNote) -> some View {
        HStack(spacing: 10) {
            Image(systemName: "doc.text")
                .foregroundStyle(Theme.text3)
                .frame(width: 22)
                .accessibilityHidden(true)
            VStack(alignment: .leading, spacing: 1) {
                Text(note.name)
                    .foregroundStyle(Theme.text1)
                    .lineLimit(1)
                if !note.place.isEmpty {
                    Text(note.place)
                        .font(.footnote)
                        .foregroundStyle(Theme.text2)
                        .lineLimit(1)
                        .truncationMode(.head)
                }
            }
            Spacer(minLength: 0)
        }
        .frame(minHeight: 44)
        .contentShape(Rectangle())
    }
}

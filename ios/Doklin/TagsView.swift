import DoklinKit
import SwiftUI

/// Settings' *Tags*: the workspace's tags, each with its values and what
/// they mean, as everyone in it sees them — the Mac's Settings › Tags
/// (src/TagsSettings.tsx). A tag opens its *Edit*, and *New tag* makes one,
/// for whoever may work here; anybody else reads them.
struct TagsView: View {
    let workspace: Workspace

    @Environment(Toaster.self) private var toaster
    @State private var sheet: TagSheet?
    /// An automatic tag being switched on or off, until the list says so.
    @State private var switching: TagKind?
    @State private var failed: String?

    private var mayChange: Bool { workspace.may("work") }
    /// The tags people set; the automatic ones are switched below.
    private var setTags: [TagDef] { workspace.tagList.filter { !$0.isAutomatic } }

    var body: some View {
        List {
            Section {
                if setTags.isEmpty {
                    Text("No tags yet.")
                        .foregroundStyle(Theme.text3)
                        .accessibilityIdentifier("tags-none")
                }
                ForEach(setTags, id: \.name) { def in
                    if mayChange {
                        Button {
                            sheet = .edit(def)
                        } label: {
                            TagListRow(def: def)
                        }
                        .accessibilityHint("Edits \(def.name)")
                        .accessibilityIdentifier("tags-edit-\(def.name)")
                    } else {
                        TagListRow(def: def)
                            .accessibilityIdentifier("tags-row-\(def.name)")
                    }
                }
            } footer: {
                Text("Everyone in the workspace sees the same tags, and a note has one value of each. Agents read what the values mean.")
            }
            if mayChange {
                Section {
                    Button {
                        sheet = .new(note: nil)
                    } label: {
                        Label("New tag", systemImage: "plus")
                    }
                    .accessibilityIdentifier("tags-new")
                }
            }
            automatic
        }
        .navigationTitle("Tags")
        .navigationBarTitleDisplayMode(.inline)
        .sheet(item: $sheet) { TagSheetView(sheet: $0, workspace: workspace, toaster: toaster) }
    }
}

extension TagsView {
    /// The four every document has: switched on, a note's tags row shows
    /// them too, for everyone (src/TagsSettings.tsx's *Automatic*).
    private var automatic: some View {
        Section {
            ForEach(TagKind.automatic, id: \.kind) { auto in
                Toggle("Show \(auto.name)", isOn: Binding(
                    get: { workspace.tagList.contains { $0.kind == auto.kind } },
                    set: { on in switchAuto(auto.kind, name: auto.name, on: on) }
                ))
                .disabled(!mayChange || switching != nil)
                .accessibilityIdentifier("tags-auto-\(auto.kind.rawValue)")
            }
            if let failed {
                Text(failed)
                    .font(.footnote)
                    .foregroundStyle(Theme.errorInk)
            }
        } header: {
            Text("Automatic")
        } footer: {
            Text("Every document has these: when it was made and last edited, and by whom. Nobody sets them. A note’s Info and search always say them; switched on, its tags row does too, for everyone.")
        }
    }

    private func switchAuto(_ kind: TagKind, name: String, on: Bool) {
        switching = kind
        failed = nil
        Task {
            if on {
                failed = await workspace.createTag(TagDef(name: name, values: [], kind: kind), value: nil, on: nil)
            } else {
                failed = await workspace.deleteTag(name)
            }
            switching = nil
        }
    }
}

/// A tag as the list shows it: its name, its values, and what they mean.
private struct TagListRow: View {
    let def: TagDef

    var body: some View {
        VStack(alignment: .leading, spacing: 8) {
            Text(def.name)
                .font(.body.weight(.semibold))
                .foregroundStyle(Theme.text1)
            if def.isDate || def.kind == .person {
                Text(def.isDate ? "A day" : "A person")
                    .font(.subheadline)
                    .foregroundStyle(Theme.text2)
            }
            ChipFlow {
                ForEach(def.values, id: \.self) { value in
                    Text(value)
                        .font(.subheadline)
                        .foregroundStyle(Theme.text1)
                        .padding(.horizontal, 10)
                        .padding(.vertical, 5)
                        .background(Theme.sunken, in: Capsule())
                }
            }
            if let desc = def.desc {
                Text(desc)
                    .font(.footnote)
                    .foregroundStyle(Theme.text2)
            }
        }
        .padding(.vertical, 4)
        .frame(maxWidth: .infinity, alignment: .leading)
        .contentShape(Rectangle())
        .accessibilityElement(children: .combine)
    }
}

import DoklinKit
import SwiftUI

/// Drive storage, the superadmin's: how much the Drive holds now, and its
/// limits to set (docs/drive.md, *Limits and settings*) — what it holds in
/// all, and the largest file it takes, in GB. The Mac's Drive storage page,
/// in the same words (`DriveWords` ⇄ src/driveWords.ts). The bounds are the
/// worker's (rule 8): a number outside them is refused in its sentence, shown
/// as it is.
struct DriveStorageView: View {
    let workspace: Workspace

    @State private var limits: DriveLimits?
    @State private var storage: DriveStorage?
    @State private var cap = ""
    @State private var largest = ""
    @State private var problem: String?
    @State private var saving = false
    @State private var saved = false

    var body: some View {
        Form {
            if let storage {
                Section {
                    VStack(alignment: .leading, spacing: 8) {
                        Text(DriveWords.usedOf(storage.used, storage.capBytes))
                            .font(.headline)
                        ProgressView(value: Double(min(storage.used, storage.capBytes)), total: Double(max(storage.capBytes, 1)))
                    }
                    .padding(.vertical, 4)
                    .accessibilityIdentifier("drive-limits-used")
                }
            }
            Section {
                gigabytes(DriveWords.holdsUpTo, $cap, id: "drive-limits-cap")
                gigabytes(DriveWords.largestFile, $largest, id: "drive-limits-largest")
            } footer: {
                if let problem {
                    Text(problem)
                        .foregroundStyle(Theme.errorInk)
                        .accessibilityIdentifier("drive-limits-problem")
                }
            }
            Section {
                Button {
                    Task { await save() }
                } label: {
                    HStack {
                        Text(DriveWords.saveLimits)
                        if saving { Spacer(); ProgressView() } else if saved { Spacer(); Image(systemName: "checkmark") }
                    }
                }
                .disabled(saving || limits == nil || changes == (nil, nil))
                .accessibilityIdentifier("drive-limits-save")
            }
            // What Cloudflare counts for this storage against the plan.
            if workspace.may("usage.see") {
                Section {
                    NavigationLink(value: Route.usage) {
                        Label(UsageWords.title, systemImage: "chart.bar.xaxis")
                    }
                    .accessibilityIdentifier("drive-to-usage")
                }
            }
        }
        .navigationTitle(DriveWords.storageTitle)
        .navigationBarTitleDisplayMode(.inline)
        .task { await load() }
        .refreshable { await load() }
    }

    private func gigabytes(_ label: String, _ value: Binding<String>, id: String) -> some View {
        LabeledContent(label) {
            HStack(spacing: 4) {
                TextField("", text: value)
                    .keyboardType(.decimalPad)
                    .multilineTextAlignment(.trailing)
                    .frame(maxWidth: 90)
                    .accessibilityIdentifier(id)
                Text("GB").foregroundStyle(Theme.text2)
            }
        }
        .onChange(of: value.wrappedValue) { _, _ in saved = false }
    }

    private func load() async {
        do {
            let state = try await workspace.drive.client.state()
            if let now = state.limits { show(now) }
            storage = try await workspace.drive.client.storage()
            problem = nil
        } catch {
            problem = DriveModel.words(error)
        }
    }

    private func show(_ now: DriveLimits) {
        limits = now
        cap = Self.gb(now.capBytes)
        largest = Self.gb(now.maxFileBytes)
    }

    /// Bytes as the field shows them, in decimal GB: "100", "0.05".
    static func gb(_ bytes: Int) -> String {
        let value = Double(bytes) / 1e9
        return value == value.rounded() ? String(Int(value)) : String(format: "%g", value)
    }

    /// GB as typed, in whole bytes; nil when it is not a number.
    static func bytes(_ typed: String) -> Int? {
        let text = typed.replacingOccurrences(of: ",", with: ".").trimmingCharacters(in: .whitespaces)
        guard let value = Double(text), value.isFinite, value > 0 else { return nil }
        return Int((value * 1e9).rounded())
    }

    /// What differs from the limits as they are: either, both or neither.
    private var changes: (cap: Int?, largest: Int?) {
        guard let limits else { return (nil, nil) }
        let cap = Self.bytes(self.cap).flatMap { $0 == limits.capBytes ? nil : $0 }
        let largest = Self.bytes(self.largest).flatMap { $0 == limits.maxFileBytes ? nil : $0 }
        return (cap, largest)
    }

    private func save() async {
        let asked = changes
        saving = true
        defer { saving = false }
        do {
            show(try await workspace.drive.client.setLimits(maxFileBytes: asked.largest, capBytes: asked.cap))
            problem = nil
            saved = true
            storage = try? await workspace.drive.client.storage()
        } catch {
            problem = DriveModel.words(error)
        }
    }
}

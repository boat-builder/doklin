import DoklinKit
import SwiftUI

/// The uploads of this iPhone in words (`DriveUploads`, src/DriveUploads.tsx):
/// what the one line above the tabs says, and each upload's own line.
enum DriveUploadWords {
    /// The refusals a person answers in a sheet; any other is said in the
    /// list, with Try again (`ASKED_CODES`).
    static let asked = ["exists", "deleted", "unseen", "too_large", "full"]

    /// Whether an upload stopped at a question this app can put: one of
    /// `asked`, with what the question shows.
    static func isAsked(_ job: DriveUploadJob) -> Bool {
        guard job.state == .asking, let question = job.question, asked.contains(question.code) else { return false }
        if question.code == "unseen" {
            let refused = question.refused
            return refused.file != nil && refused.current != nil
        }
        return true
    }

    /// The upload the one line is about: the one moving, else the first.
    static func current(_ jobs: [DriveUploadJob]) -> DriveUploadJob? {
        jobs.first { $0.state == .uploading } ?? jobs.first { $0.state == .waiting }
    }

    /// The one line above the tabs: "Uploading intro.mov".
    static func line(_ jobs: [DriveUploadJob]) -> String {
        if let moving = current(jobs) { return DriveWords.uploadingName(moving.name) }
        return jobs.allSatisfy { $0.state == .paused } ? DriveWords.uploadsPaused : DriveWords.uploadsStopped
    }

    /// The list's title: "Uploading 1 of 3".
    static func title(_ jobs: [DriveUploadJob], landed: Int) -> String {
        if current(jobs) != nil { return DriveWords.uploadingCount(landed + 1, landed + jobs.count) }
        return jobs.allSatisfy { $0.state == .paused } ? DriveWords.uploadsPaused : DriveWords.uploadsStopped
    }

    /// Under an upload's name.
    static func line(_ job: DriveUploadJob, left: Double?, snoozed: Bool) -> String {
        switch job.state {
        case .failed:
            return job.error ?? ""
        case .asking:
            return isAsked(job) && !snoozed ? DriveWords.needsAnswer : (job.question?.error ?? DriveWords.needsAnswer)
        case .waiting:
            return DriveWords.waiting
        case .uploading, .paused:
            if job.stalled == .offline { return DriveWords.stalledOffline }
            if job.stalled == .bulkWaits { return DriveWords.stalledBulk }
            let progress = DriveWords.progressLine(job.sent, job.size, left)
            return job.state == .paused ? "\(DriveWords.paused) · \(progress)" : progress
        }
    }
}

/// The uploads' one line above the tabs, while nothing else has the bar:
/// "Uploading intro.mov", how far it is, and the bar under it. A tap opens
/// the list.
struct DriveUploadsLine: View {
    let workspace: Workspace

    @Environment(DriveDesk.self) private var desk

    var body: some View {
        let jobs = workspace.drive.uploads
        let moving = DriveUploadWords.current(jobs)
        Button {
            desk.showingUploads = true
        } label: {
            VStack(alignment: .leading, spacing: 5) {
                HStack(spacing: 8) {
                    Image(systemName: moving == nil ? "exclamationmark.arrow.triangle.2.circlepath" : "arrow.up.circle")
                        .foregroundStyle(moving == nil ? Theme.warnInk : Theme.accent)
                        .accessibilityHidden(true)
                    Text(DriveUploadWords.line(jobs))
                        .fontWeight(.medium)
                        .foregroundStyle(Theme.text1)
                        .lineLimit(1)
                        .truncationMode(.middle)
                        .frame(maxWidth: .infinity, alignment: .leading)
                    if let moving {
                        Text("\(Int((moving.fraction * 100).rounded()))%")
                            .monospacedDigit()
                            .foregroundStyle(Theme.text3)
                    }
                }
                if let moving {
                    DriveBar(fraction: moving.fraction)
                }
            }
            .contentShape(Rectangle())
        }
        .buttonStyle(.plain)
        .accessibilityHint(DriveWords.showUploads)
        .accessibilityIdentifier("drive-uploads-line")
    }
}

/// The uploads' mark at the end of the bar, while another line has it: a
/// ring as far round as the upload is. A tap opens the list.
struct DriveUploadsChip: View {
    let workspace: Workspace

    @Environment(DriveDesk.self) private var desk

    var body: some View {
        let jobs = workspace.drive.uploads
        if !jobs.isEmpty {
            let moving = DriveUploadWords.current(jobs)
            Button {
                desk.showingUploads = true
            } label: {
                ZStack {
                    Circle()
                        .stroke(Theme.border, lineWidth: 2)
                    Circle()
                        .trim(from: 0, to: moving?.fraction ?? 0)
                        .stroke(Theme.accent, style: StrokeStyle(lineWidth: 2, lineCap: .round))
                        .rotationEffect(.degrees(-90))
                    Image(systemName: moving == nil ? "exclamationmark" : "arrow.up")
                        .font(.system(size: 9, weight: .bold))
                        .foregroundStyle(moving == nil ? Theme.warnInk : Theme.accent)
                }
                .frame(width: 22, height: 22)
                .contentShape(Rectangle())
            }
            .buttonStyle(.plain)
            .accessibilityLabel(DriveUploadWords.line(jobs))
            .accessibilityHint(DriveWords.showUploads)
            .accessibilityIdentifier("drive-uploads-chip")
        }
    }
}

/// Every upload of this iPhone: how far each is and how long is left,
/// Pause and Resume, Cancel, Try again for one that failed and Answer for
/// one that asks. Raised from the bar above the tabs, over any tab.
struct DriveUploadsSheet: View {
    let workspace: Workspace

    @Environment(DriveDesk.self) private var desk
    @State private var problem: String?

    var body: some View {
        let jobs = workspace.drive.uploads
        NavigationStack {
            List {
                Section {
                    ForEach(jobs) { job in
                        row(job)
                    }
                } footer: {
                    Text(DriveWords.uploadsFooter(jobs.filter { $0.state == .waiting }.count, .phone))
                }
            }
            .listStyle(.insetGrouped)
            .navigationTitle(DriveUploadWords.title(jobs, landed: desk.landed))
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .confirmationAction) {
                    Button(DriveWords.done) { desk.showingUploads = false }
                        .accessibilityIdentifier("drive-uploads-done")
                }
            }
            .refusal($problem)
        }
        .presentationDetents([.medium, .large])
        // The last one landed: there is nothing left to list.
        .onChange(of: jobs.isEmpty) { _, empty in
            if empty { desk.showingUploads = false }
        }
    }

    @ViewBuilder private func row(_ job: DriveUploadJob) -> some View {
        let stopped = job.state == .failed || job.state == .asking
        let asked = DriveUploadWords.isAsked(job)
        VStack(alignment: .leading, spacing: 8) {
            HStack(spacing: 10) {
                VStack(alignment: .leading, spacing: 2) {
                    Text(job.name)
                        .fontWeight(.medium)
                        .foregroundStyle(Theme.text1)
                        .lineLimit(1)
                        .truncationMode(.middle)
                        .accessibilityIdentifier("drive-job-\(job.name)")
                    Text(DriveUploadWords.line(job, left: desk.left[job.id], snoozed: desk.snoozed.contains(job.id)))
                        .font(.footnote)
                        .foregroundStyle(job.state == .failed ? Theme.errorInk : Theme.text3)
                }
                .frame(maxWidth: .infinity, alignment: .leading)
                if job.state == .uploading || job.state == .paused {
                    Button(job.state == .paused ? DriveWords.resume : DriveWords.pause) {
                        run { try await workspace.drive.pause(job, job.state == .uploading) }
                    }
                } else if asked {
                    Button(DriveWords.answer) {
                        _ = desk.snoozed.remove(job.id)
                    }
                    .fontWeight(.semibold)
                } else if stopped {
                    Button(DriveWords.tryAgain) {
                        run { try await workspace.drive.answer(job, .again) }
                    }
                }
                Button {
                    run { try await workspace.drive.cancel(job) }
                } label: {
                    Image(systemName: "xmark.circle.fill")
                        .foregroundStyle(Theme.text3)
                }
                .accessibilityLabel("\(DriveWords.cancelUpload): \(job.name)")
            }
            // Each button is its own: a row of a list would press them all.
            .buttonStyle(.borderless)
            if !stopped {
                DriveBar(fraction: job.fraction)
            }
        }
        .padding(.vertical, 4)
    }

    private func run(_ act: @escaping @MainActor () async throws -> Void) {
        Task {
            do {
                try await act()
            } catch {
                problem = DriveModel.words(error)
            }
        }
    }
}

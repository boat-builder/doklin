import DoklinKit
import SwiftUI
import UIKit

/// The files the viewer is opened on, and which is first.
struct DriveViewing: Identifiable {
    let id = UUID()
    let files: [DriveFile]
    let start: Int
    let folderName: String
}

/// What the Drive raises over whatever is on screen (docs/drive-plan.md,
/// *Replacing a file*): the questions an upload stopped at, the names that
/// were taken before one started, and the list of uploads. One sheet at a
/// time, a question before the list. A person is asked only when their
/// upload would bury a version they have not seen, and when a name is
/// taken; everything else is a note.
///
/// `WorkspaceView` hosts it once, for every tab, where it also says the
/// notes when an upload lands. A full-screen cover hosts its own (`cover`),
/// since nothing rises from under one: the viewer's New version asks there.
struct DriveRaised: ViewModifier {
    let workspace: Workspace
    var cover = false

    @Environment(DriveDesk.self) private var desk
    @Environment(Toaster.self) private var toaster
    @Environment(Shell.self) private var shell
    @Environment(Workspaces.self) private var device

    enum Sheet: Identifiable, Equatable {
        case used(UUID)
        case several
        case clash(UUID)
        case asking(String)
        case uploads

        var id: String {
            switch self {
            case .used(let id): "used:\(id.uuidString)"
            case .several: "several"
            case .clash(let id): "clash:\(id.uuidString)"
            case .asking(let id): "asking:\(id)"
            case .uploads: "uploads"
            }
        }
    }

    /// What is up now: the first question there is, else the list when it
    /// was asked for. Nothing from under a sheet or a cover of the Drive's.
    private var raised: Sheet? {
        if !cover, !desk.covers.isEmpty { return nil }
        if let ask = desk.used.first { return .used(ask.id) }
        if desk.several != nil { return .several }
        if let clash = desk.clashes.first { return .clash(clash.id) }
        if let job = workspace.drive.uploads.first(where: { DriveUploadWords.isAsked($0) && !desk.snoozed.contains($0.id) }) {
            return .asking(job.id)
        }
        if desk.showingUploads, !cover, !workspace.drive.uploads.isEmpty { return .uploads }
        return nil
    }

    @ViewBuilder
    func body(content: Content) -> some View {
        let raised = self.raised
        let asked = Binding<Sheet?>(
            get: { raised },
            set: { now in
                if now == nil, raised == .uploads { desk.showingUploads = false }
            }
        )
        let shown = content.sheet(item: asked) { which in
            sheet(which)
                .environment(desk)
                .environment(toaster)
                .environment(shell)
                .environment(device)
        }
        if cover {
            shown
        } else {
            shown.modifier(DriveTold(workspace: workspace))
        }
    }

    @ViewBuilder private func sheet(_ which: Sheet) -> some View {
        switch which {
        case .used(let id):
            if let ask = desk.used.first(where: { $0.id == id }) {
                DriveUsedQuestion(workspace: workspace, ask: ask)
            }
        case .uploads:
            DriveUploadsSheet(workspace: workspace)
        case .several:
            if let several = desk.several {
                DriveSeveralQuestion(names: several.clashes.map(\.name), all: several.all) { how, forAll in
                    await answerSeveral(how, forAll: forAll)
                }
            }
        case .clash(let id):
            if let clash = desk.clashes.first(where: { $0.id == id }) {
                DriveQuestionCard(
                    title: DriveWords.existsTitle(clash.name), lines: [DriveWords.existsBody],
                    actions: [
                        .init(DriveWords.replace, .primary) { await answer(clash, .replace) },
                        .init(DriveWords.keepBoth) { await answer(clash, .keepBoth) },
                        .init(DriveWords.cancel, .quiet) { await answer(clash, .skip) },
                    ]
                )
                .accessibilityIdentifier("drive-q-exists")
            }
        case .asking(let id):
            if let job = workspace.drive.uploads.first(where: { $0.id == id }) {
                DriveJobQuestion(workspace: workspace, job: job)
            }
        }
    }

    /// One taken name, answered. *Replace* of a file documents use asks
    /// once more first (`DriveDesk.replacing`); its Cancel skips the file.
    private func answer(_ clash: DriveClash, _ how: DriveDesk.ClashAnswer) async {
        desk.clashes.removeAll { $0.id == clash.id }
        let desk = desk
        let toaster = toaster
        let drive = workspace.drive
        let data = device.dataDirectory
        let settle: @MainActor (DriveDesk.ClashAnswer) async -> Void = { how in
            do {
                try await desk.answer(clash, how, drive: drive, dataDirectory: data)
            } catch {
                desk.refused(error, about: clash.name, toaster: toaster)
            }
        }
        guard how == .replace else {
            await settle(how)
            return
        }
        await desk.replacing(clash.existing, drive: drive) {
            await settle(.replace)
        } cancel: {
            await settle(.skip)
        }
    }

    /// One answer for several names: for all of them, or for the first, the
    /// others then asked one at a time.
    private func answerSeveral(_ how: DriveDesk.ClashAnswer, forAll: Bool) async {
        guard let several = desk.several, let first = several.clashes.first else {
            desk.several = nil
            return
        }
        desk.several = nil
        if forAll {
            for clash in several.clashes { await answer(clash, how) }
        } else {
            desk.clashes.append(contentsOf: several.clashes.dropFirst())
            await answer(first, how)
        }
    }
}

/// What the Drive says of its own accord, hosted once a workspace: how fast
/// the uploads go, the note when one lands, and a refusal the app words.
private struct DriveTold: ViewModifier {
    let workspace: Workspace

    @Environment(DriveDesk.self) private var desk
    @Environment(Toaster.self) private var toaster
    @Environment(Shell.self) private var shell

    func body(content: Content) -> some View {
        content
            .onChange(of: workspace.drive.uploads, initial: true) { _, jobs in
                desk.took(jobs)
            }
            .onChange(of: workspace.drive.landed?.job.id) { _, _ in
                guard let told = workspace.drive.landed else { return }
                if !workspace.drive.uploads.isEmpty { desk.counted() }
                Task { await say(told) }
            }
            .alert(
                desk.refusal?.title ?? "",
                isPresented: Binding(get: { desk.refusal != nil }, set: { if !$0 { desk.refusal = nil } }),
                presenting: desk.refusal
            ) { refusal in
                if refusal.deleted {
                    Button(DriveWords.showDeleted) { shell.showDrive(.deleted) }
                }
                Button(DriveWords.ok, role: .cancel) {}
            } message: { refusal in
                Text(refusal.body)
            }
    }

    /// An upload landed: the note (*Replacing a file*). A new file says
    /// nothing: its tile is there.
    private func say(_ told: DriveUploaded) async {
        let committed = told.committed
        let file = committed.file
        let aimed = desk.aimed(told.job.id)
        // A viewer on screen says it of its own files, over the cover.
        if desk.covers.contains(where: { $0.hasPrefix("viewer:") }) { return }
        if committed.unchanged == true {
            toaster.show(DriveWords.noteSameVersion(file.name), tone: .info)
        } else if committed.keptBoth == true {
            toaster.show(DriveWords.noteKeptBoth(file.name))
        } else if !committed.created {
            if let aimed, aimed.folder != file.folder || aimed.name != file.name {
                // Renamed or moved meanwhile: the note says where it is.
                let way = (try? await workspace.drive.client.file(space: file.space, id: file.id))?.trail.map(\.name) ?? []
                let place = way.isEmpty ? desk.spaceName(file.space, in: workspace.drive) : way.joined(separator: "/")
                toaster.show(DriveWords.noteUpdated(file.name, file.version, movedTo: place))
            } else {
                toaster.show(DriveWords.noteUpdated(file.name, file.version))
            }
        }
    }
}

/* ---------- The card ---------- */

/// One answer to a question. The first is the default: the one filled.
struct DriveQuestionAction: Identifiable {
    let label: String
    let kind: DrivePhoneButton.Kind
    let run: @MainActor () async -> Void

    var id: String { label }

    init(_ label: String, _ kind: DrivePhoneButton.Kind = .plain, run: @escaping @MainActor () async -> Void) {
        self.label = label
        self.kind = kind
        self.run = run
    }
}

/// The sheet every question stands in, as the design's: a title that is
/// the question, a line or two beneath, what it shows, its answers one
/// under the other with the default first and Cancel last, and a small
/// line at the foot. As tall as what it holds. It is answered, never
/// swiped away.
struct DriveQuestionCard<Middle: View>: View {
    let title: String
    var lines: [String] = []
    var foot: String?
    let actions: [DriveQuestionAction]
    @ViewBuilder var middle: () -> Middle

    @State private var height: CGFloat = 320
    @State private var busy = false

    var body: some View {
        ScrollView {
            VStack(alignment: .leading, spacing: 12) {
                Text(title)
                    .font(.title3.weight(.semibold))
                    .foregroundStyle(Theme.text1)
                    .fixedSize(horizontal: false, vertical: true)
                    .accessibilityAddTraits(.isHeader)
                ForEach(lines, id: \.self) { line in
                    Text(line)
                        .font(.subheadline)
                        .foregroundStyle(Theme.text2)
                        .fixedSize(horizontal: false, vertical: true)
                }
                middle()
                VStack(spacing: 8) {
                    ForEach(actions) { action in
                        Button(action.label) {
                            busy = true
                            Task {
                                await action.run()
                                busy = false
                            }
                        }
                        .buttonStyle(DrivePhoneButton(kind: action.kind))
                        .disabled(busy)
                        .accessibilityIdentifier("drive-q-\(action.label)")
                    }
                }
                .padding(.top, 4)
                if let foot {
                    Text(foot)
                        .font(.footnote)
                        .foregroundStyle(Theme.text3)
                        .multilineTextAlignment(.center)
                        .frame(maxWidth: .infinity)
                        .fixedSize(horizontal: false, vertical: true)
                }
            }
            .padding(.horizontal, 16)
            .padding(.top, 24)
            .padding(.bottom, 12)
            .frame(maxWidth: 520)
            .frame(maxWidth: .infinity)
            .onGeometryChange(for: CGFloat.self) { proxy in
                proxy.size.height
            } action: { tall in
                height = tall
            }
        }
        .scrollBounceBehavior(.basedOnSize)
        .presentationDetents([.height(height)])
        .presentationDragIndicator(.hidden)
        .interactiveDismissDisabled()
    }
}

extension DriveQuestionCard where Middle == EmptyView {
    init(title: String, lines: [String] = [], foot: String? = nil, actions: [DriveQuestionAction]) {
        self.init(title: title, lines: lines, foot: foot, actions: actions) { EmptyView() }
    }
}

/// Before a replace of a file documents use (*Replacing a file*): how many
/// use it and what they will show, with **Show the documents**, which lists
/// them in place. Opening one lets go of the replace.
struct DriveUsedQuestion: View {
    let workspace: Workspace
    let ask: DriveUsedAsk

    @Environment(DriveDesk.self) private var desk
    @Environment(Shell.self) private var shell
    @Environment(Toaster.self) private var toaster
    @State private var listing = false

    var body: some View {
        DriveQuestionCard(
            title: DriveWords.usedReplaceTitle(ask.file.name, ask.uses.count, more: ask.more), lines: [DriveWords.usedReplaceBody],
            actions: actions
        ) {
            if listing {
                DriveUsedList(workspace: workspace, uses: ask.uses, more: ask.more) { path in
                    Task {
                        take()
                        await ask.cancel()
                        shell.openFromDrive(path)
                    }
                } missing: { words in
                    toaster.show(words, tone: .error)
                }
            }
        }
        .task {
            if workspace.knownDocuments == nil { await workspace.loadDocuments() }
        }
        .accessibilityIdentifier("drive-q-used")
    }

    private var actions: [DriveQuestionAction] {
        var all: [DriveQuestionAction] = [
            .init(DriveWords.replace, .primary) {
                take()
                await ask.replace()
            }
        ]
        if !listing {
            all.append(.init(DriveWords.showDocuments) { listing = true })
        }
        all.append(
            .init(DriveWords.cancel, .quiet) {
                take()
                await ask.cancel()
            }
        )
        return all
    }

    /// Answered: the next question, if there is one, takes its place.
    private func take() {
        desk.used.removeAll { $0.id == ask.id }
    }
}

/// Several names are taken. Ticked, the answer is for all of them;
/// unticked, each is then asked as one file is.
struct DriveSeveralQuestion: View {
    let names: [String]
    /// How many files were chosen, the taken ones among them.
    let all: Int
    let answer: @MainActor (DriveDesk.ClashAnswer, Bool) async -> Void

    @State private var forAll = true

    var body: some View {
        DriveQuestionCard(
            title: DriveWords.severalTitle(names.count, all), lines: [DriveWords.severalBody(names, all - names.count)],
            actions: [
                .init(DriveWords.replace, .primary) { await answer(.replace, forAll) },
                .init(DriveWords.keepBoth) { await answer(.keepBoth, forAll) },
                .init(DriveWords.skipThese, .quiet) { await answer(.skip, forAll) },
            ]
        ) {
            Toggle(DriveWords.doForAll(names.count), isOn: $forAll)
                .tint(Theme.accent)
                .accessibilityIdentifier("drive-q-for-all")
        }
    }
}

/// The question an upload stopped at, by the refusal's code.
struct DriveJobQuestion: View {
    let workspace: Workspace
    let job: DriveUploadJob

    @Environment(DriveDesk.self) private var desk
    @Environment(Shell.self) private var shell
    @Environment(Workspaces.self) private var device
    @State private var problem: String?
    @State private var yours: UIImage?
    @State private var opening: DriveViewing?

    var body: some View {
        let names = DriveNames(workspace)
        let refused = job.question?.refused
        let file = refused?.file
        Group {
            switch job.question?.code ?? "" {
            case "exists":
                DriveQuestionCard(
                    title: DriveWords.existsTitle(job.name), lines: [DriveWords.existsBody],
                    actions: [
                        .init(DriveWords.replace, .primary) { await replace(file) },
                        .init(DriveWords.keepBoth) { await answer(DriveAnswer(keepBoth: true)) },
                        .init(DriveWords.cancel, .quiet) { await cancel() },
                    ]
                )
            case "deleted":
                DriveQuestionCard(
                    title: DriveWords.deletedTitle(
                        file?.deletedBy.map(names.name) ?? "", file?.name ?? job.name, file?.deletedAt ?? Clock.now
                    ),
                    lines: [DriveWords.deletedBody],
                    actions: [
                        .init(DriveWords.restoreWithYours, .primary) { await answer(DriveAnswer(restore: true)) },
                        .init(DriveWords.cancel, .quiet) { await cancel() },
                    ]
                )
            case "unseen":
                if let file, let current = refused?.current {
                    unseen(file, current, who: names.plain(current.by).isEmpty ? current.byName : names.plain(current.by))
                }
            case "too_large":
                DriveQuestionCard(
                    title: DriveWords.tooLargeTitle(job.name), lines: [job.question?.error ?? ""],
                    actions: [.init(DriveWords.ok, .primary) { await cancel() }]
                )
            case "full":
                DriveQuestionCard(
                    title: DriveWords.fullTitle, lines: [job.question?.error ?? ""],
                    actions: [
                        .init(DriveWords.ok, .primary) { _ = desk.snoozed.insert(job.id) },
                        .init(DriveWords.showDeleted) {
                            _ = desk.snoozed.insert(job.id)
                            shell.showDrive(.deleted)
                        },
                    ]
                )
            default:
                EmptyView()
            }
        }
        .refusal($problem)
        .accessibilityIdentifier("drive-q-\(job.question?.code ?? "")")
    }

    /// The one real question: the upload would bury a version this person
    /// has not opened. Theirs and yours side by side; yours is the one
    /// outlined.
    private func unseen(_ file: DriveFile, _ current: DriveCurrent, who: String) -> some View {
        DriveQuestionCard(
            title: DriveWords.unseenTitle(who, file.name), lines: [DriveWords.unseenBody(current.version, current.at)],
            foot: DriveWords.unseenFooter(who),
            actions: [
                .init(DriveWords.makeYoursNewest, .primary) { await answer(DriveAnswer(ifRev: current.version)) },
                .init(DriveWords.keepBoth) { await answer(DriveAnswer(keepBoth: true)) },
                .init(DriveWords.cancel, .quiet) { await cancel() },
            ]
        ) {
            HStack(alignment: .top, spacing: 12) {
                VStack(alignment: .leading, spacing: 4) {
                    DriveThumbView(file: file)
                    Text(DriveWords.theirsLabel(who, current.version))
                        .font(.subheadline.weight(.semibold))
                        .foregroundStyle(Theme.text1)
                    Text(DriveWords.theirsMeta(current.size, current.at))
                        .font(.footnote)
                        .foregroundStyle(Theme.text3)
                    Button(DriveWords.open) {
                        opening = DriveViewing(files: [file], start: 0, folderName: desk.spaceName(file.space, in: workspace.drive))
                    }
                    .font(.subheadline)
                    .frame(minHeight: 28)
                    .accessibilityIdentifier("drive-q-open-theirs")
                }
                .frame(maxWidth: .infinity, alignment: .leading)
                VStack(alignment: .leading, spacing: 4) {
                    DriveThumbView(
                        picture: yours, symbol: DriveLook.symbol(file.kind), ext: DriveLook.ext(of: job.name), outlined: true
                    )
                    Text(DriveWords.yours)
                        .font(.subheadline.weight(.semibold))
                        .foregroundStyle(Theme.text1)
                    Text(DriveWords.yoursMeta(job.size, device.kind))
                        .font(.footnote)
                        .foregroundStyle(Theme.text3)
                }
                .frame(maxWidth: .infinity, alignment: .leading)
            }
        }
        // Yours is drawn from the file being uploaded.
        .task(id: job.path) {
            let path = job.path
            yours = await Task.detached { DriveThumbCache.picture(at: path, side: 180) }.value
        }
        .fullScreenCover(item: $opening) { viewing in
            DriveViewer(workspace: workspace, files: viewing.files, start: viewing.start, folderName: viewing.folderName)
                .environment(desk)
                .environment(shell)
        }
    }

    /// *Replace*: the upload becomes a new version of the file that has the
    /// name. One documents use is asked about once more first; its Cancel
    /// comes back to this question.
    private func replace(_ file: DriveFile?) async {
        guard let file else {
            await answer(DriveAnswer(file: nil))
            return
        }
        let desk = desk
        let drive = workspace.drive
        let job = job
        await desk.replacing(file, drive: drive) {
            do {
                try await drive.answer(job, DriveAnswer(file: file.id))
            } catch {
                desk.refusal = DriveRefusal(title: job.name, body: DriveModel.words(error))
            }
        } cancel: {}
    }

    private func answer(_ answer: DriveAnswer) async {
        do {
            try await workspace.drive.answer(job, answer)
        } catch {
            problem = DriveModel.words(error)
        }
    }

    private func cancel() async {
        do {
            try await workspace.drive.cancel(job)
        } catch {
            problem = DriveModel.words(error)
        }
    }
}

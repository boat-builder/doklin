import AVFoundation
import DoklinKit
import PDFKit
import SwiftUI
import UIKit
import WebKit

/// A Drive file as a block of a note, read (docs/drive.md, *Files in
/// notes*): what the editor's page draws for the same line
/// (src/driveEmbedView.ts), drawn natively.
///
/// What it shows is the file's `view`, the worker's word (rule 8): a
/// picture at its own size, never wider than the column (the small
/// thumbnail at once, then the larger, then the file); an SVG and a picture
/// that moves in a web view that runs nothing; a video under Apple's player
/// once Play is pressed, never before; an audio file as one line; one page
/// of a PDF, with ‹ › to turn pages; and the file's card for everything
/// else. A tap opens the viewer, as a tap on a link to the file does.
///
/// A file in Recently deleted says who deleted it, with Restore; one this
/// reader can't open says so; one that could not be read shows what this
/// iPhone has of it, or "Offline".
struct DriveEmbedView: View {
    let embed: DriveEmbed
    let workspace: Workspace

    @Environment(\.openURL) private var openURL
    @Environment(DriveDesk.self) private var desk: DriveDesk?
    @State private var read = Read.loading
    @State private var attempt = 0
    @State private var restoring = false
    @State private var problem: String?

    private enum Read: Equatable {
        case loading
        case found(DriveEmbedShown)
        case deleted(DriveFile)
        case closed
        case offline
    }

    /// When the file is read again: asked to, and when something changed in
    /// the Drive here (an upload landed, a file was restored).
    private struct Ask: Equatable {
        let attempt: Int
        let changes: Int
    }

    /// Whether the link is to a file of this workspace: another's is asked
    /// nothing here, and opens as a link from outside does.
    private var ours: Bool { embed.link.workspace == workspace.status?.wsId }

    /// The upload that is to become this file, while it is on its way from
    /// this iPhone.
    private var uploading: DriveUploadJob? {
        workspace.drive.uploads.first { $0.reserved == embed.link.file }
    }

    var body: some View {
        VStack(alignment: .leading, spacing: 6) {
            if !ours {
                DriveEmbedCard(kind: .file, ext: DriveLook.ext(of: embed.name), name: embed.name, line: "", open: open)
            } else if let job = uploading {
                DriveEmbedCard(
                    kind: .file, ext: DriveLook.ext(of: job.name), name: job.name,
                    line: job.state == .paused ? DriveWords.pausedWords(job.sent, job.size) : DriveWords.uploadingWords(job.sent, job.size),
                    part: job.fraction, open: nil
                )
            } else {
                switch read {
                case .loading:
                    DriveEmbedCard(kind: .file, ext: DriveLook.ext(of: embed.name), name: embed.name, line: DriveWords.loading, open: open)
                case .closed:
                    DriveEmbedCard(kind: .file, ext: DriveLook.ext(of: embed.name), name: embed.name, line: DriveWords.linkCantOpen, open: nil)
                case .offline:
                    DriveEmbedCard(
                        kind: .file, ext: DriveLook.ext(of: embed.name), name: embed.name, line: DriveWords.offline,
                        action: DriveEmbedCard.Action(label: DriveWords.tryAgain, busy: false, run: { attempt += 1 }), open: open
                    )
                case .deleted(let file):
                    DriveEmbedCard(
                        kind: file.kind, ext: file.extLabel, name: file.name,
                        line: DriveWords.embedDeleted(DriveNames(workspace).name(file.deletedBy ?? ""), file.deletedAt ?? Clock.now),
                        action: workspace.may("work")
                            ? DriveEmbedCard.Action(label: DriveWords.restore, busy: restoring, run: { restore(file) }) : nil,
                        open: nil
                    )
                case .found(let shown):
                    DriveEmbedFace(shown: shown, ratio: embed.ratio, workspace: workspace, open: open)
                        .id(shown.key)
                }
            }
            if let problem {
                Text(problem)
                    .font(.caption)
                    .foregroundStyle(Theme.errorInk)
                    .fixedSize(horizontal: false, vertical: true)
            }
        }
        .frame(maxWidth: .infinity, alignment: .leading)
        .task(id: Ask(attempt: attempt, changes: workspace.drive.changes)) { await load() }
        .accessibilityIdentifier("drive-embed")
    }

    /// Open the file in the viewer: the note's screen follows the link.
    private func open() {
        if let url = NoteLink.url(href: embed.href) { openURL(url) }
    }

    private func load() async {
        guard ours else { return }
        let drive = workspace.drive
        do {
            let info = try await drive.find(embed.link.file, in: embed.link.space)
            if workspace.directory.isEmpty { await workspace.loadDirectory() }
            let file = info.file
            if file.deletedAt != nil {
                read = .deleted(file)
                return
            }
            guard let pinned = embed.link.version, pinned != file.version else {
                read = .found(
                    DriveEmbedShown(
                        file: file, at: file.current, thumb: file.thumb, size: file.size, by: file.by, when: file.at,
                        pinned: embed.link.version
                    )
                )
                return
            }
            // Pinned to another version than the newest: that one's
            // thumbnail, size and maker.
            guard let version = try await older(pinned, of: file) else {
                read = .closed
                return
            }
            read = .found(
                DriveEmbedShown(
                    file: file, at: file.at(version: pinned), thumb: version.thumb, size: version.size, by: version.by,
                    when: version.at, pinned: pinned
                )
            )
        } catch let refused as DriveRefused where [403, 404, 410].contains(refused.status) {
            read = .closed
        } catch {
            guard !Task.isCancelled else { return }
            // What shows of it stays: only a file never read says Offline.
            if case .found = read { return }
            read = .offline
        }
    }

    /// The version of `file` numbered `number`, looked for down its list.
    private func older(_ number: Int, of file: DriveFile) async throws -> DriveVersion? {
        var after: DriveCursor?
        for _ in 0..<20 {
            let page = try await workspace.drive.client.versions(space: file.space, id: file.id, after: after)
            if let found = page.versions.first(where: { $0.version == number }) { return found }
            guard let next = page.next else { return nil }
            after = next
        }
        return nil
    }

    private func restore(_ file: DriveFile) {
        guard !restoring else { return }
        restoring = true
        problem = nil
        Task {
            defer { restoring = false }
            let drive = workspace.drive
            do {
                _ = try await drive.client.restoreFile(space: file.space, id: file.id)
                await desk?.countDeleted(drive)
                // Every block of the file reads it again.
                drive.touched()
            } catch {
                problem = DriveModel.words(error)
            }
        }
    }
}

/// The version a block shows: the file as it is now, and the version shown
/// of it, which a pinned link names.
struct DriveEmbedShown: Equatable {
    let file: DriveFile
    let at: DriveAt
    /// That version's thumbnail, its size in bytes, who made it and when.
    let thumb: DriveThumb
    let size: Int
    let by: String
    let when: Int
    /// The version the link is pinned to, when it is.
    let pinned: Int?

    var key: String { "\(at.file):\(at.version)" }
    /// A pinned block whose file has moved on.
    var newer: Bool { pinned != nil && file.version > at.version }
}

/* ---------- The file's card ---------- */

/// The file card: the kind's tile with the extension, the name, and one
/// line under it ("Figma file · 24 MB · v5 · Maya, 2 h ago"). A tap on it
/// opens the file; what can be done about its state is a button beside it.
struct DriveEmbedCard: View {
    struct Action {
        let label: String
        let busy: Bool
        let run: () -> Void
    }

    let kind: DriveKind
    let ext: String
    let name: String
    let line: String
    /// How far an upload is, when the card is one's.
    var part: Double?
    var action: Action?
    let open: (() -> Void)?

    var body: some View {
        HStack(spacing: 12) {
            if let open {
                Button(action: open) { face }
                    .buttonStyle(.plain)
            } else {
                face
            }
            if let action {
                Button(action.label, action: action.run)
                    .buttonStyle(.bordered)
                    .disabled(action.busy)
            }
        }
        .padding(12)
        .frame(maxWidth: 560, alignment: .leading)
        .background(Theme.sunken, in: RoundedRectangle(cornerRadius: 10))
        .overlay(RoundedRectangle(cornerRadius: 10).strokeBorder(Theme.border, lineWidth: 1))
    }

    private var face: some View {
        HStack(spacing: 12) {
            VStack(spacing: 3) {
                Image(systemName: DriveLook.symbol(kind))
                    .font(.system(size: 20, weight: .light))
                if !ext.isEmpty {
                    Text(ext)
                        .font(.system(size: 9, weight: .bold))
                        .kerning(0.3)
                        .lineLimit(1)
                }
            }
            // The kind's one colour, as the Mac's tile has it.
            .foregroundStyle(Theme.kind(kind))
            .frame(width: 48, height: 48)
            .background(Theme.kind(kind).opacity(0.11), in: RoundedRectangle(cornerRadius: 8))
            .overlay(RoundedRectangle(cornerRadius: 8).strokeBorder(Theme.kind(kind).opacity(0.24), lineWidth: 1))
            .accessibilityHidden(true)
            VStack(alignment: .leading, spacing: 3) {
                Text(name)
                    .font(.callout.weight(.medium))
                    .foregroundStyle(Theme.text1)
                    .lineLimit(1)
                    .truncationMode(.middle)
                if !line.isEmpty {
                    Text(line)
                        .font(.caption)
                        .foregroundStyle(Theme.text2)
                        .fixedSize(horizontal: false, vertical: true)
                }
                if let part {
                    DriveBar(fraction: part)
                        .padding(.top, 2)
                }
            }
            .frame(maxWidth: .infinity, alignment: .leading)
        }
        .contentShape(Rectangle())
        .accessibilityElement(children: .combine)
    }
}

/* ---------- A file that is there ---------- */

/// One version of a file, drawn by its `view`.
private struct DriveEmbedFace: View {
    let shown: DriveEmbedShown
    /// The part of its own size the block was resized to.
    let ratio: Double
    let workspace: Workspace
    let open: () -> Void

    /// The best picture so far: the thumbnail, the preview, the file.
    @State private var picture: UIImage?
    /// The picture's own size, once the file said it.
    @State private var natural: CGSize?
    /// The file on this iPhone, for the web view: an SVG, a picture that moves.
    @State private var web: URL?
    @State private var pages: PDFDocument?
    @State private var page = 0
    /// The page of the PDF that shows, drawn.
    @State private var sheet: UIImage?
    @State private var sheetShape: CGFloat = 0.707
    /// This iPhone cannot show it: the block is the file's card.
    @State private var cant = false
    /// The file could not be read: what there is of it stays.
    @State private var offline = false
    /// How wide the note's column is.
    @State private var column: CGFloat = 0
    @State private var playback: DriveViewerPlayback?
    @State private var starting = false
    @State private var said: String?

    init(shown: DriveEmbedShown, ratio: Double, workspace: Workspace, open: @escaping () -> Void) {
        self.shown = shown
        self.ratio = ratio
        self.workspace = workspace
        self.open = open
        _picture = State(initialValue: DriveViewerPictures.small(shown.thumb, key: shown.key))
    }

    private var file: DriveFile { shown.file }

    /// Nothing of the file is on this iPhone, and it could not be fetched.
    private var stuck: Bool { offline && picture == nil && web == nil && sheet == nil }

    /// How the block is drawn: the file's `view`, or its card for what this
    /// iPhone cannot show (a WebM is the viewer's own web view's to play),
    /// and for an HTML file, whose page is the viewer's alone.
    private var view: DriveViewKind {
        if cant || stuck { return .none }
        if file.view == .video, file.type.lowercased() == "webm" { return .none }
        if file.view == .html { return .none }
        return file.view
    }

    var body: some View {
        VStack(alignment: .leading, spacing: 6) {
            switch view {
            case .image, .preview, .svg: pictureBlock
            case .video: videoBlock
            case .audio: DriveEmbedAudio(shown: shown, workspace: workspace) { cant = true }
            case .pdf: pdfBlock
            case .html, .none: card
            }
            if let said {
                Text(said)
                    .font(.caption)
                    .foregroundStyle(Theme.text3)
                    .fixedSize(horizontal: false, vertical: true)
            }
            noteLine
        }
        .frame(maxWidth: .infinity, alignment: .leading)
        .onGeometryChange(for: CGFloat.self) { $0.size.width } action: { column = $0 }
        .task { await load() }
        .onChange(of: column) { _, _ in if pages != nil { draw() } }
        .onChange(of: playback?.refused) { _, refused in
            // The player took the link and then could not play what came.
            if refused == true {
                playback = nil
                cant = true
            }
        }
        .onChange(of: playback?.failure) { _, failure in
            if failure != nil {
                playback = nil
                said = DriveWords.couldntShow(file.name)
            }
        }
        .onDisappear { playback?.player.pause() }
    }

    /* ---------- Its size ---------- */

    /// The block's width: its own, never wider than the column, at the
    /// part of it the block was resized to. Nil until the column is known.
    private func width(own: CGFloat?) -> CGFloat? {
        guard column > 0 else { return nil }
        return max(44, min(column, own ?? column) * CGFloat(ratio))
    }

    private var ownWidth: CGFloat? {
        if let natural, natural.width > 0 { return natural.width }
        if let w = shown.thumb.w, w > 0 { return CGFloat(w) }
        return nil
    }

    /// Width over height: the file's own, else its thumbnail's.
    private func shape(or fallback: CGFloat) -> CGFloat {
        if let natural, natural.width > 0, natural.height > 0 { return natural.width / natural.height }
        if let w = shown.thumb.w, let h = shown.thumb.h, w > 0, h > 0 { return CGFloat(w) / CGFloat(h) }
        if let picture, picture.size.width > 0, picture.size.height > 0 { return picture.size.width / picture.size.height }
        return fallback
    }

    /* ---------- What is drawn ---------- */

    private var pictureBlock: some View {
        Button(action: open) {
            ZStack {
                if let web {
                    DriveEmbedWeb(file: web, type: file.type, vector: file.view == .svg) { natural = $0 }
                } else if let picture {
                    Image(uiImage: picture)
                        .resizable()
                        .scaledToFit()
                } else {
                    Theme.sunken
                    ProgressView()
                }
            }
            .aspectRatio(shape(or: 4.0 / 3.0), contentMode: .fit)
            .frame(width: width(own: ownWidth))
            .clipShape(RoundedRectangle(cornerRadius: 6))
            .overlay(alignment: .topTrailing) { tag }
            .contentShape(Rectangle())
        }
        .buttonStyle(.plain)
        .accessibilityLabel(file.name)
        .accessibilityAddTraits(.isImage)
    }

    @ViewBuilder private var videoBlock: some View {
        ZStack {
            Color.black
            if let playback {
                DriveViewerPlayer(player: playback.player)
                if !playback.ready {
                    if let picture {
                        Image(uiImage: picture)
                            .resizable()
                            .scaledToFit()
                            .allowsHitTesting(false)
                    }
                    ProgressView()
                        .tint(.white)
                        .allowsHitTesting(false)
                }
            } else {
                if let picture {
                    Image(uiImage: picture)
                        .resizable()
                        .scaledToFit()
                }
                Button(action: play) {
                    Group {
                        if starting {
                            ProgressView()
                                .tint(.white)
                        } else {
                            Image(systemName: "play.fill")
                                .font(.system(size: 20))
                                .foregroundStyle(.white)
                        }
                    }
                    .frame(width: 56, height: 56)
                    .background(.black.opacity(0.55), in: Circle())
                    .frame(maxWidth: .infinity, maxHeight: .infinity)
                    .contentShape(Rectangle())
                }
                .buttonStyle(.plain)
                .disabled(starting)
                .accessibilityLabel(DriveWords.playName(file.name))
            }
        }
        .aspectRatio(shape(or: 16.0 / 9.0), contentMode: .fit)
        .frame(width: width(own: nil))
        .clipShape(RoundedRectangle(cornerRadius: 6))
        .overlay(alignment: .topTrailing) { tag }
        .overlay(alignment: .topLeading) {
            Button(action: open) {
                Image(systemName: "arrow.up.left.and.arrow.down.right")
                    .font(.system(size: 13, weight: .semibold))
                    .foregroundStyle(.white)
                    .frame(width: 32, height: 32)
                    .background(.black.opacity(0.55), in: Circle())
                    .frame(width: 44, height: 44)
                    .contentShape(Rectangle())
            }
            .buttonStyle(.plain)
            .accessibilityLabel(DriveWords.openInViewer)
        }
    }

    @ViewBuilder private var pdfBlock: some View {
        VStack(alignment: .leading, spacing: 4) {
            Button(action: open) {
                ZStack {
                    Color.white
                    if let sheet {
                        Image(uiImage: sheet)
                            .resizable()
                            .scaledToFit()
                    } else {
                        ProgressView()
                    }
                }
                .aspectRatio(sheetShape, contentMode: .fit)
                .clipShape(RoundedRectangle(cornerRadius: 6))
                .overlay(RoundedRectangle(cornerRadius: 6).strokeBorder(Theme.border, lineWidth: 1))
                .overlay(alignment: .topTrailing) { tag }
                .contentShape(Rectangle())
            }
            .buttonStyle(.plain)
            .accessibilityLabel(DriveWords.pageOfName(page + 1, file.name))
            if let pages, pages.pageCount > 0 {
                HStack(spacing: 2) {
                    Button {
                        turn(-1)
                    } label: {
                        Image(systemName: "chevron.left")
                            .frame(width: 44, height: 36)
                            .contentShape(Rectangle())
                    }
                    .disabled(page == 0)
                    .accessibilityLabel(DriveWords.previousPage)
                    Text(DriveWords.pageOf(page + 1, pages.pageCount))
                        .font(.footnote)
                        .monospacedDigit()
                        .foregroundStyle(Theme.text2)
                    Button {
                        turn(1)
                    } label: {
                        Image(systemName: "chevron.right")
                            .frame(width: 44, height: 36)
                            .contentShape(Rectangle())
                    }
                    .disabled(page + 1 >= pages.pageCount)
                    .accessibilityLabel(DriveWords.nextPage)
                }
                .buttonStyle(.plain)
                .foregroundStyle(Theme.text1)
            }
        }
        .frame(width: width(own: nil), alignment: .leading)
    }

    private var card: some View {
        DriveEmbedCard(
            kind: file.kind, ext: file.extLabel, name: file.name,
            line: stuck
                ? DriveWords.offline
                : DriveWords.cardLine(file.kind, file.type, shown.size, shown.at.version, DriveNames(workspace).name(shown.by), shown.when),
            open: open
        )
        .overlay(alignment: .topTrailing) { tag }
    }

    /// "v1" on a pinned block.
    @ViewBuilder private var tag: some View {
        if let pinned = shown.pinned {
            Text(DriveWords.pinnedMark(pinned))
                .font(.caption2.weight(.semibold))
                .foregroundStyle(.white)
                .padding(.horizontal, 6)
                .padding(.vertical, 2)
                .background(.black.opacity(0.55), in: Capsule())
                .padding(6)
        }
    }

    /// Under the block: a pinned file that has moved on, or the dot of a
    /// version this reader has not opened, with who uploaded it.
    @ViewBuilder private var noteLine: some View {
        if shown.newer, let pinned = shown.pinned {
            Text(DriveWords.embedPinnedNewer(pinned))
                .font(.caption)
                .foregroundStyle(Theme.text3)
        } else if shown.pinned == nil, file.unseen {
            HStack(spacing: 6) {
                DriveDot()
                Text(DriveWords.embedUploaded(DriveNames(workspace).plain(file.by), file.version))
                    .font(.caption)
                    .foregroundStyle(Theme.text2)
            }
        }
    }

    /* ---------- What is fetched ---------- */

    private func load() async {
        let client = workspace.drive.client
        var previewed = false
        var previewFailed = false
        if shown.thumb.state == "made" {
            do {
                if let url = try await client.preview(space: shown.at.space, id: shown.at.file, version: shown.at.version),
                   let decoded = await DriveViewerPictures.decode(url, most: DriveViewerPictures.previewPixels)
                {
                    picture = decoded.image
                    previewed = true
                }
            } catch {
                previewFailed = true
            }
        }
        guard !Task.isCancelled else { return }
        switch view {
        case .image, .svg, .pdf:
            await loadFile()
        case .preview:
            // A type shown by its preview alone has nothing else.
            if !previewed {
                if previewFailed { offline = true } else { cant = true }
            }
        case .video, .audio, .html, .none:
            break
        }
    }

    /// The file itself, from the engine's cache: downloaded first when this
    /// iPhone does not hold it. Reading it in a note opens nothing: the
    /// dot stays until the viewer shows it.
    private func loadFile() async {
        do {
            let url = try await workspace.drive.open(shown.at, seen: false).url
            guard !Task.isCancelled else { return }
            switch file.view {
            case .svg:
                web = url
            case .pdf:
                guard let read = PDFDocument(url: url), !read.isLocked, read.pageCount > 0 else {
                    cant = true
                    return
                }
                pages = read
                draw()
            default:
                if await DriveViewerPictures.moves(url, type: file.type) {
                    web = url
                } else if let decoded = await DriveViewerPictures.decode(url, most: Self.mostPixels) {
                    guard !Task.isCancelled else { return }
                    natural = decoded.pixels
                    picture = decoded.image
                } else {
                    cant = true
                }
            }
        } catch {
            guard !Task.isCancelled else { return }
            offline = true
        }
    }

    /// The most pixels along a side a block decodes: a note may hold many.
    private static let mostPixels = 3072

    /* ---------- A PDF's pages ---------- */

    private func turn(_ by: Int) {
        guard let pages else { return }
        page = max(0, min(pages.pageCount - 1, page + by))
        draw()
    }

    /// Draw the page that shows, at the block's width.
    private func draw() {
        guard let leaf = pages?.page(at: page) else { return }
        let box = leaf.bounds(for: .cropBox)
        let turned = leaf.rotation % 180 != 0
        let size = turned ? CGSize(width: box.height, height: box.width) : box.size
        guard size.width > 0, size.height > 0 else { return }
        let shape = size.width / size.height
        // Twice the block's points: sharp on the screen, small in memory.
        let wide = (width(own: nil) ?? 390) * 2
        sheetShape = shape
        sheet = leaf.thumbnail(of: CGSize(width: wide, height: wide / shape), for: .cropBox)
    }

    /* ---------- A video ---------- */

    /// Play was pressed: the player is made on the file's `view` link, as
    /// the viewer's is, and plays.
    private func play() {
        guard !starting else { return }
        starting = true
        said = nil
        Task {
            defer { starting = false }
            do {
                let link = try await workspace.drive.client.viewLink(shown.at)
                let asset = AVURLAsset(url: link)
                guard try await asset.load(.isPlayable) else {
                    cant = true
                    return
                }
                let made = DriveViewerPlayback(asset: asset)
                DriveEmbedPlaying.took(made.player)
                playback = made
                made.start()
            } catch {
                if DriveViewerPlayback.cannotPlay(error) {
                    cant = true
                } else {
                    said = DriveModel.words(error)
                }
            }
        }
    }
}

/// One plays at a time: a block that starts playing pauses the one before.
@MainActor
enum DriveEmbedPlaying {
    private static weak var current: AVPlayer?

    static func took(_ player: AVPlayer) {
        if let current, current !== player { current.pause() }
        current = player
    }
}

/* ---------- An audio file ---------- */

/// An audio file's player: made when Play is first pressed, on the file's
/// `view` link.
@MainActor
@Observable
final class DriveEmbedSound {
    private(set) var playing = false
    private(set) var time: Double = 0
    private(set) var length: Double = 0
    private(set) var loading = false
    /// This iPhone cannot play the file.
    private(set) var refused = false
    private(set) var failure: String?
    @ObservationIgnored private var player: AVPlayer?
    @ObservationIgnored private var ticking: Any?
    @ObservationIgnored private var watches: [NSKeyValueObservation] = []

    /// Play, or pause. `link` is asked for the file's address the first time.
    func toggle(_ link: () async throws -> URL) async {
        if let player {
            if playing {
                player.pause()
            } else {
                if length > 0, time >= length - 0.25 { _ = await player.seek(to: .zero) }
                DriveEmbedPlaying.took(player)
                player.play()
            }
            return
        }
        guard !loading else { return }
        loading = true
        failure = nil
        defer { loading = false }
        do {
            let asset = AVURLAsset(url: try await link())
            guard try await asset.load(.isPlayable) else {
                refused = true
                return
            }
            let seconds = try await asset.load(.duration).seconds
            length = seconds.isFinite ? max(0, seconds) : 0
            let made = AVPlayer(playerItem: AVPlayerItem(asset: asset))
            watch(made)
            player = made
            // Heard with the iPhone's switch on silent, as a video is.
            try? AVAudioSession.sharedInstance().setCategory(.playback)
            DriveEmbedPlaying.took(made)
            made.play()
        } catch {
            if DriveViewerPlayback.cannotPlay(error) {
                refused = true
            } else {
                failure = DriveModel.words(error)
            }
        }
    }

    func seek(_ seconds: Double) {
        time = seconds
        player?.seek(to: CMTime(seconds: seconds, preferredTimescale: 600))
    }

    /// The line left the screen: nothing plays on.
    func stop() {
        player?.pause()
        if let ticking { player?.removeTimeObserver(ticking) }
        ticking = nil
        watches = []
        player = nil
        playing = false
    }

    private func watch(_ player: AVPlayer) {
        watches.append(
            player.observe(\.timeControlStatus, options: [.initial, .new]) { [weak self] player, _ in
                let on = player.timeControlStatus != .paused
                Task { @MainActor in self?.playing = on }
            }
        )
        ticking = player.addPeriodicTimeObserver(forInterval: CMTime(seconds: 0.25, preferredTimescale: 600), queue: .main) { [weak self] now in
            let seconds = now.seconds
            Task { @MainActor in self?.ticked(seconds) }
        }
    }

    private func ticked(_ seconds: Double) {
        if seconds.isFinite { time = max(0, seconds) }
    }
}

/// An audio file in a note: one line — play, the name, where it is, the time.
private struct DriveEmbedAudio: View {
    let shown: DriveEmbedShown
    let workspace: Workspace
    /// This iPhone cannot play it: the block shows the file's card.
    let cant: () -> Void

    @State private var sound = DriveEmbedSound()
    /// Where the bar is dragged to, while it is.
    @State private var scrubbing: Double?

    var body: some View {
        VStack(alignment: .leading, spacing: 4) {
            HStack(spacing: 10) {
                Button {
                    Task { await toggle() }
                } label: {
                    Group {
                        if sound.loading {
                            ProgressView()
                                .tint(.white)
                        } else {
                            Image(systemName: sound.playing ? "pause.fill" : "play.fill")
                                .font(.system(size: 14))
                        }
                    }
                    .foregroundStyle(.white)
                    .frame(width: 36, height: 36)
                    .background(Theme.accent, in: Circle())
                    .frame(width: 44, height: 44)
                    .contentShape(Rectangle())
                }
                .buttonStyle(.plain)
                .disabled(sound.loading)
                .accessibilityLabel(DriveWords.playOrPauseName(shown.file.name))
                VStack(alignment: .leading, spacing: 0) {
                    Text(shown.file.name)
                        .font(.callout)
                        .foregroundStyle(Theme.text1)
                        .lineLimit(1)
                        .truncationMode(.middle)
                    Slider(
                        value: Binding(get: { scrubbing ?? sound.time }, set: { scrubbing = $0 }),
                        in: 0...max(sound.length, 1)
                    ) { editing in
                        if !editing, let to = scrubbing {
                            sound.seek(to)
                            scrubbing = nil
                        }
                    }
                    .disabled(sound.length <= 0)
                    .accessibilityLabel(DriveWords.position)
                }
                if sound.length > 0 {
                    Text("\(DriveWords.clockWords(scrubbing ?? sound.time)) / \(DriveWords.clockWords(sound.length))")
                        .font(.caption)
                        .monospacedDigit()
                        .foregroundStyle(Theme.text2)
                }
            }
            .padding(.horizontal, 8)
            .padding(.vertical, 6)
            .frame(maxWidth: 560, alignment: .leading)
            .background(Theme.sunken, in: RoundedRectangle(cornerRadius: 10))
            .overlay(RoundedRectangle(cornerRadius: 10).strokeBorder(Theme.border, lineWidth: 1))
            if let failure = sound.failure {
                Text(failure)
                    .font(.caption)
                    .foregroundStyle(Theme.text3)
                    .fixedSize(horizontal: false, vertical: true)
            }
        }
        .onChange(of: sound.refused) { _, refused in
            if refused { cant() }
        }
        .onDisappear { sound.stop() }
    }

    private func toggle() async {
        let client = workspace.drive.client
        let at = shown.at
        await sound.toggle { try await client.viewLink(at) }
    }
}

/* ---------- An SVG, and a picture that moves ---------- */

/// The cached file as an `<img>` in the viewer's own kind of web view
/// (`DriveViewerWeb`): no script of the page's, nothing from the network,
/// never left for another page. It takes no touches: a tap is the block's.
private struct DriveEmbedWeb: UIViewRepresentable {
    let file: URL
    let type: String
    let vector: Bool
    /// The picture's own size, read from the picture.
    let measured: (CGSize) -> Void

    func makeCoordinator() -> Coordinator { Coordinator(self) }

    func makeUIView(context: Context) -> WKWebView {
        let coordinator = context.coordinator
        coordinator.files.files["picture"] = DriveViewerWebFiles.Served(url: file, mime: DriveViewerPictures.mime(type))
        let view = DriveViewerWeb.view(files: coordinator.files, video: false)
        view.navigationDelegate = coordinator
        view.isUserInteractionEnabled = false
        view.scrollView.isScrollEnabled = false
        view.accessibilityElementsHidden = true
        let html = """
            <!doctype html>
            <meta charset="utf-8">
            <meta name="viewport" content="width=device-width, initial-scale=1, maximum-scale=1, user-scalable=no">
            <style>
            html, body { margin: 0; height: 100%; background: transparent; overflow: hidden; }
            img { display: block; width: 100%; height: 100%; object-fit: contain; }
            </style>
            <body><img src="\(DriveViewerWeb.picture)" alt=""></body>
            """
        let controller = view.configuration.userContentController
        DriveViewerWeb.offline { [weak view] list in
            if let list { controller.add(list) }
            view?.loadHTMLString(html, baseURL: DriveViewerWeb.page)
        }
        return view
    }

    func updateUIView(_ view: WKWebView, context: Context) {
        context.coordinator.parent = self
    }

    final class Coordinator: NSObject, WKNavigationDelegate {
        var parent: DriveEmbedWeb
        let files = DriveViewerWebFiles()

        init(_ parent: DriveEmbedWeb) {
            self.parent = parent
        }

        func webView(_ webView: WKWebView, decidePolicyFor action: WKNavigationAction) async -> WKNavigationActionPolicy {
            DriveViewerWeb.own(action) ? .allow : .cancel
        }

        /// The picture is in: its own size is the block's shape.
        func webView(_ webView: WKWebView, didFinish navigation: WKNavigation!) {
            let read = "(function () { var i = document.images[0]; return i ? [i.naturalWidth, i.naturalHeight] : null; })()"
            webView.evaluateJavaScript(read) { [weak self] result, _ in
                guard let self else { return }
                let sides = (result as? [Any])?.compactMap { ($0 as? NSNumber)?.doubleValue } ?? []
                if sides.count == 2, sides[0] > 0, sides[1] > 0 {
                    self.parent.measured(CGSize(width: sides[0], height: sides[1]))
                }
            }
        }
    }
}

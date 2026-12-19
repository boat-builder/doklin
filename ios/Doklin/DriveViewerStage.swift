import AVFoundation
import DoklinKit
import ImageIO
import SwiftUI
import UIKit

/// One version on the viewer's stage (docs/drive.md, *The viewer*).
/// What shows first is the small thumbnail, at once; then the larger
/// preview; then the file, which arrives saying "Loading 12 of 48 MB".
///
/// Which stage it is comes from the file's `view`, the worker's word for
/// how it is shown (rule 8): a picture that zooms (`DriveViewerZoom`), an
/// SVG or a moving picture in a web view (`DriveViewerWebPicture`), a
/// preview alone, a PDF in Quick Look, a video in Apple's player on a
/// `view` link (a WebM in a web view on the same link), an audio file under
/// Apple's controls on the same kind of link, an HTML file's page in a web
/// view (`DriveViewerWebPage`), or the file's card with Open in… for what
/// cannot be shown here.
///
/// Only the file on screen fetches its file; the ones beside it stop at
/// their previews.
struct DriveViewerStage: View {
    let model: DriveViewerModel
    let shown: DriveViewerShown
    /// Whether this is the file on screen.
    let active: Bool
    /// The room the bars take, for a stage that does not lie under them.
    let insets: EdgeInsets
    let backdrop: DriveViewerBackdrop

    private enum Content: Equatable {
        case waiting
        /// `picture` is the file itself, or all there is to show of it.
        case picture
        case web(URL)
        case page(URL)
        case pdf(URL)
        case video
        case audio
        case webm(URL)
    }

    private struct Run: Equatable {
        let active: Bool
        let attempt: Int
    }

    /// The best picture so far: the thumbnail, the preview, the file.
    @State private var picture: UIImage?
    /// The larger thumbnail on this iPhone, once it is here.
    @State private var poster: URL?
    @State private var content = Content.waiting
    @State private var playback: DriveViewerPlayback?
    /// The web view drew its picture: what lay under it goes.
    @State private var drawn = false
    /// The file, or its link, is being asked for.
    @State private var loading = false
    /// What went wrong, with Try again.
    @State private var failure: String?
    /// Why the file's card shows in place of the file.
    @State private var cant: String?
    @State private var attempt = 0

    init(model: DriveViewerModel, shown: DriveViewerShown, active: Bool, insets: EdgeInsets, backdrop: DriveViewerBackdrop) {
        self.model = model
        self.shown = shown
        self.active = active
        self.insets = insets
        self.backdrop = backdrop
        _picture = State(initialValue: DriveViewerPictures.small(shown.thumb, key: shown.key))
    }

    private var file: DriveFile { shown.file }

    private var touches: DriveViewerTouches {
        DriveViewerTouches(
            tapped: { [model] in model.toggleBars() },
            pulled: { [model] in model.pulled($0) },
            released: { [model] distance, speed in model.released(distance, speed: speed) }
        )
    }

    var body: some View {
        ZStack {
            face
            if let failure {
                says(failure)
            } else if let arriving {
                DriveViewerArriving(words: arriving.words, part: arriving.part)
                    .frame(maxHeight: .infinity, alignment: picture == nil ? .center : .bottom)
                    .padding(.bottom, picture == nil ? 0 : insets.bottom + 64)
                    .allowsHitTesting(false)
            }
        }
        .frame(maxWidth: .infinity, maxHeight: .infinity)
        .clipped()
        .task(id: Run(active: active, attempt: attempt)) { await load() }
        .onChange(of: active) { _, now in
            // A video plays as it opens; an audio file waits for its person.
            if !now { playback?.player.pause() } else if file.view == .video { playback?.start() }
        }
        .onChange(of: playback?.ready) { _, ready in
            if ready == true, active { model.show(shown) }
        }
        .onChange(of: playback?.refused) { _, refused in
            // The player took the link and then could not play what came.
            if refused == true { cant = cantPlay }
        }
        .onChange(of: playback?.failure) { _, said in
            if said != nil { failure = DriveWords.couldntShow(file.name) }
        }
        .onDisappear { playback?.player.pause() }
    }

    /* ---------- What is drawn ---------- */

    @ViewBuilder private var face: some View {
        if let cant {
            card(cant)
        } else {
            switch content {
            case .web(let url):
                ZStack {
                    if !drawn, let picture { still(picture) }
                    DriveViewerWebPicture(
                        file: url, type: file.type, vector: file.view == .svg, backdrop: file.seeThrough ? backdrop : nil, touches: touches,
                        measured: { model.measured($0, of: shown) },
                        drew: {
                            drawn = true
                            if active { model.show(shown) }
                        }
                    )
                }
            case .pdf(let url):
                DriveViewerQuickLook(url: url)
                    .padding(insets)
            case .page(let url):
                DriveViewerWebPage(file: url, name: file.name) {
                    if active { model.show(shown) }
                }
                .padding(insets)
            case .video:
                if let playback {
                    ZStack {
                        DriveViewerPlayer(player: playback.player)
                        if !playback.ready, let picture {
                            still(picture)
                                .allowsHitTesting(false)
                        }
                    }
                    .padding(insets)
                }
            case .audio:
                if let playback {
                    ZStack {
                        DriveViewerPlayer(player: playback.player)
                        sounding
                            .allowsHitTesting(false)
                    }
                    .padding(insets)
                }
            case .webm(let link):
                DriveViewerWebVideo(
                    link: link, poster: poster, playing: active,
                    played: { if active { model.show(shown) } },
                    refused: { cant = cantPlay }
                )
                .padding(insets)
            case .waiting, .picture:
                if file.view == .none {
                    card(DriveWords.cantShow(file.kind, file.type, .phone))
                } else if let picture, file.view == .image || file.view == .svg || file.view == .preview {
                    DriveViewerZoom(
                        image: picture,
                        // A preview is all the pixels there are of it here.
                        natural: file.view == .preview ? nil : model.pixels(of: shown),
                        backdrop: file.seeThrough ? backdrop : nil, touches: touches
                    )
                } else if let picture {
                    // A video's poster, until its player is there.
                    ZStack {
                        DriveViewerTouchPad(touches: touches)
                        still(picture)
                            .padding(insets)
                            .allowsHitTesting(false)
                    }
                } else {
                    ZStack {
                        DriveViewerTouchPad(touches: touches)
                        if failure == nil, arriving == nil {
                            Image(systemName: DriveLook.symbol(file.kind))
                                .font(.system(size: 44, weight: .light))
                                .foregroundStyle(Theme.text3)
                                .accessibilityHidden(true)
                        }
                    }
                }
            }
        }
    }

    /// A picture as it stands, fitted: under what is still on its way.
    private func still(_ picture: UIImage) -> some View {
        let most = model.pixels(of: shown)
        return Image(uiImage: picture)
            .resizable()
            .scaledToFit()
            .frame(maxWidth: most?.width ?? .infinity, maxHeight: most?.height ?? .infinity)
            .frame(maxWidth: .infinity, maxHeight: .infinity)
            .accessibilityHidden(true)
    }

    /// An audio file over its player: the kind's tile, its name, its kind
    /// and size. Apple's controls lie under it.
    private var sounding: some View {
        VStack(spacing: 10) {
            VStack(spacing: 4) {
                Image(systemName: DriveLook.symbol(file.kind))
                    .font(.system(size: 34, weight: .light))
                if !file.extLabel.isEmpty {
                    Text(file.extLabel)
                        .font(.system(size: 10, weight: .bold))
                        .kerning(0.4)
                }
            }
            .foregroundStyle(.white.opacity(0.85))
            .frame(width: 140, height: 105)
            .background(.white.opacity(0.12), in: RoundedRectangle(cornerRadius: 8))
            .accessibilityHidden(true)
            Text(file.name)
                .font(.system(size: 18, weight: .semibold))
                .foregroundStyle(.white)
                .multilineTextAlignment(.center)
            Text(DriveWords.kindLine(file.kind, file.type, shown.size))
                .font(.subheadline)
                .foregroundStyle(.white.opacity(0.7))
        }
        .padding(24)
        .accessibilityElement(children: .combine)
    }

    /// The file's card: its thumbnail or icon, its name, kind and size, one
    /// sentence, and Open in… as the main button.
    private func card(_ words: String) -> some View {
        ZStack {
            DriveViewerTouchPad(touches: touches)
            VStack(spacing: 12) {
                ZStack {
                    RoundedRectangle(cornerRadius: 8)
                        .fill(Theme.sheet)
                    if let picture {
                        Image(uiImage: picture)
                            .resizable()
                            .scaledToFit()
                    } else {
                        VStack(spacing: 4) {
                            Image(systemName: DriveLook.symbol(file.kind))
                                .font(.system(size: 34, weight: .light))
                            if !file.extLabel.isEmpty {
                                Text(file.extLabel)
                                    .font(.system(size: 10, weight: .bold))
                                    .kerning(0.4)
                            }
                        }
                        .foregroundStyle(Theme.text2)
                    }
                }
                .frame(width: 140, height: 105)
                .clipShape(RoundedRectangle(cornerRadius: 8))
                .overlay(RoundedRectangle(cornerRadius: 8).strokeBorder(Theme.border, lineWidth: 1))
                .accessibilityHidden(true)
                .allowsHitTesting(false)

                VStack(spacing: 2) {
                    Text(file.name)
                        .font(.system(size: 18, weight: .semibold))
                        .foregroundStyle(Theme.text1)
                        .multilineTextAlignment(.center)
                    Text(DriveWords.kindLine(file.kind, file.type, shown.size))
                        .font(.subheadline)
                        .foregroundStyle(Theme.text2)
                }
                .allowsHitTesting(false)

                Text(words)
                    .font(.subheadline)
                    .foregroundStyle(Theme.text2)
                    .multilineTextAlignment(.center)
                    .fixedSize(horizontal: false, vertical: true)
                    .allowsHitTesting(false)

                Button {
                    model.share()
                } label: {
                    Text(DriveWords.openIn)
                        .font(.body.weight(.semibold))
                        .frame(width: 240, height: 48)
                        .foregroundStyle(.white)
                        .background(Theme.accent, in: RoundedRectangle(cornerRadius: 12))
                }
                .buttonStyle(.plain)
                .disabled(model.fetching != nil)
                .accessibilityIdentifier("drive-viewer-open-in")
            }
            .padding(24)
            .frame(maxWidth: 420)
            .padding(.top, insets.top)
            .padding(.bottom, insets.bottom)
        }
    }

    private func says(_ words: String) -> some View {
        VStack(spacing: 12) {
            Text(words)
                .font(.subheadline)
                .foregroundStyle(Theme.text1)
                .multilineTextAlignment(.center)
                .fixedSize(horizontal: false, vertical: true)
            Button(DriveWords.tryAgain) {
                failure = nil
                attempt += 1
            }
            .buttonStyle(.bordered)
            .accessibilityIdentifier("drive-viewer-try-again")
        }
        .padding(16)
        .frame(maxWidth: 340)
        .background(.regularMaterial, in: RoundedRectangle(cornerRadius: 14))
        .padding(24)
    }

    private var cantPlay: String {
        DriveWords.cantPlay(file.name, .phone, deviceName: UIDevice.current.model, sound: file.view == .audio)
    }

    /// "Loading 12 of 48 MB", while the version arrives or is asked for.
    private var arriving: (words: String, part: Double?)? {
        let heard = model.workspace.drive.arriving(shown.at)
        guard heard != nil || loading || model.fetching == shown.key else { return nil }
        var part: Double?
        if let heard, let total = heard.total, total > 0 { part = min(1, Double(heard.done) / Double(total)) }
        return (DriveWords.loadingWords(heard?.done ?? 0, heard?.total), part)
    }

    /* ---------- What is fetched ---------- */

    private func load() async {
        failure = nil
        let client = model.client
        var previewMissing = false

        // The larger preview: for the file on screen and the ones beside it.
        if poster == nil, shown.thumb.state == "made" {
            do {
                if let url = try await client.preview(space: shown.at.space, id: shown.at.file, version: shown.at.version) {
                    poster = url
                    if content == .waiting, let decoded = await DriveViewerPictures.decode(url, most: DriveViewerPictures.previewPixels) {
                        if content == .waiting { picture = decoded.image }
                    }
                } else {
                    previewMissing = true
                }
            } catch {
                guard !Task.isCancelled else { return }
                // A preview is a stand-in: the file may still come. A type
                // shown by its preview alone has nothing else, and says so.
                if active, file.view == .preview {
                    failure = DriveViewerModel.words(error, name: file.name)
                    return
                }
            }
        }

        guard active, !Task.isCancelled, cant == nil else { return }
        switch file.view {
        case .none:
            // Opened is seen: the card is all there is to show of it.
            model.show(shown)
        case .preview:
            if poster != nil, picture != nil, !previewMissing {
                content = .picture
            } else {
                cant = DriveWords.cantPreview(file.name, .phone)
            }
            model.show(shown)
        case .image, .svg, .pdf, .html:
            guard content == .waiting else {
                model.show(shown)
                return
            }
            await loadFile()
        case .video:
            guard content == .waiting else {
                playback?.start()
                return
            }
            await loadVideo(client)
        case .audio:
            guard content == .waiting else { return }
            await loadVideo(client)
        }
    }

    /// The file itself, from the engine's cache: downloaded first when this
    /// iPhone does not hold it.
    private func loadFile() async {
        loading = true
        defer { loading = false }
        do {
            let url = try await model.open(shown)
            guard !Task.isCancelled else { return }
            switch file.view {
            case .pdf:
                content = .pdf(url)
                model.show(shown)
            case .html:
                // Seen once the page has loaded (`DriveViewerWebPage`).
                content = .page(url)
            case .svg:
                content = .web(url)
            default:
                // A picture that moves is the web view's to draw; a still
                // one zooms as Photos' do.
                if await DriveViewerPictures.moves(url, type: file.type) {
                    content = .web(url)
                } else if let decoded = await DriveViewerPictures.decode(url, most: DriveViewerPictures.filePixels) {
                    guard !Task.isCancelled else { return }
                    model.measured(decoded.pixels, of: shown)
                    picture = decoded.image
                    content = .picture
                    model.show(shown)
                } else {
                    cant = DriveWords.cantRead(file.name, .phone)
                }
            }
        } catch {
            guard !Task.isCancelled else { return }
            failure = DriveViewerModel.words(error, name: file.name)
        }
    }

    /// A video plays from a `view` link, never from a copy: Apple's player
    /// asks the domain for the ranges it wants. A WebM is the web view's.
    /// An audio file plays the same way, once its person presses Play.
    private func loadVideo(_ client: DriveClient) async {
        loading = true
        defer { loading = false }
        do {
            let link = try await client.viewLink(shown.at)
            guard !Task.isCancelled else { return }
            let sound = file.view == .audio
            if !sound, file.type.lowercased() == "webm" {
                content = .webm(link)
                return
            }
            let asset = AVURLAsset(url: link)
            guard try await asset.load(.isPlayable) else {
                cant = cantPlay
                return
            }
            guard !Task.isCancelled else { return }
            let playback = DriveViewerPlayback(asset: asset)
            self.playback = playback
            if sound {
                // Heard with the iPhone's switch on silent, as a video is.
                try? AVAudioSession.sharedInstance().setCategory(.playback)
                content = .audio
            } else {
                content = .video
                if active { playback.start() }
            }
        } catch {
            guard !Task.isCancelled else { return }
            if DriveViewerPlayback.cannotPlay(error) {
                cant = cantPlay
            } else {
                failure = DriveViewerModel.words(error, name: file.name)
            }
        }
    }
}

/* ---------- Arriving ---------- */

/// "Loading 12 of 48 MB", with how far along it is.
private struct DriveViewerArriving: View {
    let words: String
    let part: Double?

    var body: some View {
        HStack(spacing: 8) {
            if let part {
                ZStack {
                    Circle().stroke(Theme.border, lineWidth: 2.5)
                    Circle()
                        .trim(from: 0, to: part)
                        .stroke(Theme.accent, style: StrokeStyle(lineWidth: 2.5, lineCap: .round))
                        .rotationEffect(.degrees(-90))
                        .animation(.linear(duration: 0.2), value: part)
                }
                .frame(width: 16, height: 16)
            } else {
                ProgressView()
                    .controlSize(.small)
            }
            Text(words)
                .font(.footnote)
                .foregroundStyle(Theme.text1)
                .monospacedDigit()
        }
        .padding(.horizontal, 14)
        .padding(.vertical, 9)
        .background(.regularMaterial, in: Capsule())
        .accessibilityElement(children: .combine)
        .accessibilityIdentifier("drive-viewer-loading")
    }
}

/* ---------- Pictures ---------- */

/// A picture read for the stage, with its own size in pixels.
struct DriveViewerDecoded: @unchecked Sendable {
    let image: UIImage
    let pixels: CGSize
}

/// Reading pictures for the stage, off the main thread.
enum DriveViewerPictures {
    /// The most pixels along a side the stage decodes: a preview is at most
    /// 1280, and a file past this is drawn smaller, so one huge picture
    /// cannot take the app's memory.
    static let previewPixels = 2048
    static let filePixels = 8192

    private static let smalls = NSCache<NSString, UIImage>()

    /// The small thumbnail a listing carries, decoded once.
    static func small(_ thumb: DriveThumb, key: String) -> UIImage? {
        if let held = smalls.object(forKey: key as NSString) { return held }
        guard let data = thumb.smallData, let image = UIImage(data: data) else { return nil }
        smalls.setObject(image, forKey: key as NSString)
        return image
    }

    /// The picture at `url`, upright, decoded now and no larger than `most`
    /// pixels along a side. Nil when ImageIO cannot read it.
    static func decode(_ url: URL, most: Int) async -> DriveViewerDecoded? {
        await Task.detached(priority: .userInitiated) { () -> DriveViewerDecoded? in
            guard let source = CGImageSourceCreateWithURL(url as CFURL, [kCGImageSourceShouldCache: false] as CFDictionary) else {
                return nil
            }
            let options: [CFString: Any] = [
                kCGImageSourceCreateThumbnailFromImageAlways: true,
                kCGImageSourceCreateThumbnailWithTransform: true,
                kCGImageSourceShouldCacheImmediately: true,
                kCGImageSourceThumbnailMaxPixelSize: most,
            ]
            guard let image = CGImageSourceCreateThumbnailAtIndex(source, 0, options as CFDictionary) else { return nil }
            // The file's own size, turned as the picture is shown.
            var pixels = CGSize(width: image.width, height: image.height)
            if let properties = CGImageSourceCopyPropertiesAtIndex(source, 0, nil) as? [CFString: Any],
                let w = (properties[kCGImagePropertyPixelWidth] as? NSNumber)?.doubleValue,
                let h = (properties[kCGImagePropertyPixelHeight] as? NSNumber)?.doubleValue, w > 0, h > 0
            {
                let turn = (properties[kCGImagePropertyOrientation] as? NSNumber)?.intValue ?? 1
                pixels = turn >= 5 ? CGSize(width: h, height: w) : CGSize(width: w, height: h)
            }
            return DriveViewerDecoded(image: UIImage(cgImage: image), pixels: pixels)
        }.value
    }

    /// Whether the picture at `url` moves: a GIF, a WebP or a PNG of more
    /// than one frame, by ImageIO's count.
    static func moves(_ url: URL, type: String) async -> Bool {
        guard ["gif", "webp", "png", "apng"].contains(type.lowercased()) else { return false }
        return await Task.detached(priority: .userInitiated) { () -> Bool in
            guard let source = CGImageSourceCreateWithURL(url as CFURL, nil) else { return false }
            return CGImageSourceGetCount(source) > 1
        }.value
    }

    /// What a web view is told a picture is.
    static func mime(_ type: String) -> String {
        switch type.lowercased() {
        case "svg": return "image/svg+xml"
        case "gif": return "image/gif"
        case "webp": return "image/webp"
        case "png", "apng": return "image/png"
        case "jpg", "jpeg": return "image/jpeg"
        case "avif": return "image/avif"
        default: return "application/octet-stream"
        }
    }
}

/* ---------- Touches ---------- */

/// What a stage hears of the fingers on it: a tap (the bars come and go)
/// and a pull down (the viewer closes).
struct DriveViewerTouches {
    var tapped: () -> Void = {}
    var pulled: (CGFloat) -> Void = { _ in }
    var released: (CGFloat, CGFloat) -> Void = { _, _ in }
}

/// The tap and the pull down, as UIKit recognisers a stage puts on its own
/// view, so they sit rightly among a scroll view's and a web view's own. A
/// pull begins only straight down, and only while `canPull` (a picture that
/// is zoomed in pans instead); a swipe sideways is never its, so the pager
/// turns.
@MainActor
final class DriveViewerTouch: NSObject, UIGestureRecognizerDelegate {
    var handlers = DriveViewerTouches()
    var canPull: () -> Bool = { true }
    private(set) lazy var tap = UITapGestureRecognizer(target: self, action: #selector(tapped))
    private(set) lazy var pan = UIPanGestureRecognizer(target: self, action: #selector(panned(_:)))

    func attach(to view: UIView, taps: Bool = true) {
        pan.delegate = self
        pan.maximumNumberOfTouches = 1
        view.addGestureRecognizer(pan)
        if taps {
            tap.delegate = self
            view.addGestureRecognizer(tap)
        }
    }

    @objc private func tapped() {
        handlers.tapped()
    }

    @objc private func panned(_ pan: UIPanGestureRecognizer) {
        let distance = max(0, pan.translation(in: pan.view).y)
        switch pan.state {
        case .changed: handlers.pulled(distance)
        case .ended: handlers.released(distance, pan.velocity(in: pan.view).y)
        case .cancelled, .failed: handlers.released(0, 0)
        default: break
        }
    }

    func gestureRecognizerShouldBegin(_ recogniser: UIGestureRecognizer) -> Bool {
        guard recogniser === pan else { return true }
        guard canPull() else { return false }
        let speed = pan.velocity(in: pan.view)
        return speed.y > 0 && speed.y > abs(speed.x) * 1.5
    }

    /// A tap is heard along with whatever else is on the view (a web view
    /// has taps of its own); a pull is alone.
    func gestureRecognizer(_ recogniser: UIGestureRecognizer, shouldRecognizeSimultaneouslyWith other: UIGestureRecognizer) -> Bool {
        recogniser === tap && !(other is UIPanGestureRecognizer)
    }

    /// A double tap zooms, the scroll view's or the web view's: one tap
    /// waits to see it is not the first of two.
    func gestureRecognizer(_ recogniser: UIGestureRecognizer, shouldRequireFailureOf other: UIGestureRecognizer) -> Bool {
        guard recogniser === tap, let double = other as? UITapGestureRecognizer else { return false }
        return double.numberOfTapsRequired == 2
    }
}

/// A stage with nothing of UIKit's on it (the file's card, a poster): the
/// same tap and pull, on a clear view under what is drawn.
struct DriveViewerTouchPad: UIViewRepresentable {
    let touches: DriveViewerTouches

    func makeCoordinator() -> DriveViewerTouch { DriveViewerTouch() }

    func makeUIView(context: Context) -> UIView {
        let view = UIView()
        view.backgroundColor = .clear
        context.coordinator.handlers = touches
        context.coordinator.attach(to: view)
        return view
    }

    func updateUIView(_ view: UIView, context: Context) {
        context.coordinator.handlers = touches
    }
}

import DoklinKit
import SwiftUI
import UIKit
import WebKit

/// The viewer's web view (docs/drive-plan.md, *File types*): what Apple's
/// own viewers do not show dependably — an SVG and a picture that moves, as
/// an `<img>`, and a WebM, as a `<video>` on its `view` link.
///
/// Nothing of the Drive is ever a page. The page is a few lines written
/// here, served from a scheme of the app's own (`doklin-drive://`) that
/// answers with the cached file and the poster and nothing else; the file
/// is an `<img>`'s, where an SVG runs no script and loads nothing. The
/// page's own JavaScript is off, a content rule list blocks every load
/// from the network (but, for a WebM, its domain's `view` links), and the
/// page is never left for another.
@MainActor
enum DriveViewerWeb {
    static let scheme = "doklin-drive"
    static let page = URL(string: "\(scheme)://stage/")
    static let picture = "\(scheme)://file/picture"
    static let poster = "\(scheme)://file/poster"

    /// The rule lists already compiled, by name.
    private static var lists: [String: WKContentRuleList] = [:]

    /// Nothing from the network at all: a picture's page.
    static func offline(_ then: @escaping (WKContentRuleList?) -> Void) {
        rules("doklin-drive-offline", [block], then)
    }

    /// Nothing from the network but the `view` links of the link's own
    /// domain: a WebM's page.
    static func video(_ link: URL, _ then: @escaping (WKContentRuleList?) -> Void) {
        // https://<domain>/api/drive/open/<secret>/<name>: everything up to the secret.
        let opened = link.deletingLastPathComponent().deletingLastPathComponent().absoluteString
        let name = "doklin-drive-video-\(link.host ?? "")"
        rules(name, [block, ["trigger": ["url-filter": "^" + literal(opened)], "action": ["type": "ignore-previous-rules"]]], then)
    }

    private static let block: [String: Any] = ["trigger": ["url-filter": "^(https?|wss?|ftp):"], "action": ["type": "block"]]

    /// `text` as a rule's pattern that matches exactly it.
    private static func literal(_ text: String) -> String {
        var out = ""
        for character in text {
            if "\\.+*?^$()[]{}|".contains(character) { out.append("\\") }
            out.append(character)
        }
        return out
    }

    private static func rules(_ name: String, _ rules: [[String: Any]], _ then: @escaping (WKContentRuleList?) -> Void) {
        if let held = lists[name] { return then(held) }
        guard let json = try? JSONSerialization.data(withJSONObject: rules), let text = String(data: json, encoding: .utf8) else {
            return then(nil)
        }
        WKContentRuleListStore.default().compileContentRuleList(forIdentifier: name, encodedContentRuleList: text) { list, _ in
            Task { @MainActor in
                if let list { lists[name] = list }
                then(list)
            }
        }
    }

    /// Text as an HTML attribute's value.
    static func attribute(_ text: String) -> String {
        text.replacingOccurrences(of: "&", with: "&amp;")
            .replacingOccurrences(of: "\"", with: "&quot;")
            .replacingOccurrences(of: "<", with: "&lt;")
            .replacingOccurrences(of: ">", with: "&gt;")
    }

    /// A web view that reaches nothing: no script of the page's, no data
    /// kept, and the files it may ask the app for.
    static func view(files: DriveViewerWebFiles, video: Bool) -> WKWebView {
        let configuration = WKWebViewConfiguration()
        configuration.defaultWebpagePreferences.allowsContentJavaScript = false
        configuration.websiteDataStore = .nonPersistent()
        configuration.setURLSchemeHandler(files, forURLScheme: scheme)
        if video {
            configuration.allowsInlineMediaPlayback = true
            configuration.mediaTypesRequiringUserActionForPlayback = []
            configuration.allowsPictureInPictureMediaPlayback = false
        }
        let view = WKWebView(frame: .zero, configuration: configuration)
        view.isOpaque = false
        view.backgroundColor = .clear
        view.scrollView.backgroundColor = .clear
        view.scrollView.contentInsetAdjustmentBehavior = .never
        view.allowsLinkPreview = false
        view.allowsBackForwardNavigationGestures = false
        return view
    }

    /// Whether a navigation is the page's own: the one load that put it
    /// there. Nothing else is followed.
    static func own(_ action: WKNavigationAction) -> Bool {
        action.navigationType == .other && action.request.url?.scheme == scheme
    }
}

/// The files a viewer's page may ask the app for, by the name each is
/// served under. Read off the main thread, and only what was named.
final class DriveViewerWebFiles: NSObject, WKURLSchemeHandler {
    struct Served {
        let url: URL
        let mime: String
    }

    var files: [String: Served] = [:]
    /// The asks still wanted: one that was stopped is never answered.
    private var live: Set<ObjectIdentifier> = []

    func webView(_ webView: WKWebView, start task: any WKURLSchemeTask) {
        guard let asked = task.request.url, asked.host == "file", let served = files[asked.lastPathComponent] else {
            task.didFailWithError(URLError(.fileDoesNotExist))
            return
        }
        let id = ObjectIdentifier(task)
        live.insert(id)
        let file = served.url
        let mime = served.mime
        DispatchQueue.global(qos: .userInitiated).async {
            let data = try? Data(contentsOf: file, options: .mappedIfSafe)
            DispatchQueue.main.async { [weak self] in
                guard let self, self.live.remove(id) != nil else { return }
                guard let data,
                    let response = HTTPURLResponse(
                        url: asked, statusCode: 200, httpVersion: "HTTP/1.1",
                        headerFields: ["Content-Type": mime, "Content-Length": String(data.count), "Cache-Control": "no-store"]
                    )
                else {
                    task.didFailWithError(URLError(.cannotOpenFile))
                    return
                }
                task.didReceive(response)
                task.didReceive(data)
                task.didFinish()
            }
        }
    }

    func webView(_ webView: WKWebView, stop task: any WKURLSchemeTask) {
        live.remove(ObjectIdentifier(task))
    }
}

/* ---------- An SVG, and a picture that moves ---------- */

/// The cached file as an `<img>`, fitted to the stage. The web view's own
/// pinch and double tap zoom it, and an SVG is drawn again sharp at each
/// size. A moving picture moves and has no controls.
struct DriveViewerWebPicture: UIViewRepresentable {
    let file: URL
    let type: String
    /// An SVG fills the stage; a picture of pixels is never blown up.
    let vector: Bool
    let backdrop: DriveViewerBackdrop?
    let touches: DriveViewerTouches
    /// The picture's own size, read from the picture.
    let measured: (CGSize) -> Void
    /// The picture is drawn.
    let drew: () -> Void

    func makeCoordinator() -> Coordinator { Coordinator(self) }

    func makeUIView(context: Context) -> WKWebView {
        let coordinator = context.coordinator
        coordinator.files.files["picture"] = DriveViewerWebFiles.Served(url: file, mime: DriveViewerPictures.mime(type))
        let view = DriveViewerWeb.view(files: coordinator.files, video: false)
        view.navigationDelegate = coordinator
        view.scrollView.showsVerticalScrollIndicator = false
        view.scrollView.showsHorizontalScrollIndicator = false
        coordinator.touch.handlers = touches
        coordinator.touch.canPull = { [weak view] in
            guard let scroll = view?.scrollView else { return false }
            return scroll.zoomScale <= scroll.minimumZoomScale * 1.01
        }
        coordinator.touch.attach(to: view)
        coordinator.backdrop = backdrop
        let html = Self.html(backdrop, vector: vector)
        let controller = view.configuration.userContentController
        DriveViewerWeb.offline { [weak view] list in
            if let list { controller.add(list) }
            view?.loadHTMLString(html, baseURL: DriveViewerWeb.page)
        }
        return view
    }

    func updateUIView(_ view: WKWebView, context: Context) {
        let coordinator = context.coordinator
        coordinator.parent = self
        coordinator.touch.handlers = touches
        if coordinator.backdrop != backdrop {
            coordinator.backdrop = backdrop
            // The app's own line of script: the page's are off.
            view.evaluateJavaScript("document.body.className = '\(Self.name(backdrop))'", completionHandler: nil)
        }
    }

    private static func name(_ backdrop: DriveViewerBackdrop?) -> String { backdrop?.rawValue ?? "none" }

    private static func html(_ backdrop: DriveViewerBackdrop?, vector: Bool) -> String {
        let kind = vector ? "vector" : "pixels"
        return """
        <!doctype html>
        <meta charset="utf-8">
        <meta name="viewport" content="width=device-width, initial-scale=1, minimum-scale=1, maximum-scale=12, user-scalable=yes">
        <style>
        html, body { margin: 0; height: 100%; background: transparent; }
        body { display: flex; align-items: center; justify-content: center; }
        img { display: block; max-width: 100%; max-height: 100%; object-fit: contain; -webkit-user-select: none; -webkit-touch-callout: none; }
        body.checks img { background-color: #fff; background-image: linear-gradient(45deg, #e4e2dc 25%, transparent 25%, transparent 75%, #e4e2dc 75%), linear-gradient(45deg, #e4e2dc 25%, transparent 25%, transparent 75%, #e4e2dc 75%); background-size: 20px 20px; background-position: 0 0, 10px 10px; }
        img.vector { width: 100%; height: 100%; }
        body.light img { background: #fff; }
        body.dark img { background: #1b1b1a; }
        </style>
        <body class="\(name(backdrop))"><img class="\(kind)" src="\(DriveViewerWeb.picture)" alt=""></body>
        """
    }

    final class Coordinator: NSObject, WKNavigationDelegate {
        var parent: DriveViewerWebPicture
        let files = DriveViewerWebFiles()
        let touch = DriveViewerTouch()
        var backdrop: DriveViewerBackdrop?

        init(_ parent: DriveViewerWebPicture) {
            self.parent = parent
        }

        func webView(_ webView: WKWebView, decidePolicyFor action: WKNavigationAction) async -> WKNavigationActionPolicy {
            DriveViewerWeb.own(action) ? .allow : .cancel
        }

        /// The picture is in: read its own size, and give it the largest
        /// box of its shape the stage has room for.
        func webView(_ webView: WKWebView, didFinish navigation: WKNavigation!) {
            let vector = parent.vector
            let read = "(function () { var i = document.images[0]; return i ? [i.naturalWidth, i.naturalHeight] : null; })()"
            webView.evaluateJavaScript(read) { [weak self, weak webView] result, _ in
                guard let self else { return }
                let sides = (result as? [Any])?.compactMap { ($0 as? NSNumber)?.doubleValue } ?? []
                if sides.count == 2, sides[0] > 0, sides[1] > 0 {
                    let w = sides[0]
                    let h = sides[1]
                    let most = vector ? "" : ", \(w)px"
                    let fit =
                        "(function () { var s = document.images[0].style; s.maxWidth = 'none'; s.maxHeight = 'none'; "
                        + "s.aspectRatio = '\(w) / \(h)'; s.height = 'auto'; s.width = 'min(100vw, calc(100vh * \(w / h))\(most))'; })()"
                    webView?.evaluateJavaScript(fit, completionHandler: nil)
                    self.parent.measured(CGSize(width: w, height: h))
                }
                self.parent.drew()
            }
        }
    }
}

/* ---------- A WebM ---------- */

/// A WebM, which Apple's player cannot read, as a `<video>` with WebKit's
/// own controls on the file's `view` link. Its poster is the preview, from
/// this iPhone; it plays as it opens, with the sound as it was last left.
struct DriveViewerWebVideo: UIViewRepresentable {
    let link: URL
    /// The larger thumbnail on this iPhone, when there is one.
    let poster: URL?
    /// Whether its file is the one on screen.
    let playing: Bool
    /// It has pictures to show.
    let played: () -> Void
    /// WebKit could not play it.
    let refused: () -> Void

    func makeCoordinator() -> Coordinator { Coordinator(self) }

    func makeUIView(context: Context) -> WKWebView {
        let coordinator = context.coordinator
        if let poster { coordinator.files.files["poster"] = DriveViewerWebFiles.Served(url: poster, mime: "image/webp") }
        let view = DriveViewerWeb.view(files: coordinator.files, video: true)
        view.navigationDelegate = coordinator
        view.scrollView.isScrollEnabled = false
        view.isOpaque = true
        view.backgroundColor = .black
        coordinator.view = view
        coordinator.playing = playing
        let muted = UserDefaults.standard.bool(forKey: DriveViewerKept.muted)
        var attributes = "controls playsinline"
        if playing { attributes += " autoplay" }
        if muted { attributes += " muted" }
        if poster != nil { attributes += " poster=\"" + DriveViewerWeb.poster + "\"" }
        let source = DriveViewerWeb.attribute(link.absoluteString)
        let html = """
            <!doctype html>
            <meta charset="utf-8">
            <meta name="viewport" content="width=device-width, initial-scale=1, maximum-scale=1, user-scalable=no">
            <style>
            html, body { margin: 0; height: 100%; background: #000; }
            video { display: block; width: 100%; height: 100%; object-fit: contain; background: #000; }
            </style>
            <video \(attributes) src="\(source)"></video>
            """
        let controller = view.configuration.userContentController
        DriveViewerWeb.video(link) { [weak view] list in
            if let list { controller.add(list) }
            view?.loadHTMLString(html, baseURL: DriveViewerWeb.page)
        }
        return view
    }

    func updateUIView(_ view: WKWebView, context: Context) {
        let coordinator = context.coordinator
        coordinator.parent = self
        guard coordinator.playing != playing else { return }
        coordinator.playing = playing
        if playing {
            view.evaluateJavaScript("document.querySelector('video').play(); 0", completionHandler: nil)
        } else {
            coordinator.keepSound()
            view.evaluateJavaScript("document.querySelector('video').pause(); 0", completionHandler: nil)
        }
    }

    static func dismantleUIView(_ view: WKWebView, coordinator: Coordinator) {
        coordinator.stop()
        coordinator.keepSound()
        view.evaluateJavaScript("document.querySelector('video').pause(); 0", completionHandler: nil)
    }

    final class Coordinator: NSObject, WKNavigationDelegate {
        var parent: DriveViewerWebVideo
        let files = DriveViewerWebFiles()
        weak var view: WKWebView?
        var playing = false
        private var watch: Task<Void, Never>?

        init(_ parent: DriveViewerWebVideo) {
            self.parent = parent
        }

        func webView(_ webView: WKWebView, decidePolicyFor action: WKNavigationAction) async -> WKNavigationActionPolicy {
            DriveViewerWeb.own(action) ? .allow : .cancel
        }

        /// The page is there: ask the video, a few times, whether it has
        /// pictures or an error. The page's own script is off, so it
        /// cannot say so itself.
        func webView(_ webView: WKWebView, didFinish navigation: WKNavigation!) {
            watch?.cancel()
            watch = Task { @MainActor [weak self] in
                let ask = "(function () { var v = document.querySelector('video'); if (!v) return -1; return v.error ? 100 + v.error.code : v.readyState; })()"
                for _ in 0..<40 {
                    try? await Task.sleep(nanoseconds: 750_000_000)
                    guard !Task.isCancelled, let self, let view = self.view else { return }
                    let state = ((try? await view.evaluateJavaScript(ask)) as? NSNumber)?.intValue ?? -1
                    // MEDIA_ERR_DECODE and MEDIA_ERR_SRC_NOT_SUPPORTED.
                    if state == 103 || state == 104 {
                        self.parent.refused()
                        return
                    }
                    if state >= 2, state < 100 {
                        self.parent.played()
                        return
                    }
                }
            }
        }

        func stop() {
            watch?.cancel()
            watch = nil
        }

        /// The sound as its person left it, for the next video.
        func keepSound() {
            view?.evaluateJavaScript("document.querySelector('video').muted") { result, _ in
                if let muted = result as? Bool { UserDefaults.standard.set(muted, forKey: DriveViewerKept.muted) }
            }
        }
    }
}

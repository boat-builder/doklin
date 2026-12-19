import DoklinKit
import SwiftUI
import UIKit
import WebKit

/// The viewer's web view (docs/drive.md, *File types*): what Apple's
/// own viewers do not show dependably — an SVG and a picture that moves, as
/// an `<img>`, and a WebM, as a `<video>` on its `view` link — and an HTML
/// file's page (`DriveViewerWebPage`, below, which has rules of its own).
///
/// For a picture or a video the page is a few lines written here, served
/// from a scheme of the app's own (`doklin-drive://`) that answers with the
/// cached file and the poster and nothing else; the file is an `<img>`'s,
/// where an SVG runs no script and loads nothing. The page's own JavaScript
/// is off, a content rule list blocks every load from the network (but, for
/// a WebM, its domain's `view` links), and the page is never left for
/// another.
@MainActor
enum DriveViewerWeb {
    static let scheme = "doklin-drive"
    static let page = URL(string: "\(scheme)://stage/")
    static let picture = "\(scheme)://file/picture"
    static let poster = "\(scheme)://file/poster"

    /// What an HTML file's page is sandboxed by (`DRIVE_PAGE_SANDBOX`,
    /// src/drivePage.ts: change all).
    static let pageSandbox = "allow-scripts allow-forms allow-popups allow-popups-to-escape-sandbox"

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
        /// Its `Content-Security-Policy`, when it is a page.
        var policy: String? = nil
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
        var fields = ["Content-Type": served.mime, "Cache-Control": "no-store"]
        if let policy = served.policy { fields["Content-Security-Policy"] = policy }
        DispatchQueue.global(qos: .userInitiated).async {
            let data = try? Data(contentsOf: file, options: .mappedIfSafe)
            DispatchQueue.main.async { [weak self] in
                guard let self, self.live.remove(id) != nil else { return }
                guard let data,
                    let response = HTTPURLResponse(
                        url: asked, statusCode: 200, httpVersion: "HTTP/1.1",
                        headerFields: fields.merging(["Content-Length": String(data.count)]) { held, _ in held }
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

/* ---------- An HTML file's page ---------- */

/// An HTML file's page (docs/drive.md, *The viewer*): the cached file,
/// served by the app's scheme as `doklin-drive://file/<its name>` under the
/// Drive's page sandbox, in a web view of its own. Its scripts run and it
/// loads what it likes from the web, under an origin that is nobody's; and
/// the web view keeps nothing and is handed nothing of the app, so the page
/// reaches no document, no other file and no sign-in. Loaded as the web
/// view's own page, not in a frame of one, so it is laid out as Safari lays
/// it out, its viewport and pinch included.
///
/// The page is never left: a link within it moves within it, a frame inside
/// it loads where it says, and a link elsewhere, or a window it opens,
/// opens in Safari (a web or mail address; anything else goes nowhere).
struct DriveViewerWebPage: UIViewRepresentable {
    let file: URL
    let name: String
    /// The page has loaded.
    let loaded: () -> Void

    func makeCoordinator() -> Coordinator { Coordinator(self) }

    func makeUIView(context: Context) -> WKWebView {
        let coordinator = context.coordinator
        // Under its own name, so a relative address in it names nothing the
        // scheme serves.
        let served = Self.served(name)
        coordinator.page = URL(string: "\(DriveViewerWeb.scheme)://file/")?.appendingPathComponent(served)
        coordinator.files.files[served] = DriveViewerWebFiles.Served(
            url: file, mime: "text/html; charset=utf-8", policy: "sandbox \(DriveViewerWeb.pageSandbox)"
        )
        let configuration = WKWebViewConfiguration()
        configuration.websiteDataStore = .nonPersistent()
        configuration.setURLSchemeHandler(coordinator.files, forURLScheme: DriveViewerWeb.scheme)
        configuration.allowsInlineMediaPlayback = true
        let view = WKWebView(frame: .zero, configuration: configuration)
        view.navigationDelegate = coordinator
        view.uiDelegate = coordinator
        view.backgroundColor = .white
        view.scrollView.backgroundColor = .white
        view.allowsLinkPreview = false
        view.allowsBackForwardNavigationGestures = false
        view.accessibilityLabel = name
        if let page = coordinator.page { view.load(URLRequest(url: page)) }
        return view
    }

    func updateUIView(_ view: WKWebView, context: Context) {
        context.coordinator.parent = self
    }

    /// The name the page is served under: the file's, as one path segment.
    private static func served(_ name: String) -> String {
        let plain = name.replacingOccurrences(of: "/", with: "_")
        return plain.isEmpty ? "page.html" : plain
    }

    final class Coordinator: NSObject, WKNavigationDelegate, WKUIDelegate {
        var parent: DriveViewerWebPage
        let files = DriveViewerWebFiles()
        var page: URL?

        init(_ parent: DriveViewerWebPage) {
            self.parent = parent
        }

        func webView(_ webView: WKWebView, decidePolicyFor action: WKNavigationAction) async -> WKNavigationActionPolicy {
            guard let url = action.request.url else { return .cancel }
            // A frame inside the page loads where it says.
            if let frame = action.targetFrame, !frame.isMainFrame { return .allow }
            // The page itself, and a move within it.
            if let page, Self.sameDocument(url, page) { return .allow }
            Self.openOutside(url)
            return .cancel
        }

        /// A window the page opens: in Safari, never in here.
        func webView(
            _ webView: WKWebView, createWebViewWith configuration: WKWebViewConfiguration, for action: WKNavigationAction,
            windowFeatures: WKWindowFeatures
        ) -> WKWebView? {
            if let url = action.request.url { Self.openOutside(url) }
            return nil
        }

        func webView(_ webView: WKWebView, didFinish navigation: WKNavigation!) {
            parent.loaded()
        }

        private static func sameDocument(_ url: URL, _ page: URL) -> Bool {
            var a = URLComponents(url: url, resolvingAgainstBaseURL: false)
            var b = URLComponents(url: page, resolvingAgainstBaseURL: false)
            a?.fragment = nil
            b?.fragment = nil
            return a != nil && a?.url == b?.url
        }

        private static func openOutside(_ url: URL) {
            guard let scheme = url.scheme?.lowercased(), ["http", "https", "mailto"].contains(scheme) else { return }
            UIApplication.shared.open(url)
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

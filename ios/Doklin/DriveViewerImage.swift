import SwiftUI
import UIKit

/// The viewer's stage for a still picture (docs/drive-plan.md, *The
/// viewer*): fitted first, then a pinch or a double tap zooms and a drag
/// pans, as Photos does. It is a scroll view of UIKit's, so at its edge a
/// drag goes on to the pager, and the file beside it comes.
///
/// The zoom is measured in the picture's own pixels (`natural`), whichever
/// stand-in is drawn: the thumbnail, the preview and the file lie in the
/// same place, and the picture only gets sharper as they arrive.
struct DriveViewerZoom: UIViewRepresentable {
    let image: UIImage
    /// The picture's own size in pixels, when it is known.
    let natural: CGSize?
    /// What lies behind a picture that can be see-through; nil for one that cannot.
    let backdrop: DriveViewerBackdrop?
    let touches: DriveViewerTouches

    func makeUIView(context: Context) -> DriveViewerZoomView {
        let view = DriveViewerZoomView()
        view.touch.handlers = touches
        view.show(image, natural: natural, backdrop: backdrop)
        return view
    }

    func updateUIView(_ view: DriveViewerZoomView, context: Context) {
        view.touch.handlers = touches
        view.show(image, natural: natural, backdrop: backdrop)
    }
}

final class DriveViewerZoomView: UIScrollView, UIScrollViewDelegate {
    let touch = DriveViewerTouch()
    private let picture = UIImageView()
    /// The backdrop: under the picture, as large as it is drawn, and never
    /// zoomed with it, so its checks stay the size they are.
    private let ground = UIView()
    /// The picture's size at a zoom of 1: its own pixels, as points.
    private var space = CGSize.zero
    private var laidOut = CGSize.zero
    private var backdrop: DriveViewerBackdrop?

    override init(frame: CGRect) {
        super.init(frame: frame)
        delegate = self
        backgroundColor = .clear
        showsVerticalScrollIndicator = false
        showsHorizontalScrollIndicator = false
        contentInsetAdjustmentBehavior = .never
        bouncesZoom = true
        decelerationRate = .fast
        picture.contentMode = .scaleToFill
        picture.isAccessibilityElement = false
        ground.isUserInteractionEnabled = false
        addSubview(ground)
        addSubview(picture)

        let double = UITapGestureRecognizer(target: self, action: #selector(doubled(_:)))
        double.numberOfTapsRequired = 2
        addGestureRecognizer(double)
        touch.canPull = { [weak self] in
            guard let self else { return false }
            return !self.zoomedIn
        }
        touch.attach(to: self)
    }

    @available(*, unavailable)
    required init?(coder: NSCoder) {
        fatalError("init(coder:) is not used")
    }

    private var zoomedIn: Bool { zoomScale > minimumZoomScale * 1.01 }

    func show(_ image: UIImage, natural: CGSize?, backdrop: DriveViewerBackdrop?) {
        if picture.image !== image { picture.image = image }
        if self.backdrop != backdrop || ground.backgroundColor == nil {
            self.backdrop = backdrop
            ground.backgroundColor = Self.colour(backdrop)
        }
        let own = CGSize(width: image.size.width * image.scale, height: image.size.height * image.scale)
        let wanted = natural ?? own
        guard wanted != space, wanted.width > 0, wanted.height > 0 else { return }
        // Another size for the same picture: it stays fitted when it was,
        // and as large on the screen when it was zoomed.
        let fitted = space == .zero || !zoomedIn
        let onScreen = zoomScale * space.width
        minimumZoomScale = 1
        maximumZoomScale = 1
        zoomScale = 1
        space = wanted
        picture.frame = CGRect(origin: .zero, size: wanted)
        contentSize = wanted
        scales(fitted: fitted, wanted: onScreen / wanted.width)
        setNeedsLayout()
    }

    /// The least and the most zoom for the room there is: fitted (a small
    /// picture is never blown up to fit), up to several times that and at
    /// least a point a pixel.
    private func scales(fitted: Bool, wanted: CGFloat) {
        guard space.width > 0, space.height > 0, bounds.width > 0, bounds.height > 0 else { return }
        let least = min(1, min(bounds.width / space.width, bounds.height / space.height))
        let most = max(1, least * 6)
        minimumZoomScale = least
        maximumZoomScale = most
        zoomScale = fitted ? least : min(most, max(least, wanted))
    }

    override func layoutSubviews() {
        super.layoutSubviews()
        if bounds.size != laidOut {
            // The room changed (a turn of the device, the panel): a fitted
            // picture fits the new room.
            let fitted = laidOut == .zero || !zoomedIn
            laidOut = bounds.size
            scales(fitted: fitted, wanted: zoomScale)
        }
        // Smaller than the room, the picture sits in its middle.
        var frame = picture.frame
        frame.origin.x = frame.width < bounds.width ? (bounds.width - frame.width) / 2 : 0
        frame.origin.y = frame.height < bounds.height ? (bounds.height - frame.height) / 2 : 0
        if picture.frame != frame { picture.frame = frame }
        if ground.frame != frame { ground.frame = frame }
    }

    func viewForZooming(in scrollView: UIScrollView) -> UIView? { picture }

    /// A double tap zooms in on where it landed, and out again.
    @objc private func doubled(_ tap: UITapGestureRecognizer) {
        if zoomedIn {
            setZoomScale(minimumZoomScale, animated: true)
            return
        }
        let target = min(maximumZoomScale, minimumZoomScale * 2.5)
        guard target > minimumZoomScale else { return }
        let point = tap.location(in: picture)
        let size = CGSize(width: bounds.width / target, height: bounds.height / target)
        zoom(to: CGRect(x: point.x - size.width / 2, y: point.y - size.height / 2, width: size.width, height: size.height), animated: true)
    }

    /* The backdrop. */

    private static let checks: UIImage = {
        let side: CGFloat = 20
        return UIGraphicsImageRenderer(size: CGSize(width: side, height: side)).image { context in
            UIColor.white.setFill()
            context.fill(CGRect(x: 0, y: 0, width: side, height: side))
            UIColor(red: 0xE4 / 255, green: 0xE2 / 255, blue: 0xDC / 255, alpha: 1).setFill()
            context.fill(CGRect(x: 0, y: 0, width: side / 2, height: side / 2))
            context.fill(CGRect(x: side / 2, y: side / 2, width: side / 2, height: side / 2))
        }
    }()

    private static func colour(_ backdrop: DriveViewerBackdrop?) -> UIColor {
        switch backdrop {
        case .checks: return UIColor(patternImage: checks)
        case .light: return .white
        case .dark: return UIColor(red: 0x1B / 255, green: 0x1B / 255, blue: 0x1A / 255, alpha: 1)
        case nil: return .clear
        }
    }
}

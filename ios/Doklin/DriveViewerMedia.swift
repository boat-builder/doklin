import AVFoundation
import AVKit
import QuickLook
import SwiftUI
import UIKit

/* ---------- A video ---------- */

/// A video on the viewer's stage (docs/drive-plan.md, *The viewer*): one
/// player on the file's `view` link, playing as it opens, with the sound as
/// it was last left on this device. The controls are Apple's own.
@MainActor
@Observable
final class DriveViewerPlayback {
    let player: AVPlayer
    /// The player has pictures to show: the poster over it goes.
    private(set) var ready = false
    /// The player took the link and could not play what came.
    private(set) var refused = false
    /// It failed some other way: said with Try again.
    private(set) var failure: String?
    @ObservationIgnored private var watches: [NSKeyValueObservation] = []

    init(asset: AVURLAsset) {
        let item = AVPlayerItem(asset: asset)
        player = AVPlayer(playerItem: item)
        player.isMuted = UserDefaults.standard.bool(forKey: DriveViewerKept.muted)
        watches.append(
            item.observe(\.status, options: [.initial, .new]) { [weak self] _, _ in
                Task { @MainActor in self?.heard() }
            }
        )
        watches.append(
            player.observe(\.isMuted, options: [.new]) { [weak self] _, _ in
                Task { @MainActor in self?.keepSound() }
            }
        )
    }

    /// The sound as its person left it, for the next video.
    private func keepSound() {
        UserDefaults.standard.set(player.isMuted, forKey: DriveViewerKept.muted)
    }

    private func heard() {
        guard let item = player.currentItem else { return }
        let error = item.error
        switch item.status {
        case .readyToPlay:
            ready = true
        case .failed:
            if let error, Self.cannotPlay(error) {
                refused = true
            } else {
                failure = error?.localizedDescription ?? ""
            }
        default:
            break
        }
    }

    /// Play, with sound even when the iPhone's switch is on silent: a
    /// video's sound is its person's to turn off in the player.
    func start() {
        try? AVAudioSession.sharedInstance().setCategory(.playback, mode: .moviePlayback)
        player.play()
    }

    /// Whether a failure says the file is one this device cannot play,
    /// and not that the link or the network let it down.
    nonisolated static func cannotPlay(_ error: Error) -> Bool {
        guard let code = (error as? AVError)?.code else { return false }
        switch code {
        case .fileFormatNotRecognized, .decoderNotFound, .decodeFailed, .failedToParse, .undecodableMediaData:
            return true
        default:
            return false
        }
    }
}

/// Apple's player, with its own controls, inside the stage.
struct DriveViewerPlayer: UIViewControllerRepresentable {
    let player: AVPlayer

    func makeUIViewController(context: Context) -> AVPlayerViewController {
        let controller = AVPlayerViewController()
        controller.player = player
        controller.videoGravity = .resizeAspect
        controller.allowsPictureInPicturePlayback = false
        controller.updatesNowPlayingInfoCenter = false
        return controller
    }

    func updateUIViewController(_ controller: AVPlayerViewController, context: Context) {
        if controller.player !== player { controller.player = player }
    }

    static func dismantleUIViewController(_ controller: AVPlayerViewController, coordinator: ()) {
        controller.player?.pause()
        controller.player = nil
    }
}

/* ---------- A PDF ---------- */

/// A PDF's cached copy in Quick Look, inside the stage (*The viewer*: "The
/// iPhone keeps Quick Look for PDF"). Its pages, its zoom and its taps are
/// Quick Look's own.
struct DriveViewerQuickLook: UIViewControllerRepresentable {
    let url: URL

    func makeCoordinator() -> Coordinator { Coordinator(url) }

    func makeUIViewController(context: Context) -> QLPreviewController {
        let controller = QLPreviewController()
        controller.dataSource = context.coordinator
        return controller
    }

    func updateUIViewController(_ controller: QLPreviewController, context: Context) {
        guard context.coordinator.url != url else { return }
        context.coordinator.url = url
        controller.reloadData()
    }

    final class Coordinator: NSObject, QLPreviewControllerDataSource {
        var url: URL

        init(_ url: URL) {
            self.url = url
        }

        func numberOfPreviewItems(in controller: QLPreviewController) -> Int { 1 }

        func previewController(_ controller: QLPreviewController, previewItemAt index: Int) -> QLPreviewItem {
            url as NSURL
        }
    }
}

// Whether a keyboard is attached to this iPad. A table opens as a sheet
// where one is (EditorPage tells the editor's page so): a sheet is walked
// with the arrows and typed into cell after cell, which is a keyboard's
// work, and wants a screen wider than a phone's.

import GameController
import UIKit

@MainActor
final class AttachedKeyboard {
    /// True on an iPad while a keyboard is attached to it.
    private(set) var attached = false
    /// One was attached, or taken away.
    var changed: (() -> Void)?
    private var watching: [any NSObjectProtocol] = []

    init() {
        guard UIDevice.current.userInterfaceIdiom == .pad else { return }
        attached = GCKeyboard.coalesced != nil
        for name in [Notification.Name.GCKeyboardDidConnect, .GCKeyboardDidDisconnect] {
            watching.append(
                NotificationCenter.default.addObserver(forName: name, object: nil, queue: .main) { [weak self] _ in
                    MainActor.assumeIsolated { self?.read() }
                }
            )
        }
    }

    private func read() {
        let now = GCKeyboard.coalesced != nil
        guard now != attached else { return }
        attached = now
        changed?()
    }
}

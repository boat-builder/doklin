import DoklinPush
import UserNotifications

/// What iOS runs when a notification reaches this device while the app is
/// not in front: it opens what the workspace's worker sealed for this device
/// and shows that in place of the relay's fixed line, which names nobody.
/// It asks no domain anything, and holds nothing of the engine: the secret
/// in the Keychain group it shares with the app is all it needs.
///
/// What will not open (a phone not unlocked since it started, a newer
/// worker's format, a secret that is gone) keeps the fixed line.
final class NotificationService: UNNotificationServiceExtension {
    private var arrived: UNNotificationContent?
    private var hand: ((UNNotificationContent) -> Void)?

    override func didReceive(
        _ request: UNNotificationRequest, withContentHandler contentHandler: @escaping (UNNotificationContent) -> Void
    ) {
        arrived = request.content
        hand = contentHandler
        let info = request.content.userInfo
        guard let content = request.content.mutableCopy() as? UNMutableNotificationContent,
              let sealed = info[PushInfo.sealed] as? String, let keyId = info[PushInfo.key] as? String,
              let secret = try? PushSecret.read(), let pushed = PushSeal.open(sealed, keyId: keyId, secret: secret)
        else {
            contentHandler(request.content)
            return
        }
        content.title = pushed.title
        content.body = pushed.text
        // A workspace's notifications are one stack.
        content.threadIdentifier = pushed.ws
        // Which one this is, for the app: a tap opens what it is about.
        // And when it was written: what is read somewhere else later takes
        // this banner down by it (`PushRead`).
        content.userInfo[PushInfo.id] = pushed.id
        content.userInfo[PushInfo.ws] = pushed.ws
        if let at = pushed.at { content.userInfo[PushInfo.at] = at }
        if let shared = PushShared() {
            // The app does not say this one again when it next asks its
            // domain, and the icon counts every workspace on the device.
            shared.say(pushed.id)
            shared.setUnread(pushed.unread, for: pushed.ws, at: pushed.at)
            content.badge = NSNumber(value: shared.unread)
        } else {
            content.badge = NSNumber(value: pushed.unread)
        }
        contentHandler(content)
    }

    /// iOS is about to stop waiting: what came, as it came.
    override func serviceExtensionTimeWillExpire() {
        if let hand, let arrived { hand(arrived) }
    }
}

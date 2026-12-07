import DoklinKit
import DoklinPush
import SwiftUI
import UIKit
import UserNotifications

/// This device's side of being told while the app is closed: what its
/// person has told iOS, the address Apple gives the app, and what iOS hands
/// the app of a notification, which is that one came while the app was in
/// front, that its banner was chosen, or that its person read some
/// somewhere else.
///
/// iOS asks about notifications once, and only when the person taps to be
/// asked (the top of the Notifications list, or Settings), never by itself.
/// One answer covers banners, sounds and the count on the app's icon.
///
/// Allowed, the app registers with Apple each time it starts, and tells the
/// engine the address with the secret that opens what comes
/// (`Workspaces.setPush`); the engine signs up with every workspace's
/// domain. Not allowed, it tells the engine that, and the engine signs off.
@MainActor
@Observable
final class Alerts {
    /// The one the app's delegate hands what iOS says to.
    static let shared = Alerts()

    /// What this person has told iOS; nil until iOS has said.
    private(set) var permission: PushPermission?
    /// Why this device is allowed and still not registered, as a sentence.
    private(set) var problem: String?

    @ObservationIgnored private var device: Workspaces?
    /// What the engine was last told: an address, `""` for none, nil before
    /// anything was said.
    @ObservationIgnored private var said: String?
    /// The app has asked Apple for its address since it started.
    @ObservationIgnored private var registering = false
    /// A banner chosen before the app's models were up: what launched it.
    @ObservationIgnored private var waiting: PushInfo.Named?

    private var center: UNUserNotificationCenter { .current() }

    /// The app asked iOS's question with banners in it. A build from before
    /// push asked for the count alone; iOS then says banners are "not
    /// supported", which is unasked until this is set.
    private static let askedKey = "asked-for-banners"

    /// The engine is up: what iOS says goes to it from now on.
    func attach(_ device: Workspaces) async {
        self.device = device
        if let waiting {
            self.waiting = nil
            Task { await device.chose(notification: waiting.id, ws: waiting.ws) }
        }
        await read()
    }

    /// What the person has said so far, and the engine told accordingly.
    /// At the start, and whenever the app comes back in front: they may have
    /// been to iOS's Settings.
    func read() async {
        guard let device else { return }
        let settings = await center.notificationSettings()
        let now = Self.answer(settings, asked: UserDefaults.standard.bool(forKey: Self.askedKey))
        if now != permission { permission = now }
        guard now == .allowed else {
            registering = false
            await tell(device, address: nil, secret: nil)
            return
        }
        // Apple answers the delegate, with the same address as last time
        // or a new one.
        if !registering {
            registering = true
            UIApplication.shared.registerForRemoteNotifications()
        }
    }

    /// What iOS says its person answered, in the app's terms.
    private static func answer(_ settings: UNNotificationSettings, asked: Bool) -> PushPermission {
        switch settings.authorizationStatus {
        case .notDetermined:
            return .unasked
        case .denied:
            return .off
        default:
            if settings.alertSetting == .enabled { return .allowed }
            return settings.alertSetting == .notSupported && !asked ? .unasked : .off
        }
    }

    /// Have iOS ask, once, and go by the answer.
    func ask() async {
        UserDefaults.standard.set(true, forKey: Self.askedKey)
        _ = try? await center.requestAuthorization(options: [.alert, .sound, .badge])
        await read()
        await show(device?.unread ?? 0)
    }

    /// iOS's own Settings for Doklin's notifications: where a no is taken
    /// back.
    func openSettings() {
        guard let url = URL(string: UIApplication.openNotificationSettingsURLString) else { return }
        UIApplication.shared.open(url)
    }

    /// The count on the app's icon: this person's unread notifications in
    /// every workspace on this device. A notification that comes while the
    /// app is closed moves it too (the extension), and this corrects it.
    func show(_ count: Int) async {
        guard await center.notificationSettings().badgeSetting == .enabled else { return }
        try? await center.setBadgeCount(count)
    }

    /* ---------- What Apple answers ---------- */

    /// Apple gave the app its address on this device.
    func registered(_ token: Data) async {
        guard let device, permission == .allowed else { return }
        do {
            let secret = try PushSecret.readOrMake()
            await tell(device, address: token.map { String(format: "%02x", $0) }.joined(), secret: secret)
        } catch {
            problem = error.localizedDescription
        }
    }

    /// Apple gave it none: no network at the time, or a build that may not
    /// ask. Asked again the next time the app comes in front.
    func unregistered(_ why: String) {
        registering = false
        problem = PushWords.noAddress(why, device: device?.kind ?? "iPhone")
    }

    /// Tell the engine, when it is not what it was last told.
    private func tell(_ device: Workspaces, address: String?, secret: Data?) async {
        guard said != (address ?? "") else {
            problem = nil
            return
        }
        do {
            try await device.setPush(address: address, env: .here, secret: secret)
            said = address ?? ""
            problem = nil
        } catch {
            problem = (error as? DoklinError)?.message ?? error.localizedDescription
        }
    }

    /* ---------- What iOS hands over ---------- */

    /// A notification came while the app was in front. True when the app
    /// says it itself, as it says anything new, and iOS should show nothing.
    func arrived(_ userInfo: [AnyHashable: Any]) async -> Bool {
        guard let device else { return false }
        let named = PushInfo.named(userInfo)
        return await device.arrived(id: named?.id, ws: named?.ws)
    }

    /// A banner was chosen. One that would not open leads nowhere: the app
    /// is open, and its Notifications tab counts it.
    func chose(_ userInfo: [AnyHashable: Any]) {
        guard let named = PushInfo.named(userInfo) else { return }
        guard let device else {
            waiting = named
            return
        }
        Task { await device.chose(notification: named.id, ws: named.ws) }
    }

    /// Word came, as what shows nothing, of what this person has left
    /// unread now that they read some somewhere else: the banners of the
    /// rest come down, and the icon counts again. iOS brings it when it
    /// chooses and wakes the app for it, which may be all of the app that
    /// is running: nothing here waits for the engine. False when what came
    /// is not that, or does not open.
    func heard(_ userInfo: [AnyHashable: Any]) async -> Bool {
        guard let sealed = userInfo[PushInfo.sealed] as? String, let keyId = userInfo[PushInfo.key] as? String,
              let secret = try? PushSecret.read(), let word = PushSeal.openRead(sealed, keyId: keyId, secret: secret)
        else { return false }
        // Not when something written later has said the count already.
        if let shared = PushShared(), shared.setUnread(word.unread, for: word.ws, at: word.at) {
            await show(shared.unread)
        }
        await ShownBanners().clear(word.read)
        await device?.readElsewhere(ws: word.ws)
        return true
    }
}

/// The banners iOS still shows of this app's notifications, as its
/// Notification Centre has them.
struct ShownBanners: PushBanners {
    func shown() async -> [PushBanner] {
        await withCheckedContinuation { said in
            UNUserNotificationCenter.current().getDeliveredNotifications { delivered in
                said.resume(returning: delivered.compactMap { one in
                    PushInfo.named(one.request.content.userInfo).map { PushBanner(key: one.request.identifier, named: $0) }
                })
            }
        }
    }

    func takeDown(_ keys: [String]) async {
        UNUserNotificationCenter.current().removeDeliveredNotifications(withIdentifiers: keys)
    }
}

extension PushEnvironment {
    /// Which of Apple's services this build's address is from.
    static var here: PushEnvironment {
        #if targetEnvironment(simulator)
        return .sandbox
        #else
        return .of(profile: Bundle.main.url(forResource: "embedded", withExtension: "mobileprovision").flatMap { try? Data(contentsOf: $0) })
        #endif
    }
}

/// What iOS tells an app and not its views: the address Apple gave it, and
/// what became of a notification.
@MainActor
final class AppDelegate: NSObject, UIApplicationDelegate, UNUserNotificationCenterDelegate {
    func application(
        _ application: UIApplication, didFinishLaunchingWithOptions launchOptions: [UIApplication.LaunchOptionsKey: Any]? = nil
    ) -> Bool {
        // Before the app has finished starting: a banner that launched it is
        // handed over right after.
        UNUserNotificationCenter.current().delegate = self
        return true
    }

    func application(_ application: UIApplication, didRegisterForRemoteNotificationsWithDeviceToken deviceToken: Data) {
        Task { await Alerts.shared.registered(deviceToken) }
    }

    func application(_ application: UIApplication, didFailToRegisterForRemoteNotificationsWithError error: Error) {
        Alerts.shared.unregistered(error.localizedDescription)
    }

    /// What shows nothing came (`UIBackgroundModes`, Info.plist): word of
    /// what was read somewhere else. iOS gives the app some seconds for it.
    func application(
        _ application: UIApplication, didReceiveRemoteNotification userInfo: [AnyHashable: Any]
    ) async -> UIBackgroundFetchResult {
        await Alerts.shared.heard(userInfo) ? .newData : .noData
    }

    /// One came while the app was in front: the app says it in its own
    /// line, and iOS shows its banner only when the app cannot.
    func userNotificationCenter(
        _ center: UNUserNotificationCenter, willPresent notification: UNNotification
    ) async -> UNNotificationPresentationOptions {
        await Alerts.shared.arrived(notification.request.content.userInfo) ? [] : [.banner, .list, .sound]
    }

    /// A banner was chosen.
    func userNotificationCenter(_ center: UNUserNotificationCenter, didReceive response: UNNotificationResponse) async {
        guard response.actionIdentifier == UNNotificationDefaultActionIdentifier else { return }
        Alerts.shared.chose(response.notification.request.content.userInfo)
    }
}

import Observation
import UIKit
import UserNotifications

/// New Title Notifications for this install. The app asks for permission only
/// when the person turns them on, then registers its push token with the
/// watcher as a Subscriber (docs/adr/0003).
///
/// Off means off: if the watcher can't be told when they're turned off, the
/// token is remembered and the unsubscribe tried again at each launch until
/// it goes through.
@MainActor @Observable
final class Notifications {
    static let shared = Notifications(system: .live)

    /// Everything this reaches outside the app, so tests can stand in for it.
    @MainActor struct System {
        /// Asks for permission to notify; false if the person says no.
        var askPermission: () async -> Bool
        /// The person has turned notifications off for the app in Settings.
        var isDenied: () async -> Bool
        /// Asks iOS for a push token, answered by `didRegister` or `didFailToRegister`.
        var register: () -> Void
        /// Sends a JSON body to the watcher; throws unless it answers 200.
        var post: (_ path: String, _ body: [String: [String: String]]) async throws -> Void
        var defaults: UserDefaults
        /// How long to wait for iOS to answer `register` before giving up.
        var registrationTimeout: Duration

        static let live = System(
            askPermission: { (try? await UNUserNotificationCenter.current().requestAuthorization(options: [.alert, .sound])) ?? false },
            isDenied: { await UNUserNotificationCenter.current().notificationSettings().authorizationStatus == .denied },
            register: { UIApplication.shared.registerForRemoteNotifications() },
            post: { path, body in try await Watcher.post(path, json: JSONSerialization.data(withJSONObject: body)) },
            defaults: .standard,
            registrationTimeout: .seconds(30)
        )
    }

    private let system: System

    private(set) var isOn: Bool {
        didSet { system.defaults.set(isOn, forKey: "notificationsOn") }
    }
    private(set) var isBusy = false
    /// Something to tell the person after they flip the switch.
    var message: String?

    private var token: String? {
        didSet { system.defaults.set(token, forKey: "pushToken") }
    }
    /// Tokens the watcher still has to be told to forget.
    private(set) var pendingUnsubscribes: [String] {
        didSet { system.defaults.set(pendingUnsubscribes, forKey: "pendingUnsubscribes") }
    }
    /// Waiting for iOS to answer `register` after the person turned notifications on.
    private var isTurningOn = false
    /// Which turn-on attempt the registration timeout belongs to.
    private var attempt = 0

    init(system: System) {
        self.system = system
        isOn = system.defaults.bool(forKey: "notificationsOn")
        token = system.defaults.string(forKey: "pushToken")
        pendingUnsubscribes = system.defaults.stringArray(forKey: "pendingUnsubscribes") ?? []
    }

    /// Debug builds get tokens from Apple's sandbox; TestFlight and App Store builds from production.
    private static var environment: String {
        #if DEBUG
        "sandbox"
        #else
        "production"
        #endif
    }

    /// Turning on finishes in `didRegister` once the watcher has the token.
    func toggle() async {
        guard !isBusy else { return }
        if isOn {
            isBusy = true
            // Off first, so a token refresh arriving meanwhile doesn't subscribe again.
            isOn = false
            if let token { await unsubscribe(token) }
            isBusy = false
            message = "Notifications are off."
            return
        }
        guard await system.askPermission() else {
            message = "Notifications are turned off for Playhouse. You can allow them in Settings."
            return
        }
        isBusy = true
        isTurningOn = true
        attempt += 1
        let thisAttempt = attempt
        system.register()
        // iOS normally answers within seconds; don't leave the switch spinning if it never does.
        Task { [timeout = system.registrationTimeout] in
            try? await Task.sleep(for: timeout)
            if self.isTurningOn, self.attempt == thisAttempt { self.didFailToRegister() }
        }
    }

    /// At launch: retry any unsubscribe that didn't go through, then keep the
    /// watcher's copy of the token current, or switch off if the person has
    /// since turned notifications off in Settings.
    func resume() async {
        for token in pendingUnsubscribes { await unsubscribe(token) }
        guard isOn else { return }
        if await system.isDenied() {
            if let token { await unsubscribe(token) }
            isOn = false
        } else {
            system.register()
        }
    }

    func didRegister(deviceToken: Data) async {
        let token = deviceToken.map { String(format: "%02x", $0) }.joined()
        if let old = self.token, old != token { await unsubscribe(old) }
        self.token = token
        // Either the person just asked to turn on, or a launch is refreshing the token.
        let turningOn = isTurningOn
        guard turningOn || isOn else { return }
        defer {
            if turningOn {
                isTurningOn = false
                isBusy = false
            }
        }
        do {
            try await system.post("/subscribe", ["apns": ["token": token, "environment": Self.environment]])
            guard isOn || isTurningOn else {
                // Turned off while this was on its way: make sure the watcher forgets it again.
                await unsubscribe(token)
                return
            }
            // Subscribing again supersedes an unsubscribe that hadn't gone through yet.
            pendingUnsubscribes.removeAll { $0 == token }
            isOn = true
            if turningOn { message = "You'll get a notification when a new film or live show is announced." }
        } catch {
            if turningOn { message = "Couldn't turn on notifications. Please try again." }
        }
    }

    func didFailToRegister() {
        guard isTurningOn else { return }
        isTurningOn = false
        isBusy = false
        message = "Couldn't turn on notifications. Please try again."
    }

    /// Tells the watcher to forget a token, or remembers to try again at the next launch.
    private func unsubscribe(_ token: String) async {
        do {
            try await system.post("/unsubscribe", ["apns": ["token": token]])
            pendingUnsubscribes.removeAll { $0 == token }
        } catch {
            if !pendingUnsubscribes.contains(token) { pendingUnsubscribes.append(token) }
        }
    }
}

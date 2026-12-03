import Foundation
import Testing
@testable import Playhouse

/// Stands in for iOS and the watcher: records what was sent, and can be told to be unreachable.
@MainActor
private final class FakeSystem {
    var permission = true
    var denied = false
    var watcherUp = true
    var registerCalls = 0
    var sent: [(path: String, token: String)] = []
    /// Runs while the watcher is handling a post, to stand in for something happening meanwhile.
    var whilePosting: ((String) async -> Void)?
    let defaults = UserDefaults(suiteName: "NotificationsTests-\(UUID().uuidString)")!

    func system(timeout: Duration = .seconds(30)) -> Notifications.System {
        Notifications.System(
            askPermission: { self.permission },
            isDenied: { self.denied },
            register: { self.registerCalls += 1 },
            post: { path, body in
                guard self.watcherUp else { throw URLError(.notConnectedToInternet) }
                self.sent.append((path, body["apns"]?["token"] ?? ""))
                if let whilePosting = self.whilePosting {
                    self.whilePosting = nil
                    await whilePosting(path)
                }
            },
            defaults: defaults,
            registrationTimeout: timeout
        )
    }
}

private let tokenA = Data([0xAA, 0x01])
private let tokenB = Data([0xBB, 0x02])

@MainActor
private func turnedOn(_ fake: FakeSystem, token: Data = tokenA) async -> Notifications {
    let notifications = Notifications(system: fake.system())
    await notifications.toggle()
    await notifications.didRegister(deviceToken: token)
    return notifications
}

@MainActor @Test func turningOnSubscribesTheToken() async {
    let fake = FakeSystem()
    let notifications = await turnedOn(fake)
    #expect(notifications.isOn && !notifications.isBusy)
    #expect(fake.registerCalls == 1)
    #expect(fake.sent.map(\.path) == ["/subscribe"])
    #expect(fake.sent.map(\.token) == ["aa01"])
}

@MainActor @Test func saysSoWhenPermissionIsRefused() async {
    let fake = FakeSystem()
    fake.permission = false
    let notifications = Notifications(system: fake.system())
    await notifications.toggle()
    #expect(!notifications.isOn && !notifications.isBusy)
    #expect(fake.registerCalls == 0)
    #expect(notifications.message?.contains("Settings") == true)
}

@MainActor @Test func turningOffWhileOfflineRetriesAtTheNextLaunchUntilItWorks() async {
    let fake = FakeSystem()
    let notifications = await turnedOn(fake)
    fake.watcherUp = false
    await notifications.toggle()
    // Off for the person straight away, and remembered for the watcher.
    #expect(!notifications.isOn)
    #expect(notifications.pendingUnsubscribes == ["aa01"])

    // Still offline at the next launch: still remembered, even across a restart.
    let relaunched = Notifications(system: fake.system())
    await relaunched.resume()
    #expect(relaunched.pendingUnsubscribes == ["aa01"])

    fake.watcherUp = true
    await relaunched.resume()
    #expect(relaunched.pendingUnsubscribes.isEmpty)
    #expect(fake.sent.map(\.path) == ["/subscribe", "/unsubscribe"])
    #expect(fake.registerCalls == 1) // Off: no new token asked for.
}

@MainActor @Test func turningBackOnCancelsAnUnsubscribeThatHadntGoneThrough() async {
    let fake = FakeSystem()
    let notifications = await turnedOn(fake)
    fake.watcherUp = false
    await notifications.toggle()
    fake.watcherUp = true
    await notifications.toggle()
    await notifications.didRegister(deviceToken: tokenA)
    #expect(notifications.isOn)
    #expect(notifications.pendingUnsubscribes.isEmpty)
    // A later launch mustn't unsubscribe the token that's on again.
    await notifications.resume()
    #expect(!fake.sent.map(\.path).contains("/unsubscribe"))
}

@MainActor @Test func aNewTokenReplacesTheOldOne() async {
    let fake = FakeSystem()
    let notifications = await turnedOn(fake)
    await notifications.didRegister(deviceToken: tokenB)
    #expect(fake.sent.map(\.path) == ["/subscribe", "/unsubscribe", "/subscribe"])
    #expect(fake.sent.map(\.token) == ["aa01", "aa01", "bb02"])
}

@MainActor @Test func switchesOffWhenTurnedOffInSettings() async {
    let fake = FakeSystem()
    let notifications = await turnedOn(fake)
    fake.denied = true
    await notifications.resume()
    #expect(!notifications.isOn)
    #expect(fake.sent.last?.path == "/unsubscribe")
}

@MainActor @Test func stopsWaitingIfIOSNeverAnswersTheRegistration() async throws {
    let fake = FakeSystem()
    let notifications = Notifications(system: fake.system(timeout: .milliseconds(50)))
    await notifications.toggle()
    #expect(notifications.isBusy)
    try await Task.sleep(for: .milliseconds(300))
    #expect(!notifications.isBusy && !notifications.isOn)
    #expect(notifications.message == "Couldn't turn on notifications. Please try again.")
}

@MainActor @Test func aTokenRefreshDuringTurningOffDoesntSubscribeAgain() async {
    let fake = FakeSystem()
    let notifications = await turnedOn(fake)
    // A launch asked iOS for the token; it answers while the switch is being turned off.
    fake.whilePosting = { _ in await notifications.didRegister(deviceToken: tokenA) }
    await notifications.toggle()
    #expect(!notifications.isOn && !notifications.isBusy)
    #expect(fake.sent.map(\.path) == ["/subscribe", "/unsubscribe"])
}

@MainActor @Test func turningOffWhileATokenRefreshIsSubscribingUnsubscribesAfterIt() async {
    let fake = FakeSystem()
    let notifications = await turnedOn(fake)
    fake.whilePosting = { _ in await notifications.toggle() }
    await notifications.didRegister(deviceToken: tokenA) // a launch refreshing the token
    #expect(!notifications.isOn && !notifications.isBusy)
    #expect(fake.sent.map(\.path) == ["/subscribe", "/subscribe", "/unsubscribe", "/unsubscribe"])
    #expect(notifications.pendingUnsubscribes.isEmpty)
}

@MainActor @Test func theTurnOnTimeoutDoesntInterruptTurningOff() async throws {
    let fake = FakeSystem()
    let notifications = Notifications(system: fake.system(timeout: .milliseconds(50)))
    await notifications.toggle()
    await notifications.didRegister(deviceToken: tokenA)
    // Turning off is slow; the timeout from turning on passes meanwhile.
    var stillTurningOff = false
    fake.whilePosting = { _ in
        try? await Task.sleep(for: .milliseconds(300))
        stillTurningOff = notifications.isBusy && notifications.message == nil
    }
    notifications.message = nil
    await notifications.toggle()
    #expect(stillTurningOff)
    #expect(notifications.message == "Notifications are off.")
}

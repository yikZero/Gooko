import Foundation
import Testing

@testable import Gooko

@MainActor
@Suite("Notification settings")
struct NotificationSettingsTests {
    /// Keeps the settings as the server does: what a change does not name stays.
    private final class Host {
        var settings = NotificationSettings(push: .init())

        func answer(_ method: RpcMethod, _ params: [String: JSONValue]) throws -> JSONValue? {
            settings.read(.object(params))
            let push = settings.push ?? .init()
            return .object([
                "push": .object([
                    "enabled": .bool(push.enabled), "alwaysPushToPhone": .bool(push.alwaysPushToPhone),
                    "sessionAskUser": .bool(push.sessionAskUser),
                ]),
                "quietHours": .object([
                    "enabled": .bool(settings.quietEnabled), "start": .string(settings.quietStart),
                    "end": .string(settings.quietEnd),
                ]),
                "aiTimeSensitive": .bool(settings.aiTimeSensitive),
            ])
        }
    }

    @Test("A change leaves what another device changed since the page was read, and shows it")
    func keepsOtherDevices() async throws {
        let host = Host()
        let model = HostSettingsModel<NotificationSettings>()
        _ = try await model.load { try host.answer($0, $1) }
        host.settings.push?.sessionAskUser = false
        host.settings.quietStart = "23:30"

        for change in [NotificationSettings.Change.alwaysPushToPhone(true), .quietEnabled(true)] {
            #expect(await model.save(change) { try host.answer($0, $1) }.value == nil)
        }
        #expect(host.settings.push == .init(enabled: true, alwaysPushToPhone: true, sessionAskUser: false))
        #expect(host.settings.quietEnabled && host.settings.quietStart == "23:30")
        #expect(model.shown == host.settings)
    }

    @Test("A change shows at once; one that fails is taken back alone")
    func takesBackOnlyTheFailed() async throws {
        let host = Host()
        let model = HostSettingsModel<NotificationSettings>()
        _ = try await model.load { try host.answer($0, $1) }

        let failing = model.save(.quietEnabled(true)) { _, _ in throw TransportError.requestFailed("no") }
        let saved = model.save(.quietEnd("08:00")) { try host.answer($0, $1) }
        #expect(model.shown.quietEnabled && model.shown.quietEnd == "08:00")
        #expect(await failing.value != nil)
        #expect(await saved.value == nil)
        #expect(!model.shown.quietEnabled && model.shown.quietEnd == "08:00")
    }

    @Test("Settings asked for before a save do not undo it when they arrive after")
    func ignoresAnOlderAnswer() async throws {
        let host = Host()
        let model = HostSettingsModel<NotificationSettings>()
        _ = try await model.load { method, params in
            let before = try host.answer(method, params)
            _ = await model.save(.aiTimeSensitive(false)) { try host.answer($0, $1) }.value
            return before
        }
        #expect(!model.shown.aiTimeSensitive)
    }
}

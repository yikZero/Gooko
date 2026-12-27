import Foundation
import Observation

/// What a person chose about notifications, as the host has it for all their devices.
struct NotificationSettings: Equatable {
    struct Push: Equatable {
        var enabled = true
        var alwaysPushToPhone = false
        var sessionAskUser = true
    }

    /// Nil until the host has said it.
    var push: Push?
    var quietEnabled = false
    var quietStart = "22:00"
    var quietEnd = "09:00"
    var aiTimeSensitive = true

    /// Takes over what a `settings.get` or `settings.update` answered.
    mutating func read(_ answer: JSONValue) {
        if let quiet = answer["quietHours"] {
            quietEnabled = quiet["enabled"]?.boolValue ?? quietEnabled
            quietStart = quiet["start"]?.stringValue ?? quietStart
            quietEnd = quiet["end"]?.stringValue ?? quietEnd
        }
        aiTimeSensitive = answer["aiTimeSensitive"]?.boolValue ?? aiTimeSensitive
        if let answered = answer["push"] {
            var next = push ?? Push()
            next.enabled = answered["enabled"]?.boolValue ?? next.enabled
            next.alwaysPushToPhone = answered["alwaysPushToPhone"]?.boolValue ?? next.alwaysPushToPhone
            next.sessionAskUser = answered["sessionAskUser"]?.boolValue ?? next.sessionAskUser
            push = next
        }
    }

    /// One control of the page. It is sent alone, as the desktop does: the host keeps the rest as it has it, which
    /// another device may have changed since this page was read.
    enum Change {
        case pushEnabled(Bool), alwaysPushToPhone(Bool), sessionAskUser(Bool)
        case quietEnabled(Bool), quietStart(String), quietEnd(String)
        case aiTimeSensitive(Bool)

        /// The change as `settings.update` takes it; its answer has the same shape.
        var params: [String: JSONValue] {
            switch self {
            case .pushEnabled(let on): ["push": .object(["enabled": .bool(on)])]
            case .alwaysPushToPhone(let on): ["push": .object(["alwaysPushToPhone": .bool(on)])]
            case .sessionAskUser(let on): ["push": .object(["sessionAskUser": .bool(on)])]
            case .quietEnabled(let on): ["quietHours": .object(["enabled": .bool(on)])]
            case .quietStart(let time): ["quietHours": .object(["start": .string(time)])]
            case .quietEnd(let time): ["quietHours": .object(["end": .string(time)])]
            case .aiTimeSensitive(let on): ["aiTimeSensitive": .bool(on)]
            }
        }
    }
}

/// The host's notification settings with what was just picked on top. Changes are saved one at a time, in the order
/// they were made; one that fails is taken back alone.
@MainActor
@Observable
final class NotificationSettingsModel {
    typealias Request = @MainActor (RpcMethod, [String: JSONValue]) async throws -> JSONValue?

    private var saved = NotificationSettings()
    private var picked: [(id: UUID, change: NotificationSettings.Change)] = []
    /// Counts the saves the host answered: what was asked for before one of them is older than its answer.
    @ObservationIgnored private var answered = 0
    @ObservationIgnored private var saving: Task<Error?, Never>?

    var shown: NotificationSettings {
        picked.reduce(into: saved) { $0.read(.object($1.change.params)) }
    }

    /// Everything the host answered to `settings.get`, for what else the page needs of it.
    func load(_ request: Request) async throws -> JSONValue? {
        let before = answered
        let answer = try await request(.settingsGet, [:])
        if let answer, answered == before { saved.read(answer) }
        return answer
    }

    /// Shows `change` at once and saves it after those before it. The task's value is why it could not be saved.
    @discardableResult
    func save(
        _ change: NotificationSettings.Change, animate: @escaping @MainActor (() -> Void) -> Void = { $0() },
        _ request: @escaping Request
    ) -> Task<Error?, Never> {
        let id = UUID()
        animate { picked.append((id, change)) }
        let previous = saving
        let task = Task { () -> Error? in
            _ = await previous?.value
            do {
                let answer = try await request(.settingsUpdate, change.params)
                answered += 1
                animate {
                    saved.read(answer ?? .object(change.params))
                    picked.removeAll { $0.id == id }
                }
                return nil
            } catch {
                animate { picked.removeAll { $0.id == id } }
                return error
            }
        }
        saving = task
        return task
    }
}

import Foundation

/// What a person chose about notifications, as the host has it for all their devices.
struct NotificationSettings: HostSettings, Equatable {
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
    enum Change: HostSettingsChange {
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

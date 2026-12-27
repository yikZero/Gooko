import Foundation

/// What Gooko does for this person without being asked, as the host has it for all their devices.
struct AutomaticSettings: HostSettings, Equatable {
    enum Feature: String, CaseIterable {
        case memoryCapture, memoryRecall, memoryDream
        case suggestions, settleCheck, autoFollowPrs

        static let memory: [Feature] = [.memoryCapture, .memoryRecall, .memoryDream]
        static let tasks: [Feature] = [.suggestions, .settleCheck, .autoFollowPrs]
    }

    /// Without an entry until the host has said it; an older host does not know every one.
    private(set) var isOn: [Feature: Bool] = [:]

    /// `settings.get` has these beside each other in `settings`, but following pull requests on its own; a change
    /// names each at the top.
    mutating func read(_ answer: JSONValue) {
        for feature in Feature.allCases {
            let value = answer["settings"]?[feature.rawValue] ?? answer[feature.rawValue]
            isOn[feature] = value?.boolValue ?? value?["enabled"]?.boolValue ?? isOn[feature]
        }
    }

    struct Change: HostSettingsChange {
        let feature: Feature
        let isOn: Bool

        var params: [String: JSONValue] {
            [feature.rawValue: feature == .autoFollowPrs ? .bool(isOn) : .object(["enabled": .bool(isOn)])]
        }
    }
}

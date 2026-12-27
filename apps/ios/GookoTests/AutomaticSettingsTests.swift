import Foundation
import Testing

@testable import Gooko

@Suite("Automatic features")
struct AutomaticSettingsTests {
    @Test("Shows each switch as the server says it")
    func readsTheServersAnswer() throws {
        struct Sample: Decodable {
            let name: String
            let message: JSONValue
        }
        let file = URL(fileURLWithPath: #filePath).deletingLastPathComponent().appendingPathComponent(
            "../../../test/fixtures/protocol-samples.json")
        let samples = try JSONDecoder().decode([Sample].self, from: Data(contentsOf: file))
        let answer = try #require(
            samples.first { $0.name == "response, automatic features" }?.message["result"])
        var settings = AutomaticSettings()
        settings.read(answer)
        #expect(
            settings.isOn == [
                .memoryCapture: false, .memoryRecall: true, .memoryDream: false,
                .suggestions: false, .settleCheck: true, .autoFollowPrs: true,
            ])
    }

    @Test("A switch shows as picked before the server has answered, and leaves the others")
    func readsItsOwnChange() {
        var settings = AutomaticSettings()
        for feature in AutomaticSettings.Feature.allCases {
            settings.read(.object(AutomaticSettings.Change(feature: feature, isOn: true).params))
        }
        settings.read(.object(AutomaticSettings.Change(feature: .autoFollowPrs, isOn: false).params))
        settings.read(.object(AutomaticSettings.Change(feature: .suggestions, isOn: false).params))
        #expect(
            settings.isOn.filter { !$0.value }.keys.sorted { $0.rawValue < $1.rawValue } == [
                .autoFollowPrs, .suggestions,
            ])
        #expect(settings.isOn.count == 6)
    }
}

import Foundation
import Testing
@testable import Gooko

/// The rule every app shares, over the cases the desktop app runs too: test/fixtures/relative-times.json
/// (test/desktop-time.test.ts).
@Suite("Relative times")
struct RelativeTimeTests {
    private struct File: Decodable {
        struct Case: Decodable {
            let why: String
            let at: String
            let now: String
            let `is`: String
            let count: Int?
            let withYear: Bool?
        }
        let cases: [Case]
    }

    @Test("Yesterday is the day before, not anything 24 to 48 hours old, and an old date says which year")
    func daysGoByTheCalendar() throws {
        let url = URL(fileURLWithPath: #filePath).deletingLastPathComponent().appendingPathComponent(
            "../../../test/fixtures/relative-times.json")
        var calendar = Calendar(identifier: .gregorian)
        calendar.timeZone = try #require(TimeZone(identifier: "UTC"))
        func moment(_ clock: String) throws -> Date { try Date(clock + "Z", strategy: .iso8601) }
        for item in try JSONDecoder().decode(File.self, from: Data(contentsOf: url)).cases {
            let at = try moment(item.at)
            let expected: RelativeTime =
                switch item.is {
                case "now": .justNow
                case "minute": .minutes(try #require(item.count))
                case "hour": .hours(try #require(item.count))
                case "day" where item.count == 1: .yesterday
                case "day": .days(try #require(item.count))
                default: .date(at, withYear: item.withYear == true)
                }
            let said = RelativeTime(
                millis: at.timeIntervalSince1970 * 1000, now: try moment(item.now), calendar: calendar)
            #expect(said == expected, "\(item.why)")
        }
    }
}

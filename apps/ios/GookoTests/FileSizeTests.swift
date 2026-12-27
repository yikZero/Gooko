import Foundation
import Testing

@testable import Gooko

@Suite("File sizes")
struct FileSizeTests {
    @Test("A file has the same size here as on the desktop")
    func sizes() throws {
        struct Fixture: Decodable {
            struct Case: Decodable {
                let bytes: Int64
                let text: String

                init(from decoder: Decoder) throws {
                    var pair = try decoder.unkeyedContainer()
                    bytes = try pair.decode(Int64.self)
                    text = try pair.decode(String.self)
                }
            }
            let cases: [Case]
        }
        let file = URL(fileURLWithPath: #filePath).deletingLastPathComponent()
            .appendingPathComponent("../../../test/fixtures/file-sizes.json")
        for item in try JSONDecoder().decode(Fixture.self, from: Data(contentsOf: file)).cases {
            #expect(FileSize.text(item.bytes) == item.text)
        }
    }
}

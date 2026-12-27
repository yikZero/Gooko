import Foundation
import Testing

@testable import Gooko

@Suite("Addresses kept of the host")
struct HostAddressesTests {
    @Test("At most 16, and what goes first is what the host had longest ago, as on the desktop")
    func keeps() throws {
        struct Fixture: Decodable {
            struct Case: Decodable {
                struct Host: Decodable {
                    let port: Int
                    let lanAddresses, publicUrls: [String]
                }
                let name: String
                let known: [String]
                let host: Host
                let kept: [String]
            }
            let cases: [Case]
        }
        let file = URL(fileURLWithPath: #filePath).deletingLastPathComponent()
            .appendingPathComponent("../../../test/fixtures/host-addresses.json")
        for item in try JSONDecoder().decode(Fixture.self, from: Data(contentsOf: file)).cases {
            let pairing = StoredPairing(
                urls: item.known, fp: "AA:BB", token: "t", deviceId: "d", lastGoodURL: item.known.first)
            let host = HostInfo(
                name: "host", platform: "darwin", lanAddresses: item.host.lanAddresses,
                publicUrls: item.host.publicUrls)
            #expect(pairing.learning(from: host, port: item.host.port).urls == item.kept, "\(item.name)")
        }
    }
}

import Foundation
import Testing

@testable import Gooko

@Suite("Files picked for a message")
struct IncomingFilesTests {
    @Test("Which of the picked files go up, and whether some were left out for want of room, as on the desktop")
    func joining() async throws {
        struct Fixture: Decodable {
            struct Case: Decodable {
                let name: String
                let limits: UploadLimits
                let held: Int
                let sizes, taken: [Int]
                let tooMany: Bool
            }
            let cases: [Case]
        }
        let fixture = URL(fileURLWithPath: #filePath).deletingLastPathComponent()
            .appendingPathComponent("../../../test/fixtures/incoming-files.json")
        let folder = FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString)
        try FileManager.default.createDirectory(at: folder, withIntermediateDirectories: true)
        defer { try? FileManager.default.removeItem(at: folder) }

        for item in try JSONDecoder().decode(Fixture.self, from: Data(contentsOf: fixture)).cases {
            let urls = try item.sizes.enumerated().map { index, size in
                let url = folder.appendingPathComponent("\(UUID().uuidString)-\(index)")
                try Data(count: size).write(to: url)
                return url
            }
            let incoming = await PickedFile.look(urls, maxBytes: item.limits.maxFileBytes)
            let room = item.limits.room(beside: (0..<item.held).map { StagedAttachment(name: "\($0)") })
            let joined = PickedFile.joining(incoming, room: room)
            let taken = joined.filter { $0.refusal == nil }.map(\.url)
            #expect(taken == item.taken.map { urls[$0] }, "\(item.name)")
            // The too large ones are shown with the reason, whatever the room.
            #expect(joined.count - taken.count == item.sizes.count { $0 > item.limits.maxFileBytes }, "\(item.name)")
            #expect((incoming.count { $0.refusal == nil } > room) == item.tooMany, "\(item.name)")
        }
    }

    @Test("A folder takes no place from the file picked with it")
    func folder() async throws {
        let folder = FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString)
        try FileManager.default.createDirectory(at: folder, withIntermediateDirectories: true)
        defer { try? FileManager.default.removeItem(at: folder) }
        let file = folder.appendingPathComponent("a.txt")
        try Data(count: 1).write(to: file)
        let joined = PickedFile.joining(await PickedFile.look([folder, file], maxBytes: 100), room: 1)
        #expect(joined.map(\.url) == [folder, file])
        #expect(joined.map { $0.refusal == nil } == [false, true])
    }

    @Test("One that failed for good gives its place back; one that can be sent again keeps it")
    func failedAttachments() {
        var refused = StagedAttachment(name: "huge.zip", assetId: "a")
        refused.error = "too large"
        var retryable = StagedAttachment(name: "b.txt")
        retryable.error = "offline"
        retryable.retryFile = URL(fileURLWithPath: "/tmp/b.txt")
        retryable.retryMimeType = "text/plain"
        #expect(UploadLimits(maxFileBytes: 100, maxFiles: 3).room(beside: [refused, retryable]) == 2)

        let selection = PhotoSelection(staged: [refused, retryable], limit: 2)
        #expect(!selection.full)
        // The failed photo is selected in the picker, so one more must fit beside it.
        #expect(selection.pickerLimit == 2)
    }
}

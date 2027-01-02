import Testing
import UIKit

@testable import Gooko

/// How much of the page there is between its bar and the keyboard.
enum PageRoom: CaseIterable, Sendable {
    case iPhone
    case largestText
    /// As on an iPhone on its side: with the keyboard up 110 pt are left.
    case onItsSide

    var size: UIContentSizeCategory { self == .largestText ? .accessibilityExtraExtraExtraLarge : .large }
}

extension ChatDockTests {
    // A page that was higher than its place hung out of it at both ends: the composer's lower edge was under the keyboard.
    @Test(
        "More over the composer than fits with the keyboard up: the composer is whole, and the card of what waits is shorter",
        arguments: PageRoom.allCases, [1, 12])
    func composerIsWhole(room: PageRoom, lines: Int) async throws {
        let lab = try await DockLab(jobs: 0, queue: 4, size: room.size, from: room == .onItsSide ? 366 : 0)
        defer { lab.close() }
        await lab.rest(typing: true)
        lab.record()
        let (low, queue) = (try #require(lab.frames.last).card.maxY, try #require(lab.frames.last?.queue))
        lab.chat.sends.error = "No room"
        let store = lab.app.draftStore
        store.setText((0..<lines).map { "line \($0)" }.joined(separator: "\n"), for: "s-1")
        store.setAttachments([StagedAttachment(name: "a.jpg", previewImage: nil, byteSize: 10)], for: "s-1")
        await lab.goOn()
        lab.record()
        let now = try #require(lab.frames.last)
        #expect(abs(now.card.maxY - low) <= 1, "the composer is \(now.card.maxY - low)pt lower")
        #expect(now.composer <= now.card.maxY, "the words are in it")
        #expect(now.card.minY >= lab.pageTop, "the composer begins at \(now.card.minY)")
        // Or it does not show at all: nothing stands behind the bar at the top.
        if let card = now.queue {
            #expect(card.height < queue.height, "the card is \(card.height)pt high, was \(queue.height)")
            #expect(card.maxY <= now.card.minY && card.minY >= lab.pageTop, "the card is at \(card)")
        }
        switch room {
        case .iPhone: #expect(now.queue != nil, "the card shows")
        case .onItsSide: #expect(now.queue == nil, "there is no room for the card")
        case .largestText: break
        }
        // And it is as it was once there is room again.
        lab.chat.sends.error = nil
        store.setText("", for: "s-1")
        store.setAttachments([], for: "s-1")
        await lab.goOn()
        lab.record()
        #expect(abs(try #require(lab.frames.last?.queue).height - queue.height) <= 1, "the card has its height back")
        await lab.type(false)
        store.setText((0..<12).map { "line \($0)" }.joined(separator: "\n"), for: "s-1")
        await lab.goOn()
        lab.record()
        let lines = try #require(lab.frames.last).card.height / PasteableUITextView.composerFont().lineHeight
        #expect(lines > 6, "the composer shows six lines again, not \(lines)")
    }
}

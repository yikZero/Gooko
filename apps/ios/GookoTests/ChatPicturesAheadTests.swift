import Foundation
import Testing
import UIKit

@testable import Gooko

// Pictures are there before the reader comes to them: in the scroll lab frame by frame, what is loaded and given up, and
// what the phone keeps of them.

extension ChatScrollLabTests {
    /// Twelve answers with two pictures each, as files on the host.
    private static func pictures(_ name: String) -> [ProjectedEntry] {
        (0..<12).flatMap { n -> [ProjectedEntry] in
            let time = 1_750_000_000_000 + Double(n) * 60_000
            let text = (1...2).map {
                "第 \(n * 2 + $0) 张：\n\n![图](gooko://fs?kind=file&path=/Users/me/\(name)/\(n * 2 + $0).png)"
            }
            .joined(separator: "\n\n")
            return [
                .user(
                    ProjectedUserEntry(
                        seq: n * 2 + 1, id: "\(name)-\(n)-u", key: "k-\(name)-\(n)", timestamp: time, text: "再来两张。")),
                .assistant(
                    ProjectedAssistantEntry(
                        seq: n * 2 + 2, id: "\(name)-\(n)-a", timestamp: time + 2000, parts: [.text(text: text)])),
            ]
        }
    }

    // They were loaded by their cells, once on screen: a gray box in every one of them, and again on the way back.
    @Test("Scrolling through a conversation of pictures and back: none is empty in any frame")
    func picturesAreThere() async throws {
        let lab = try ChatLab("pictures", history: Self.pictures("ahead"))
        defer { lab.close() }
        await lab.pass(400)
        await lab.downloadPictures()
        // As when the host is back: those asked for before are asked for again.
        for case let cell as ChatRowCell in lab.cv.visibleCells { cell.rowView.retryFailedImages() }
        lab.controller.picturesAhead.retry()
        await lab.waitReal(300)
        // Another test beside this one tells the app that it goes to the background, and the system empties every cache of
        // decoded pictures then: a way that met that is gone again.
        var emptied = 0
        let watch = NotificationCenter.default.addObserver(
            forName: UIApplication.didEnterBackgroundNotification, object: nil, queue: nil
        ) { _ in MainActor.assumeIsolated { emptied += 1 } }
        defer { NotificationCenter.default.removeObserver(watch) }
        for direction in [CGFloat(-1), 1] {
            var before = 0
            repeat {
                before = emptied
                // Their decoded pictures are let go, as in a long conversation; the reader is at one end, and moves a little.
                await lab.appState.fileCache.clearMemoryCache()
                await lab.scroll(toTop: direction < 0 ? lab.maxY : -lab.cv.contentInset.top)
                await lab.scroll(by: direction * 130)
                await lab.waitReal(300)
                await goPastPictures(lab, direction)
            } while emptied != before
            let seen = Set(lab.frames.flatMap(\.pictures.keys))
            #expect(seen.count >= 20, "it went past the pictures: \(seen.count)")
            let empty = lab.frames.enumerated().flatMap { index, frame in
                frame.pictures.filter { !$0.value }.map { "\($0.key) at frame \(index)" }
            }
            #expect(
                empty.isEmpty, "\(direction < 0 ? "up" : "back down"): \(empty.count) empty, first \(empty.prefix(3))")
        }
    }

    /// Records the way through the whole conversation: 240 pt between two waits is 2400 pt a second, with a tenth of a
    /// second for the pictures asked for.
    private func goPastPictures(_ lab: ChatLab, _ direction: CGFloat) async {
        lab.record()
        for _ in 0..<60 {
            lab.controller.scrollViewWillBeginDragging(lab.cv)
            for _ in 0..<6 {
                let y = lab.cv.contentOffset.y + direction * 40
                lab.cv.contentOffset.y = min(max(y, -lab.cv.contentInset.top), lab.maxY)
                lab.nextFrame()
            }
            lab.controller.scrollViewDidEndDragging(lab.cv, willDecelerate: false)
            await lab.settle()
        }
        lab.stopRecording()
    }

    @Test("Opened, and as older messages come in above: first the pictures the reader goes up to, the closest first")
    func picturesInOrder() async throws {
        let all = Self.pictures("order")
        let lab = try ChatLab("pictures-order", history: Array(all.suffix(16)), total: all.count)
        defer { lab.close() }
        await lab.pass(400)
        /// How far above the screen the pictures asked for are, in their order; below 0 for those behind.
        func distances() -> [CGFloat] {
            lab.controller.picturesAhead.wanted.compactMap { node in
                for (index, row) in lab.controller.rows.enumerated() {
                    for case .image(let frame, let image) in lab.controller.displayed[row.id]?.nodes ?? []
                    where image.source == node.source {
                        guard let top = lab.layout.frame(at: index)?.minY else { return nil }
                        let (y, height) = (lab.cv.contentOffset.y, lab.cv.bounds.height)
                        if top + frame.minY >= y + height { return y + height - top - frame.minY - 1 }
                        return max(0, y - top - frame.maxY)
                    }
                }
                return nil
            }
        }
        func expectUp(_ what: String) {
            let all = distances()
            let above = all.filter { $0 >= 0 }
            #expect(above == above.sorted() && Array(all.prefix(above.count)) == above, "\(what): \(all)")
            #expect((above.last ?? 0) > lab.cv.bounds.height, "\(what): two screens ahead, not one: \(all)")
        }
        expectUp("opened")
        await lab.scroll(by: -700)
        expectUp("going up")
        #expect(distances().contains { $0 < 0 }, "also those just seen: \(distances())")
        await lab.vm.prependHistoryOffMain(Array(all.prefix(8)))
        await lab.pass(100)
        expectUp("an older page came in")
        // The same rows, but one above the screen is higher now.
        let y = lab.cv.contentOffset.y
        let above = try #require(
            lab.controller.picturesAhead.wanted.last { node in
                lab.controller.rows.enumerated().contains { index, row in
                    (lab.layout.frame(at: index)?.maxY ?? .infinity) < y
                        && lab.controller.displayed[row.id]?.containsImage(cacheKey: node.source.cacheKey) == true
                }
            })
        lab.controller.imageLoaded(CGSize(width: 400, height: 600), for: above.source)
        await lab.pass(100)
        try #require(lab.cv.contentOffset.y - y >= 120, "it moved the list by \(lab.cv.contentOffset.y - y)")
        expectUp("a picture above learned its size")
        await lab.scroll(toTop: lab.maxY)
        expectUp("back at the bottom")
    }
}

extension ChatLab {
    /// The phone has the bytes of every picture, none decoded.
    func downloadPictures() async {
        let png = UIGraphicsImageRenderer(size: CGSize(width: 300, height: 200)).pngData { context in
            UIColor.systemTeal.setFill()
            context.fill(CGRect(x: 0, y: 0, width: 300, height: 200))
        }
        for layout in controller.displayed.values {
            for case .image(_, let node) in layout.nodes {
                _ = try? await appState.fileCache.decoded(
                    for: node.source.thumbCacheKey, maxPixelSize: 8, topOnly: true, persistOnDisk: false
                ) { _ in png }
            }
        }
    }
}

@MainActor
struct ChatPicturesAheadTests {
    /// Loads that end when the test says so.
    @MainActor
    private final class Loads {
        var waiting: [String: CheckedContinuation<Bool, Never>] = [:]
        var asked: [String] = []
        var here: Set<String> = []
        var cancelled: [String] = []

        func load(_ key: String) async -> Bool {
            asked.append(key)
            let came = await withCheckedContinuation { waiting[key] = $0 }
            if Task.isCancelled { cancelled.append(key) }
            return came
        }

        func end(_ key: String, came: Bool = true) async {
            if came { here.insert(key) }
            waiting.removeValue(forKey: key)?.resume(returning: came)
            await turn()
        }

        func turn() async { for _ in 0..<20 { await Task.yield() } }
    }

    private func node(_ n: Int) -> ChatImageNode {
        ChatImageNode(source: .fs(path: "\(n)"), alt: "", maxPixelSize: 960, fill: false)
    }

    private func ahead(_ loads: Loads) -> ChatPicturesAhead {
        ChatPicturesAhead(
            isHere: { loads.here.contains($0.source.cacheKey) }, load: { await loads.load($0.source.cacheKey) })
    }

    @Test("A few at once, the closest first; what is far away is given up and makes room, what stays near goes on")
    func closestFirst() async {
        let loads = Loads()
        let ahead = ahead(loads)
        ahead.want((1...6).map(node))
        await loads.turn()
        #expect(loads.asked == ["fs:1", "fs:2", "fs:3", "fs:4"])
        // Another row came in between: the same pictures, at other places.
        ahead.want([4, 9, 3, 8].map(node))
        await loads.turn()
        #expect(loads.asked == ["fs:1", "fs:2", "fs:3", "fs:4", "fs:9", "fs:8"])
        for n in 1...4 { await loads.end("fs:\(n)") }
        #expect(loads.cancelled == ["fs:1", "fs:2"])
        ahead.want([])
        for n in [8, 9] { await loads.end("fs:\(n)") }
        #expect(!ahead.isLoading)
    }

    @Test("One that cannot be loaded is not asked for with every step of a scroll, but when the host is back")
    func failedOnce() async {
        let loads = Loads()
        let ahead = ahead(loads)
        ahead.want([node(1)])
        await loads.turn()
        await loads.end("fs:1", came: false)
        ahead.want([node(1), node(2)])
        await loads.turn()
        #expect(loads.asked == ["fs:1", "fs:2"])
        await loads.end("fs:2")
        ahead.retry()
        await loads.turn()
        #expect(loads.asked == ["fs:1", "fs:2", "fs:1"])
        await loads.end("fs:1")
    }

    @Test("A host's file seen a moment ago is not downloaded again; later it is, as it may have changed")
    func recentDownload() async throws {
        let folder = FileManager.default.temporaryDirectory.appendingPathComponent("pictures-\(UUID().uuidString)")
        defer { try? FileManager.default.removeItem(at: folder) }
        func downloads(lifetime: Duration) async throws -> Int {
            let count = Counter()
            let cache = FileCache(baseDirectory: folder, recentLifetime: lifetime)
            for _ in 0..<2 {
                _ = try await cache.decoded(for: "fs:/Users/me/a.png", topOnly: true, persistOnDisk: false) { _ in
                    await count.add()
                    return await UIGraphicsImageRenderer(size: CGSize(width: 4, height: 4)).pngData { _ in }
                }
                // Its decoded picture is let go, as when others need the room.
                await cache.clearMemoryCache()
            }
            return await count.value
        }
        #expect(try await downloads(lifetime: .seconds(300)) == 1)
        #expect(try await downloads(lifetime: .zero) == 2)
    }

    @Test("A host's file that was still being written is downloaded anew by the next try")
    func brokenDownload() async throws {
        let folder = FileManager.default.temporaryDirectory.appendingPathComponent("pictures-\(UUID().uuidString)")
        defer { try? FileManager.default.removeItem(at: folder) }
        let cache = FileCache(baseDirectory: folder)
        let whole = UIGraphicsImageRenderer(size: CGSize(width: 4, height: 4)).pngData { _ in }
        let key = "fs:/Users/me/a.png"
        _ = try? await cache.decoded(for: key, topOnly: true, persistOnDisk: false) { _ in Data("half".utf8) }
        let next = try? await cache.decoded(for: key, topOnly: true, persistOnDisk: false) { _ in whole }
        #expect(next != nil)
    }

    private actor Counter {
        var value = 0
        func add() { value += 1 }
    }
}

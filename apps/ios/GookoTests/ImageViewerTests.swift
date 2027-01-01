import Foundation
import Testing
import UIKit
@testable import Gooko

/// The full-screen viewer, on a clock the tests step: where its picture is on every frame, and that the small picture
/// it stands for is never missing nor there twice.
@MainActor
@Suite("Image viewer", .serialized)
struct ImageViewerTests {
    @MainActor
    private final class SmallPicture: UIView, ImageViewerSource {
        var presence: CGFloat = 1
    }

    /// A screen with small pictures on it, and the viewer over it.
    @MainActor
    private final class Stage {
        let window: UIWindow
        let clock = LabClock()
        private(set) var viewer: ChatImageViewerController!

        init() throws {
            let scene = try #require(UIApplication.shared.connectedScenes.compactMap { $0 as? UIWindowScene }.first)
            window = UIWindow(windowScene: scene)
            window.rootViewController = UIViewController()
            window.makeKeyAndVisible()
        }

        func add(_ frame: CGRect) -> SmallPicture {
            let small = SmallPicture(frame: frame)
            window.rootViewController?.view.addSubview(small)
            return small
        }

        /// Opens the first of `pictures`; nil is one whose message is not on screen.
        func open(_ pictures: [SmallPicture?]) async {
            let image = UIGraphicsImageRenderer(size: CGSize(width: 300, height: 200)).image { context in
                UIColor.red.setFill()
                context.fill(CGRect(x: 0, y: 0, width: 300, height: 200))
            }
            let items = pictures.enumerated().map { index, small in
                ChatGalleryItem(source: .pending(path: "\(index)"), preview: image) { [weak small] in small }
            }
            viewer = ChatImageViewerController(appState: AppState(), items: items, initialIndex: 0, clock: clock)
            viewer.setOut(from: window)
            window.rootViewController?.present(viewer, animated: false)
            await waitUntil { !self.moving.isHidden }
        }

        func advance(_ frames: Int) {
            for _ in 0..<frames { clock.advance() }
        }

        func close() { _ = viewer.accessibilityPerformEscape() }

        func finish() async {
            advance(40)
            await waitUntil { self.window.rootViewController?.presentedViewController == nil }
            window.isHidden = true
        }

        private var moving: ImageViewerPictureView {
            viewer.view.subviews.compactMap { $0 as? ImageViewerPictureView }.first!
        }

        var isAtRest: Bool { moving.isHidden }

        /// Where the moving picture is on screen, whether or not a bar cuts it off.
        var box: CGRect { moving.convert(moving.subviews[0].frame, to: nil) }

        func turnPage() throws {
            let pages = try #require(viewer.view.subviews.compactMap { $0 as? UICollectionView }.first)
            pages.contentOffset.x += pages.bounds.width
            pages.layoutIfNeeded()
        }
    }

    private func isNear(_ a: CGRect, _ b: CGRect, _ within: CGFloat = 1) -> Bool {
        max(abs(a.minX - b.minX), abs(a.maxX - b.maxX), abs(a.minY - b.minY), abs(a.maxY - b.maxY)) <= within
    }

    @Test("It closes into its small picture where that is by then, not where it was when the closing began")
    func closesWhereTheSmallOneIs() async throws {
        let stage = try Stage()
        let small = stage.add(CGRect(x: 200, y: 500, width: 150, height: 100))
        await stage.open([small])
        #expect(small.presence == 0)
        stage.advance(40)
        #expect(stage.isAtRest)

        stage.close()
        stage.advance(5)
        #expect(small.presence == 0, "the picture would be on screen twice")
        // A reply comes in, or the keyboard comes back.
        small.frame.origin.y = 300
        // The layer tree a frame reads is the one Core Animation has committed.
        CATransaction.flush()
        while small.presence < 1 { stage.advance(1) }
        #expect(isNear(stage.box, small.frame), "\(stage.box) is not over \(small.frame)")
        await stage.finish()
        #expect(small.presence == 1)
    }

    @Test("Closed while it still opens, it turns around from where it is")
    func closesWhileOpening() async throws {
        let stage = try Stage()
        let small = stage.add(CGRect(x: 200, y: 500, width: 150, height: 100))
        await stage.open([small])
        stage.advance(5)
        let there = stage.box
        #expect(there.width > small.frame.width + 20)
        stage.close()
        #expect(isNear(stage.box, there), "it jumped from \(there) to \(stage.box)")
        await stage.finish()
        #expect(small.presence == 1)
    }

    @Test("After turning the page it closes into the picture shown then; one that is not on screen fades")
    func closesIntoTheOneShown() async throws {
        let stage = try Stage()
        let first = stage.add(CGRect(x: 20, y: 200, width: 150, height: 100))
        let second = stage.add(CGRect(x: 200, y: 500, width: 150, height: 100))
        await stage.open([first, second, nil])
        stage.advance(40)
        try stage.turnPage()
        stage.close()
        stage.advance(5)
        #expect(first.presence == 1)
        #expect(second.presence == 0)
        await stage.finish()
        #expect(second.presence == 1)

        let other = try Stage()
        let only = other.add(CGRect(x: 20, y: 200, width: 150, height: 100))
        await other.open([only, nil])
        other.advance(40)
        try other.turnPage()
        other.close()
        other.advance(5)
        #expect(only.presence == 1, "a picture that is not the one shown went missing")
        await other.finish()
    }

    @Test("A finger on the pages while it closes changes neither the picture nor where it goes")
    func pagesStayWhileClosing() async throws {
        let stage = try Stage()
        let first = stage.add(CGRect(x: 20, y: 200, width: 150, height: 100))
        let second = stage.add(CGRect(x: 200, y: 500, width: 150, height: 100))
        await stage.open([first, second])
        stage.advance(40)
        stage.close()
        stage.advance(3)
        try stage.turnPage()
        stage.advance(3)
        #expect(second.presence == 1)
        while first.presence < 1 { stage.advance(1) }
        #expect(isNear(stage.box, first.frame), "\(stage.box) is not over \(first.frame)")
        await stage.finish()
    }

    @Test("A small picture whose row leaves the screen meanwhile is whole for the row that gets its view next")
    func viewsAreGivenBack() async throws {
        let stage = try Stage()
        let small = stage.add(CGRect(x: 200, y: 500, width: 150, height: 100))
        await stage.open([small])
        stage.advance(40)
        stage.close()
        stage.advance(3)
        #expect(small.presence == 0)
        small.removeFromSuperview()
        stage.advance(1)
        #expect(small.presence == 1)
        await stage.finish()

        // Under a finger there are no frames to notice it in.
        let node = ChatImageNodeView()
        node.presence = 0
        node.releaseContent()
        #expect(node.presence == 1)
    }

    @Test("A drag that is on its way back when the finger lets go does not close")
    func dragBackStays() async throws {
        let stage = try Stage()
        let small = stage.add(CGRect(x: 200, y: 500, width: 150, height: 100))
        await stage.open([small])
        stage.advance(40)
        for velocity in [CGFloat(-500), -1_200] {
            stage.viewer.drag(.began, by: .zero, velocity: .zero)
            stage.viewer.drag(.changed, by: CGPoint(x: 0, y: 160), velocity: .zero)
            stage.viewer.drag(.ended, by: CGPoint(x: 0, y: 160), velocity: CGPoint(x: 0, y: velocity))
            stage.advance(40)
            #expect(stage.isAtRest, "let go at \(velocity)")
        }
        stage.viewer.drag(.began, by: .zero, velocity: .zero)
        stage.viewer.drag(.changed, by: CGPoint(x: 0, y: 160), velocity: .zero)
        stage.viewer.drag(.ended, by: CGPoint(x: 0, y: 160), velocity: .zero)
        await stage.finish()
        #expect(small.presence == 1)
    }

    @Test("The keyboard steps aside while a picture is open, and is back with the one who typed", .keyboard)
    func keyboardComesBack() async throws {
        let stage = try Stage()
        let field = UITextField(frame: CGRect(x: 0, y: 700, width: 300, height: 40))
        stage.window.rootViewController?.view.addSubview(field)
        #expect(field.becomeFirstResponder())
        let small = stage.add(CGRect(x: 200, y: 300, width: 150, height: 100))
        await stage.open([small])
        #expect(!field.isFirstResponder)
        stage.advance(40)
        stage.close()
        await stage.finish()
        #expect(field.isFirstResponder)
    }

    @Test("Of a small picture under a bar only what shows of it counts, and nothing of one that is out of sight")
    func placeIsCutByBars() throws {
        let stage = try Stage()
        defer { stage.window.isHidden = true }
        let list = UIScrollView(frame: CGRect(x: 0, y: 0, width: 390, height: 800))
        list.contentInsetAdjustmentBehavior = .never
        list.contentInset = UIEdgeInsets(top: 100, left: 0, bottom: 90, right: 0)
        list.contentSize = CGSize(width: 390, height: 2_000)
        list.contentOffset = .zero
        stage.window.rootViewController?.view.addSubview(list)
        let half = SmallPicture(frame: CGRect(x: 20, y: 60, width: 100, height: 100))
        let hidden = SmallPicture(frame: CGRect(x: 20, y: 720, width: 100, height: 70))
        [half, hidden].forEach(list.addSubview)
        CATransaction.flush()

        let place = try #require(half.place(in: stage.window))
        #expect(place.box == CGRect(x: 20, y: 60, width: 100, height: 100))
        #expect(place.visible.minY == 100)
        #expect(place.visible.maxY == 710)
        #expect(hidden.place(in: stage.window) == nil)
    }

    @Test("The viewer finds what a list has of a picture, at whatever size that list shows it")
    func findsAnySmallOne() async throws {
        let folder = FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString)
        defer { try? FileManager.default.removeItem(at: folder) }
        let data = UIGraphicsImageRenderer(size: CGSize(width: 40, height: 30)).pngData { context in
            context.fill(CGRect(x: 0, y: 0, width: 40, height: 30))
        }
        let cache = FileCache(baseDirectory: folder)
        for (id, size, topOnly) in [("queue", 256, true), ("grid", 640, false), ("chat", 960, true)] {
            #expect(cache.anyCachedImage(for: "file:\(id)") == nil)
            _ = try await cache.image(for: "file:\(id)#thumb", maxPixelSize: CGFloat(size), topOnly: topOnly) { _ in
                data
            }
            #expect(cache.anyCachedImage(for: "file:\(id)") != nil, "\(id)")
        }
    }
}

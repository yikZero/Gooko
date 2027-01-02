import Foundation
import Testing
import UIKit
@testable import Gooko

/// The full-screen viewer, in time the tests step, Core Animation's too: where its picture is on every frame, and that the
/// small picture it stands for is never missing nor there twice.
@MainActor
@Suite("Image viewer", .serialized)
struct ImageViewerTests {
    @MainActor
    private final class SmallPicture: UIView, ImageViewerSource {
        var presence: CGFloat = 1
    }

    /// Stands in for the system, which reads in its own time.
    @MainActor
    private final class Reading {
        private(set) var begun: [UIImage] = []
        private(set) var wereWanted: [Bool] = []
        /// Until `finish`.
        var takesLong = false
        private var waiting: [CheckedContinuation<Void, Never>] = []

        var reader: ImageViewerText.Reader {
            { [weak self] image, _ in
                await self?.read(image)
                return nil
            }
        }

        private func read(_ image: UIImage) async {
            begun.append(image)
            if takesLong { await withCheckedContinuation { waiting.append($0) } }
            wereWanted.append(!Task.isCancelled)
        }

        func finish() {
            for continuation in waiting { continuation.resume() }
            waiting = []
        }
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

        static func image(_ size: CGSize) -> UIImage {
            let format = UIGraphicsImageRendererFormat()
            format.scale = 1
            return UIGraphicsImageRenderer(size: size, format: format).image { context in
                UIColor.red.setFill()
                context.fill(CGRect(origin: .zero, size: size))
            }
        }

        /// Opens the first of `pictures`; nil is one whose message is not on screen.
        func open(_ pictures: [SmallPicture?]) async {
            let image = Self.image(CGSize(width: 300, height: 200))
            await open(
                pictures.enumerated().map { index, small in
                    ChatGalleryItem(source: .pending(path: "\(index)"), preview: image) { [weak small] in small }
                }, appState: AppState())
        }

        /// What is asked to be read of the pictures, which have no words.
        let reading = Reading()

        func open(_ items: [ChatGalleryItem], appState: AppState) async {
            viewer = ChatImageViewerController(
                appState: appState, items: items, initialIndex: 0, clock: clock, textReader: reading.reader)
            viewer.setOut(from: window)
            time = 1
            viewer.view.layer.speed = 0
            viewer.view.layer.timeOffset = time
            window.rootViewController?.present(viewer, animated: false)
            await waitUntil { !self.moving.isHidden }
            CATransaction.flush()
        }

        /// What the viewer's layers have for the time: it stands still between two frames.
        private var time: CFTimeInterval = 1

        func advance(_ frames: Int) {
            // An animation begins at the time it is committed.
            CATransaction.flush()
            for _ in 0..<frames {
                time += LabClock.frame
                viewer.view.layer.speed = 0
                viewer.view.layer.timeOffset = time
                CATransaction.flush()
                endWhatIsOver(in: viewer.view.layer)
                clock.advance()
                CATransaction.flush()
            }
        }

        /// Core Animation takes an animation away at its end and says so, but not where time stands still.
        private func endWhatIsOver(in layer: CALayer) {
            for key in layer.animationKeys() ?? [] {
                guard let animation = layer.animation(forKey: key), animation.isRemovedOnCompletion,
                    animation.beginTime > 0, animation.beginTime + animation.duration <= time
                else { continue }
                layer.removeAnimation(forKey: key)
            }
            for layer in layer.sublayers ?? [] { endWhatIsOver(in: layer) }
        }

        /// The app gets nothing done for a moment, in which the screen goes on.
        func keepBusy() {
            viewer.view.layer.speed = 1
            viewer.view.layer.timeOffset = time - CACurrentMediaTime()
            CATransaction.flush()
            Thread.sleep(forTimeInterval: 0.05)
            // What is asked of the screen is as of the last flush.
            CATransaction.flush()
        }

        /// On to the end of the way.
        func land() async {
            advance(40)
            await waitUntil { self.isAtRest }
        }

        func close() {
            _ = viewer.accessibilityPerformEscape()
            CATransaction.flush()
        }

        func finish() async {
            await waitUntil {
                self.advance(10)
                return self.window.rootViewController?.presentedViewController == nil
            }
            window.isHidden = true
        }

        private var moving: ImageViewerPictureView {
            viewer.view.subviews.compactMap { $0 as? ImageViewerPictureView }.first!
        }

        var isAtRest: Bool { moving.isHidden }

        /// Where the moving picture is on screen, whether or not a bar cuts it off.
        var box: CGRect {
            guard let clip = moving.layer.presentation(), let box = moving.subviews[0].layer.presentation() else {
                return .null
            }
            return box.frame.offsetBy(dx: clip.frame.minX, dy: clip.frame.minY)
        }

        /// The moving picture itself, and how large the screen shows all of it.
        var picture: (image: UIImage?, shown: CGSize) {
            let view = moving.subviews[0].subviews[0] as? UIImageView
            return (view?.image, view?.layer.presentation()?.frame.size ?? .zero)
        }

        /// What the page has, under the moving picture or without it.
        var page: UIImage? {
            let pages = viewer.view.subviews.compactMap { $0 as? UICollectionView }.first
            return (pages?.visibleCells.first as? ImageGalleryPageCell)?.currentImage
        }

        func turnPage() throws {
            let pages = try #require(viewer.view.subviews.compactMap { $0 as? UICollectionView }.first)
            pages.contentOffset.x += pages.bounds.width
            pages.layoutIfNeeded()
            viewer.scrollViewDidEndDecelerating(pages)
        }

        /// The view that shows the picture on its page.
        var pictureOnPage: ImageViewerPagePicture? {
            func find(in view: UIView) -> ImageViewerPagePicture? {
                if let found = view as? ImageViewerPagePicture { return found }
                return view.subviews.lazy.compactMap { find(in: $0) }.first
            }
            let pages = viewer.view.subviews.compactMap { $0 as? UICollectionView }.first
            return pages?.visibleCells.first.flatMap { find(in: $0.contentView) }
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
        await stage.land()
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

    @Test("While the main thread is busy the picture goes on growing")
    func growsWhileTheAppIsBusy() async throws {
        let stage = try Stage()
        let small = stage.add(CGRect(x: 200, y: 500, width: 150, height: 100))
        await stage.open([small])
        stage.advance(2)
        let before = stage.box
        stage.keepBusy()
        #expect(stage.box.width > before.width + 20, "it stood still at \(stage.box)")
        stage.close()
        await stage.finish()
    }

    /// A file of the host's that is on this phone already: what the viewer loads by itself.
    private func stored(_ size: CGSize, in cache: FileCache) throws -> (source: ChatImageSource, url: URL) {
        let id = (UUID().uuidString + UUID().uuidString).replacingOccurrences(of: "-", with: "").lowercased()
        let url = cache.blobDiskURL(for: id)
        try Stage.image(size).jpegData(compressionQuality: 0.8)?.write(to: url)
        let file = FileObject(
            id: id, name: "picture.jpg", mediaType: "image/jpeg", size: 1, width: Int(size.width),
            height: Int(size.height))
        return (.file(file), url)
    }

    @Test("The rest of a long picture comes in on the way without squeezing it")
    func longPictureKeepsItsShape() async throws {
        let stage = try Stage()
        let small = stage.add(CGRect(x: 200, y: 500, width: 100, height: 100))
        let appState = AppState()
        let (source, url) = try stored(CGSize(width: 800, height: 4_000), in: appState.fileCache)
        defer { try? FileManager.default.removeItem(at: url) }
        let top = Stage.image(CGSize(width: 800, height: 800))
        await stage.open([ChatGalleryItem(source: source, preview: top) { [weak small] in small }], appState: appState)
        stage.advance(4)
        await waitUntil { stage.picture.image?.size.height == 4_000 }
        CATransaction.flush()
        let shown = stage.picture.shown
        #expect(shown.width < 380, "it is not on its way any more")
        #expect(abs(shown.height / shown.width - 5) < 0.05, "it is \(shown)")
        stage.close()
        await stage.finish()
    }

    @Test("A larger copy of the picture waits until it is on its page")
    func largerCopyWaits() async throws {
        let stage = try Stage()
        let small = stage.add(CGRect(x: 200, y: 500, width: 150, height: 100))
        let appState = AppState()
        let (source, url) = try stored(CGSize(width: 1_500, height: 1_000), in: appState.fileCache)
        defer { try? FileManager.default.removeItem(at: url) }
        let preview = Stage.image(CGSize(width: 300, height: 200))
        await stage.open(
            [ChatGalleryItem(source: source, preview: preview) { [weak small] in small }], appState: appState)
        stage.advance(4)
        await waitUntil { appState.fileCache.anyCachedImage(for: source.cacheKey) != nil }
        // It is here: time enough for it to be taken.
        try await Task.sleep(for: .milliseconds(100))
        #expect(!stage.isAtRest)
        #expect(stage.picture.image === preview)
        #expect(stage.page === preview)
        await stage.land()
        await waitUntil { stage.page?.size.width == 1_500 }
        stage.close()
        await stage.finish()
    }

    /// Also next to its end, where a spring's speed is a large share of a short way.
    @Test("Let go of, it goes on as fast as the finger went before it turns back", arguments: [20, 0.01])
    func takesOnTheFingersSpeed(dragged: CGFloat) async throws {
        let stage = try Stage()
        let small = stage.add(CGRect(x: 200, y: 500, width: 150, height: 100))
        await stage.open([small])
        await stage.land()
        stage.viewer.drag(.began, by: .zero, velocity: .zero)
        stage.viewer.drag(.changed, by: CGPoint(x: 0, y: dragged), velocity: .zero)
        CATransaction.flush()
        let there = stage.box
        stage.viewer.drag(.ended, by: CGPoint(x: 0, y: dragged), velocity: CGPoint(x: 0, y: 700))
        stage.advance(1)
        let moved = stage.box.midY - there.midY
        #expect(moved > 4 && moved < 700 * LabClock.frame, "it moved by \(moved)")
        await stage.land()
        stage.close()
        await stage.finish()
    }

    @Test("After turning the page it closes into the picture shown then; one that is not on screen fades")
    func closesIntoTheOneShown() async throws {
        let stage = try Stage()
        let first = stage.add(CGRect(x: 20, y: 200, width: 150, height: 100))
        let second = stage.add(CGRect(x: 200, y: 500, width: 150, height: 100))
        await stage.open([first, second, nil])
        await stage.land()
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
        await other.land()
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
        await stage.land()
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
        await stage.land()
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
        await stage.land()
        for velocity in [CGFloat(-500), -1_200] {
            stage.viewer.drag(.began, by: .zero, velocity: .zero)
            stage.viewer.drag(.changed, by: CGPoint(x: 0, y: 160), velocity: .zero)
            stage.viewer.drag(.ended, by: CGPoint(x: 0, y: 160), velocity: CGPoint(x: 0, y: velocity))
            await stage.land()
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
        await stage.land()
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

    private func pictures(_ count: Int, in small: SmallPicture) -> [ChatGalleryItem] {
        (0..<count).map { index in
            ChatGalleryItem(
                source: .pending(path: "\(index)"), preview: Stage.image(CGSize(width: 300 + index, height: 200))
            ) { [weak small] in small }
        }
    }

    /// Longer than the viewer waits before it reads.
    private func waitPastTheDelay() async throws { try await Task.sleep(for: .milliseconds(400)) }

    @Test("Only the picture on the page is read for words, and only once it is there")
    func readsAtRest() async throws {
        let stage = try Stage()
        let items = pictures(2, in: stage.add(CGRect(x: 200, y: 500, width: 150, height: 100)))
        await stage.open(items, appState: AppState())
        stage.advance(5)
        try await waitPastTheDelay()
        #expect(stage.reading.begun.isEmpty, "it is read while it opens")
        await stage.land()
        await waitUntil { stage.reading.begun.count == 1 }
        #expect(stage.reading.begun.first === items[0].preview)
        try stage.turnPage()
        await waitUntil { stage.reading.begun.count == 2 }
        #expect(stage.reading.begun.last === items[1].preview)
        stage.close()
        await stage.finish()
    }

    @Test("A picture flipped past or closed at once is not read, and what is being read then is not wanted any more")
    func stopsReading() async throws {
        let stage = try Stage()
        let items = pictures(3, in: stage.add(CGRect(x: 200, y: 500, width: 150, height: 100)))
        await stage.open(items, appState: AppState())
        await stage.land()
        try stage.turnPage()
        stage.reading.takesLong = true
        try stage.turnPage()
        await waitUntil { !stage.reading.begun.isEmpty }
        #expect(stage.reading.begun.count == 1)
        #expect(stage.reading.begun.first === items[2].preview)
        stage.close()
        stage.reading.finish()
        await waitUntil { !stage.reading.wereWanted.isEmpty }
        #expect(stage.reading.wereWanted == [false])
        await stage.finish()

        let other = try Stage()
        await other.open(
            pictures(1, in: other.add(CGRect(x: 20, y: 200, width: 150, height: 100))), appState: AppState())
        await other.land()
        other.close()
        try await waitPastTheDelay()
        #expect(other.reading.begun.isEmpty)
        await other.finish()
    }

    /// Fingers that are lifted where they went down. UIKit has the gestures wait for one another as under real ones.
    private func press(_ page: UIScrollView, taps: Int, holding: Bool) async throws {
        let gestures = page.gestureRecognizers ?? []
        for case let hold as UILongPressGestureRecognizer in gestures { hold.state = holding ? .began : .failed }
        for case let tap as UITapGestureRecognizer in gestures {
            tap.state = tap.numberOfTapsRequired == taps ? .ended : .failed
        }
        try await Task.sleep(for: .milliseconds(200))
    }

    @Test("A tap closes the picture and two zoom it, and a finger held on it does neither", arguments: [false, true])
    func holdingIsNoTap(holding: Bool) async throws {
        let stage = try Stage()
        await stage.open([stage.add(CGRect(x: 200, y: 500, width: 150, height: 100))])
        await stage.land()
        let page = try #require(stage.pictureOnPage?.superview as? UIScrollView)
        try await press(page, taps: 2, holding: holding)
        #expect((page.zoomScale == 1) == holding)
        page.zoomScale = 1
        try await press(page, taps: 1, holding: holding)
        #expect(stage.isAtRest == holding)
        if holding { stage.close() }
        await stage.finish()
    }

    @Test("A picture that is dragged before it is read is read once it is back")
    func waitsForTheFinger() async throws {
        let stage = try Stage()
        let items = pictures(1, in: stage.add(CGRect(x: 200, y: 500, width: 150, height: 100)))
        await stage.open(items, appState: AppState())
        await stage.land()
        stage.viewer.drag(.began, by: .zero, velocity: .zero)
        stage.viewer.drag(.changed, by: CGPoint(x: 0, y: 40), velocity: .zero)
        try await waitPastTheDelay()
        #expect(stage.reading.begun.isEmpty, "it is read under a finger")
        stage.viewer.drag(.ended, by: CGPoint(x: 0, y: 40), velocity: .zero)
        await stage.land()
        await waitUntil { stage.reading.begun.count == 1 }
        stage.close()
        await stage.finish()
    }

    @Test("A picture without words takes fingers as it did before it was read")
    func wordlessPictureIsUntouched() async throws {
        let stage = try Stage()
        let items = pictures(1, in: stage.add(CGRect(x: 200, y: 500, width: 150, height: 100)))
        await stage.open(items, appState: AppState())
        await stage.land()
        await waitUntil { !stage.reading.wereWanted.isEmpty }
        let picture = try #require(stage.pictureOnPage)
        #expect(picture.image === items[0].preview)
        #expect(!picture.isUserInteractionEnabled)
        #expect(picture.subviews.count == 1)
        #expect(picture.interactions.isEmpty)
        stage.close()
        await stage.finish()
    }

    @Test("Of a long picture scrolled on before its part is read, the part it stops at is")
    func readsWhereItStops() async throws {
        let size = CGSize(width: 100, height: 2_000)
        let picture = ImageViewerPagePicture(frame: CGRect(origin: .zero, size: size))
        picture.image = UIGraphicsImageRenderer(size: size).image { $0.fill(CGRect(origin: .zero, size: size)) }
        let text = ImageViewerText(imageView: picture) {}
        let reading = Reading()
        text.reader = reading.reader
        text.rest(showing: CGRect(x: 0, y: 0, width: 1, height: 0.1)) { true }
        try await Task.sleep(for: .milliseconds(50))
        text.rest(showing: CGRect(x: 0, y: 0.8, width: 1, height: 0.1)) { true }
        await waitUntil { !reading.begun.isEmpty }
        #expect(reading.begun.count == 1)
        #expect(text.section?.contains(CGRect(x: 0, y: 0.8, width: 1, height: 0.1)) == true)
    }

    @Test("Of a long picture a part is read in which the system finds words, with all of it that is on screen")
    func readsLongPicturesInParts() {
        let whole = CGRect(x: 0, y: 0, width: 1, height: 1)
        #expect(
            ImageViewerText.section(of: CGSize(width: 1_206, height: 2_622), around: whole) == whole)
        let long = CGSize(width: 1_000, height: 10_000)
        for top in [0, 0.1, 0.47, 0.78] {
            let visible = CGRect(x: 0, y: top, width: 1, height: 0.22)
            let section = ImageViewerText.section(of: long, around: visible)
            #expect(section.insetBy(dx: 0, dy: -0.0001).contains(visible), "\(top)")
            #expect(whole.insetBy(dx: 0, dy: -0.0001).contains(section), "\(top)")
            #expect(section.height * long.height <= long.width * 3.5, "\(top)")
        }
    }
}

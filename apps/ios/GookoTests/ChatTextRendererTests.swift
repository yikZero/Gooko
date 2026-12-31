import Foundation
import Testing
import UIKit

@testable import Gooko

/// `ChatTextRenderer`'s queue, and `ChatBitmapView` asking it: what is needed on screen never waits behind what was
/// drawn ahead, and is never left undrawn.
@Suite(.serialized) @MainActor
struct ChatTextRendererTests {
    /// Takes `delay` to draw, so a few of them fill the renderer's two workers. 100 × 50 pt: too large to draw inline.
    private final class SlowDrawable: ChatDrawable, @unchecked Sendable {
        let size = CGSize(width: 100, height: 50)
        let overflow: CGFloat = 0
        let delay: TimeInterval
        init(delay: TimeInterval) { self.delay = delay }
        func draw(in ctx: CGContext, clip _: CGRect?) {
            Thread.sleep(forTimeInterval: delay)
            ctx.fill(CGRect(origin: .zero, size: size))
        }
    }

    @MainActor private final class Waiter {
        private(set) var answered = false
        private(set) var image: CGImage?
        func answer(_ image: CGImage?) {
            answered = true
            self.image = image
        }
    }

    @Test("A drawable queued at low priority and then needed on screen is drawn at once, and its waiters answered")
    func renderNowTakesOverTheQueue() async throws {
        let renderer = ChatTextRenderer.shared
        for _ in 0..<6 { renderer.render(SlowDrawable(delay: 0.05), scale: 2, priority: .low) }
        let needed = SlowDrawable(delay: 0)
        renderer.render(needed, scale: 2, priority: .low)
        // Someone already waiting for it (a view that asked before it came on screen). Asked here, not from a task: a
        // task may not have run yet, and then it asks after `renderNow` and gets whatever the shared cache still holds.
        let waiter = Waiter()
        renderer.render(needed, scale: 2) { image in MainActor.assumeIsolated { waiter.answer(image) } }
        // The workers are busy with the first two; `needed` is queued behind four more.
        let image = renderer.renderNow(needed, scale: 2)
        #expect(image != nil, "drawn here, not left to the queue")
        await waitUntil { waiter.answered }
        #expect(waiter.answered, "the waiter is answered")
        #expect(waiter.image === image, "the waiter gets the same bitmap")
    }

    @Test("A text whose render was asked for, then replaced, then evicted, is drawn again when it comes back")
    func staleRequestDoesNotBlockRedraw() async throws {
        let renderer = ChatTextRenderer.shared
        let view = ChatBitmapView(frame: CGRect(x: 0, y: 0, width: 100, height: 50))
        let first = SlowDrawable(delay: 0.05)
        view.setDrawable(first)
        // Replaced by a cached one before the render comes back.
        let second = SlowDrawable(delay: 0)
        _ = renderer.renderNow(second, scale: 2)
        view.setDrawable(second)
        // Asked after the view, so answered after it. Not looked for in the cache, which all tests share: it lets go of a
        // bitmap when it is full, or when one of them says that memory is short.
        let waiter = Waiter()
        renderer.render(first, scale: 2) { image in MainActor.assumeIsolated { waiter.answer(image) } }
        await waitUntil { waiter.answered }
        // Evicted, then shown again.
        renderer.evict(first)
        #expect(renderer.cached(first) == nil)
        view.setDrawable(first)
        await waitUntil { view.hasRenderedContent }
        #expect(view.hasRenderedContent, "drawn again, not left blank")
    }

    @Test("A long block of code read to its end, reused for a short one, draws it (not left blank)")
    func reusedCodeDraws() async throws {
        let palette = ChatPalette.resolve(UITraitCollection(userInterfaceStyle: .light))
        func node(_ code: String) -> ChatCodeNode {
            ChatCodeNode(
                language: "text", code: code,
                text: ChatTextLayout(
                    ChatMarkdown.label(code, font: palette.typography.codeBlock, color: palette.label),
                    maxWidth: .greatestFiniteMagnitude, palette: palette),
                typography: palette.typography)
        }
        let long = node((1...400).map { "line \($0): a long listing, read to its end" }.joined(separator: "\n"))
        let view = ChatCodeView(frame: CGRect(x: 0, y: 0, width: 361, height: long.text.size.height + 60))
        let screen = CGRect(x: 0, y: 0, width: 361, height: 300)
        view.configure(long, sameRow: false, isStreaming: false, visible: screen) { _ in }
        view.layoutIfNeeded()
        let text = try #require(view.subviews.flatMap(\.subviews).compactMap { $0 as? ChatTextView }.first)
        #expect(text.isStriped)
        view.updateVisibleRect(screen.offsetBy(dx: 0, dy: long.text.size.height - 300), from: view)
        // Reused for another row: a short block, one bitmap.
        view.configure(node("exit 0\ndone"), sameRow: false, isStreaming: false, visible: nil) { _ in }
        #expect(!text.isStriped)
        await waitUntil { text.hasRenderedContent }
        #expect(text.hasRenderedContent, "drawn, not left blank")
    }
}

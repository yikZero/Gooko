import SwiftUI
import Testing
import UIKit

@testable import Gooko

@MainActor
@Suite("The spinner of work under way")
struct RunningSpinnerTests {
    /// Which way the open part of the ring points, read off what is on screen; nil while nothing is.
    private func angle(_ window: UIWindow) -> CGFloat? {
        let side = 40
        var pixels = [UInt8](repeating: 0, count: side * side)
        let image = UIGraphicsImageRenderer(size: CGSize(width: side, height: side)).image { _ in
            window.drawHierarchy(
                in: window.bounds.offsetBy(
                    dx: CGFloat(side) / 2 - window.bounds.midX, dy: CGFloat(side) / 2 - window.bounds.midY),
                afterScreenUpdates: false)
        }
        guard let drawn = image.cgImage,
            let context = CGContext(
                data: &pixels, width: side, height: side, bitsPerComponent: 8, bytesPerRow: side,
                space: CGColorSpaceCreateDeviceGray(), bitmapInfo: CGImageAlphaInfo.none.rawValue)
        else { return nil }
        context.draw(drawn, in: CGRect(x: 0, y: 0, width: side, height: side))
        var x: CGFloat = 0
        var y: CGFloat = 0
        for (index, pixel) in pixels.enumerated() {
            let ink = CGFloat(255 - pixel)
            x += ink * (CGFloat(index % side) + 0.5 - CGFloat(side) / 2)
            y += ink * (CGFloat(index / side) + 0.5 - CGFloat(side) / 2)
        }
        return hypot(x, y) > 100 ? atan2(y, x) : nil
    }

    /// How well the ring keeps to one turn a second: 1 when each look finds it where such a one would be then, about 0
    /// when it stands still or turns twice. From one look to the next would not say it: with other tests at work they can
    /// be half a turn apart, and which way it turned meanwhile does not show.
    private func keepsPace(_ window: UIWindow) async throws -> CGFloat {
        var sum = (x: CGFloat(0), y: CGFloat(0))
        var looks: CGFloat = 0
        let start = CACurrentMediaTime()
        while looks < 12 || CACurrentMediaTime() - start < 1 {
            // Before the look: the picture is of that moment, however long it takes to come back.
            let now = CACurrentMediaTime()
            let ahead = try #require(angle(window)) - 2 * .pi * now.truncatingRemainder(dividingBy: 1)
            sum = (sum.x + cos(ahead), sum.y + sin(ahead))
            looks += 1
            try await Task.sleep(for: .milliseconds(30))
        }
        return hypot(sum.x, sum.y) / looks
    }

    @Test("Turns once a second, however often its page was left and came back")
    func sameSpeedAfterComingBack() async throws {
        let scene = try #require(UIApplication.shared.connectedScenes.first as? UIWindowScene)
        let window = UIWindow(windowScene: scene)
        window.overrideUserInterfaceStyle = .light
        let page = UIHostingController(
            rootView: ZStack {
                Color.white
                RunningSpinner()
            }.ignoresSafeArea()
                // As the app gives it on screen; a page hosted by hand is told nothing.
                .environment(\.scenePhase, .active))
        let pages = UINavigationController(rootViewController: page)
        pages.isNavigationBarHidden = true
        window.rootViewController = pages
        window.makeKeyAndVisible()
        defer { window.isHidden = true }

        await waitUntil { angle(window) != nil }
        let first = try await keepsPace(window)
        #expect(first > 0.9, "\(first)")

        for _ in 0..<4 {
            pages.pushViewController(UIViewController(), animated: false)
            await waitUntil { page.view.window == nil }
            pages.popViewController(animated: false)
            await waitUntil { page.view.window != nil && angle(window) != nil }
        }
        let later = try await keepsPace(window)
        #expect(later > 0.9, "\(later)")
    }
}

import SwiftUI
import Testing
import UIKit

@testable import Gooko

@MainActor
@Suite("The spinner of work under way")
struct RunningSpinnerTests {
    /// Which way the open part of the ring points, read off what is on screen.
    private func angle(_ window: UIWindow) throws -> CGFloat {
        let side = 40
        var pixels = [UInt8](repeating: 0, count: side * side)
        let image = UIGraphicsImageRenderer(size: CGSize(width: side, height: side)).image { _ in
            window.drawHierarchy(
                in: window.bounds.offsetBy(
                    dx: CGFloat(side) / 2 - window.bounds.midX, dy: CGFloat(side) / 2 - window.bounds.midY),
                afterScreenUpdates: false)
        }
        let context = try #require(
            CGContext(
                data: &pixels, width: side, height: side, bitsPerComponent: 8, bytesPerRow: side,
                space: CGColorSpaceCreateDeviceGray(), bitmapInfo: CGImageAlphaInfo.none.rawValue))
        context.draw(try #require(image.cgImage), in: CGRect(x: 0, y: 0, width: side, height: side))
        var x: CGFloat = 0
        var y: CGFloat = 0
        for (index, pixel) in pixels.enumerated() {
            let ink = CGFloat(255 - pixel)
            x += ink * (CGFloat(index % side) + 0.5 - CGFloat(side) / 2)
            y += ink * (CGFloat(index / side) + 0.5 - CGFloat(side) / 2)
        }
        try #require(hypot(x, y) > 100, "nothing drawn")
        return atan2(y, x)
    }

    private func turnsPerSecond(_ window: UIWindow) async throws -> CGFloat {
        var last = try angle(window)
        var turned: CGFloat = 0
        let start = CACurrentMediaTime()
        var now = start
        while now - start < 0.6 {
            try await Task.sleep(for: .milliseconds(10))
            let next = try angle(window)
            now = CACurrentMediaTime()
            turned += (next - last).remainder(dividingBy: 2 * .pi)
            last = next
        }
        return turned / (2 * .pi) / (now - start)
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

        try await Task.sleep(for: .milliseconds(300))
        let first = try await turnsPerSecond(window)
        #expect(abs(first - 1) < 0.25, "\(first) turns a second")

        for _ in 0..<4 {
            pages.pushViewController(UIViewController(), animated: false)
            try await Task.sleep(for: .milliseconds(150))
            pages.popViewController(animated: false)
            try await Task.sleep(for: .milliseconds(150))
        }
        let later = try await turnsPerSecond(window)
        #expect(abs(later - 1) < 0.25, "\(later) turns a second")
    }
}

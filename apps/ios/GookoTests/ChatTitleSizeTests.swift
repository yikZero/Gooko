import SwiftUI
import Testing
import UIKit

@testable import Gooko

/// How large the title of a chat is written in the bar. The bar hands a title's own width back to it, and what it does with
/// that only its pixels say.
@Suite("The size of a chat's title", .serialized)
@MainActor
struct ChatTitleSizeTests {
    /// Each line of the title in the bar, from above, in points.
    private func lines(of title: String) async throws -> [CGRect] {
        let scene = try #require(UIApplication.shared.connectedScenes.first as? UIWindowScene)
        let window = UIWindow(windowScene: scene)
        window.overrideUserInterfaceStyle = .light
        window.traitOverrides.preferredContentSizeCategory = .large
        window.rootViewController = UIHostingController(
            rootView: NavigationStack {
                Color.white.navigationBarTitleDisplayMode(.inline).toolbar {
                    ToolbarItem(placement: .principal) {
                        ChatHeaderTitlePill(info: nil, title: title, maxWidth: 220, onTap: {})
                    }
                    .sharedBackgroundVisibility(.hidden)
                }
            })
        window.makeKeyAndVisible()
        defer {
            window.isHidden = true
            window.rootViewController = nil
        }
        var (found, last): ([CGRect], [CGRect]) = ([], [])
        await waitUntil {
            window.layoutIfNeeded()
            (last, found) = (found, Self.ink(window))
            return !found.isEmpty && found == last
        }
        return found
    }

    private static func ink(_ window: UIWindow) -> [CGRect] {
        let scale: CGFloat = 3
        let (width, height) = (Int(window.bounds.width * scale), Int(140 * scale))
        let format = UIGraphicsImageRendererFormat()
        format.scale = scale
        let image = UIGraphicsImageRenderer(
            bounds: CGRect(x: 0, y: 0, width: window.bounds.width, height: 140), format: format
        ).image { _ in window.drawHierarchy(in: window.bounds, afterScreenUpdates: true) }
        var pixels = [UInt8](repeating: 255, count: width * height)
        guard let drawn = image.cgImage,
            let context = CGContext(
                data: &pixels, width: width, height: height, bitsPerComponent: 8, bytesPerRow: width,
                space: CGColorSpaceCreateDeviceGray(), bitmapInfo: CGImageAlphaInfo.none.rawValue)
        else { return [] }
        context.draw(drawn, in: CGRect(x: 0, y: 0, width: width, height: height))
        var found: [CGRect] = []
        for y in 0..<height {
            // The edge of the glass is lighter than any letter.
            let inked = (0..<width).filter { pixels[y * width + $0] < 90 }
            guard let left = inked.first, let right = inked.last else { continue }
            let row = CGRect(
                x: CGFloat(left) / scale, y: CGFloat(y) / scale, width: CGFloat(right + 1 - left) / scale,
                height: 1 / scale)
            if let line = found.last, row.minY - line.maxY < 1 {
                found[found.count - 1] = line.union(row)
            } else {
                found.append(row)
            }
        }
        return found
    }

    @Test("A title that fits is as large as any other", arguments: ["停下来", "出错", "修好登录", "Build"])
    func short(title: String) async throws {
        let lines = try await lines(of: title)
        try #require(lines.count == 1)
        let whole = (title as NSString).size(
            withAttributes: [.font: UIFont.systemFont(ofSize: 17, weight: .semibold)]
        ).width
        // Its letters leave a little free at both ends; in the small form they are a sixth narrower.
        #expect(lines[0].width > whole * 0.9, "\(lines[0].width) of \(whole)")
    }

    @Test("One that does not fit is on two lines")
    func long() async throws {
        #expect(try await lines(of: "把登录页和注册页的样式统一成新的设计规范并补上测试").count == 2)
    }
}

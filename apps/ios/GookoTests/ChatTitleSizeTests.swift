import SwiftUI
import Testing
import UIKit

@testable import Gooko

/// How the title of a task's chat is written in the bar, which only its pixels say.
@Suite("The words of a task's title", .serialized)
@MainActor
struct ChatTitleSizeTests {
    /// Each line of the title in the bar, from above, in points.
    private func lines(of title: String, pr: Bool = false) async throws -> [CGRect] {
        try await settled(
            ChatHeaderTitlePill(info: pr ? Self.withPr(title) : nil, title: title, onTap: {}), Self.ink)
    }

    /// What `read` finds in a bar with this title, once two pictures in a row say the same.
    private func settled<Found: Equatable>(_ title: some View, _ read: (Picture) -> [Found]) async throws -> [Found] {
        let scene = try #require(UIApplication.shared.connectedScenes.first as? UIWindowScene)
        let window = UIWindow(windowScene: scene)
        window.frame = CGRect(x: 0, y: 0, width: 402, height: 874)
        window.overrideUserInterfaceStyle = .light
        window.traitOverrides.preferredContentSizeCategory = .large
        window.rootViewController = UIHostingController(
            rootView: NavigationStack {
                Color.white.navigationBarTitleDisplayMode(.inline).toolbar {
                    ToolbarItem(placement: .principal) {
                        title
                    }
                    .sharedBackgroundVisibility(.hidden)
                }
            })
        window.makeKeyAndVisible()
        defer {
            window.isHidden = true
            window.rootViewController = nil
        }
        var (found, last): ([Found], [Found]) = ([], [])
        await waitUntil {
            window.layoutIfNeeded()
            (last, found) = (found, Self.picture(of: window).map(read) ?? [])
            return !found.isEmpty && found == last
        }
        return found
    }

    private static func withPr(_ title: String) -> ConversationInfo {
        ConversationInfo(
            id: "s-1", kind: "session", title: title, cwd: "/tmp", project: nil, branch: nil, origin: "gooko",
            setup: "ready", setupStage: nil, error: nil, running: false, createdAt: 0, extraDirs: [], workspaces: nil,
            model: nil, unread: false, unsentMessage: nil, updatedAt: 0, preview: nil, lastClientDeviceId: nil,
            pr: ConversationPrSummary(number: 128, url: "https://github.com/acme/app/pull/128"), doneAt: nil)
    }

    /// The bar in grays, `scale` pixels to a point.
    private struct Picture {
        let width: Int
        let height: Int
        let pixels: [UInt8]
    }

    private static let scale: CGFloat = 3

    private static func picture(of window: UIWindow) -> Picture? {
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
        else { return nil }
        context.draw(drawn, in: CGRect(x: 0, y: 0, width: width, height: height))
        return Picture(width: width, height: height, pixels: pixels)
    }

    private static func ink(_ picture: Picture) -> [CGRect] {
        var found: [CGRect] = []
        for y in 0..<picture.height {
            // The edge of the glass is lighter than any letter.
            let inked = (0..<picture.width).filter { picture.pixels[y * picture.width + $0] < 130 }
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

    /// A finger makes the glass larger, and what is drawn over it stays as it was: a second edge inside the first.
    @Test("A title has no edge but that of its glass")
    func oneEdge() async throws {
        // The right half, from top to bottom, once there is glass in it: the words are in the left half.
        func half(_ picture: Picture) -> [UInt8] {
            let pixels = (0..<picture.height).flatMap { y in
                picture.pixels[(y * picture.width + picture.width / 2)..<((y + 1) * picture.width)]
            }
            return pixels.contains { $0 < 250 } ? pixels : []
        }
        let title = try await settled(ChatHeaderTitlePill(info: nil, title: "Build", onTap: {}), half)
        let glass = try await settled(
            Color.clear.frame(width: 402 - 2 * 16, height: 44).glassEffect(.regular.interactive(), in: .capsule), half)
        try #require(!glass.isEmpty && title.count == glass.count)
        let most = zip(title, glass).map { abs(Int($0) - Int($1)) }.max() ?? 0
        #expect(most < 4, "\(most) of 255 apart")
    }

    /// Where words begin: the glass of a title alone in its bar is 16 from the side of the screen, and they are 16 inside.
    private static let edge: CGFloat = 32

    @Test("A title that fits is as large as any other, at the left", arguments: ["停下来", "出错", "修好登录", "Build"])
    func short(title: String) async throws {
        let lines = try await lines(of: title)
        try #require(lines.count == 1)
        let whole = (title as NSString).size(
            withAttributes: [.font: UIFont.systemFont(ofSize: 17, weight: .semibold)]
        ).width
        // Its letters leave a little free at both ends; in the small form they are a sixth narrower.
        #expect(lines[0].width > whole * 0.9, "\(lines[0].width) of \(whole)")
        #expect(abs(lines[0].minX - Self.edge) < 2.5, "\(lines)")
    }

    @Test("One that does not fit is on two lines, and both lines begin on one edge, as the line under a title does")
    func twoLines() async throws {
        let long = "把登录页和注册页的样式统一成新的设计规范并补上测试"
        for lines in [try await lines(of: long), try await lines(of: "停下来", pr: true)] {
            try #require(lines.count == 2)
            // A letter's own margin is under 1.5.
            #expect(abs(lines[0].minX - lines[1].minX) < 1.5 && abs(lines[0].minX - Self.edge) < 2.5, "\(lines)")
        }
    }
}

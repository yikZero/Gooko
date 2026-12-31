import SwiftUI
import Testing
import UIKit

@testable import Gooko

/// A page of rows on screen, for what only its pixels say: where the words of a row stand beside each other.
@MainActor
struct RowsOnScreen {
    /// What a row has drawn, in points of its cell.
    struct Row {
        /// The first letter of the name: a capital stands on the baseline.
        let name: CGRect
        /// The first letter or digit of what is at the end of the row, a capital too: the words after it reach lower.
        let value: CGRect
        let chevron: CGRect
        let height: CGFloat
    }

    let window: UIWindow

    init(_ page: some View, size: UIContentSizeCategory = .large) throws {
        let scene = try #require(UIApplication.shared.connectedScenes.first as? UIWindowScene)
        window = UIWindow(windowScene: scene)
        window.overrideUserInterfaceStyle = .light
        window.traitOverrides.preferredContentSizeCategory = size
        window.rootViewController = UIHostingController(rootView: page)
        window.makeKeyAndVisible()
    }

    func close() {
        window.isHidden = true
        window.rootViewController = nil
    }

    private var cells: [UICollectionViewCell] {
        func list(_ view: UIView) -> UICollectionView? {
            view as? UICollectionView ?? view.subviews.lazy.compactMap { list($0) }.first
        }
        return (list(window)?.visibleCells ?? []).sorted { $0.frame.minY < $1.frame.minY }
    }

    /// The rows from the top, once there are `count` of them and all are drawn.
    func rows(_ count: Int) async -> [Row] {
        var found: [Row] = []
        await waitUntil {
            window.layoutIfNeeded()
            found = cells.compactMap(row)
            return found.count == count
        }
        return found
    }

    private func row(_ cell: UICollectionViewCell) -> Row? {
        let scale = 3
        guard !cell.bounds.isEmpty else { return nil }
        let format = UIGraphicsImageRendererFormat()
        format.scale = CGFloat(scale)
        let place = cell.convert(cell.bounds, to: window)
        let image = UIGraphicsImageRenderer(bounds: CGRect(origin: .zero, size: cell.bounds.size), format: format)
            .image { _ in
                window.drawHierarchy(
                    in: window.bounds.offsetBy(dx: -place.minX, dy: -place.minY), afterScreenUpdates: true)
            }
        guard let drawn = image.cgImage else { return nil }
        let (width, height) = (drawn.width, drawn.height)
        var pixels = [UInt8](repeating: 255, count: width * height)
        guard
            let context = CGContext(
                data: &pixels, width: width, height: height, bitsPerComponent: 8, bytesPerRow: width,
                space: CGColorSpaceCreateDeviceGray(), bitmapInfo: CGImageAlphaInfo.none.rawValue)
        else { return nil }
        context.draw(drawn, in: CGRect(x: 0, y: 0, width: width, height: height))
        let inked = (0..<width).map { x in (0..<height).contains { pixels[$0 * width + x] < 225 } }
        /// The rows of pixels between two columns that have something in them.
        func box(_ columns: Range<Int>, lines: Range<Int>) -> CGRect {
            let ys = lines.filter { y in columns.contains { pixels[y * width + $0] < 225 } }
            guard let top = ys.first, let bottom = ys.last else { return .null }
            return CGRect(
                x: CGFloat(columns.lowerBound) / format.scale, y: CGFloat(top) / format.scale,
                width: CGFloat(columns.count) / format.scale, height: CGFloat(bottom + 1 - top) / format.scale)
        }
        // From the end: the chevron, then the value, each up to a gap wider than one between words.
        let gap = 9 * scale
        var parts: [Range<Int>] = []
        for x in (0..<width).reversed() where inked[x] {
            if let last = parts.last, last.lowerBound - x <= gap {
                parts[parts.count - 1] = x..<last.upperBound
            } else {
                parts.append(x..<x + 1)
            }
        }
        guard parts.count >= 3, let start = parts.last?.lowerBound else { return nil }
        func letter(_ x: Int) -> Range<Int> { x..<(x..<width).first { !inked[$0] }! }
        let value = letter(parts[1].lowerBound)
        // The name's first line only: under its first letter may stand another.
        let first = letter(start)
        let ys = (0..<height).filter { y in first.contains { pixels[y * width + $0] < 225 } }
        guard let top = ys.first, let end = (top..<height).first(where: { !ys.contains($0) }) else { return nil }
        return Row(
            name: box(first, lines: top..<end), value: box(value, lines: 0..<height),
            chevron: box(parts[0], lines: 0..<height), height: cell.bounds.height)
    }
}

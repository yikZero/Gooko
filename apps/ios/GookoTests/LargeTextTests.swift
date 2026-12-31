import SwiftUI
import Testing
import UIKit

@testable import Gooko

/// What is cut when the person has a larger text size.
@MainActor
@Suite("Text at the largest sizes")
struct LargeTextTests {
    nonisolated static let sizes: [UIContentSizeCategory] = [
        .extraSmall, .large, .extraExtraExtraLarge, .accessibilityMedium, .accessibilityExtraExtraExtraLarge,
    ]

    private func window(_ size: UIContentSizeCategory) throws -> UIWindow {
        let scene = try #require(UIApplication.shared.connectedScenes.first as? UIWindowScene)
        let window = UIWindow(windowScene: scene)
        window.traitOverrides.preferredContentSizeCategory = size
        return window
    }

    @Test("A quick reply's words are whole inside its button, on one line where the row has room", arguments: sizes)
    func quickReplies(_ size: UIContentSizeCategory) throws {
        let window = try window(size)
        window.rootViewController = UIViewController()
        window.makeKeyAndVisible()
        defer { window.isHidden = true }
        let host = try #require(window.rootViewController?.view)

        let short = ["合并", "看看改动"]
        let long = "Show me what changed in the export and in its tests, then merge it if you think it is ready"
        let next = DockNext(callId: "call", replies: short + [long])
        let items: [DisplayItem] = [
            .assistant(
                id: "a", segments: [.text(id: "t", markdown: "Done.")], toolImages: [], stop: nil, files: [:],
                durationMs: nil, todo: nil)
        ]
        let row = ChatRow.rows(items: items, draft: [], isGenerating: false, next: next)[0]
        let palette = ChatPalette.resolve(window.traitCollection)
        let layout = ChatRowLayoutEngine.layout(
            row, context: ChatLayoutContext(width: 393, palette: palette, expanded: []))
        var frames: [CGRect] = []
        for node in layout.nodes {
            guard case .button(let frame, let title, _, let style) = node else { continue }
            frames.append(frame)
            let button = ChatActionButton()
            host.addSubview(button)
            button.frame = frame
            button.configure(title: title, style: style) {}
            button.layoutIfNeeded()
            let label = try #require(button.titleLabel)
            let whole = label.sizeThatFits(CGSize(width: label.bounds.width, height: .greatestFiniteMagnitude))
            #expect(label.text == title)
            #expect(whole.height <= label.bounds.height + 0.5, "\(title) is cut by its own label")
            #expect(button.bounds.insetBy(dx: 0, dy: -0.5).contains(label.frame), "\(title) reaches out of its button")
            if short.contains(title) {
                #expect(label.bounds.height < label.font.lineHeight * 1.5, "\(title) broke into lines")
            }
        }
        #expect(frames.count == 3)
        #expect(layout.height >= (frames.map(\.maxY).max() ?? .infinity))
        for (index, frame) in frames.enumerated() {
            #expect(frames[..<index].allSatisfy { !$0.intersects(frame) })
        }
    }

    private func height(of row: some View, at size: UIContentSizeCategory) async throws -> CGFloat {
        var height: CGFloat?
        let window = try window(size)
        window.rootViewController = UIHostingController(
            rootView: GookoForm {
                Section { row.onGeometryChange(for: CGFloat.self, of: \.size.height, action: { height = $0 }) }
            })
        window.makeKeyAndVisible()
        defer { window.isHidden = true }
        await waitUntil { height != nil }
        return try #require(height)
    }

    @Test("A task's changes say how many files, under their name where a line has no room for all of it")
    func changes() async throws {
        func row(_ files: Int, _ added: Int) -> some View {
            let diff = SessionDiff(
                files: (0..<files).map { .init(status: "M", path: "\($0)", added: 1, removed: 1, binary: nil) },
                totalAdded: added, totalRemoved: added, selectedFile: nil, patch: nil, binary: nil, truncated: nil)
            return NamedRow(title: L10n.t("changes.title")) { ChangesCount(diff: diff) }
        }
        func line(_ size: UIContentSizeCategory) -> CGFloat {
            UIFont.preferredFont(
                forTextStyle: .body, compatibleWith: UITraitCollection(preferredContentSizeCategory: size)
            ).lineHeight
        }
        #expect(try await height(of: row(2, 14), at: .large) < line(.large) * 1.5)
        #expect(try await height(of: row(2, 14), at: .extraExtraExtraLarge) < line(.extraExtraExtraLarge) * 1.5)
        #expect(try await height(of: row(1234, 56789), at: .extraExtraExtraLarge) > line(.extraExtraExtraLarge) * 1.9)
        let largest = UIContentSizeCategory.accessibilityExtraExtraExtraLarge
        #expect(try await height(of: row(12, 340), at: largest) > line(largest) * 1.9)
        // The name, the files, and the lines added and removed: each has a line of its own.
        #expect(try await height(of: row(1234, 56789), at: largest) > line(largest) * 3.9)
    }
}

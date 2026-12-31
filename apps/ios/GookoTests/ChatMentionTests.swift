import Foundation
import Testing
import UIKit
@testable import Gooko

@Suite("Assistant mentions")
struct ChatMentionTests {
    private let targets =
        [MentionTarget(id: "main", name: "Gooko", conversationId: "main_u")] + [
            MentionTarget(
                id: "biscuit", name: "Biscuit", conversationId: "assistant_biscuit", avatar: .monogram),
            MentionTarget(
                id: "a2", name: "Starlight", conversationId: "assistant_a2",
                avatar: .image(fileId: String(repeating: "b", count: 64))),
            MentionTarget(id: "star", name: "Star", conversationId: "assistant_star"),
            MentionTarget(id: "cookie", name: "饼干", conversationId: "assistant_cookie"),
            MentionTarget(id: "reviewer", name: "Code Reviewer", conversationId: "assistant_reviewer"),
        ]

    private func found(_ text: String, streaming: Bool = false) -> [String] {
        MentionMatcher.find(text, targets: targets, streaming: streaming).map {
            "\((text as NSString).substring(with: $0.range))>\($0.target.conversationId)"
        }
    }

    private var style: ChatMarkdown.Style {
        let palette = ChatPalette.resolve(UITraitCollection(userInterfaceStyle: .light))
        return ChatMarkdown.Style(
            textColor: palette.label, secondaryColor: palette.muted, linkColor: palette.link, palette: palette,
            mentions: targets)
    }

    /// Conversation ids of the chips in the text blocks, in order.
    private func chips(_ markdown: String, streaming: Bool = false) -> [String] {
        var style = style
        style.streaming = streaming
        var out: [String] = []
        for block in ChatMarkdown.blocks(markdown, style: style) {
            guard case .text(let text) = block else { continue }
            text.enumerateAttribute(.gookoMention, in: NSRange(location: 0, length: text.length)) { value, range, _ in
                guard value != nil, let url = text.attribute(.link, at: range.location, effectiveRange: nil) as? URL
                else { return }
                out.append(ChatMention.conversationId(from: url) ?? "?")
            }
        }
        return out
    }

    @Test("The person's own assistant answers to the name it was given, with its own picture")
    @MainActor
    func ownAssistantName() {
        func home(_ title: String, avatar: AvatarSpec? = nil) -> ConversationInfo {
            var info = ConversationInfo(
                id: "main_u", kind: "main", title: title, cwd: "/tmp/a", project: nil, branch: nil,
                origin: "owner", setup: "ready", setupStage: nil, error: nil, running: false, createdAt: 100,
                extraDirs: [], workspaces: nil, model: nil, unread: false, unsentMessage: nil, updatedAt: 200,
                preview: nil, lastClientDeviceId: nil, pr: nil
            )
            info.avatar = avatar
            return info
        }
        let renamed = MentionTarget.targets([], home: home("小橘"))
        #expect(MentionMatcher.find("交给@小橘", targets: renamed).map(\.target.conversationId) == ["main_u"])
        // Only its name answers, as on the desktop: once renamed, "@Gooko" is nobody here.
        #expect(MentionMatcher.find("交给@Gooko 和 @main", targets: renamed).isEmpty)
        // A picture shows Gooko's own until it has loaded.
        let chosen = MentionTarget.targets(
            [], home: home("小橘", avatar: .image(fileId: String(repeating: "a", count: 64))))
        #expect(chosen[0].picture == nil && ChatMentionAvatar(chosen[0]).asset == "GookoAvatar")
        #expect(MentionTarget.targets([], home: home(" ")).first?.name == "Gooko")
        #expect(ChatMentionAvatar(MentionTarget.targets([], home: home("Gooko"))[0]).asset == "GookoAvatar")
    }

    @Test("A known name is a mention, Gooko included")
    func knownName() {
        #expect(found("我把这条交给 @Gooko") == ["@Gooko>main_u"])
        #expect(found("@Biscuit 在做周报，@Starlight 在看 PR。") == ["@Biscuit>assistant_biscuit", "@Starlight>assistant_a2"])
        #expect(found("交给@Gooko。") == ["@Gooko>main_u"])
        #expect(found("ask @Code Reviewer first") == ["@Code Reviewer>assistant_reviewer"])
    }

    @Test("An id is not a mention, and case does not matter")
    func idAndCase() {
        #expect(found("问问 @a2 和 @reviewer 和 @main").isEmpty)
        #expect(
            found("@gooko @BISCUIT @starLIGHT") == [
                "@gooko>main_u", "@BISCUIT>assistant_biscuit", "@starLIGHT>assistant_a2",
            ])
    }

    @Test("An unknown name stays text")
    func unknown() {
        #expect(found("@nobody 和 @main 和 @ 和 @@Gooko").isEmpty)
        #expect(MentionMatcher.find("@Gooko", targets: []).isEmpty)
    }

    @Test("Only the whole word")
    func wholeWord() {
        #expect(found("@Gookoo @Biscuits @Gooko_2 @gooko.com @gooko-2 me@gooko x/@gooko").isEmpty)
        #expect(
            found("@Gooko's turn. Then @Gooko. And @Gooko-") == ["@Gooko>main_u", "@Gooko>main_u", "@Gooko>main_u"])
        #expect(found("@Starlight @Star @Stars") == ["@Starlight>assistant_a2", "@Star>assistant_star"])
        #expect(found("让@饼干在做周报，@Gooko在等") == ["@饼干>assistant_cookie", "@Gooko>main_u"])
        #expect(found("😀@Gooko 😀") == ["@Gooko>main_u"])
    }

    @Test("The streaming tail waits for the name to end")
    func streamingTail() {
        #expect(found("交给 @Star", streaming: true).isEmpty)
        #expect(found("交给 @Star 了", streaming: true) == ["@Star>assistant_star"])
        #expect(MentionMatcher.holdStreamingTail("交给 @Star", targets: targets) == "交给 @\u{2060}Star")
        #expect(MentionMatcher.holdStreamingTail("交给 @Star。", targets: targets) == "交给 @Star。")
        #expect(chips("@Gooko 交给 @Star", streaming: true) == ["main_u"])
        #expect(chips("@Gooko 交给 @Star", streaming: false) == ["main_u", "assistant_star"])
        #expect(chips("@Gooko 交给 @Starlight 了", streaming: true) == ["main_u", "assistant_a2"])
    }

    @Test("Markdown: chips in text, never in code or links")
    func markdown() {
        let md = """
            交给 @gooko 和 **@Biscuit**，不是 `@Gooko`、[@Starlight](https://example.com/@gooko)、https://example.com/@Biscuit 或 @nobody。

            ```sh
            echo @Gooko
            ```

            | 谁 | 做什么 |
            |---|---|
            | @Star | 周报 |
            """
        #expect(chips(md) == ["main_u", "assistant_biscuit"])
        let blocks = ChatMarkdown.blocks(md, style: style)
        guard case .table(let rows) = blocks.last else {
            Issue.record("expected a table")
            return
        }
        #expect(rows[1][0].attribute(.gookoMention, at: 0, effectiveRange: nil) != nil)
    }

    @Test("A chip is the avatar and the display name, laid out inline and tappable")
    func chip() throws {
        guard case .text(let text) = ChatMarkdown.blocks("交给 @biscuit 了", style: style).first else {
            Issue.record("expected text")
            return
        }
        #expect(text.string == "交给 \u{FFFC}\u{2060}Biscuit 了")
        let avatar = try #require(text.attribute(.gookoMention, at: 3, effectiveRange: nil) as? ChatMentionAvatar)
        #expect(avatar.asset == nil && avatar.monogram == "B")
        #expect(ChatMentionAvatar(targets[3]).asset == nil)
        #expect(ChatMentionAvatar(targets[3]).monogram == "S")
        #expect(ChatMentionAvatar(targets[0]).asset == "GookoAvatar")

        let layout = ChatTextLayout(text, maxWidth: 300, palette: style.palette)
        let rect = try #require(layout.mentionAvatarRects.first)
        let link = try #require(layout.linkEntries.first)
        #expect(ChatMention.conversationId(from: link.url) == "assistant_biscuit")
        #expect(link.highlightRect.intersects(rect))
        // One line, as tall as the same text without a chip.
        let plain = ChatTextLayout(
            ChatMarkdown.typed(
                "交给 Biscuit 了",
                style: ChatMarkdown.Style(
                    textColor: style.textColor, secondaryColor: style.secondaryColor, linkColor: style.linkColor,
                    palette: style.palette)), maxWidth: 300)
        #expect(abs(layout.size.height - plain.size.height) <= 1)
        #expect(ChatMarkdown.openableURL(from: link.url) == nil)
    }

    @Test("A name has the weight of a link beside it, and stays bold in bold text")
    func nameWeight() throws {
        func font(of word: String, in markdown: String) throws -> UIFont {
            guard case .text(let text) = ChatMarkdown.blocks(markdown, style: style).first else {
                throw CocoaError(.featureUnsupported)
            }
            let at = (text.string as NSString).range(of: word).location
            return try #require(text.attribute(.font, at: at, effectiveRange: nil) as? UIFont)
        }
        let plain = "[Pull](https://github.com/acme/app/pull/7) @Biscuit words"
        #expect(try font(of: "Biscuit", in: plain) == font(of: "Pull", in: plain))
        #expect(try font(of: "Biscuit", in: plain) != font(of: "words", in: plain))
        let bold = "**@Biscuit words**"
        #expect(try font(of: "Biscuit", in: bold) == font(of: "words", in: bold))
    }

    @Test("Marks and pictures line up: left edge, gap to the words and middle", arguments: [17, 23] as [CGFloat])
    func marksLineUp(size: CGFloat) throws {
        var style = style
        style.baseFont = .systemFont(ofSize: size)
        style.tasks = ["t": TaskRef(title: "HHH", done: false)]
        style.mentions = [MentionTarget(id: "main", name: "HHH", conversationId: "main_u")]
        let kinds = [
            "[HHH](https://github.com/acme/app/pull/7)", "[HHH](https://example.com/a.pdf)",
            "[HHH](https://example.com/a.xlsx)", "[HHH](gooko://tasks/t)", "@HHH",
        ]
        let drawn = try kinds.map { try Self.drawn($0, style: style) }
        let site = try #require(drawn.first)
        for (kind, mark) in zip(kinds, drawn) {
            // A fifth of a point is less than a pixel of an iPhone.
            #expect(abs(mark.left) < 0.2, "\(kind) starts at \(mark.left)")
            #expect(abs(mark.gap - site.gap) < 0.2, "\(kind) is \(mark.gap) from its words, a site's \(site.gap)")
            #expect(abs(mark.above - mark.below) < 0.3, "\(kind) is \(mark.above) over and \(mark.below) under the H")
        }
        // The two that fill their box are one size: their words start in one column.
        #expect(abs(try #require(drawn.last).width - site.width) < 0.2)
    }

    /// A mark and the H after it as they are drawn, in points.
    private static func drawn(
        _ markdown: String, style: ChatMarkdown.Style
    ) throws -> (left: CGFloat, width: CGFloat, gap: CGFloat, above: CGFloat, below: CGFloat) {
        guard case .text(let text) = ChatMarkdown.blocks(markdown, style: style).first else {
            throw CocoaError(.featureUnsupported)
        }
        let layout = ChatTextLayout(text, maxWidth: 300, palette: style.palette)
        let scale: CGFloat = 16
        let margin: CGFloat = 4
        let width = Int((layout.size.width + margin * 2) * scale)
        let height = Int((layout.size.height + margin * 2) * scale)
        var alpha = [UInt8](repeating: 0, count: width * height)
        try alpha.withUnsafeMutableBytes { bytes in
            let ctx = try #require(
                CGContext(
                    data: bytes.baseAddress, width: width, height: height, bitsPerComponent: 8, bytesPerRow: width,
                    space: CGColorSpaceCreateDeviceGray(), bitmapInfo: CGImageAlphaInfo.alphaOnly.rawValue))
            ctx.translateBy(x: margin * scale, y: CGFloat(height) - margin * scale)
            ctx.scaleBy(x: scale, y: -scale)
            layout.draw(in: ctx)
        }
        func rows(_ columns: Range<Int>) -> [Int] {
            (0..<height).filter { y in columns.contains { alpha[y * width + $0] > 127 } }
        }
        let inked = (0..<width).filter { x in (0..<height).contains { alpha[$0 * width + x] > 127 } }
        let left = try #require(inked.first)
        // The first H begins after the first gap of more than two points; a mark may have thinner ones in it.
        let next = try #require(zip(inked, inked.dropFirst()).first { CGFloat($1 - $0) > 2 * scale })
        let mark = rows(left..<next.0 + 1)
        let stem = rows(next.1..<next.1 + Int(scale))
        return (
            CGFloat(left) / scale - margin, CGFloat(next.0 + 1 - left) / scale, CGFloat(next.1 - next.0 - 1) / scale,
            CGFloat(stem[0] - mark[0]) / scale, CGFloat(mark[mark.count - 1] - stem[stem.count - 1]) / scale
        )
    }

    @Test("In a message bubble a mention is as typed, without a picture, and one in code or a link stays text")
    func userMessage() {
        let text = ChatMarkdown.typed(
            "@gooko 看下 https://example.com/@biscuit `@Gooko` [@Biscuit](https://example.com)\n```\n@Biscuit\n```\n@biscuit",
            style: style)
        let whole = NSRange(location: 0, length: text.length)
        text.enumerateAttribute(.gookoMention, in: whole) { avatar, _, _ in #expect(avatar == nil) }
        var mentions: [String] = []
        text.enumerateAttribute(.link, in: whole) { value, range, _ in
            guard let id = (value as? URL).flatMap(ChatMention.conversationId(from:)) else { return }
            mentions.append("\((text.string as NSString).substring(with: range)) \(id)")
        }
        #expect(mentions == ["@gooko main_u", "@biscuit assistant_biscuit"])
        #expect(ChatMarkdown.copyable("交给 @Gooko") == "交给 @Gooko")
    }
}

import UIKit

extension ChatPalette {
    /// The colors of text in a message bubble: strengths of the one ink it is written in, so nothing in it has a color
    /// of its own. `fill`: the bubble's.
    func onBubble(ink: CGColor, fill: UIColor) -> ChatPalette {
        func tone(_ strength: CGFloat) -> CGColor { ink.copy(alpha: ink.alpha * strength) ?? ink }
        let ground = fill.resolvedColor(with: UITraitCollection(userInterfaceStyle: isDark ? .dark : .light))
        var palette = self
        palette.label = ink
        palette.secondaryLabel = tone(0.68)
        palette.tertiaryLabel = tone(0.5)
        palette.link = ink
        palette.pillFill = tone(0.14)
        palette.pillStroke = tone(0)
        palette.quoteBar = tone(0.28)
        palette.separator = tone(0.16)
        palette.background = ground.cgColor
        palette.tableHeader = tone(0.1)
        palette.tableStripe = tone(0)
        return palette
    }
}

/// The Markdown of a message bubble, laid out from the top and cut after so many lines. Links and mentions are told by
/// their weight, code is plain and wraps: the bubble is narrow, and what was pasted into it is to be read. The desktop's
/// is `BubbleMarkdown.tsx`.
struct ChatBubbleText {
    private enum Part {
        case text(ChatTextLayout)
        case code(ChatTextLayout)
        case table(ChatTableNode)
        case rule
    }

    private static let codePadding = CGSize(width: 10, height: 8)
    private static let ruleHeight: CGFloat = 9

    private var parts: [(part: Part, frame: CGRect)] = []
    private let palette: ChatPalette
    private(set) var size = CGSize.zero
    /// Not all of it is here.
    private(set) var isCut = false

    /// - Parameter maxLines: 0 for all.
    init(_ blocks: [ChatMarkdownBlock], palette: ChatPalette, maxWidth: CGFloat, maxLines: Int) {
        self.palette = palette
        var left = maxLines
        /// What a text may still take; 0 for all.
        func room() -> Int { maxLines > 0 ? left : 0 }
        func add(_ part: Part, _ partSize: CGSize, lines: Int) {
            if !parts.isEmpty { size.height += ChatMetrics.blockGap(for: palette.typography.body) }
            parts.append((part, CGRect(origin: CGPoint(x: 0, y: size.height), size: partSize)))
            size.height += partSize.height
            size.width = max(size.width, partSize.width)
            left -= lines
        }
        func addText(_ text: NSAttributedString) {
            let layout = ChatTextLayout(text, maxWidth: maxWidth, maxLines: room(), palette: palette, role: .prose)
            add(.text(layout), layout.size, lines: layout.withLines { lines, _ in lines.count })
            isCut = layout.isTruncated
        }
        // Pictures from a table's cells stand below it, one a line.
        let blocks = blocks.flatMap { block -> [ChatMarkdownBlock] in
            guard case .imageStrip(let items) = block else { return [block] }
            return items.map { .image(alt: $0.alt, source: $0.source) }
        }
        for block in blocks {
            if isCut || (maxLines > 0 && left <= 0) {
                isCut = true
                return
            }
            switch block {
            case .text(let text): addText(text)
            case .code(_, let code):
                let pad = Self.codePadding
                let layout = ChatTextLayout(
                    ChatMarkdown.label(
                        code.isEmpty ? " " : code, font: palette.typography.codeBlock, color: palette.label,
                        lineSpacing: 3),
                    maxWidth: maxWidth - pad.width * 2, maxLines: room(), role: .asWritten)
                add(
                    .code(layout),
                    CGSize(width: layout.size.width + pad.width * 2, height: layout.size.height + pad.height * 2),
                    lines: layout.withLines { lines, _ in lines.count })
                isCut = layout.isTruncated
            case .table(let rows):
                // A row is a line, and one that wraps in a cell a few: near enough for where to cut.
                let shown = maxLines > 0 ? Array(rows.prefix(left)) : rows
                let node = ChatTableNode.laidOut(shown, available: 0, palette: palette)
                add(
                    .table(node), CGSize(width: min(node.size.width, maxWidth), height: node.size.height),
                    lines: shown.count)
                isCut = shown.count < rows.count
            case .rule: add(.rule, CGSize(width: 0, height: Self.ruleHeight), lines: 0)
            case .image(let alt, let source): addText(picture(alt, source))
            case .imageStrip: break
            }
        }
    }

    /// A picture on the web is never loaded, as in a reply: it is a link. Any other is its description.
    private func picture(_ alt: String, _ source: String) -> NSAttributedString {
        let font = palette.typography.body
        return ChatMarkdown.remoteImageLink(
            alt: alt, source: source, font: ChatMarkdown.linkFont(font), linkColor: palette.link)
            ?? ChatMarkdown.label(alt.isEmpty ? source : alt, font: font, color: palette.label)
    }

    func nodes(at origin: CGPoint, width: CGFloat) -> [ChatNode] {
        parts.flatMap { part, frame -> [ChatNode] in
            let frame = frame.offsetBy(dx: origin.x, dy: origin.y)
            let whole = CGRect(x: frame.minX, y: frame.minY, width: width, height: frame.height)
            switch part {
            case .text(let layout): return [.text(frame, layout)]
            case .code(let layout):
                let origin = CGPoint(x: frame.minX + Self.codePadding.width, y: frame.minY + Self.codePadding.height)
                return [
                    .fill(whole, color: UIColor(cgColor: palette.tableHeader), radius: 10),
                    .text(CGRect(origin: origin, size: layout.size), layout),
                ]
            case .table(let table): return [.table(frame, table)]
            case .rule:
                let line = CGRect(x: whole.minX, y: whole.midY - 0.5, width: width, height: 1)
                return [.fill(line, color: UIColor(cgColor: palette.quoteBar), radius: 0)]
            }
        }
    }
}

extension ChatRowLayoutEngine.Builder {
    /// The bubble of a message, folded after its first lines when it is long. `y` ends below it.
    mutating func bubble(rowId: String, text: String, isFromAssistant: Bool, maxWidth: CGFloat) {
        let padding = ChatMetrics.userBubblePadding
        let innerMax = maxWidth - padding.left - padding.right
        let textInk = isFromAssistant ? palette.label : palette.userBubbleText
        let bubbleFill = isFromAssistant ? ChatPalette.assistantBubbleFill : palette.bubbleTone.fill
        let bubbleStroke = isFromAssistant ? ChatPalette.assistantBubbleStroke : palette.bubbleTone.stroke
        let inBubble = palette.onBubble(ink: textInk, fill: bubbleFill)
        var inInk = style(text: textInk, on: inBubble)
        inInk.linksChecked = false
        let expanded = isOpen("user:\(rowId)")
        let head = ChatMarkdown.foldedHead(text)
        let blocks = ChatMarkdown.bubbleBlocks(expanded ? text : head, style: inInk)
        // Collapsible only when ten lines really cut it (not by character count, which misjudges both ways).
        let collapsed = ChatBubbleText(
            blocks, palette: inBubble, maxWidth: innerMax, maxLines: ChatMetrics.collapsedUserLines)
        let long = collapsed.isCut || head != text
        isFolded = long && !expanded
        let layout =
            long && expanded
            ? ChatBubbleText(blocks, palette: inBubble, maxWidth: innerMax, maxLines: 0) : collapsed
        let font = palette.typography.footnoteSemibold
        let chipHeight = max(26, ceil(font.lineHeight) + 10)
        let toggleHeight: CGFloat = long ? chipHeight + 10 : 0
        let innerWidth = long ? innerMax : layout.size.width
        let bubble = CGRect(
            x: contentRight - innerWidth - padding.left - padding.right,
            y: y,
            width: innerWidth + padding.left + padding.right,
            height: layout.size.height + toggleHeight + padding.top + padding.bottom
        )
        nodes.append(.fill(bubble, color: bubbleFill, radius: ChatMetrics.bubbleRadius, stroke: bubbleStroke))
        nodes += layout.nodes(
            at: CGPoint(x: bubble.minX + padding.left, y: bubble.minY + padding.top), width: innerWidth)
        if long {
            let textFrame = CGRect(
                origin: CGPoint(x: bubble.minX + padding.left, y: bubble.minY + padding.top), size: layout.size)
            if !expanded {
                // The last lines melt into the bubble instead of stopping at a hard edge.
                nodes.append(
                    .fade(
                        CGRect(x: textFrame.minX, y: textFrame.maxY - 44, width: innerWidth, height: 46),
                        color: bubbleFill))
            }
            let title = expanded ? L10n.t("chat.row.collapse") : L10n.t("chat.row.expandAll")
            let titleWidth = Self.measureWidth(title, font: font)
            let chip = CGRect(
                x: textFrame.minX, y: textFrame.maxY + 8, width: 12 + titleWidth + 4 + 12 + 10,
                height: chipHeight)
            // The chip is drawn in the ink of the bubble it sits in: the owner's, or a lighter one from an assistant.
            let chipInk: UIColor = isFromAssistant ? .label : ChatPalette.userBubbleTextColor
            nodes.append(
                .fill(chip, color: chipInk.fading(isFromAssistant ? 0.08 : 0.16), radius: chipHeight / 2))
            nodes.append(
                labelNode(
                    CGRect(x: chip.minX + 12, y: chip.minY, width: titleWidth + 2, height: chip.height), title,
                    isFromAssistant ? .expandToggleOnAssistant : .expandToggle))
            nodes.append(
                .symbol(
                    CGRect(
                        x: chip.minX + 12 + titleWidth + 4, y: chip.minY + (chip.height - 12) / 2, width: 12,
                        height: 12),
                    name: expanded ? .chevronTopMedium : .chevronDownMedium, size: 10, weight: .bold,
                    color: chipInk.fading(0.8)
                ))
            // The chip, and the faded lines above it, toggle.
            let target =
                expanded
                ? chip.insetBy(dx: -8, dy: -8)
                : CGRect(
                    x: textFrame.minX, y: textFrame.maxY - 44, width: innerWidth,
                    height: chip.maxY + 8 - (textFrame.maxY - 44))
            nodes.append(.tap(target, .toggle("user:\(rowId)")))
        }
        y = bubble.maxY
    }
}

import UIKit

extension ChatRowLayoutEngine.Builder {
    /// Above a message an assistant wrote: who it is from, and folded beside the name what its person said that led to
    /// it. The brief is what the agent works from, so it is the one that shows (Desktop `SenderLine`).
    mutating func senderLine(_ sender: QueuedSender, said: [String], key: String, maxWidth: CGFloat) {
        let height: CGFloat = 16
        let from = L10n.t("queue.fromSender", sender.name)
        let label = said.isEmpty ? from : "\(from) · \(L10n.t("chat.ownWords"))"
        let icon = height + 4
        let chevron: CGFloat = said.isEmpty ? 0 : 4 + 12
        let width = min(
            maxWidth - icon - chevron, Self.measureWidth(label, font: palette.typography.caption) + 2)
        let left = contentRight - icon - width - chevron
        // As it looks now; one deleted since shows its initial.
        let assistant =
            context.mentions.first { $0.conversationId == sender.conversationId }
            ?? MentionTarget(id: sender.id, name: sender.name, conversationId: sender.conversationId)
        nodes.append(
            .avatar(CGRect(x: left, y: y, width: height, height: height), ChatMentionAvatar(assistant)))
        nodes.append(
            labelNode(CGRect(x: left + icon, y: y, width: width, height: height), label, .captionSecondary))
        let top = y
        y += height
        guard !said.isEmpty else { return }
        let open = isOpen(key)
        nodes.append(
            .symbol(
                CGRect(x: contentRight - 12, y: top + (height - 12) / 2, width: 12, height: 12),
                name: open ? .chevronDownMedium : .chevronRightMedium, size: 9.5, weight: .medium,
                color: .tertiaryLabel))
        if open { for words in said { ownWords(words, maxWidth: maxWidth) } }
        let tapTop = max(0, top - 9)
        nodes.append(
            .tap(
                CGRect(x: left - 8, y: tapTop, width: contentRight - left + 16, height: top + height + 9 - tapTop),
                .toggle(key)))
    }

    /// One message of the person's, whole: it was opened to be read.
    private mutating func ownWords(_ words: String, maxWidth: CGFloat) {
        let padding = ChatMetrics.userBubblePadding
        let ink = palette.userBubbleText
        let layout = ChatTextLayout(
            ChatMarkdown.typed(words, style: style(text: ink)), maxWidth: maxWidth - padding.left - padding.right,
            palette: palette.onBubble(ink: ink, own: true), role: .asWritten)
        let width = layout.size.width + padding.left + padding.right
        let bubble = CGRect(
            x: contentRight - width, y: y + 6, width: width,
            height: layout.size.height + padding.top + padding.bottom)
        nodes.append(
            .fill(
                bubble, color: palette.bubbleTone.fill, radius: ChatMetrics.bubbleRadius,
                stroke: palette.bubbleTone.stroke))
        nodes.append(
            .text(
                CGRect(
                    origin: CGPoint(x: bubble.minX + padding.left, y: bubble.minY + padding.top), size: layout.size),
                layout))
        regions.append(.init(rect: bubble, title: L10n.t("chat.ownWords"), text: words))
        y = bubble.maxY
    }
}

import UIKit

extension ChatRowLayoutEngine.Builder {
    /// Under a message the agent does not have yet: what it waits for, in one line right-aligned with the bubble.
    mutating func pendingNote(_ text: String) {
        y += 4
        let width = contentRight - contentLeft - ChatMetrics.userLeadingInset
        let height = ceil(palette.typography.caption.lineHeight)
        guard
            case .text(let frame, let layout) = labelNode(
                CGRect(x: 0, y: y, width: width, height: height), text, .captionSecondary)
        else { return }
        nodes.append(
            .text(
                CGRect(x: contentRight - frame.width, y: frame.minY, width: frame.width, height: frame.height), layout))
        y += height
    }

    /// The quick replies the latest turn offers (`Dock.next`): small capsules under its reply, in place of its to-do
    /// line, the second below the first when both do not fit. The first, the one the agent recommends, is solid.
    mutating func quickReplies(_ next: DockNext) {
        let left = contentLeft
        var x = left
        var row: CGFloat = 0
        y += 16
        for (index, label) in next.replies.enumerated() {
            let size = ChatButtonMetrics.size(
                label, font: palette.typography.secondaryMedium, maxWidth: contentRight - left)
            if x > left, x + size.width > contentRight {
                x = left
                // As far apart as a finger needs.
                y += max(row + 8, 44)
                row = 0
            }
            nodes.append(
                .button(
                    CGRect(origin: CGPoint(x: x, y: y), size: size), title: label,
                    action: .quickReply(callId: next.callId, label: label), style: index == 0 ? .primary : .outline))
            x += size.width + 8
            row = max(row, size.height)
        }
        y += row
    }
}

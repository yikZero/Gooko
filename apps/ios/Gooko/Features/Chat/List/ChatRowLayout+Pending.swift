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
        let font = palette.typography.secondaryMedium
        let height = max(30, ceil(font.lineHeight) + 12)
        let left = contentLeft
        var x = left
        y += 16
        for (index, label) in next.replies.enumerated() {
            let width = min(contentRight - left, max(56, ceil(Self.measureWidth(label, font: font)) + 24))
            if x > left, x + width > contentRight {
                x = left
                // As far apart as a finger needs.
                y += max(height + 8, 44)
            }
            let frame = CGRect(x: x, y: y, width: width, height: height)
            nodes.append(
                .button(
                    frame, title: label, action: .quickReply(callId: next.callId, label: label),
                    style: index == 0 ? .primary : .outline))
            x += width + 8
        }
        y += height
    }
}

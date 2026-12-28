import SwiftUI

/// An assistant's chat in the bar: its picture, as large as on Home, from the top of the buttons; its name under it, the
/// picture's edge on the name's. Both hang out of the bar, and `Overhang` keeps the chat clear of them.
struct ChatAssistantTitle: View {
    let conversation: ConversationInfo
    /// The assistant's own (Gooko's is its conversation's).
    let spec: AvatarSpec?

    private static let pictureSize = AssistantRow.pictureSize
    /// How tall the bar's buttons are.
    private static let buttonHeight: CGFloat = 44
    /// How far the picture stands on the name: less than the space over the name's letters.
    private static let overlap: CGFloat = 4
    /// The bar's own space under its buttons.
    private static let barMargin: CGFloat = 10

    var body: some View {
        AssistantAvatar(conversation: conversation, spec: spec)
            .frame(width: Self.pictureSize, height: Self.pictureSize)
            .background(alignment: .top) {
                NamePill(name: conversation.title)
                    // Wider than the picture over it, and a long name ends between the bar's buttons.
                    .frame(width: 240)
                    .fixedSize()
                    .padding(.top, Self.pictureSize - Self.overlap)
            }
            // The bar gives it no more than its buttons' height.
            .frame(height: Self.buttonHeight, alignment: .top)
            .accessibilityElement(children: .ignore)
            .accessibilityLabel(conversation.title)
            .accessibilityAddTraits(.isHeader)
    }

    /// As tall as what the name takes below the bar, at any text size.
    struct Overhang: View {
        let name: String

        var body: some View {
            NamePill(name: name)
                .hidden()
                .padding(
                    .top,
                    ChatAssistantTitle.pictureSize - ChatAssistantTitle.buttonHeight
                        - ChatAssistantTitle.overlap - ChatAssistantTitle.barMargin)
        }
    }

    private struct NamePill: View {
        let name: String

        var body: some View {
            Text(name)
                .font(GookoFont.secondarySemibold)
                .foregroundStyle(.primary)
                .lineLimit(1)
                .padding(.horizontal, 12)
                .padding(.vertical, 6)
                .glassEffect(.regular, in: .capsule)
                .overlay { Capsule().strokeBorder(Color.primary.opacity(0.06), lineWidth: 0.5) }
                // As the bar's own titles, it stops growing before it takes the screen.
                .dynamicTypeSize(...DynamicTypeSize.accessibility1)
        }
    }
}

/// A task's chat in the bar: its title, and a single crisp subtitle (done, PR number, or branch). Tapping opens the
/// task's details so the top-right toolbar stays uncluttered.
struct ChatHeaderTitlePill: View {
    let info: ConversationInfo?
    /// What it is called until its own title is known.
    let title: String?
    var onTap: (() -> Void)? = nil
    /// Over a second line, and smaller than any other name for it: the two leave air in the height of the bar's buttons.
    @ScaledMetric(relativeTo: .subheadline) private var titleSize: CGFloat = 14

    var body: some View {
        let branch = info?.branch.flatMap { $0.isEmpty ? nil : $0 }
        let isDone = info?.doneAt != nil
        let pr = info?.pr
        let hasSubtitle = isDone || pr != nil || branch != nil

        let pill = VStack(spacing: 0) {
            Text(info?.title ?? title ?? L10n.t("chat.fallbackTitle"))
                .font(hasSubtitle ? .system(size: titleSize, weight: .semibold) : GookoFont.bodySemibold)
                .foregroundStyle(.primary)
                .lineLimit(1)
            if isDone {
                Text(L10n.t("tasks.reason.done"))
                    .font(.caption2.weight(.medium))
                    .foregroundStyle(.secondary)
                    .lineLimit(1)
            } else if let pr {
                PrNumberLabel(pr: pr, font: .caption2.monospacedDigit().weight(.medium))
            } else if let branch {
                Text(branch)
                    .font(.caption2.monospaced())
                    .foregroundStyle(.secondary)
                    .lineLimit(1)
                    .truncationMode(.middle)
            }
        }
        .padding(.horizontal, 20)
        .frame(height: 44)
        .glassEffect(onTap != nil ? .regular.interactive() : .regular, in: .capsule)
        .overlay(
            Capsule()
                .strokeBorder(Color.primary.opacity(0.06), lineWidth: 0.5)
        )

        if let onTap {
            Button(action: onTap) {
                pill
            }
            .buttonStyle(.plain)
            .accessibilityHint(L10n.t("session.detail.title"))
        } else {
            pill
        }
    }
}

/// Back, with how many other conversations have something unread.
struct ChatBackButton: View {
    let unread: Int
    let action: () -> Void

    var body: some View {
        Button(action: action) {
            HStack(spacing: 5) {
                // The system's own, as on every other page.
                Image(systemName: "chevron.left")  // guard: system-icon
                    .font(GookoFont.bodySemibold)
                Text(unread > 99 ? "99+" : "\(unread)")
                    .font(GookoFont.badgeSemibold)
                    .monospacedDigit()
                    .foregroundStyle(Color(.systemBackground))
                    .padding(.horizontal, unread > 9 ? 5.5 : 0)
                    .frame(minWidth: 20, minHeight: 20)
                    .background(AlertTone.new.color, in: Capsule())
            }
        }
        .accessibilityLabel(L10n.t("chat.backWithUnread", unread))
    }
}

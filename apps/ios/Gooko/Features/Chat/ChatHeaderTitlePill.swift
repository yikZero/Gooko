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

/// A task's chat in the bar: its title, and under it that it is done or its PR. Without either the title has both lines.
/// All of it opens the task's details, where its branch is, and nothing else in the bar does.
struct ChatHeaderTitlePill: View {
    let info: ConversationInfo?
    /// What it is called until its own title is known.
    let title: String?
    /// What the buttons beside it leave (`ChatTitleRoom`).
    let maxWidth: CGFloat
    var onTap: (() -> Void)? = nil
    /// Over a second line, and smaller than any other name for it: the two leave air in the height of the bar's buttons.
    @ScaledMetric(relativeTo: .subheadline) private var titleSize: CGFloat = 14

    /// Of a title that shares the bar's height with another line.
    private var smallTitle: Font { .system(size: titleSize, weight: .semibold) }

    var body: some View {
        let isDone = info?.doneAt != nil
        let pr = info?.pr
        let hasSubtitle = isDone || pr != nil

        let name = Text(info?.title ?? title ?? L10n.t("chat.fallbackTitle"))
        let words = VStack(spacing: 0) {
            Group {
                if hasSubtitle {
                    name.font(smallTitle).lineLimit(1)
                } else {
                    ViewThatFits(in: .horizontal) {
                        name.font(GookoFont.bodySemibold).lineLimit(1)
                        name.font(smallTitle).lineLimit(2).multilineTextAlignment(.center)
                    }
                }
            }
            .foregroundStyle(.primary)
            if isDone {
                Text(L10n.t("tasks.reason.done"))
                    .font(.caption.weight(.medium))
                    .foregroundStyle(.secondary)
                    .lineLimit(1)
            } else if let pr {
                PrNumberLabel(pr: pr, font: .caption.monospacedDigit().weight(.medium))
            }
        }
        .padding(.horizontal, 20)
        .frame(height: 44)

        let pill = AtMost(width: maxWidth) {
            words
        }
        .clipShape(Capsule())
        .contentShape(Capsule())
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
    /// How wide what it shows is.
    let onWidth: (CGFloat) -> Void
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
            .onGeometryChange(for: CGFloat.self) {
                $0.size.width
            } action: {
                onWidth($0)
            }
        }
        .accessibilityLabel(L10n.t("chat.backWithUnread", unread))
    }
}

/// As wide as what is in it, but never wider than `width`, whoever asks: the bar goes on using an answer it got for more
/// room than there is now, so the title cannot leave its limit to the bar.
///
/// What is in it is told of that limit alone, never of the size the bar hands back: offered exactly the width it had asked
/// for, a title was short of it by the last digit of a sum, and took its small form in a pill made for the large one.
private struct AtMost: Layout {
    let width: CGFloat

    func sizeThatFits(proposal: ProposedViewSize, subviews: Subviews, cache: inout ()) -> CGSize {
        let fit = subviews.first?.sizeThatFits(room(proposal)) ?? .zero
        // The number of a pull request does not shrink: what is too wide is cut by the pill.
        return CGSize(width: min(fit.width, width), height: fit.height)
    }

    func placeSubviews(in bounds: CGRect, proposal: ProposedViewSize, subviews: Subviews, cache: inout ()) {
        subviews.first?.place(at: CGPoint(x: bounds.midX, y: bounds.midY), anchor: .center, proposal: room(proposal))
    }

    /// Until the bar was measured there is no limit but what it offers.
    private func room(_ proposal: ProposedViewSize) -> ProposedViewSize {
        ProposedViewSize(width: width.isFinite ? width : proposal.width, height: proposal.height)
    }
}

/// The room for the title of a chat between the buttons of the bar, from how wide they are. Not from where they are: the
/// bar measures them before it places them, and moves and stretches their glass after. It leaves both sides what the wider
/// button takes: the title stays in the middle whatever comes, goes or grows beside it.
struct ChatTitleRoom: Equatable {
    /// How wide the bar is, inside the safe area.
    var bar: CGFloat?
    /// How wide what Back shows is, with its count.
    var back: CGFloat = 0
    /// How wide the icon at the end is.
    var end: CGFloat = 0

    /// `besideCount`: Back has a count. Without one it is the system's, and as wide as the button at the end.
    func width(besideCount: Bool) -> CGFloat {
        guard let bar else { return .infinity }
        let content = besideCount ? max(back, end) : end
        // The glass of a button is a circle, or 10 wider than its content on each side.
        let button = max(44, content + 20)
        // From the edge to the button, up to 20 (landscape), and the 12 the bar keeps between two pieces of glass.
        return max(0, bar - 2 * (button + 20 + 12))
    }
}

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
///
/// It takes all the room there is, so the bar itself lays it out from Back to the button at the end (`BarWidth`): whatever
/// it says, and whatever becomes known later, its edges stay.
struct ChatHeaderTitlePill: View {
    let info: ConversationInfo?
    /// What it is called until its own title is known.
    let title: String?
    /// Nothing until the task is known.
    let onTap: (() -> Void)?

    var body: some View {
        let name = info?.title ?? title ?? L10n.t("chat.fallbackTitle")
        // Larger, two lines touch the edges of the glass. The details have the title in full.
        let twoLines = TwoLines(name: name, info: info).dynamicTypeSize(...DynamicTypeSize.xLarge)
        // One button all along: another view in its place once the task is known would be another piece of glass.
        Button {
            onTap?()
        } label: {
            BarWidth {
                Group {
                    if info?.doneAt != nil || info?.pr != nil {
                        twoLines
                    } else {
                        ViewThatFits(in: .horizontal) {
                            Text(name).font(GookoFont.bodySemibold).lineLimit(1)
                            twoLines
                        }
                    }
                }
                .foregroundStyle(.primary)
                .padding(.horizontal, 16)
                .frame(maxWidth: .infinity, alignment: .leading)
                .frame(height: 44)
            }
            .contentShape(Capsule())
        }
        .buttonStyle(.plain)
        // Around the button, not in its label: a press dims the words and leaves the glass, as in the buttons beside it.
        // The glass grows under a finger, and nothing drawn over it grows with it: its own edge is enough.
        .glassEffect(.regular.interactive(), in: .capsule)
        .allowsHitTesting(onTap != nil)
        .accessibilityRemoveTraits(onTap == nil ? .isButton : [])
        .accessibilityHint(onTap == nil ? "" : L10n.t("session.detail.title"))
    }

    /// The title over another line, or on two.
    private struct TwoLines: View {
        let name: String
        let info: ConversationInfo?
        /// Smaller than any other name: two lines leave air in the height of the bar's buttons.
        @ScaledMetric(relativeTo: .subheadline) private var titleSize: CGFloat = 14
        private var titleFont: Font { .system(size: titleSize, weight: .semibold) }

        var body: some View {
            let isDone = info?.doneAt != nil
            let pr = info?.pr
            VStack(alignment: .leading, spacing: 0) {
                Text(name)
                    .font(titleFont)
                    .lineLimit(isDone || pr != nil ? 1 : 2)
                if isDone {
                    Text(L10n.t("tasks.reason.done"))
                        .font(.caption.weight(.medium))
                        .foregroundStyle(.secondary)
                        .lineLimit(1)
                } else if let pr {
                    PrNumberLabel(pr: pr, font: .caption.monospacedDigit().weight(.medium))
                }
            }
        }
    }
}

/// As wide as the navigation bar lets a title be.
///
/// The bar asks a title how wide it would like to be, and then gives it the room there is. Mostly: after someone began to go
/// back and did not, it takes the title at its word, and one that would like to be as wide as can be runs under the button
/// at the end. So once it has a width, that is what it would like.
private struct BarWidth<Content: View>: View {
    @ViewBuilder let content: Content
    @State private var given: CGFloat?

    var body: some View {
        let most = UIView.layoutFittingExpandedSize.width
        Fit(wish: given ?? most, most: most) { content }
            .onGeometryChange(for: CGFloat.self) {
                $0.size.width
            } action: {
                if $0 > 0, $0 < most { given = $0 }
            }
    }

    /// Any width it is offered, and `wish` when it is asked.
    private struct Fit: Layout {
        let wish: CGFloat
        let most: CGFloat

        func sizeThatFits(proposal: ProposedViewSize, subviews: Subviews, cache: inout ()) -> CGSize {
            let offered = proposal.width ?? most
            let width = offered < most ? offered : wish
            let height = subviews.first?.sizeThatFits(ProposedViewSize(width: width, height: proposal.height)).height
            return CGSize(width: width, height: height ?? 0)
        }

        func placeSubviews(in bounds: CGRect, proposal: ProposedViewSize, subviews: Subviews, cache: inout ()) {
            subviews.first?.place(at: bounds.origin, proposal: ProposedViewSize(bounds.size))
        }
    }
}

/// An assistant's chat in the bar until it is known whose it is: in the middle, where its picture and name will be.
struct ChatAssistantTitlePlaceholder: View {
    let title: String?

    var body: some View {
        Text(title ?? L10n.t("chat.fallbackTitle"))
            .font(GookoFont.bodySemibold)
            .foregroundStyle(.primary)
            .lineLimit(1)
            .padding(.horizontal, 20)
            .frame(height: 44)
            .glassEffect(.regular, in: .capsule)
            .overlay { Capsule().strokeBorder(Color.primary.opacity(0.06), lineWidth: 0.5) }
    }
}

/// Back from an assistant's chat, with how many other conversations have something unread.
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

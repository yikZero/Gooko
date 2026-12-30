import SwiftUI

/// A move or a scale that becomes a plain fade under Reduce Motion (docs/design-system.md §5).
private struct MotionTransition: ViewModifier {
    @Environment(\.accessibilityReduceMotion) private var reduceMotion
    let transition: AnyTransition

    func body(content: Content) -> some View {
        content.transition(reduceMotion ? .opacity : transition)
    }
}

extension View {
    func motionTransition(_ transition: AnyTransition) -> some View {
        modifier(MotionTransition(transition: transition))
    }
}

/// `.plain` without losing the press: the label dims while a finger is on it, as a system button's does.
struct PressableButtonStyle: ButtonStyle {
    func makeBody(configuration: Configuration) -> some View {
        configuration.label
            .opacity(configuration.isPressed ? 0.6 : 1)
            .animation(.easeOut(duration: 0.12), value: configuration.isPressed)
    }
}

extension ButtonStyle where Self == PressableButtonStyle {
    static var pressable: PressableButtonStyle { PressableButtonStyle() }
}

/// Unified button metrics so hero CTAs, sheet action bars, and inline pills share one rhythm across screens.
enum GookoButton {
    /// Label min-height inside `.glassProminent` / `.glass` for full-screen hero CTAs.
    static let heroMinHeight: CGFloat = 36
    /// Label min-height inside `.glassProminent` / `.glass` for sheet bottom bars.
    static let sheetMinHeight: CGFloat = 32
    /// Min-height for compact inline capsule pills inside list rows and cards.
    static let pillMinHeight: CGFloat = 30
}

/// The button that confirms or closes, at the end of a sheet's toolbar: filled with ink. Its label is colored here, as the
/// system writes in white on a prominent button, and the ink of the dark theme is nearly white.
struct ConfirmButton: View {
    let title: String
    /// Drawn in place of the title, which VoiceOver still reads.
    var icon: AppIcon? = nil
    let action: () -> Void
    @Environment(\.isEnabled) private var isEnabled

    var body: some View {
        Button(action: action) {
            Group {
                if let icon {
                    Image(icon: icon)
                } else {
                    Text(title)
                }
            }
            .fontWeight(.semibold)
            .foregroundStyle(Color(uiColor: ChatPalette.composerActionIcon).opacity(isEnabled ? 1 : 0.45))
        }
        .buttonStyle(.glassProminent)
        .tint(Color(uiColor: ChatPalette.composerActionFill))
        .accessibilityLabel(title)
    }
}

extension View {
    /// The button that puts a sheet away, at the start of its toolbar. While `busy`, neither it nor a swipe does: the
    /// sheet is the one place that would say why its request failed.
    func sheetClose(_ title: String, busy: Bool, action: @escaping () -> Void) -> some View {
        toolbar {
            ToolbarItem(placement: .cancellationAction) {
                Button(title, action: action).disabled(busy)
            }
        }
        .interactiveDismissDisabled(busy)
    }
}

/// The header of a section in every list and form.
func gookoSectionHeader(_ title: String) -> some View {
    Text(title)
        .font(GookoFont.metaMedium)
        .foregroundStyle(Color(uiColor: .secondaryLabel))
        .textCase(nil)
}

enum PageMetrics {
    /// From the sides of the screen to what is on a page: lists, a chat's messages, its composer.
    nonisolated static let margin: CGFloat = 20
    /// From the sides of a sheet to its words: in line with the mark in the round button of its bar.
    static let sheetMargin: CGFloat = 28
    /// To what has a ground of its own, in line with the edge of that button. With 12 inside, its words are at 28 too.
    static let sheetBlockMargin: CGFloat = 16
    /// Of the sheets with settings and details. In the dark the system's own is a step lighter, and a whole page of it gray.
    static let sheetGround = UIColor { traits in
        traits.userInterfaceStyle == .dark
            ? UIColor(red: 0.086, green: 0.086, blue: 0.094, alpha: 1)  // #161618
            : .secondarySystemGroupedBackground
    }
}

/// The corners of the app (`docs/design-system-ios.md`). A capsule is `Capsule()`, or half of its height.
enum Radius {
    /// A small picture, a mark.
    nonisolated static let small: CGFloat = 8
    /// A card, a block of code, a picture in a chat.
    nonisolated static let card: CGFloat = 14
    /// A bubble, and what is as large.
    nonisolated static let large: CGFloat = 20
}

/// Gooko's plain lists (Home, the inbox, a project, search, a chat's history) share one rhythm: rows padded alike, and
/// groups set apart by the space over their header. Tasks and projects stand behind a mark or an icon, all in one column,
/// with a hairline under each from where its words begin (`gookoLinedRow`).
enum GookoList {
    static let rowPadding: CGFloat = 9
    static let rowMinHeight: CGFloat = 46
    /// The column of marks and icons, and the space to the words behind it.
    static let markWidth: CGFloat = 24
    static let markGap: CGFloat = 12
    /// Above and below the words of a row with a line under it.
    static let linedPadding: CGFloat = 13
    /// The system adds 22 of its own over a header.
    static let headerInsets = EdgeInsets(top: 6, leading: PageMetrics.margin, bottom: 2, trailing: PageMetrics.margin)
}

extension View {
    func gookoList() -> some View {
        listStyle(.plain)
            .listSectionSpacing(.compact)
            .environment(\.defaultMinListRowHeight, 0)
            .environment(\.defaultMinListHeaderHeight, 0)
    }

    /// A row of a plain list. One that opens a page is a `NavigationLink`, one that does something else a `Button` in the
    /// list's own style: with either the whole row takes the touch and shows it.
    func gookoListRow() -> some View {
        frame(minHeight: GookoList.rowMinHeight - 2 * GookoList.rowPadding)
            .navigationLinkIndicatorVisibility(.hidden)
            .listRowInsets(
                EdgeInsets(
                    top: GookoList.rowPadding, leading: PageMetrics.margin, bottom: GookoList.rowPadding,
                    trailing: PageMetrics.margin)
            )
            .listRowSeparator(.hidden)
    }

    /// A section with a header: the first of a list goes without the space the system keeps over a header, or it would
    /// stand further under the bar than a row does.
    func gookoListSection(isFirst: Bool) -> some View {
        listSectionSeparator(.hidden)
            .listSectionMargins(.top, isFirst ? 0 : nil)
    }

    /// A row of tasks or projects: what stands for it in the column of marks, its words, a hairline from where they begin.
    func gookoLinedRow() -> some View {
        navigationLinkIndicatorVisibility(.hidden)
            .listRowInsets(
                EdgeInsets(
                    top: GookoList.linedPadding, leading: PageMetrics.margin, bottom: GookoList.linedPadding,
                    trailing: PageMetrics.margin)
            )
            .alignmentGuide(.listRowSeparatorLeading) { _ in GookoList.markWidth + GookoList.markGap }
            .alignmentGuide(.listRowSeparatorTrailing) { $0.width }
            .listRowSeparator(.hidden, edges: .top)
            .listRowSeparator(.visible, edges: .bottom)
            .listRowSeparatorTint(Color(uiColor: .separator).opacity(0.5))
    }
}

/// A plain list's section header, set at `GookoList.headerInsets`.
func gookoListHeader(_ title: String) -> some View {
    gookoSectionHeader(title).listRowInsets(GookoList.headerInsets)
}

/// The settings and a task's details: the system's grouped list on one ground, without cards or lines. Space sets the
/// groups apart.
struct GookoForm<Content: View>: View {
    @ViewBuilder let content: Content

    var body: some View {
        List {
            Group { content }
                .listRowSeparator(.hidden)
                .listSectionSeparator(.hidden)
                .listRowBackground(RowGround())
        }
        .listStyle(.grouped)
        .listSectionSpacing(20)
        // The first group starts as far under the bar as the plain lists do.
        .contentMargins(.top, 8, for: .scrollContent)
        // The rows' own ground, so none of them stands out as a card.
        .scrollContentBackground(.hidden)
        .background(Color(uiColor: PageMetrics.sheetGround))
    }
}

/// The ground of a row in a sheet. A row with a color of its own no longer shows a press, so this does.
private struct RowGround: UIViewRepresentable {
    func makeUIView(context: Context) -> Ground { Ground() }

    func updateUIView(_ view: Ground, context: Context) {}

    final class Ground: UIView {
        private var watch: [NSKeyValueObservation] = []

        override func didMoveToWindow() {
            super.didMoveToWindow()
            watch = []
            backgroundColor = PageMetrics.sheetGround
            var above = superview
            while let view = above, !(view is UICollectionViewCell) { above = view.superview }
            guard window != nil, let cell = above as? UICollectionViewCell else { return }
            let show: @Sendable (UICollectionViewCell, Any) -> Void = { [weak self] cell, _ in
                MainActor.assumeIsolated {
                    let isPressed = cell.isHighlighted || cell.isSelected
                    self?.backgroundColor = isPressed ? .systemFill : PageMetrics.sheetGround
                }
            }
            watch = [
                cell.observe(\.isHighlighted, changeHandler: show), cell.observe(\.isSelected, changeHandler: show),
            ]
        }
    }
}

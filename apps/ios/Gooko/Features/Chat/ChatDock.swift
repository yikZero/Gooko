import SwiftUI

extension View {
    /// What stands at the bottom of the chat: the composer, and the bars over it.
    ///
    /// Only the keyboard moves the composer. It hangs by its lower edge on a line that stays where it is as something comes,
    /// goes or grows, in a geometry of its own: an animation in there (a bar that fades in, the button that turns into Stop)
    /// has no part in the way up with the keyboard. In one stack under one animation, that one took the composer's way for
    /// its own as well: it went up on another curve than the keyboard, or jumped by the height of a bar.
    ///
    /// Only the composer moves the bars, so `composer` puts them on its upper edge itself, under the animations that change
    /// its height. From out here that edge is where it will be as soon as the composer begins to grow: the bars were there
    /// at once, over the messages. The room both take is given to the page apart from them.
    ///
    /// The composer is always whole. What stands over it gets what it leaves of the page over the keyboard, and the card of
    /// the messages that wait gives way: it is the one that scrolls.
    func chatDock<Bars: View>(
        _ heights: Binding<ChatDockHeights>, @ViewBuilder bars: () -> Bars,
        @ViewBuilder composer: (ChatDockBars<Bars>) -> some View
    ) -> some View {
        let page = heights.wrappedValue.page
        // Never more than there is: a page that is higher than its place hangs out of it at the bottom too, and took the
        // composer under the keyboard.
        return safeAreaInset(edge: .bottom, spacing: 0) {
            Color.clear.frame(maxHeight: heights.wrappedValue.dock)
        }
        .onHeight { heights.wrappedValue.page = $0 }
        .overlay(alignment: .bottom) {
            composer(
                ChatDockBars(bars: bars(), page: page, composer: heights.wrappedValue.composer) {
                    heights.wrappedValue.bars = $0
                }
            )
            .onHeight { heights.wrappedValue.composer = $0 }
            .frame(maxWidth: .infinity)
            .onGeometryChange(for: CGFloat.self) {
                $0.frame(in: .global).maxY
            } action: {
                heights.wrappedValue.bottom = $0
            }
            .hanging { _ in page - ChatDockHeights.top }
            .geometryGroup()
        }
    }

    /// Stands on the line it is put on, as tall as it is, and no taller than `room` says for the height of what it is on.
    fileprivate func hanging(in room: @escaping (CGFloat) -> CGFloat) -> some View {
        Hanging(room: room) { self }
    }

    /// Takes no room and does not show where there is less than it needs, as over an iPhone's keyboard on its side: it
    /// would stand behind the bar at the top, and over it.
    func awayUnlessItFits() -> some View {
        WholeOrNothing { self }.visualEffect { content, place in content.opacity(place.size.height > 0 ? 1 : 0) }
    }
}

private struct WholeOrNothing: Layout {
    func sizeThatFits(proposal: ProposedViewSize, subviews: Subviews, cache _: inout ()) -> CGSize {
        let size = subviews.first?.sizeThatFits(proposal) ?? .zero
        // As near to the bar at the top as two bars are to each other.
        let room = proposal.height.map { $0 + ChatDockHeights.spacing } ?? .infinity
        return CGSize(width: size.width, height: size.height > room ? 0 : size.height)
    }

    func placeSubviews(in bounds: CGRect, proposal: ProposedViewSize, subviews: Subviews, cache _: inout ()) {
        subviews.first?.place(at: bounds.origin, proposal: proposal)
    }
}

private struct Hanging: Layout {
    let room: (CGFloat) -> CGFloat

    private func offered(_ proposal: ProposedViewSize) -> ProposedViewSize {
        ProposedViewSize(width: proposal.width, height: max(0, room(proposal.height ?? 0)))
    }

    func sizeThatFits(proposal: ProposedViewSize, subviews: Subviews, cache _: inout ()) -> CGSize {
        let size = subviews.first?.sizeThatFits(offered(proposal)) ?? .zero
        return CGSize(width: size.width, height: 0)
    }

    func placeSubviews(in bounds: CGRect, proposal: ProposedViewSize, subviews: Subviews, cache _: inout ()) {
        subviews.first?.place(
            at: CGPoint(x: bounds.minX, y: bounds.maxY), anchor: .bottomLeading, proposal: offered(proposal))
    }
}

/// The bars of a `chatDock`, for a background at the top of its composer, which is as wide as the page there. They take no
/// room in it.
///
/// Without a geometry of their own: a bar that goes while the composer grows fades where it was, as the line of the dock
/// stays. In one, it would go up with the composer's edge, over the messages.
struct ChatDockBars<Bars: View>: View {
    let bars: Bars
    /// The height of the page over the keyboard.
    let page: CGFloat
    /// The composer's own.
    let composer: CGFloat
    /// With the space between them and the composer.
    let onHeight: (CGFloat) -> Void
    @State private var height: CGFloat = 0

    /// More than fits, also after the card of what waits has given way. They may come as near to the bar at the top as two
    /// of them are to each other.
    private var isAway: Bool { height > page - composer }

    var body: some View {
        bars
            // With the last bar gone it has no width: in the middle, the bar that fades would be half a page aside.
            .frame(maxWidth: .infinity, alignment: .leading)
            .onHeight { height = $0 }
            .onChange(of: isAway ? 0 : height) { onHeight($1 > 0 ? $1 + ChatDockHeights.spacing : 0) }
            // Behind the bar at the top of the page and over it is no place for them either.
            .opacity(isAway ? 0 : 1)
            .padding(.bottom, ChatDockHeights.spacing)
            // In one layout with the composer's height: measured and set after, they would leap.
            .hanging { composer in page - composer - ChatDockHeights.top }
    }
}

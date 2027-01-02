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
    func chatDock<Bars: View>(
        _ heights: Binding<ChatDockHeights>, @ViewBuilder bars: () -> Bars,
        @ViewBuilder composer: (ChatDockBars<Bars>) -> some View
    ) -> some View {
        safeAreaInset(edge: .bottom, spacing: 0) {
            Color.clear.frame(height: heights.wrappedValue.dock)
        }
        .overlay(alignment: .bottom) {
            composer(ChatDockBars(bars: bars()) { heights.wrappedValue.bars = $0 })
                .onHeight { heights.wrappedValue.composer = $0 }
                .frame(maxWidth: .infinity)
                .onGeometryChange(for: CGFloat.self) {
                    $0.frame(in: .global).maxY
                } action: {
                    heights.wrappedValue.bottom = $0
                }
                .hanging()
                .geometryGroup()
        }
    }

    /// Stands on the line it is put on, as tall as it is.
    fileprivate func hanging() -> some View {
        fixedSize(horizontal: false, vertical: true).frame(height: 0, alignment: .bottom)
    }
}

/// The bars of a `chatDock`, for a background at the top of its composer, which is as wide as the page there. They take no
/// room in it.
///
/// Without a geometry of their own: a bar that goes while the composer grows fades where it was, as the line of the dock
/// stays. In one, it would go up with the composer's edge, over the messages.
struct ChatDockBars<Bars: View>: View {
    let bars: Bars
    /// With the space between them and the composer.
    let onHeight: (CGFloat) -> Void

    var body: some View {
        bars
            // With the last bar gone it has no width: in the middle, the bar that fades would be half a page aside.
            .frame(maxWidth: .infinity, alignment: .leading)
            .onHeight { onHeight($0 > 0 ? $0 + ChatDockHeights.spacing : 0) }
            .padding(.bottom, ChatDockHeights.spacing)
            .hanging()
    }
}

import SwiftUI

extension View {
    /// What stands at the bottom of the chat: the composer, and the bars over it.
    ///
    /// Only the keyboard moves the composer, and only the composer moves the bars. Each hangs by its lower edge on a line
    /// that stays where it is as something comes, goes or grows, in a geometry of its own: an animation in there (a bar that
    /// fades in, the button that turns into Stop) has no part in the way up with the keyboard. In one stack under one
    /// animation, that one took the composer's way for its own as well: it went up on another curve than the keyboard, or
    /// jumped by the height of a bar. The room both take is given to the page apart from them.
    func chatDock(
        _ heights: Binding<ChatDockHeights>, @ViewBuilder bars: () -> some View, @ViewBuilder composer: () -> some View
    ) -> some View {
        safeAreaInset(edge: .bottom, spacing: 0) {
            Color.clear.frame(height: heights.wrappedValue.dock)
        }
        .overlay(alignment: .bottom) {
            composer()
                .onHeight { heights.wrappedValue.composer = $0 }
                .frame(maxWidth: .infinity)
                .overlay(alignment: .top) {
                    bars()
                        // With the last bar gone it has no width: in the middle, the bar that fades would be half a page aside.
                        .frame(maxWidth: .infinity, alignment: .leading)
                        .onHeight { heights.wrappedValue.bars = $0 > 0 ? $0 + ChatDockHeights.spacing : 0 }
                        .padding(.bottom, ChatDockHeights.spacing)
                        .hanging()
                }
                .onGeometryChange(for: CGFloat.self) {
                    $0.frame(in: .global).maxY
                } action: {
                    heights.wrappedValue.bottom = $0
                }
                .hanging()
        }
    }

    /// Stands on the line it is put on, as tall as it is, and moves as one with that line.
    private func hanging() -> some View {
        fixedSize(horizontal: false, vertical: true).frame(height: 0, alignment: .bottom).geometryGroup()
    }
}

import SwiftUI

/// How the system put the page up: over the whole screen, as `Info.plist` asks, or in the tall sheet a share extension
/// gets otherwise.
@MainActor
@Observable
final class SharePlace {
    var coversScreen = true
    /// The system's own transition is over: ours starts now, or the two would add up.
    var isReady = false
}

/// A card at the bottom of the screen, as high as what is in it, over the dimmed app that shares. The system's sheet for
/// a share extension has only its full height, so this one draws what a sheet has: a tap beside it, a pull down and the
/// cross all close it.
struct ShareCard<Content: View>: View {
    let title: String?
    let isReady: Bool
    /// It starts to leave.
    let onClosing: () -> Void
    let onClosed: () -> Void
    @ViewBuilder let content: Content

    @Environment(\.accessibilityReduceMotion) private var reduceMotion
    @State private var isLeaving = false
    @State private var room: CGFloat = 0
    @State private var cardHeight: CGFloat = 0
    @State private var contentHeight: CGFloat = 0
    @GestureState(resetTransaction: Transaction(animation: .snappy)) private var pull: CGFloat = 0

    private static var margin: CGFloat { 8 }
    private let shape = RoundedRectangle(cornerRadius: 44, style: .continuous)

    private var isUp: Bool { isReady && !isLeaving }

    /// Six tenths of the screen, and on a phone held sideways as much as there is.
    private var contentLimit: CGFloat {
        max(room * 0.6, min(340, room - 2 * Self.margin)) - ShareHeader.minHeight
    }

    private var scrolls: Bool { contentHeight > contentLimit }

    /// Out of sight, its shadow too, until the page is ready and once it is closed.
    private var offset: CGFloat {
        isUp || reduceMotion ? pull : cardHeight + 48
    }

    var body: some View {
        ZStack(alignment: .bottom) {
            Color.black.opacity(isUp ? 0.3 : 0)
                .contentShape(Rectangle())
                .onTapGesture(perform: close)
                .accessibilityHidden(true)
            card
                .frame(maxWidth: 480)
                .padding(Self.margin)
                .offset(y: offset)
                .opacity(isUp || !reduceMotion ? 1 : 0)
        }
        .onGeometryChange(for: CGFloat.self) {
            $0.size.height
        } action: {
            room = $0
        }
        .ignoresSafeArea()
        .animation(.snappy, value: isReady)
    }

    private var card: some View {
        VStack(spacing: 0) {
            ShareHeader(title: title, onClose: close)
                .overlay(alignment: .top) {
                    Capsule()
                        .fill(.tertiary)
                        .frame(width: 36, height: 5)
                        .padding(.top, 6)
                }
                .contentShape(Rectangle())
                .gesture(pullDown)
            ScrollView {
                content
                    .frame(maxWidth: .infinity)
                    // The home indicator's room.
                    .padding(.bottom, 34)
                    .onGeometryChange(for: CGFloat.self) {
                        $0.size.height
                    } action: {
                        contentHeight = $0
                    }
            }
            .frame(height: max(0, min(contentHeight, contentLimit)))
            .scrollDisabled(!scrolls)
            .animation(isUp ? .snappy : nil, value: contentHeight)
        }
        .background(Color(uiColor: .secondarySystemGroupedBackground))
        .clipShape(shape)
        .contentShape(shape)
        .shadow(color: .black.opacity(0.16), radius: 20, y: 8)
        // Pulled anywhere, unless its contents scroll: then by the header alone.
        .highPriorityGesture(pullDown, including: scrolls ? .subviews : .all)
        .onGeometryChange(for: CGFloat.self) {
            $0.size.height
        } action: {
            cardHeight = $0
        }
        .accessibilityElement(children: .contain)
        .accessibilityAddTraits(.isModal)
        .accessibilityAction(.escape, close)
    }

    /// Measured against the screen: the card itself moves with the finger.
    private var pullDown: some Gesture {
        DragGesture(minimumDistance: 10, coordinateSpace: .global)
            .updating($pull) { value, pull, _ in pull = max(0, value.translation.height) }
            .onEnded { value in
                if value.predictedEndTranslation.height > cardHeight / 2 { close() }
            }
    }

    private func close() {
        guard isUp else { return }
        onClosing()
        withAnimation(.snappy) {
            isLeaving = true
        } completion: {
            onClosed()
        }
    }
}

/// The page's title and the cross that closes it.
struct ShareHeader: View {
    static let minHeight: CGFloat = 64

    let title: String?
    let onClose: () -> Void

    var body: some View {
        ZStack {
            if let title {
                Text(title)
                    .font(GookoFont.bodySemibold)
                    .lineLimit(1)
                    .padding(.horizontal, 60)
                    .accessibilityAddTraits(.isHeader)
            }
            Button(action: onClose) {
                Image(icon: .crossLarge)
                    .font(GookoFont.metaMedium)
                    .foregroundStyle(Color(uiColor: .secondaryLabel))
                    .frame(width: 32, height: 32)
                    .background(Color(uiColor: .tertiarySystemFill), in: Circle())
                    .frame(width: 44, height: 44)
                    .contentShape(Rectangle())
            }
            .buttonStyle(.borderless)
            .accessibilityLabel(L10n.t("common.close"))
            .frame(maxWidth: .infinity, alignment: .trailing)
            .padding(.trailing, 10)
        }
        .padding(.top, 8)
        .frame(minHeight: Self.minHeight)
    }
}

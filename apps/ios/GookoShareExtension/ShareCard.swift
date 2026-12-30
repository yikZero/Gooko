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

/// A sheet as high as what is in it, over the app that shares. The sheet the system gives a share extension has only
/// its full height, so the page is clear and puts up one of its own: the system rounds it to fit the corners of each
/// screen, and closes it on a tap beside it or a pull down.
struct ShareCard<Content: View>: View {
    let title: String?
    let isReady: Bool
    /// It starts to leave, or did not after all.
    let onLeaving: (Bool) -> Void
    let onClosed: () -> Void
    @ViewBuilder let content: Content

    @State private var isUp = false
    @State private var contentHeight: CGFloat = 0
    @State private var homeIndicatorRoom: CGFloat = 0

    var body: some View {
        Color.clear
            .sheet(isPresented: $isUp, onDismiss: onClosed) {
                VStack(spacing: 0) {
                    ShareHeader(title: title) {
                        onLeaving(true)
                        isUp = false
                    }
                    ScrollView {
                        content
                            .frame(maxWidth: .infinity)
                            // The home indicator's room is enough by itself; a phone with a home button has none.
                            .padding(.bottom, max(0, 24 - homeIndicatorRoom))
                            .onGeometryChange(for: CGFloat.self) {
                                $0.size.height
                            } action: {
                                contentHeight = $0
                            }
                    }
                    .scrollBounceBehavior(.basedOnSize)
                }
                .background(LeavingObserver(onLeaving: onLeaving))
                .onGeometryChange(for: CGFloat.self) {
                    $0.safeAreaInsets.bottom
                } action: {
                    homeIndicatorRoom = $0
                }
                .presentationDetents([.height(ShareHeader.height + contentHeight)])
                .presentationDragIndicator(.visible)
                // On a phone held sideways too, where a sheet would fill the screen.
                .presentationCompactAdaptation(.none)
                // Not glass: the icons of the share sheet behind would show through as gray spots.
                .presentationBackground(Color(uiColor: .secondarySystemGroupedBackground))  // guard: solid-sheet
            }
            .onChange(of: isReady, initial: true) { if isReady { isUp = true } }
    }
}

/// Says that the sheet starts to leave, by a finger too, and that it came back when the finger let it: `onDismiss` comes
/// only once it is gone.
private struct LeavingObserver: UIViewControllerRepresentable {
    let onLeaving: (Bool) -> Void

    func makeUIViewController(context: Context) -> Controller { Controller() }

    func updateUIViewController(_ controller: Controller, context: Context) { controller.onLeaving = onLeaving }

    final class Controller: UIViewController {
        var onLeaving: (Bool) -> Void = { _ in }

        override func viewDidAppear(_ animated: Bool) {
            super.viewDidAppear(animated)
            onLeaving(false)
        }

        override func viewWillDisappear(_ animated: Bool) {
            super.viewWillDisappear(animated)
            onLeaving(true)
        }
    }
}

/// The page's title and the cross that closes it, on one line.
struct ShareHeader: View {
    static let height = margin + side + 12
    private static let margin: CGFloat = 16
    private static let side: CGFloat = 44

    let title: String?
    let onClose: () -> Void

    var body: some View {
        ZStack {
            if let title {
                Text(title)
                    .font(GookoFont.bodySemibold)
                    .lineLimit(1)
                    .padding(.horizontal, Self.margin + Self.side)
                    .accessibilityAddTraits(.isHeader)
            }
            Button(action: onClose) {
                Image(icon: .crossLarge)
                    .font(GookoFont.bodyMedium)
                    .frame(width: Self.side, height: Self.side)
                    .contentShape(Circle())
            }
            .buttonStyle(.plain)
            .glassEffect(.regular.interactive(), in: .circle)
            .accessibilityLabel(L10n.t("common.close"))
            .frame(maxWidth: .infinity, alignment: .trailing)
        }
        .frame(height: Self.side)
        .padding(.top, Self.margin)
        .padding(.horizontal, Self.margin)
        .frame(height: Self.height, alignment: .top)
        // One line of a fixed height, as the system's bars are.
        .dynamicTypeSize(...DynamicTypeSize.xxxLarge)
    }
}

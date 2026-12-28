import SwiftUI

/// The bottom of every page: Home and the inbox as an icon each in the middle, with nothing behind them but a gray pill
/// under the one that is open. While the pill moves, by a tap or under the finger, it is glass; under the icons, as over
/// them it would bend their lines. It reaches ahead and draws its end after it, and an icon is filled as far as the pill
/// has come over it.
///
/// The page changes only once the pill is there: to build a chat takes the time of several frames, and in the middle of
/// the pill's way those would be seen.
struct HomeBar: View {
    @Binding var tab: AppTab
    /// Something in the inbox has stopped on the person.
    let isWaiting: Bool
    /// The icon of the open one was tapped.
    let onReopen: () -> Void

    /// From the bar to the bottom of a screen without a home indicator; with one, how far the bar reaches into its room.
    static let edge: CGFloat = 8
    /// What a page keeps free above the system's room: the bar, and air over it.
    static func room(bottomInset: CGFloat) -> CGFloat {
        pill.height + 7 + (bottomInset > 0 ? -edge : edge)
    }

    private static let pill = CGSize(width: 66, height: 41)
    private static let gap: CGFloat = 20
    private static let step = pill.width + gap
    private static let touchRoom: CGFloat = 6
    /// Lifted this far from the bar, the finger lets go of it: nothing is switched, as with a button.
    private static let slack: CGFloat = 28
    /// How far the pill grows on each side when it is lifted.
    private static let lift: CGFloat = 5

    /// From the tap until the page changes.
    private static let travel = Duration.milliseconds(210)

    /// The tab the pill is under or on its way to; the page follows (`tab`).
    @State private var shown: AppTab
    @State private var place: HomeBarPill.Place
    @State private var isHeld = false
    @State private var pageChange: Task<Void, Never>?
    @GestureState private var isTouched = false
    @State private var switchTick = 0
    @Environment(\.accessibilityReduceMotion) private var reduceMotion

    init(tab: Binding<AppTab>, isWaiting: Bool, onReopen: @escaping () -> Void) {
        _tab = tab
        self.isWaiting = isWaiting
        self.onReopen = onReopen
        _shown = State(initialValue: tab.wrappedValue)
        _place = State(
            initialValue: HomeBarPill.Place(x: Self.x(of: tab.wrappedValue), isLifted: false, moves: .atOnce))
    }

    var body: some View {
        HStack(spacing: Self.gap) {
            ForEach(AppTab.allCases, id: \.self) { icon($0) }
        }
        .background {
            HomeBarPill(
                place: place, symbols: AppTab.allCases.map { ($0.symbol, $0.openSymbol) }, size: Self.pill,
                step: Self.step, lift: Self.lift)
        }
        // Taller than the pill for the finger.
        .padding(.vertical, Self.touchRoom)
        .contentShape(Rectangle())
        .gesture(
            DragGesture(minimumDistance: 0)
                .updating($isTouched) { _, state, _ in state = true }
                .onChanged { hold(at: $0.location, isSlide: abs($0.translation.width) > 8) }
                .onEnded {
                    if let target = Self.tab(at: $0.location) {
                        settle(on: target, isTap: abs($0.translation.width) <= 8)
                    } else {
                        settle(on: shown, isTap: false)
                    }
                }
        )
        .padding(.vertical, -Self.touchRoom)
        // The system took the touch, and the gesture will not end: the pill goes back to where it was.
        .onChange(of: isTouched) { _, isTouched in
            if !isTouched, isHeld { settle(on: shown, isTap: false) }
        }
        // Opened from elsewhere: a link, a notification.
        .onChange(of: tab) { _, tab in
            guard tab != shown else { return }
            pageChange?.cancel()
            shown = tab
            place = .init(x: Self.x(of: tab), isLifted: false, moves: reduceMotion ? .atOnce : .across)
        }
        .sensoryFeedback(.selection, trigger: switchTick)
        .accessibilityElement(children: .contain)
        .accessibilityAddTraits(.isTabBar)
        // Icons alone: they do not grow past the bar, and a long press names them at the largest text sizes.
        .dynamicTypeSize(...DynamicTypeSize.xxxLarge)
    }

    private func icon(_ item: AppTab) -> some View {
        let isOpen = item == shown
        // Drawn under it (`HomeBarPill`); here for its size, its dot and VoiceOver.
        return Image(systemName: item.symbol)
            .font(GookoFont.bodyMedium)
            .hidden()
            .overlay(alignment: .topTrailing) {
                if item == .inbox, !isOpen, isWaiting { AlertDot(tone: .waiting).offset(x: 6, y: -4) }
            }
            .frame(width: Self.pill.width, height: Self.pill.height)
            .accessibilityElement()
            .accessibilityLabel(item.title)
            .accessibilityValue(item == .inbox && isWaiting ? TaskText.zoneTitle(.waiting) : "")
            .accessibilityAddTraits(isOpen ? [.isButton, .isSelected] : .isButton)
            .accessibilityAction { settle(on: item, isTap: true) }
            .accessibilityShowsLargeContentViewer {
                Label(item.title, systemImage: item.symbol)
            }
    }

    private func hold(at point: CGPoint, isSlide: Bool) {
        guard !reduceMotion else { return }
        isHeld = true
        var x = place.x
        if Self.tab(at: point) == nil {
            x = Self.x(of: shown)
        } else if isSlide {
            x = min(max(0, point.x - Self.pill.width / 2), Self.x(of: AppTab.allCases.last ?? shown))
        }
        place = .init(x: x, isLifted: true, moves: .withFinger)
    }

    private func settle(on target: AppTab, isTap: Bool) {
        isHeld = false
        if target != shown {
            switchTick += 1
        } else if isTap, target == tab {
            onReopen()
        }
        shown = target
        pageChange?.cancel()
        let x = Self.x(of: target)
        guard !reduceMotion else {
            place = .init(x: x, isLifted: false, moves: .atOnce)
            tab = target
            return
        }
        place = .init(x: x, isLifted: false, moves: .across)
        guard target != tab else { return }
        pageChange = Task {
            try? await Task.sleep(for: Self.travel)
            if !Task.isCancelled { tab = target }
        }
    }

    private static func x(of tab: AppTab) -> CGFloat {
        CGFloat(AppTab.allCases.firstIndex(of: tab) ?? 0) * step
    }

    /// The one under a finger lifted at `point` of the bar; nil when it has left the bar.
    static func tab(at point: CGPoint) -> AppTab? {
        let bar = CGRect(
            x: 0, y: 0, width: x(of: AppTab.allCases.last ?? .home) + pill.width, height: pill.height + 2 * touchRoom)
        guard bar.insetBy(dx: -slack, dy: -slack).contains(point) else { return nil }
        let index = Int(((point.x - pill.width / 2) / step).rounded())
        return AppTab.allCases[min(max(0, index), AppTab.allCases.count - 1)]
    }
}

extension AppTab {
    fileprivate var title: String {
        switch self {
        case .home: L10n.t("tab.home")
        case .inbox: L10n.t("home.inbox")
        }
    }

    fileprivate var symbol: String {
        switch self {
        case .home: "house"
        case .inbox: "tray"
        }
    }

    fileprivate var openSymbol: String { symbol + ".fill" }
}

/// The page's own ground under the bar, so what scrolls by fades out before it reaches the icons.
struct HomeBarGround: View {
    /// A chat's ground is not quite the lists' black in the dark.
    let isChat: Bool
    let height: CGFloat

    var body: some View {
        let ground = Color(uiColor: isChat ? ChatPalette.canvasBackground : .systemBackground)
        VStack(spacing: 0) {
            Spacer(minLength: 0)
            LinearGradient(
                stops: [
                    .init(color: ground.opacity(0), location: 0), .init(color: ground.opacity(0.94), location: 0.4),
                ],
                startPoint: .top, endPoint: .bottom
            )
            .frame(height: height)
        }
        .ignoresSafeArea()
        .allowsHitTesting(false)
        .accessibilityHidden(true)
    }
}

/// Keeps the bar's room free on every page, from inside a tab: it makes the safe area of the tabs larger, as the system's
/// tab bar does. SwiftUI's `safeAreaInset` would not do, the keyboard then stands on that room instead of covering it.
struct HomeBarRoom: UIViewControllerRepresentable {
    let bottomInset: CGFloat

    func makeUIViewController(context: Context) -> RoomController { RoomController() }

    func updateUIViewController(_ controller: RoomController, context: Context) {
        controller.room = HomeBar.room(bottomInset: bottomInset)
    }

    final class RoomController: UIViewController {
        var room: CGFloat = 0 { didSet { apply() } }

        override func didMove(toParent parent: UIViewController?) {
            super.didMove(toParent: parent)
            apply()
        }

        override func viewIsAppearing(_ animated: Bool) {
            super.viewIsAppearing(animated)
            apply()
        }

        private func apply() {
            guard let tabBarController, tabBarController.additionalSafeAreaInsets.bottom != room else { return }
            tabBarController.additionalSafeAreaInsets.bottom = room
        }
    }
}

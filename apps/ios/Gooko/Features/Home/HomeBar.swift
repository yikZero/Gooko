import SwiftUI

/// The bottom of every page: the assistants and the tasks as an icon each in the middle, with nothing behind them but a gray pill
/// under the one that is open. While the pill moves, by a tap or under the finger, it is glass; under the icons, as over
/// them it would bend their lines. It reaches ahead and draws its end after it, and an icon is filled as far as the pill
/// has come over it.
///
/// The page changes only once the pill is there: to build a chat takes the time of several frames, and in the middle of
/// the pill's way those would be seen.
struct HomeBar: View {
    @Binding var tab: AppTab
    /// What asks for the person behind an icon (`AppTab.asks`): a dot beside it.
    let asks: [AppTab: AlertTone]
    /// Counts what was opened from elsewhere (a link, a notification): the page a tap was on its way to stays away.
    let opened: Int
    /// The icon of the open one was tapped.
    let onReopen: () -> Void
    /// What a long press on the assistants' icon opens.
    let assistantMenu: (() -> UIMenu)?

    /// From the bar to the bottom of a screen without a home indicator; with one, how far the bar reaches into its room.
    static let edge: CGFloat = 8
    /// What a page keeps free above the system's room: the bar, and air over it.
    static func room(bottomInset: CGFloat) -> CGFloat {
        pill.height + 7 + (bottomInset > 0 ? -edge : edge)
    }

    private static let pill = CGSize(width: 66, height: 40)
    private static let gap: CGFloat = 20
    /// The icons are 18 to 21 pt, as in the bars of other apps. They grow with the text as far as the pill has room.
    @ScaledMetric(relativeTo: .body) private var iconSize: CGFloat = 21
    private static let largestIcon: CGFloat = 28
    private static let step = pill.width + gap
    private static let touchRoom: CGFloat = 6
    /// Lifted this far from the bar, the finger lets go of it: nothing is switched, as with a button.
    private static let slack: CGFloat = 28

    /// From the tap until the page changes.
    private static let travel = Duration.milliseconds(210)

    /// The tab the pill is under or on its way to; the page follows (`tab`).
    @State private var shown: AppTab
    @State private var pageChange: Task<Void, Never>?
    @State private var switchTick = 0
    @Environment(\.accessibilityReduceMotion) private var reduceMotion

    init(
        tab: Binding<AppTab>, asks: [AppTab: AlertTone], opened: Int, onReopen: @escaping () -> Void,
        assistantMenu: (() -> UIMenu)?
    ) {
        _tab = tab
        self.asks = asks
        self.opened = opened
        self.onReopen = onReopen
        self.assistantMenu = assistantMenu
        _shown = State(initialValue: tab.wrappedValue)
    }

    var body: some View {
        HStack(spacing: Self.gap) {
            ForEach(AppTab.allCases, id: \.self) { icon($0) }
        }
        .allowsHitTesting(false)
        .background {
            HomeBarLens(
                symbols: AppTab.allCases.map { ($0.title, $0.icon(isOpen: false), $0.icon(isOpen: true)) },
                selected: AppTab.allCases.firstIndex(of: shown) ?? 0, pill: Self.pill, step: Self.step,
                iconSize: min(iconSize, Self.largestIcon),
                touchRoom: Self.touchRoom, slack: Self.slack,
                onPick: { pick(AppTab.allCases[$0], isTap: $1) },
                menu: { AppTab.allCases[$0] == .assistants ? assistantMenu : nil })
        }
        .onChange(of: tab) { follow() }
        .onChange(of: opened) { follow() }
        .sensoryFeedback(.selection, trigger: switchTick)
        .accessibilityElement(children: .contain)
        .accessibilityAddTraits(.isTabBar)
        // Icons alone: they do not grow past the bar, and a long press names them at the largest text sizes.
        .dynamicTypeSize(...DynamicTypeSize.xxxLarge)
    }

    private func icon(_ item: AppTab) -> some View {
        let isOpen = item == shown
        // Drawn under it (`HomeBarLens`); here for its size, its dot and VoiceOver.
        return Image(icon: item.icon(isOpen: false))
            .font(.system(size: min(iconSize, Self.largestIcon), weight: .medium))  // guard: fixed-icon
            .hidden()
            .overlay(alignment: .topTrailing) {
                if let tone = asks[item] { AlertDot(tone: tone).offset(x: 6, y: -4) }
            }
            .frame(width: Self.pill.width, height: Self.pill.height)
            .accessibilityElement()
            .accessibilityLabel(item.title)
            .accessibilityValue(spoken(asks[item]))
            .accessibilityAddTraits(isOpen ? [.isButton, .isSelected] : .isButton)
            .accessibilityAction { pick(item) }
    }

    /// What an icon's dot says.
    private func spoken(_ tone: AlertTone?) -> String {
        switch tone {
        case .waiting: TaskText.zoneTitle(.waiting)
        case .new: TaskText.zoneTitle(.news)
        default: ""
        }
    }

    private func follow() {
        guard tab != shown else { return }
        pageChange?.cancel()
        shown = tab
    }

    private func pick(_ target: AppTab, isTap: Bool = true) {
        if target != shown {
            switchTick += 1
        } else if target == tab, isTap {
            onReopen()
        }
        guard target != shown else { return }  // there, or on its way there
        shown = target
        pageChange?.cancel()
        guard target != tab else { return }
        pageChange = Task {
            if !reduceMotion { try? await Task.sleep(for: Self.travel) }
            if !Task.isCancelled { tab = target }
        }
    }
}

extension AppTab {
    fileprivate var title: String {
        switch self {
        case .assistants: L10n.t("home.section.assistants")
        case .tasks: L10n.t("tasks.title")
        }
    }

    fileprivate func icon(isOpen: Bool) -> AppIcon {
        switch self {
        case .assistants: isOpen ? .gookoFaceFill : .gookoFace
        case .tasks: isOpen ? .inboxFill : .inbox
        }
    }
}

/// The page's own ground under the bar, so what scrolls by fades out before it reaches the icons.
struct HomeBarGround: View {
    /// A chat's ground is not quite the lists' black in the dark.
    let isChat: Bool
    /// The room the bar takes, from the bottom of the screen.
    let height: CGFloat

    /// Over that room, where a list's rows fade out. A chat's composer stands there, and has its own (`ChatEdgeBlurView`).
    private var fade: CGFloat { isChat ? 0 : 14 }

    var body: some View {
        let ground = Color(uiColor: isChat ? ChatPalette.canvasBackground : .systemBackground)
        VStack(spacing: 0) {
            Spacer(minLength: 0)
            LinearGradient(
                stops: [
                    .init(color: ground.opacity(0), location: 0),
                    .init(color: ground, location: (fade + 7) / (height + fade)),
                ],
                startPoint: .top, endPoint: .bottom
            )
            .frame(height: height + fade)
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

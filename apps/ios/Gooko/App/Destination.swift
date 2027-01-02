import SwiftUI
import UIKit

/// Where something other than a row of the page on screen leads: a notification, a link, Siri, Handoff, a share, a
/// mention. Which page that is, is for the home screen to say (`RootTabsView.show`).
enum Destination: Equatable {
    case conversation(String)
    /// To write in it: something was put in its input box.
    case composer(of: String)
    /// From the chat on screen, so that Back returns to it.
    case mention(String)
    case inbox
    /// The sheet of a new task, over whatever page is on screen.
    case newTask
}

extension AppState {
    /// The one way to another conversation, and to the sheet of a new task: whatever is open over the pages is put away
    /// first (`goesToDestination`). The last one asked for counts.
    func go(to destination: Destination) {
        if destination != .newTask { pendingNewTask = nil }
        self.destination = destination
        asks += 1
    }

    /// To what a notification is about.
    func go(toNotified id: String) { go(to: id == InboxNotice.id ? .inbox : .conversation(id)) }
}

extension View {
    /// Goes to `AppState.destination`: puts away what lies over the pages, whoever opened it, and has `show` change the page.
    /// What cannot be put away now is waited for. `isShown`: it is in sight as it is, in the one sheet that is open.
    func goesToDestination(
        _ appState: AppState, isShown: @escaping (Destination) -> Bool,
        show: @escaping (_ destination: Destination, _ wasCovered: Bool) -> Void
    ) -> some View {
        modifier(GoesToDestination(appState: appState, isShown: isShown, show: show))
    }

    /// While a sheet sends something, nothing puts it away: it is the one place that would say why that failed. It closes
    /// itself, or may be closed, once the request went through. What was `refused` is read and put away by the person.
    func staysInSheet(while isBusy: Bool, refused: Bool) -> some View {
        modifier(StaysInSheet(state: .init(isBusy: isBusy, isRefused: refused)))
    }
}

private struct GoesToDestination: ViewModifier {
    let appState: AppState
    let isShown: (Destination) -> Bool
    let show: (_ destination: Destination, _ wasCovered: Bool) -> Void
    @State private var place = WindowFinder.Place()
    @State private var sheets = BusySheets()

    func body(content: Content) -> some View {
        content
            .environment(sheets)
            .background { WindowFinder(place: place) }
            // At a launch it is there with the first frame.
            .onChange(of: appState.asks, initial: true) {
                sheets.forgetRefusals()
                go()
            }
            .onChange(of: sheets.hold) { go() }
            .onReceive(NotificationCenter.default.publisher(for: UIScene.didActivateNotification)) { _ in go() }
    }

    /// Does nothing while something holds what lies over the pages, and is called again when that is over.
    private func go() {
        guard let destination = appState.destination else { return }
        var wasCovered = false
        if let window = place.window, let lowest = window.layers.first {
            if isShown(destination), window.layers.count == 1, !lowest.isBeingDismissed {
                appState.destination = nil
                return show(destination, false)
            }
            // The system asks something, such as whether the app may use the photos.
            guard window.windowScene?.activationState == .foregroundActive, !sheets.hold else { return }
            if let moving = window.movingLayers { return go(after: moving) }
            if !lowest.isBeingDismissed {
                window.rootViewController?.dismiss(animated: true)
                wasCovered = true
            }
            // A sheet comes up once there is none. UIKit refuses it before that.
            if destination == .newTask, let leaving = lowest.transitionCoordinator { return go(after: leaving) }
        }
        appState.destination = nil
        // A file on its way for the page that is left is not to open over this one.
        HostFileOpener.shared.cancel()
        // Under what slides away, and not after it: that uncovers the page asked for, and a page that is left brings up
        // nothing of its own once it is uncovered.
        show(destination, wasCovered)
    }

    private func go(after transition: any UIViewControllerTransitionCoordinator) {
        // Not in the completion itself: until that has returned, what was moving still counts as moving.
        transition.animate(alongsideTransition: nil) { _ in Task { go() } }
    }
}

/// The sheets that are not to be put away for now (`staysInSheet`).
@MainActor
@Observable
private final class BusySheets {
    private var busy: Set<UUID> = []
    private var refused: Set<UUID> = []

    var hold: Bool { !busy.isEmpty || !refused.isEmpty }

    func tell(_ sheet: UUID, _ state: StaysInSheet.State) {
        let wasBusy = busy.remove(sheet) != nil
        if state.isBusy { busy.insert(sheet) }
        if !state.isRefused || state.isBusy {
            refused.remove(sheet)
        } else if wasBusy {
            refused.insert(sheet)
        }
    }

    func close(_ sheet: UUID) {
        busy.remove(sheet)
        refused.remove(sheet)
    }

    /// The person saw them, and then asked for something else.
    func forgetRefusals() { refused = [] }
}

private struct StaysInSheet: ViewModifier {
    struct State: Equatable {
        let isBusy: Bool
        let isRefused: Bool
    }

    let state: State
    @SwiftUI.State private var id = UUID()
    /// None in the pairing screens, where no destination is gone to.
    @Environment(BusySheets.self) private var sheets: BusySheets?

    func body(content: Content) -> some View {
        content
            .interactiveDismissDisabled(state.isBusy)
            .onChange(of: state) { _, state in sheets?.tell(id, state) }
            .onDisappear { sheets?.close(id) }
    }
}

/// The window a page of SwiftUI is in.
private struct WindowFinder: UIViewRepresentable {
    @MainActor
    final class Place {
        weak var view: UIView?
        var window: UIWindow? { view?.window }
    }

    let place: Place

    func makeUIView(context _: Context) -> UIView {
        let view = UIView()
        view.isUserInteractionEnabled = false
        place.view = view
        return view
    }

    func updateUIView(_: UIView, context _: Context) {}
}

extension UIWindow {
    /// Everything presented over the app's pages (sheets, the viewers, alerts, the system's share sheet and pickers), by
    /// SwiftUI or by UIKit, the lowest first. Dismissed, the SwiftUI view that opened a sheet is told that it is gone.
    fileprivate var layers: [UIViewController] {
        rootViewController.map { Array(sequence(first: $0, next: \.presentedViewController).dropFirst()) } ?? []
    }

    /// One is on its way up, or under a finger that may let it go: UIKit puts nothing away meanwhile. Not when all of them
    /// are going already.
    fileprivate var movingLayers: (any UIViewControllerTransitionCoordinator)? {
        let moving = layers.first { $0.isBeingPresented || $0.isBeingDismissed }?.transitionCoordinator
        guard let moving, layers[0].isBeingDismissed, !moving.isInteractive, !moving.isCancelled else { return moving }
        return nil
    }
}

import SwiftUI

extension View {
    /// Loads what a screen shows from the host: when it appears, and again each time the connection is back or `key`
    /// changes. The connection lost, what is shown stays: only a screen with nothing to show asks then, and says why.
    /// `load` reports its own failure.
    func loads(
        _ appState: AppState, key: String? = nil, isLoaded: Bool, _ load: @escaping @MainActor () async -> Void
    ) -> some View {
        modifier(ScreenLoad(appState: appState, key: key, isLoaded: isLoaded, load: load))
    }
}

/// What a screen says went wrong. Why a change was not made stays until the person does something else: a load that
/// works, as when the connection comes back by itself, takes away only that the one before it did not.
struct ScreenProblem {
    private var load: String?
    private var change: String?

    var text: String? { change ?? load }

    mutating func loaded() { load = nil }
    mutating func loadFailed(_ error: any Error) { if let text = error.textUnlessCancelled { load = text } }
    mutating func changeFailed(_ text: String?) { if let text { change = text } }
    /// The person changes something, or asks for the screen again.
    mutating func startOver() {
        load = nil
        change = nil
    }
}

private struct ScreenLoad: ViewModifier {
    let appState: AppState
    let key: String?
    let isLoaded: Bool
    let load: @MainActor () async -> Void

    private struct Reason: Equatable {
        let key: String?
        let isConnected: Bool
    }

    func body(content: Content) -> some View {
        let isConnected = appState.connectionStatus == .connected
        content.task(id: Reason(key: key, isConnected: isConnected)) {
            if isConnected || !isLoaded { await load() }
        }
    }
}

/// In a list, in place of what did not load: says so, and a tap asks again.
struct LoadRetryRow: View {
    let onRetry: () -> Void

    var body: some View {
        Button(action: onRetry) {
            HStack(spacing: 8) {
                Text(L10n.t("common.loadFailed")).foregroundStyle(.muted)
                Text(L10n.t("common.retry"))
            }
            .font(GookoFont.body)
            .frame(maxWidth: .infinity, minHeight: 44)
            .contentShape(Rectangle())
        }
        .buttonStyle(.pressable)
    }
}

/// In a list, while there is nothing to show yet.
struct LoadingRow: View {
    var body: some View {
        HStack(spacing: 8) {
            ProgressView().controlSize(.small)
            Text(L10n.t("common.loading"))
                .font(GookoFont.body)
                .foregroundStyle(.muted)
        }
        .frame(minHeight: 24)
    }
}

/// In place of a list with nothing in it, while one types what to look for. What the last answer left there stays until the
/// next one is here: gone with every letter, it would flicker. A spinner shows only for what takes a while: most answers
/// are there before it would be seen.
struct NothingFound<Asked: Equatable, Words: View>: View {
    /// What is looked for now: each letter has the whole while again.
    let asked: Asked
    /// What the last answer was to; nil when that was something else altogether, or there was none.
    let answered: Asked?
    @ViewBuilder let words: (Asked) -> Words
    @State private var isLate = false

    private struct Wait: Equatable {
        let asked: Asked
        let isOver: Bool
    }

    var body: some View {
        // Told from the two, not handed in: a flag that is set a moment after `asked` changes the wait twice in one frame,
        // and SwiftUI starts no task for the second.
        let isOver = asked == answered
        ZStack {
            if let answered, isOver || !isLate {
                words(answered)
            } else {
                ProgressView().opacity(isLate ? 1 : 0)
            }
        }
        .task(id: Wait(asked: asked, isOver: isOver)) {
            guard !isOver else {
                isLate = false
                return
            }
            guard (try? await Task.sleep(for: .milliseconds(300))) != nil else { return }
            isLate = true
        }
    }
}

/// Under a group: what its rows leave out.
struct HintText: View {
    let text: Text

    init(_ words: String) { text = Text(words) }
    /// With an icon among the words.
    init(_ text: Text) { self.text = text }

    var body: some View {
        text
            .font(GookoFont.metaDigits)
            .foregroundStyle(.muted)
    }
}

/// Why something did not work, where the person is looking: in ink, as it is no danger.
struct ProblemText: View {
    let text: String
    /// Set where asking again may help.
    let onRetry: (() -> Void)?

    init(_ text: String, onRetry: (() -> Void)? = nil) {
        self.text = text
        self.onRetry = onRetry
    }

    var body: some View {
        if let onRetry {
            VStack(alignment: .leading, spacing: 8) {
                words
                PillButton(title: L10n.t("common.retry"), icon: .arrowRotateClockwise, action: onRetry)
            }
        } else {
            words
        }
    }

    private var words: some View {
        Text(text)
            .font(GookoFont.meta)
            .foregroundStyle(Color.primary)
    }
}

/// In place of a list with nothing in it.
extension ContentUnavailableView where Label == SwiftUI.Label<Text, Image>, Description == Text?, Actions == EmptyView {
    init(_ title: String, icon: AppIcon, description: Text? = nil) {
        self.init {
            Label(title, icon: icon)
        } description: {
            description?.foregroundStyle(.muted)
        }
    }
}

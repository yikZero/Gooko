import SwiftUI

/// What waits to be started (`ToStartView`): what the person asked to have noted, or what a scheduled task or an
/// assistant noticed. Starting it opens the conversation it becomes; a suggestion is turned down with a reason, a note is
/// only taken off.
struct SuggestionsSection: View {
    let title: String
    let suggestions: [SuggestionInfo]
    let appState: AppState
    let desk: TaskDesk
    let onDetail: (SuggestionInfo) -> Void
    let onOpen: (HomeRoute) -> Void

    var body: some View {
        let isConnected = appState.connectionStatus == .connected
        Section {
            ForEach(suggestions) { suggestion in
                Button {
                    onDetail(suggestion)
                } label: {
                    SuggestionRow(
                        suggestion: suggestion,
                        who: appState.filedUnder(project: suggestion.project, list: suggestion.list))
                }
                .dimmed(whileWaiting: suggestion.id, on: desk)
                .gookoLinedRow()
                // Not by a swipe all the way: it starts work.
                .swipeActions(edge: .trailing, allowsFullSwipe: false) {
                    if isConnected { startButton(suggestion).tint(.gray) }
                }
                .contextMenu {
                    if isConnected {
                        startButton(suggestion)
                        Divider()
                        SuggestionAnswers(suggestion: suggestion) { desk.request(appState, .suggestionsDismiss, $0) }
                    }
                }
            }
        } header: {
            gookoListHeader(title)
        }
        .listSectionSeparator(.hidden)
    }

    private func startButton(_ suggestion: SuggestionInfo) -> some View {
        Button {
            desk.start(appState, suggestion, onOpen: onOpen)
        } label: {
            Label(L10n.t("tasks.startAction"), icon: .play)
        }
    }
}

/// How a person says no, as the server takes it: why, for a suggestion; what they asked to note is only taken off.
struct SuggestionAnswers: View {
    let suggestion: SuggestionInfo
    let dismiss: ([String: JSONValue]) -> Void

    var body: some View {
        if suggestion.asked == true {
            Button(role: .destructive) {
                dismiss(["id": .string(suggestion.id)])
            } label: {
                Label(L10n.t("tasks.remove"), icon: .circleMinus)
            }
        } else {
            answer("irrelevant", L10n.t("tasks.suggestion.irrelevant"))
            answer("handled", L10n.t("tasks.suggestion.handled"))
            answer("later", L10n.t("tasks.suggestion.later"))
        }
    }

    private func answer(_ reason: String, _ word: String) -> some View {
        Button(word) { dismiss(["id": .string(suggestion.id), "reason": .string(reason)]) }
    }
}

/// A suggestion in the list, set like a task's row: its title, then why now, failing that what was seen, or its project
/// (or whose list it would go on). The whole of it is in its card.
struct SuggestionRow: View {
    let suggestion: SuggestionInfo
    var who: String?

    var body: some View {
        let second = [suggestion.why, suggestion.noticed, who].compactMap { $0 }.first { !$0.isEmpty } ?? ""
        HStack(alignment: .firstTextBaseline, spacing: GookoList.markGap) {
            ListRowMark(mark: nil)
            ListRowText(title: suggestion.title, line: second)
        }
        .frame(maxWidth: .infinity, alignment: .leading)
        .contentShape(Rectangle())
    }
}

/// The card of what waits to be started: why now, what was noticed, how it would go, where it was seen; the button that
/// starts it, and how to say no.
struct SuggestionDetailSheet: View {
    @Bindable var appState: AppState
    /// The suggestion as it was when the sheet opened; shown as it is now while it still waits.
    let opened: SuggestionInfo
    /// Started: on to the conversation it became.
    let onOpen: (HomeRoute) -> Void
    @Environment(\.dismiss) private var dismiss
    @Environment(\.openURL) private var openURL
    /// What is under way: its button turns.
    @State private var sending: RpcMethod?
    @State private var errorText: String?
    private var busy: Bool { sending != nil }

    var body: some View {
        let suggestion = appState.suggestions.first { $0.id == opened.id } ?? opened
        let isConnected = appState.connectionStatus == .connected
        NavigationStack {
            ScrollView {
                VStack(alignment: .leading, spacing: 14) {
                    VStack(alignment: .leading, spacing: 3) {
                        Text(suggestion.title).font(GookoFont.bodySemibold)
                        if let filed = appState.filedUnder(project: suggestion.project, list: suggestion.list) {
                            Text(filed).font(GookoFont.secondary).foregroundStyle(.muted)
                        }
                    }
                    // Why now leads, under the title, with no heading of its own.
                    if let why = suggestion.why, !why.isEmpty {
                        Text(why).font(GookoFont.body)
                    }
                    part(L10n.t("tasks.suggestion.noticed"), suggestion.noticed)
                    part(L10n.t("tasks.suggestion.plan"), suggestion.plan)
                    if let link = suggestion.sourceLink, let url = TaskText.webLink(link) {
                        VStack(alignment: .leading, spacing: 0) {
                            gookoSectionHeader(L10n.t("tasks.suggestion.source"))
                            Button {
                                openURL(url)
                            } label: {
                                // The arrow says it opens outside the app (the accent color here is the text's own).
                                HStack(alignment: .firstTextBaseline, spacing: 4) {
                                    Text(suggestion.sourceLabel ?? link).font(GookoFont.secondary)
                                        .multilineTextAlignment(.leading)
                                    Image(icon: .arrowUpRight).font(GookoFont.badgeSemibold).foregroundStyle(
                                        .muted
                                    )
                                }
                                .frame(maxWidth: .infinity, minHeight: 44, alignment: .leading)
                                .contentShape(Rectangle())
                            }
                        }
                    }
                    // A refusal is said here, where the person is looking.
                    if let errorText {
                        ProblemText(errorText)
                    }
                    Group {
                        if suggestion.asked == true {
                            Button {
                                send(.suggestionsDismiss, ["id": .string(opened.id)])
                            } label: {
                                SheetButtonLabel(title: L10n.t("tasks.remove"), busy: sending == .suggestionsDismiss)
                            }
                            .buttonStyle(.glass)
                        } else {
                            Menu {
                                SuggestionAnswers(suggestion: suggestion) { send(.suggestionsDismiss, $0) }
                            } label: {
                                SheetButtonLabel(
                                    title: L10n.t("tasks.suggestion.dismiss"), busy: sending == .suggestionsDismiss)
                            }
                            .buttonStyle(.glass)
                        }
                    }
                    .disabled(!isConnected || busy)
                    // Its edge is in line with the cross, not its words.
                    .padding(.leading, PageMetrics.sheetBlockMargin - PageMetrics.sheetMargin)
                }
                .frame(maxWidth: .infinity, alignment: .leading)
                .padding(.horizontal, PageMetrics.sheetMargin)
                .padding(.top, 8)
                .padding(.bottom, 24)
            }
            .scrollBounceBehavior(.basedOnSize)
            .sheetGround()
            .navigationTitle(L10n.t(suggestion.asked == true ? "tasks.section.asked" : "tasks.section.suggestions"))
            .navigationBarTitleDisplayMode(.inline)
            .sheetClose(busy: busy, refused: errorText != nil) { dismiss() }
            .toolbar {
                ToolbarItem(placement: .confirmationAction) {
                    ConfirmButton(title: L10n.t("tasks.startAction"), busy: sending == .suggestionsAccept) {
                        send(.suggestionsAccept, ["id": .string(opened.id)])
                    }
                    .disabled(!isConnected || busy)
                }
            }
        }
        .presentationDetents([.medium, .large])
        // Answered elsewhere, taken back or past its time: nothing left to answer.
        .onChange(of: appState.suggestions.contains { $0.id == opened.id }) { _, waiting in
            if !waiting && !busy { dismiss() }
        }
    }

    @ViewBuilder
    private func part(_ label: String, _ text: String?) -> some View {
        if let text, !text.isEmpty {
            VStack(alignment: .leading, spacing: 2) {
                gookoSectionHeader(label)
                Text(text).font(GookoFont.body)
            }
        }
    }

    private func send(_ method: RpcMethod, _ params: [String: JSONValue]) {
        guard !busy else { return }
        sending = method
        errorText = nil
        Task {
            defer { sending = nil }
            do {
                let answer = try await appState.request(method: method, params: params, timeout: .seconds(45))
                dismiss()
                if let id = answer?["conversationId"]?.stringValue { onOpen(.conversation(id, title: opened.title)) }
            } catch {
                errorText = error.textUnlessCancelled
            }
        }
    }
}

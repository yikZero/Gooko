import SwiftUI

/// What a search page is opened with (`HomeRoute.search`): nothing, or the words and the one kind to show all of.
struct HomeSearch: Hashable {
    var query = ""
    var kind: HomeSearchKind?
}

/// Search, a page of Home: what was open last while nothing is typed, then everything the host found, by kind
/// (`HomeSearch.swift`).
struct SearchView: View {
    @Bindable var appState: AppState
    let search: HomeSearch

    @State private var searchText: String
    @State private var response: SearchResponse = .empty
    @State private var offline = false
    /// The words `response` is the answer to.
    @State private var answered: String?
    @FocusState private var isTyping: Bool
    @State private var hasAppeared = false

    init(appState: AppState, search: HomeSearch) {
        self.appState = appState
        self.search = search
        _searchText = State(initialValue: search.query)
    }

    private var query: String {
        searchText.trimmingCharacters(in: .whitespacesAndNewlines)
    }

    var body: some View {
        let groups = HomeSearchKind.groups(response, only: search.kind)
        List {
            if query.isEmpty {
                recentSection
            } else {
                if let note {
                    Text(note)
                        .font(GookoFont.metaDigits)
                        .foregroundStyle(.muted)
                        .gookoListRow()
                }
                HomeSearchResults(appState: appState, query: query, groups: groups)
            }
        }
        .gookoList()
        .scrollDismissesKeyboard(.interactively)
        .overlay { emptyState(nothingFound: groups.isEmpty) }
        .navigationTitle(search.kind?.title ?? L10n.t("common.search"))
        .navigationBarTitleDisplayMode(.inline)
        .searchable(
            text: $searchText, placement: .navigationBarDrawer(displayMode: .always), prompt: L10n.t("common.search")
        )
        .searchFocused($isTyping)
        .onAppear {
            // Ready to type, but not again on the way back from a result.
            if !hasAppeared, query.isEmpty { isTyping = true }
            hasAppeared = true
        }
        // A reconnect asks the host again.
        .task(id: "\(query)|\(appState.connectionStatus == .connected)") { await find() }
    }

    private func find() async {
        guard !query.isEmpty else {
            response = .empty
            offline = false
            answered = nil
            return
        }
        // The connection is back: what this phone alone did not have is no answer any more.
        if offline, answered == query { answered = nil }
        try? await Task.sleep(for: .milliseconds(160))
        guard !Task.isCancelled else { return }
        let result = await appState.search(
            query: query,
            scope: "all",
            kinds: search.kind?.hostKinds ?? HomeSearchKind.allHostKinds,
            includeArchived: true,
            // A page of one kind has all of it: as many as the host gives.
            limit: search.kind == nil ? 30 : 200
        )
        guard !Task.isCancelled else { return }
        response = result.response
        offline = result.offline
        answered = query
    }

    @ViewBuilder
    private var recentSection: some View {
        let recent = HomeSearchResults.recent(appState.conversations)
        if !recent.isEmpty {
            Section {
                ForEach(recent) { conversation in
                    NavigationLink(value: HomeRoute.conversation(conversation.id, title: conversation.title)) {
                        Text(conversation.title)
                            .font(GookoFont.body)
                            .foregroundStyle(.primary)
                            .lineLimit(1)
                    }
                    .gookoListRow()
                }
            } header: {
                gookoListHeader(L10n.t("common.recent"))
            }
            .listSectionSeparator(.hidden)
        }
    }

    /// Why there may be less here than there is.
    private var note: String? {
        if offline { return L10n.t("common.offline") }
        return response.indexing.map { L10n.t("search.indexing", $0.done, $0.total) }
    }

    @ViewBuilder
    private func emptyState(nothingFound: Bool) -> some View {
        if !query.isEmpty, nothingFound {
            NothingFound(asked: query, answered: answered) {
                ContentUnavailableView.search(text: $0)
            }
        }
    }
}

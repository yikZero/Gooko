import SwiftUI

/// The kinds of things a search finds, in the order their groups show.
enum HomeSearchKind: String, CaseIterable, Identifiable {
    case tasks, assistants, messages, work, links, files

    var id: String { rawValue }

    var title: String {
        switch self {
        case .tasks: L10n.t("tasks.title")
        case .assistants: L10n.t("home.section.assistants")
        case .messages: L10n.t("common.messages")
        case .work: L10n.t("search.kind.work")
        case .links: L10n.t("common.links")
        case .files: L10n.t("common.files")
        }
    }

    /// What the host calls it (`src/search.ts`).
    var hostKinds: [String] {
        switch self {
        case .tasks, .assistants: ["conversation"]
        case .messages: ["message"]
        case .work: ["pr", "ticket"]
        case .links: ["link"]
        case .files: ["file"]
        }
    }

    static var allHostKinds: [String] {
        allCases.filter { $0 != .assistants }.flatMap(\.hostKinds)
    }

    /// How many of a kind show beside the others.
    static let shownPerKind = 3

    struct Group: Identifiable, Equatable {
        let kind: HomeSearchKind
        let hits: [HomeSearchHit]
        /// There are more of them than shown.
        let hasMore: Bool
        var id: String { kind.id }
    }

    /// What was found, by kind: the first few of each, or all of the one asked for.
    static func groups(_ response: SearchResponse, only: HomeSearchKind? = nil) -> [Group] {
        (only.map { [$0] } ?? allCases).compactMap { kind in
            let hits = kind.hits(response)
            guard !hits.isEmpty else { return nil }
            let shown = only == nil ? Array(hits.prefix(shownPerKind)) : hits
            return Group(kind: kind, hits: shown, hasMore: shown.count < hits.count)
        }
    }

    private func hits(_ response: SearchResponse) -> [HomeSearchHit] {
        switch self {
        case .tasks: response.conversations.filter { $0.kind == "session" }.map(HomeSearchHit.conversation)
        case .assistants: response.conversations.filter { $0.kind != "session" }.map(HomeSearchHit.conversation)
        case .messages: response.messages.map(HomeSearchHit.message)
        case .work, .links, .files:
            response.entities.filter { hostKinds.contains($0.kind) }.map(HomeSearchHit.entity)
        }
    }
}

enum HomeSearchHit: Identifiable, Equatable {
    case conversation(SearchConversationHit)
    case entity(SearchEntityHit)
    case message(SearchMessageHit)

    var id: String {
        switch self {
        case .conversation(let hit): "conversation:\(hit.id)"
        case .entity(let hit): "entity:\(hit.id)"
        case .message(let hit): "message:\(hit.id)"
        }
    }

    /// The conversation it is in, at the place it was said.
    var route: HomeRoute {
        switch self {
        case .conversation(let hit): .conversation(hit.id, title: hit.title)
        case .entity(let hit):
            .conversation(hit.conversationId, jumpSeq: hit.seq > 0 ? hit.seq : nil, title: hit.conversationTitle)
        case .message(let hit): .conversation(hit.conversationId, jumpSeq: hit.seq, title: hit.conversationTitle)
        }
    }
}

/// The groups of what was found.
struct HomeSearchResults: View {
    let appState: AppState
    let query: String
    let groups: [HomeSearchKind.Group]
    @Environment(\.openURL) private var openURL

    /// The tasks and assistants last active.
    nonisolated static func recent(_ conversations: [ConversationInfo]) -> [ConversationInfo] {
        Array(
            conversations
                .filter { ["session", "assistant", "main"].contains($0.kind) && $0.setup != "archived" }
                .sorted { $0.updatedAt > $1.updatedAt }
                .prefix(12)
        )
    }

    var body: some View {
        ForEach(groups) { group in
            Section {
                ForEach(group.hits) { row($0) }
                if group.hasMore {
                    NavigationLink(value: HomeRoute.search(HomeSearch(query: query, kind: group.kind))) {
                        Text(L10n.t("common.showAll"))
                            .font(GookoFont.secondary)
                            .foregroundStyle(.secondary)
                    }
                    .gookoListRow()
                }
            } header: {
                gookoListHeader(group.kind.title)
            }
            .listSectionSeparator(.hidden)
        }
    }

    @ViewBuilder
    private func row(_ hit: HomeSearchHit) -> some View {
        NavigationLink(value: hit.route) {
            switch hit {
            case .conversation(let found):
                // Called what its list calls it now.
                let live = appState.conversations.first { $0.id == found.id }
                SearchHitRow(
                    title: AttributedString(live?.title ?? found.title),
                    line: projectTitle(live?.project ?? found.project) ?? live?.preview ?? found.preview,
                    at: live?.updatedAt ?? found.updatedAt,
                    state: finished(found.id, kind: found.kind, archived: found.archived))
            case .message(let found):
                SearchHitRow(
                    title: HighlightedSnippet.text(found.snippet, highlights: found.highlights),
                    line: found.conversationTitle, at: found.timestampMs,
                    state: finished(found.conversationId, kind: found.conversationKind, archived: found.archived),
                    titleLines: 2)
            case .entity(let found):
                SearchHitRow(
                    title: AttributedString(found.title), line: found.subtitle ?? found.conversationTitle,
                    at: found.timestampMs,
                    state: found.prTone.map(SearchHitState.pr)
                        ?? finished(found.conversationId, kind: found.conversationKind, archived: found.archived),
                    url: found.url.flatMap(URL.init(string:)))
            }
        }
        .contextMenu {
            if case .entity(let found) = hit { menu(found) }
        }
        .gookoListRow()
    }

    @ViewBuilder
    private func menu(_ entity: SearchEntityHit) -> some View {
        if let link = entity.url, let url = URL(string: link) {
            Button {
                UIPasteboard.general.string = link
            } label: {
                Label(L10n.t("search.copyLink"), systemImage: "doc.on.doc")
            }
            Button {
                openURL(url)
            } label: {
                Label(L10n.t("search.openInBrowser"), systemImage: "safari")
            }
        } else {
            Button {
                UIPasteboard.general.string = entity.key
            } label: {
                Label(
                    entity.kind == "file" ? L10n.t("search.copyPath") : L10n.t("search.copyId"),
                    systemImage: "doc.on.doc")
            }
        }
    }

    /// A finished task: its folder was put away, or it is in the list and says so.
    private func finished(_ id: String, kind: String, archived: Bool) -> SearchHitState? {
        guard kind == "session" else { return nil }
        return archived || appState.conversations.first { $0.id == id }?.doneAt != nil ? .done : nil
    }

    private func projectTitle(_ id: String?) -> String? {
        guard let id else { return nil }
        return appState.projects.first { $0.id == id }?.title
    }
}

/// Where what was found stands: a pull request, or the finished task it is or was found in.
enum SearchHitState {
    case done
    case pr(PrTone)

    var label: String {
        switch self {
        case .done: TaskText.word(.done, listName: "")
        case .pr(let tone): tone.label
        }
    }

    var color: Color {
        switch self {
        case .done: .secondary
        case .pr(let tone): tone.color
        }
    }
}

/// Anything found, set the same whatever its kind: what it is called and when, over one line of where it is from and
/// where it stands.
struct SearchHitRow: View {
    let title: AttributedString
    let line: String?
    let at: Double
    var state: SearchHitState?
    /// Two for words someone said, which are no name.
    var titleLines = 1
    /// A page on the web, which a button at the end of the second line opens.
    var url: URL?
    @Environment(\.openURL) private var openURL

    var body: some View {
        VStack(alignment: .leading, spacing: 3) {
            HStack(alignment: .firstTextBaseline, spacing: 8) {
                Text(title)
                    .font(titleLines == 1 ? GookoFont.bodyMedium : GookoFont.body)
                    .foregroundStyle(.primary)
                    .lineLimit(titleLines)
                    .multilineTextAlignment(.leading)
                    .layoutPriority(1)
                Spacer(minLength: 4)
                RelativeTimeText(millis: at)
                    .font(GookoFont.metaDigits)
                    .foregroundStyle(.secondary)
                    .fixedSize()
            }
            HStack(spacing: 8) {
                if let line, !line.isEmpty {
                    Text(line)
                        .font(GookoFont.secondary)
                        .foregroundStyle(.secondary)
                        .lineLimit(1)
                }
                Spacer(minLength: 0)
                if let state {
                    Text(state.label)
                        .font(GookoFont.secondary)
                        .foregroundStyle(state.color)
                        .lineLimit(1)
                        .layoutPriority(1)
                }
                if let url {
                    Button {
                        openURL(url)
                    } label: {
                        Image(systemName: "arrow.up.right")
                            .font(GookoFont.metaMedium)
                            .foregroundStyle(.secondary)
                            .frame(width: 44, height: 44, alignment: .trailing)
                            .contentShape(Rectangle())
                    }
                    .buttonStyle(.borderless)
                    // The room for the finger does not make the row taller.
                    .padding(.vertical, -14)
                    .accessibilityLabel(L10n.t("search.openInBrowser"))
                }
            }
        }
    }
}

/// A search's snippet with the words found marked (`highlights`: UTF-16 ranges in it).
enum HighlightedSnippet {
    static func text(_ snippet: String, highlights: [[Int]]) -> AttributedString {
        let nsText = snippet as NSString
        var attr = AttributedString(snippet)
        for span in highlights where span.count == 2 {
            let start = max(0, min(nsText.length, span[0]))
            let end = max(start, min(nsText.length, span[1]))
            guard end > start else { continue }
            let nsRange = NSRange(location: start, length: end - start)
            guard let stringRange = Range(nsRange, in: snippet),
                let lower = AttributedString.Index(stringRange.lowerBound, within: attr),
                let upper = AttributedString.Index(stringRange.upperBound, within: attr)
            else { continue }
            // Heavier than the words around it, in whatever size they are set.
            attr[lower..<upper].inlinePresentationIntent = .stronglyEmphasized
            attr[lower..<upper].backgroundColor = Color.primary.opacity(0.12)
        }
        return attr
    }
}

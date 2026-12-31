import SwiftUI
import UIKit

/// A message of the history: who and when, then its words.
struct ChatHistoryMessageRow: View {
    let message: MessageRecord
    let timestampMs: Double
    let assistantName: String?

    var body: some View {
        VStack(alignment: .leading, spacing: 4) {
            HStack(alignment: .firstTextBaseline, spacing: 8) {
                Text(who)
                    .font(GookoFont.meta)
                    .lineLimit(1)
                Spacer(minLength: 4)
                Text(TaskText.time(timestampMs))
                    .font(GookoFont.metaDigits)
            }
            .foregroundStyle(.muted)
            Text(HighlightedSnippet.text(message.snippet, highlights: message.highlights))
                .font(GookoFont.secondary)
                .foregroundStyle(.primary)
                .lineLimit(2)
        }
        .frame(maxWidth: .infinity, alignment: .leading)
        .contentShape(Rectangle())
        .accessibilityElement(children: .combine)
    }

    private var who: String {
        switch message.role {
        case "user": message.senderName ?? L10n.t("common.you")
        case "assistant": assistantName ?? L10n.t("common.assistant")
        case "tool": L10n.t("common.tool")
        default: L10n.t("common.notice")
        }
    }
}

/// A file or a link: its mark, its name, and one line about it.
struct ChatHistoryItemRow<Mark: View>: View {
    let title: String
    let detail: String
    let timestampMs: Double
    @ViewBuilder let mark: Mark
    @Environment(\.dynamicTypeSize) private var dynamicTypeSize

    var body: some View {
        let time = TaskText.time(timestampMs)
        // Large text leaves no room for it beside the name.
        let isTimeBelow = dynamicTypeSize.isAccessibilitySize
        let below = Facts.line([detail, isTimeBelow ? time : nil])
        HStack(spacing: 12) {
            mark
                .frame(width: 36, height: 36)
                .background(
                    Color(.secondarySystemFill), in: RoundedRectangle(cornerRadius: Radius.small, style: .continuous))
            VStack(alignment: .leading, spacing: 2) {
                HStack(alignment: .firstTextBaseline, spacing: 12) {
                    Text(title)
                        .font(GookoFont.secondary)
                        .foregroundStyle(.primary)
                        .truncationMode(.middle)
                        .frame(maxWidth: .infinity, alignment: .leading)
                    if !isTimeBelow {
                        Text(time)
                            .font(GookoFont.metaDigits)
                            .foregroundStyle(.muted)
                            .fixedSize()
                    }
                }
                Text(below)
                    .lineLimit(isTimeBelow ? 2 : 1)
                    .accessibilityLabel(Facts.spoken(below))
                    .font(GookoFont.metaDigits)
                    .foregroundStyle(.muted)
            }
            .lineLimit(1)
        }
        .contentShape(Rectangle())
        .accessibilityElement(children: .combine)
    }
}

struct ChatHistoryLinkRow: View {
    let link: LinkRecord
    let timestampMs: Double
    @Environment(\.openURL) private var openURL

    var body: some View {
        Button {
            if let url = URL(string: link.url) { openURL(url) }
        } label: {
            ChatHistoryItemRow(title: link.title, detail: link.host, timestampMs: timestampMs) {
                if let brand = ChatLinkIcon.fromServerKind(link.iconKind) {
                    // Many marks in one list: their colors would be all one sees.
                    ChatLinkBrandView(icon: brand, size: 18).grayscale(1)
                } else {
                    Image(icon: .globe2)
                        .font(GookoFont.secondaryMedium)
                        .foregroundStyle(.muted)
                }
            }
        }
    }
}

/// Pictures and videos, newest first, under their months.
struct ChatHistoryMediaGrid: View {
    let appState: AppState
    let records: [ConversationRecord]
    let onGoTo: (Int) -> Void
    @State private var sources = ImageViewerSources()

    private static let columns = [GridItem(.adaptive(minimum: 104), spacing: 2)]

    var body: some View {
        LazyVGrid(columns: Self.columns, spacing: 2) {
            ForEach(ChatHistoryModel.byMonth(records), id: \.month) { group in
                Section {
                    ForEach(group.records) { record in
                        if case .media(let file) = record.content {
                            ChatHistoryMediaCell(appState: appState, file: file) { open(record) }
                                .imageViewerSource(record.id, in: sources)
                                .contextMenu {
                                    Button {
                                        onGoTo(record.seq)
                                    } label: {
                                        Label(L10n.t("search.jumpToMessage"), icon: .bubble2)
                                    }
                                }
                        }
                    }
                } header: {
                    Text(group.month.formatted(.dateTime.year().month(.wide).locale(L10n.currentLocale)))
                        .font(GookoFont.metaMedium)
                        .foregroundStyle(.muted)
                        .frame(maxWidth: .infinity, alignment: .leading)
                        .padding(.horizontal, PageMetrics.sheetMargin)
                        .padding(.top, 14)
                        .padding(.bottom, 6)
                }
            }
        }
    }

    private func open(_ opened: ConversationRecord) {
        guard case .media(let file) = opened.content else { return }
        if file.isVideo {
            guard let presenter = UIViewController.topMost else { return }
            ChatVideoPlayer.present(ChatVideoInfo(file), appState: appState, from: presenter.view)
            return
        }
        var items: [ChatGalleryItem] = []
        var index = 0
        for record in records {
            guard case .media(let file) = record.content, !file.isVideo else { continue }
            if record.id == opened.id { index = items.count }
            items.append(
                ChatGalleryItem(source: .file(file)) { [sources] in sources.view(record.id) })
        }
        ChatImageViewerController.present(items, at: index, appState: appState)
    }
}

private struct ChatHistoryMediaCell: View {
    let appState: AppState
    let file: FileObject
    let onTap: () -> Void
    @State private var image: UIImage?

    var body: some View {
        Button(action: onTap) {
            Color(.secondarySystemFill)
                .aspectRatio(1, contentMode: .fit)
                .overlay {
                    if let image {
                        Image(uiImage: image)
                            .resizable()
                            .scaledToFill()
                            .allowsHitTesting(false)
                    } else {
                        Image(icon: file.isVideo ? .video : .images)
                            .foregroundStyle(.tertiary)
                    }
                }
                .clipped()
                .overlay(alignment: .bottomTrailing) {
                    if file.isVideo {
                        Label(ChatVideoInfo(file).lengthLabel ?? "", icon: .playFill)
                            .font(GookoFont.badgeDigits)
                            .foregroundStyle(.white)
                            .padding(.horizontal, 6)
                            .padding(.vertical, 2)
                            .background(.black.opacity(0.55), in: Capsule())
                            .padding(4)
                    }
                }
                .contentShape(Rectangle())
        }
        .buttonStyle(.pressable)
        .accessibilityLabel(file.name)
        .task(id: file.id) {
            let fileId = file.id
            image = try? await appState.fileCache.image(for: "file:\(fileId)#thumb", maxPixelSize: 640, topOnly: true) {
                _ in
                try await appState.readFileData(fileId: fileId, thumb: true)
            }
        }
    }
}

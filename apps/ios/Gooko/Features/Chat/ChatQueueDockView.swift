import SwiftUI
import UIKit

/// Something said for a moment at the top of the chat, such as a queued message that was sent already.
struct ChatNoticeToast: View {
    let message: String
    let onDismiss: () -> Void

    var body: some View {
        Button(action: onDismiss) {
            Label(message, icon: .circleInfo)
                .font(GookoFont.secondary)
                .lineLimit(2)
                .padding(.horizontal, 12)
                .padding(.vertical, 8)
        }
        .buttonStyle(.pressable)
        .glassEffect(.regular, in: .capsule)
        .padding(.horizontal, PageMetrics.margin)
        .padding(.top, 8)
        .motionTransition(.move(edge: .top).combined(with: .opacity))
        .task(id: message) {
            try? await Task.sleep(for: .milliseconds(2500))
            guard !Task.isCancelled else { return }
            onDismiss()
        }
    }
}

/// The messages that wait for the turn to end, on glass right above `ChatComposerBar` and on its lines: words begin under
/// its plus, and the two buttons of a row stand over its microphone and its round button. A message is one line, and what
/// there is to know of it (when it goes, who sent it) one gray line over that. Of several, the title says how many wait
/// and the order of the rows which is next. A tap on one's own takes it back into the composer.
public struct ChatQueueDockView: View {
    let appState: AppState
    let queue: [QueuedMessage]
    /// Messages the host holds that the agent does not have yet (nothing to edit), with what they wait for.
    var waiting: [QueuedMessage] = []
    var waitingLabel = ""
    let busyItemId: String?
    let onSteerNow: (QueuedMessage) -> Void
    let onEdit: (QueuedMessage) -> Void
    let onDelete: (QueuedMessage) -> Void
    let onClearAll: () -> Void
    let onPreviewImages: ([ChatGalleryItem], Int) -> Void

    @Environment(\.dynamicTypeSize) private var dynamicTypeSize
    /// Four rows and a half: the cut one says that there are more.
    @ScaledMetric(relativeTo: .footnote) private var maxRowsHeight = 4.5 * ComposerMetrics.target
    @State private var rowsHeight = ComposerMetrics.target
    @State private var imageSources = ImageViewerSources()

    private var ownQueueCount: Int {
        queue.reduce(0) { $0 + ($1.sender == nil ? 1 : 0) }
    }

    private var isSeveral: Bool { queue.count + waiting.count >= 2 }

    public var body: some View {
        if queue.isEmpty && waiting.isEmpty {
            EmptyView()
        } else {
            VStack(alignment: .leading, spacing: 0) {
                if isSeveral { queueHeader }
                // The dock is as tall as its rows; only past the cap do they scroll. (A ScrollView on its own takes
                // all the height it is offered, so it is given the rows' measured height.)
                ScrollView(.vertical, showsIndicators: false) {
                    queueRows
                        .padding(.bottom, isSeveral ? ComposerMetrics.rowPadding : 0)
                        .onGeometryChange(for: CGFloat.self) {
                            $0.size.height
                        } action: {
                            rowsHeight = $0
                        }
                }
                .scrollBounceBehavior(.basedOnSize)
                .frame(height: min(rowsHeight, maxRowsHeight))
            }
            .padding(.top, isSeveral ? ComposerMetrics.rowPadding : 0)
            .clipShape(RoundedRectangle(cornerRadius: ComposerMetrics.radius, style: .continuous))
            .glassEffect(.regular, in: .rect(cornerRadius: ComposerMetrics.radius))
            .padding(.horizontal, PageMetrics.margin)
        }
    }

    private var queueRows: some View {
        VStack(spacing: 0) {
            ForEach(Array(queue.enumerated()), id: \.element.id) { index, item in
                if index > 0 { rowLine }
                queueRow(item)
            }
            ForEach(Array(waiting.enumerated()), id: \.element.id) { index, item in
                if index > 0 || !queue.isEmpty { rowLine }
                // No actions until the agent has it.
                rowWords(item, isWaiting: true)
                    .accessibilityElement(children: .combine)
            }
        }
    }

    private var rowLine: some View {
        Divider().opacity(0.35).padding(.horizontal, ComposerMetrics.wordsInset)
    }

    private var queueHeader: some View {
        HStack(spacing: 8) {
            Text(L10n.t("queue.header", queue.count + waiting.count))
                .monospacedDigit()
            Spacer(minLength: 0)
            if ownQueueCount >= 2 {
                Button(action: onClearAll) {
                    Text(L10n.t("queue.clear"))
                        .frame(
                            minWidth: ComposerMetrics.target, minHeight: ComposerMetrics.target, alignment: .trailing
                        )
                        .contentShape(Rectangle())
                }
                .buttonStyle(.pressable)
                .disabled(busyItemId != nil)
            }
        }
        .font(GookoFont.secondaryMedium)
        .foregroundStyle(.secondary)
        .frame(minHeight: ComposerMetrics.target)
        .padding(.horizontal, ComposerMetrics.wordsInset)
    }

    private func queueRow(_ item: QueuedMessage) -> some View {
        let isOwn = item.sender == nil
        let isBusy = busyItemId == item.id || busyItemId == ChatQueueEditor.all
        let isLarge = dynamicTypeSize.isAccessibilitySize
        let actions = rowActions(item, isBusy: isBusy).padding(.trailing, ComposerMetrics.rowPadding)
        return VStack(alignment: .leading, spacing: 0) {
            HStack(spacing: 0) {
                if item.ownWords == true {
                    // Tapping the words takes the message back into the composer.
                    Button {
                        onEdit(item)
                    } label: {
                        rowWords(item)
                    }
                    .buttonStyle(.pressableFading)
                    .disabled(isBusy)
                    .accessibilityHint(L10n.t("queue.editItemA11y"))
                } else {
                    rowWords(item)
                }
                if isOwn && !isLarge { actions }
            }
            if item.files?.isEmpty == false { rowFiles(item) }
            // Large text keeps the row's full width; the actions move under it.
            if isOwn && isLarge {
                actions
                    .padding(.bottom, isSeveral ? 0 : ComposerMetrics.rowPadding)
                    .frame(maxWidth: .infinity, alignment: .trailing)
            }
        }
        .contextMenu {
            if isOwn && !isBusy {
                rowMenuItems(item)
            }
        }
    }

    private func rowWords(_ item: QueuedMessage, isWaiting: Bool = false) -> some View {
        // A line or two, so without the marks of its Markdown, and no more of it than could show.
        let words = item.trigger?.line.words ?? MarkdownPlainText.strip(String(item.text.prefix(600)))
        let hasFiles = item.files?.isEmpty == false
        let isLarge = dynamicTypeSize.isAccessibilitySize
        let hasActionsBeside = item.sender == nil && !isWaiting && !isLarge
        return VStack(alignment: .leading, spacing: 4) {
            aboutLine(item, isWaiting: isWaiting)
            if !words.isEmpty {
                Text(words)
                    .font(GookoFont.secondary)
                    .foregroundStyle(.primary)
                    .lineLimit(isLarge ? 2 : 1)
                    .multilineTextAlignment(.leading)
            } else if isWaiting || !hasFiles {
                Text(item.files?.first?.name ?? L10n.t("queue.emptyMessage"))
                    .font(GookoFont.secondary)
                    .foregroundStyle(.secondary)
                    .lineLimit(1)
            }
        }
        .padding(.vertical, 12)
        .frame(maxWidth: .infinity, minHeight: ComposerMetrics.target, alignment: .leading)
        .padding(.leading, ComposerMetrics.wordsInset)
        .padding(.trailing, hasActionsBeside ? 0 : ComposerMetrics.wordsInset)
        .contentShape(Rectangle())
    }

    /// When it goes, which the title says for several, who sent it and what it replies to.
    @ViewBuilder
    private func aboutLine(_ item: QueuedMessage, isWaiting: Bool) -> some View {
        if isWaiting || !isSeveral || item.sender != nil || item.quote != nil {
            let isLarge = dynamicTypeSize.isAccessibilitySize
            let layout =
                isLarge
                ? AnyLayout(VStackLayout(alignment: .leading, spacing: 0))
                : AnyLayout(HStackLayout(alignment: .firstTextBaseline, spacing: 12))
            layout {
                if isWaiting {
                    HStack(spacing: ChatJobsPill.spinnerGap) {
                        RunningSpinner(color: ChatJobsPill.spinnerColor)
                        Text(waitingLabel).lineLimit(1)
                    }
                    .layoutPriority(1)
                } else if !isSeveral {
                    Text(L10n.t("queue.followUpPending"))
                        .lineLimit(isLarge ? 2 : 1)
                        .layoutPriority(1)
                }
                if let sender = item.sender {
                    Text(L10n.t("queue.fromSender", sender.name)).lineLimit(1)
                }
                if let quote = item.quote { QueuedQuoteLine(quote: quote) }
            }
            .font(GookoFont.meta)
            .foregroundStyle(.secondary)
        }
    }

    /// Its pictures and files, which scroll from one edge of the card to the other.
    private func rowFiles(_ item: QueuedMessage) -> some View {
        let pictures = (item.files ?? []).filter { $0.isRenderableInlineImage }
        let others = (item.files ?? []).filter { !$0.isRenderableInlineImage }
        return ScrollView(.horizontal, showsIndicators: false) {
            HStack(spacing: 8) {
                ForEach(Array(pictures.enumerated()), id: \.element.id) { index, file in
                    QueueThumbButton(appState: appState, file: file) {
                        onPreviewImages(
                            pictures.map { file in
                                ChatGalleryItem(source: .file(file)) { [imageSources] in
                                    imageSources.view("\(item.id) \(file.id)")
                                }
                            }, index)
                    }
                    .imageViewerSource("\(item.id) \(file.id)", in: imageSources, cornerRadius: Radius.small)
                }
                ForEach(others) { file in
                    HStack(spacing: 6) {
                        ChatLinkBrandView(icon: .forFile(file.name), size: 16)
                        Text(file.name)
                            .font(GookoFont.meta)
                            .lineLimit(1)
                            .truncationMode(.middle)
                    }
                    .foregroundStyle(.secondary)
                    .padding(.horizontal, 10)
                    .frame(maxWidth: 180, minHeight: QueueThumbButton.side)
                    .background(
                        Color(.tertiarySystemFill), in: RoundedRectangle(cornerRadius: Radius.small, style: .continuous)
                    )
                }
            }
            .padding(.horizontal, ComposerMetrics.wordsInset)
            .frame(minHeight: ComposerMetrics.target)
        }
        // From the words to what is drawn 8, and 12 under it.
        .padding(.top, -8)
        .padding(.bottom, 8)
    }

    /// A menu with edit and delete, over the composer's microphone and as quiet; send now, over its round button, without
    /// the ink that one has.
    private func rowActions(_ item: QueuedMessage, isBusy: Bool) -> some View {
        HStack(spacing: 0) {
            Menu {
                rowMenuItems(item)
            } label: {
                Image(icon: .dotGrid1x3Horizontal)
                    .font(GookoFont.secondaryMedium)
                    .foregroundStyle(.secondary)
                    .frame(width: ComposerMetrics.target, height: ComposerMetrics.target)
                    .contentShape(Rectangle())
            }
            .buttonStyle(.plain)
            .accessibilityLabel(L10n.t("common.more"))
            Button {
                onSteerNow(item)
            } label: {
                Image(icon: .arrowUp)
                    .font(GookoFont.metaMedium)
                    .foregroundStyle(.primary)
                    .frame(width: 30, height: 30)
                    .background(Color(.tertiarySystemFill), in: Circle())
                    .frame(width: ComposerMetrics.target, height: ComposerMetrics.target)
                    .contentShape(Rectangle())
            }
            .buttonStyle(.pressable)
            .accessibilityLabel(L10n.t("queue.steerNowA11y"))
        }
        // As the composer's, they stay as large as they are.
        .dynamicTypeSize(.large)
        .disabled(isBusy)
        .opacity(isBusy ? 0.45 : 1)
    }

    @ViewBuilder
    private func rowMenuItems(_ item: QueuedMessage) -> some View {
        Button {
            onSteerNow(item)
        } label: {
            Label(L10n.t("queue.steerNowA11y"), icon: .arrowUp)
        }
        if item.ownWords == true {
            Button {
                onEdit(item)
            } label: {
                Label(L10n.t("queue.edit"), icon: .pencil)
            }
        }
        Button(role: .destructive) {
            onDelete(item)
        } label: {
            Label(L10n.t("common.delete"), icon: .trashCan)
        }
    }
}

private struct QueueThumbButton: View {
    static let side: CGFloat = 36

    let appState: AppState
    let file: FileObject
    let onTap: () -> Void

    @State private var image: UIImage?

    var body: some View {
        let shape = RoundedRectangle(cornerRadius: Radius.small, style: .continuous)
        Button(action: onTap) {
            Color(.tertiarySystemFill)
                .overlay {
                    if let image {
                        Image(uiImage: image)
                            .resizable()
                            .scaledToFill()
                            .allowsHitTesting(false)
                    } else {
                        Image(icon: .images)
                            .font(GookoFont.badge)
                            .foregroundStyle(.secondary)
                            .allowsHitTesting(false)
                    }
                }
                .frame(width: Self.side, height: Self.side)
                .clipShape(shape)
                .overlay {
                    shape.strokeBorder(Color.primary.opacity(0.1), lineWidth: 0.5)
                }
                // With half of the space to the next one on every side, 44.
                .padding(4)
                .contentShape(Rectangle())
                .padding(-4)
        }
        .buttonStyle(.pressable)
        .accessibilityLabel(L10n.t("queue.previewImageA11y", file.name))
        .task(id: file.id) {
            let fileId = file.id
            image = try? await appState.fileCache.image(
                for: "file:\(fileId)#thumb", maxPixelSize: 256, topOnly: true
            ) { _ in
                try await appState.readFileData(fileId: fileId, thumb: true)
            }
        }
    }
}

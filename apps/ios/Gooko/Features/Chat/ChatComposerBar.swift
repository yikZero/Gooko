import SwiftUI
import UIKit
import UniformTypeIdentifiers

/// The corners of the composer, of what stands inside it and of the queue docked over it, all from the size of its bottom
/// row (`docs/design-system-ios.md` §5).
enum ComposerMetrics {
    /// What a finger hits at both ends of the row: its height with one line.
    static let target: CGFloat = 44
    /// Around the row.
    static let rowPadding: CGFloat = 2
    /// A round button, as it is drawn.
    static let buttonSize: CGFloat = 34

    /// Half of the card's height with one line, which makes that a capsule. It keeps this when it grows.
    static let radius = (target + 2 * rowPadding) / 2
    /// From the card's edge to what is drawn along it: a round button, the quote, a staged file.
    static let inset = rowPadding + (target - buttonSize) / 2
    /// To where its plus has its ink, and where the words on the glass over it begin.
    static let wordsInset: CGFloat = 16
    /// Of what stands there, around the same point as the card's: half of a round button.
    static let innerRadius = radius - inset
    /// A staged picture in the tray: big enough to tell what it is; a tap opens it full screen.
    static let thumbSize: CGFloat = 88
    /// On its side an iPhone has room for the composer's row over the keyboard, and little more.
    static let lowThumbSize: CGFloat = 40
}

/// iOS 26 Liquid Glass chat composer: a single-row 48 pt pill (`+`, input, microphone/send/stop) that expands smoothly for
/// multi-line text and staged attachments; native image paste via `UITextView`. What stands over it in the chat (`bars`)
/// stands on its upper edge, wherever that is on its way.
struct ChatComposerBar<Bars: View>: View {
    let placeholder: String
    /// The conversation's colors: its send button is an assistant's own.
    let tone: ChatBubbleTone
    /// The words and files of `draft` are read there as they are drawn, by this view and not by the page around it: a key
    /// typed, or a step of an upload, draws the composer again and nothing else.
    let store: ComposerDraftStore
    let draft: String
    @Binding var isInputFocused: Bool
    /// The text being written takes so much of the height.
    let onTextHeight: (CGFloat) -> Void
    /// How many files go with a message, as the server says.
    let maxAttachments: Int
    let isRunning: Bool
    /// What is sent while a turn runs waits for its end; otherwise the turn takes it in at once.
    let queuesMidTurn: Bool
    /// Stop applies though no turn runs (a compaction, a message on its way): an empty composer offers Stop.
    let canStop: Bool
    /// Stop was pressed and what it ends has not ended yet.
    let isStopping: Bool
    let isConnected: Bool
    /// What the message replies to.
    let quote: MessageQuote?
    let onRemoveQuote: () -> Void
    let onSend: () -> Void
    /// Sends mid-turn what `queuesMidTurn` would not do.
    let onSendOther: () -> Void
    let onAbort: () -> Void
    let onAttach: (Attached) -> Void
    let onPasteImages: ([Data]) -> Void
    let onRetryAttachment: (UUID) -> Void
    let onRemoveAttachment: (UUID) -> Void
    let onPreviewImages: ([ChatGalleryItem], Int) -> Void
    let dictation: Dictation
    let dictationHints: Dictation.FetchHints
    let onSaveCorrection: @MainActor (DictationCorrection) async throws -> Void
    /// Of the dock it is in (`chatDock`).
    let bars: Bars

    /// The button at the end of the row, as the finger on it came down.
    @Environment(\.verticalSizeClass) private var verticalSizeClass
    @State private var pressed: MainAction?
    @State private var imageSources = ImageViewerSources()
    @State private var showAttachSheet = false
    @Binding var attachNotice: String?

    init(
        placeholder: String,
        tone: ChatBubbleTone,
        store: ComposerDraftStore,
        draft: String,
        isInputFocused: Binding<Bool>,
        onTextHeight: @escaping (CGFloat) -> Void = { _ in },
        maxAttachments: Int,
        isRunning: Bool,
        queuesMidTurn: Bool = false,
        canStop: Bool = false,
        isStopping: Bool = false,
        isConnected: Bool,
        quote: MessageQuote? = nil,
        onRemoveQuote: @escaping () -> Void = {},
        onSend: @escaping () -> Void,
        onSendOther: @escaping () -> Void = {},
        onAbort: @escaping () -> Void,
        attachNotice: Binding<String?>,
        onAttach: @escaping (Attached) -> Void,
        onPasteImages: @escaping ([Data]) -> Void = { _ in },
        onRetryAttachment: @escaping (UUID) -> Void = { _ in },
        onRemoveAttachment: @escaping (UUID) -> Void,
        onPreviewImages: @escaping ([ChatGalleryItem], Int) -> Void = { _, _ in },
        dictation: Dictation,
        dictationHints: @escaping Dictation.FetchHints,
        onSaveCorrection: @escaping @MainActor (DictationCorrection) async throws -> Void,
        @ViewBuilder bars: () -> Bars = { EmptyView() }
    ) {
        self.placeholder = placeholder
        self.tone = tone
        self.store = store
        self.draft = draft
        self._isInputFocused = isInputFocused
        self.onTextHeight = onTextHeight
        self.maxAttachments = maxAttachments
        self.isRunning = isRunning
        self.queuesMidTurn = queuesMidTurn
        self.canStop = canStop
        self.isStopping = isStopping
        self.isConnected = isConnected
        self.quote = quote
        self.onRemoveQuote = onRemoveQuote
        self.onSend = onSend
        self.onSendOther = onSendOther
        self.onAbort = onAbort
        self._attachNotice = attachNotice
        self.onAttach = onAttach
        self.onPasteImages = onPasteImages
        self.onRetryAttachment = onRetryAttachment
        self.onRemoveAttachment = onRemoveAttachment
        self.onPreviewImages = onPreviewImages
        self.dictation = dictation
        self.dictationHints = dictationHints
        self.onSaveCorrection = onSaveCorrection
        self.bars = bars()
    }

    private var text: String { store.written(for: draft) }
    private var stagedAttachments: [StagedAttachment] { store.attachments(for: draft) }

    private var hasSubmittableContent: Bool {
        !text.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty
            || stagedAttachments.contains { $0.uploadedFile != nil }
    }

    private var isUploadingAny: Bool {
        stagedAttachments.contains { $0.uploadedFile == nil && $0.error == nil }
    }

    private var canSend: Bool {
        isConnected && hasSubmittableContent && !isUploadingAny
    }

    private var showsStop: Bool {
        isStopping || isRunning || (canStop && !isUploadingAny)
    }

    private var canAddAttachments: Bool {
        isConnected && stagedAttachments.count < maxAttachments
    }

    var body: some View {
        VStack(spacing: ChatDockHeights.spacing) {
            DictationNotice(dictation: dictation, onSave: onSaveCorrection)
            bar
        }
        // Behind it: it grows over a bar that fades.
        .background(alignment: .top) { bars }
        // What animates the composer is out here, so that the bars take the same way as its edge.
        .animation(.snappy(duration: 0.22), value: stagedAttachments.map(\.id))
        .animation(.snappy(duration: 0.22), value: quote)
        .animation(.snappy(duration: 0.2), value: mainAction)
        .animation(.snappy(duration: 0.2), value: isRunning)
        .animation(.snappy(duration: 0.2), value: dictation.phase)
        .animation(.snappy(duration: 0.22), value: dictation.notice)
        .modifier(DictationUpkeep(dictation: dictation, text: text))
    }

    private var bar: some View {
        VStack(alignment: .leading, spacing: 0) {
            overRow

            // The buttons stay at the bottom while the text grows upward.
            HStack(alignment: .bottom, spacing: 0) {
                attachMenu
                PasteableComposerTextView(
                    text: store.writing(draft),
                    revision: store.textRevision(for: draft),
                    isFocused: $isInputFocused,
                    placeholder: currentPlaceholder,
                    followsEnd: dictation.isOn,
                    canPasteImages: canAddAttachments,
                    onPasteImages: onPasteImages
                )
                .onHeight(onTextHeight)
                actions
            }
            .padding(ComposerMetrics.rowPadding)
        }
        // Staged files scroll under the card's edge: without this they stand out of its corners.
        .clipShape(RoundedRectangle(cornerRadius: ComposerMetrics.radius, style: .continuous))
        .glassEffect(.regular, in: .rect(cornerRadius: ComposerMetrics.radius))
        .padding(.horizontal, PageMetrics.margin)
        .padding(.bottom, 8)
        .sheet(isPresented: $showAttachSheet) {
            AttachSheet(staged: stagedAttachments, limit: maxAttachments) { attached in
                onAttach(attached)
                showAttachSheet = false
            }
        }
        .task(id: attachNotice) {
            guard attachNotice != nil else { return }
            try? await Task.sleep(for: .seconds(3))
            if !Task.isCancelled { attachNotice = nil }
        }
    }

    /// The quote, the files and why one did not come, over the row that is always there. Cut at where the row begins: what
    /// goes from here fades out at its full height while the card closes, and stood over the row's buttons and words.
    private var overRow: some View {
        VStack(alignment: .leading, spacing: 0) {
            if let quote {
                ChatQuoteBar(quote: quote, onRemove: onRemoveQuote)
                    .motionTransition(.opacity.combined(with: .move(edge: .bottom)))
            }

            if !stagedAttachments.isEmpty {
                ScrollView(.horizontal, showsIndicators: false) {
                    HStack(spacing: 8) {
                        ForEach(stagedAttachments) { item in
                            stagedChip(item)
                                .motionTransition(.scale(scale: 0.85).combined(with: .opacity))
                        }
                    }
                    .padding(.horizontal, ComposerMetrics.inset)
                    .padding(.top, ComposerMetrics.inset)
                    .padding(.bottom, 2)
                }
            }
            if let message = trayLine {
                Text(message)
                    .font(GookoFont.meta)
                    .foregroundStyle(.secondary)
                    .lineLimit(2)
                    .padding(.horizontal, 14)
                    .padding(.top, 6)
                    .padding(.bottom, 2)
            }
        }
        .frame(maxWidth: .infinity, alignment: .leading)
        .clipped()
    }

    private var currentPlaceholder: String {
        if dictation.phase == .listening { return L10n.t("dictation.listening") }
        if dictation.phase == .downloading { return L10n.t("dictation.downloading") }
        return isRunning && queuesMidTurn ? L10n.t("composer.queuePlaceholder") : placeholder
    }

    private var trayLine: String? {
        if let attachNotice { return attachNotice }
        let failed = stagedAttachments.filter { $0.error != nil }
        guard let message = failed.first?.error else { return nil }
        let text = failed.count > 1 ? L10n.t("composer.someFailed", failed.count) : message
        return failed.contains(where: \.canRetry) ? "\(text) · \(L10n.t("composer.tapToRetry"))" : text
    }

    private var attachMenu: some View {
        Button {
            isInputFocused = false
            showAttachSheet = true
        } label: {
            quietAction(.plusLarge, enabled: isConnected)
        }
        .buttonStyle(.pressable)
        .disabled(!isConnected)
        .accessibilityLabel(L10n.t("composer.addAttachmentA11y"))
    }

    /// One that is always there or beside another: no shape around it.
    private func quietAction(_ icon: AppIcon, enabled: Bool = true) -> some View {
        Image(icon: icon)
            .font(.system(size: 17, weight: .medium))
            .foregroundStyle(enabled ? Color.primary : Color(.tertiaryLabel))
            .frame(width: ComposerMetrics.target, height: ComposerMetrics.target)
            .contentShape(Rectangle())
    }

    /// What the button at the end of the row does now. The microphone stands there until there is something to send.
    private enum MainAction: Hashable {
        case dictate
        case send(ready: Bool)
        /// While a turn runs. Held, both offer the other way.
        case steer, queue
        case stop, stopping
        case uploading
    }

    private var mainAction: MainAction {
        let stop: MainAction = isStopping ? .stopping : .stop
        if dictation.isOn { return showsStop ? stop : .dictate }
        if text.isEmpty, !showsStop, !isUploadingAny, !hasSubmittableContent { return .dictate }
        if showsStop, !hasSubmittableContent { return stop }
        if isUploadingAny { return .uploading }
        if canSend, isRunning { return queuesMidTurn ? .queue : .steer }
        return .send(ready: canSend)
    }

    /// When Stop, or files that can go, need the microphone's place, it stands beside them, quiet: Stop is always there while
    /// AI works.
    private var hasQuietMicrophone: Bool {
        mainAction != .dictate && (dictation.isOn || text.isEmpty)
    }

    /// A group of its own, which goes down with the edge of a card that closes. What comes or goes in it has its place in
    /// there: without that it was put where it ends, or stayed where it began, while the card was still on its way.
    private var actions: some View {
        HStack(spacing: 0) {
            if hasQuietMicrophone { Color.clear.frame(width: ComposerMetrics.target, height: ComposerMetrics.target) }
            mainButton
                // By the button, which stays: by the row, which gets wider with it, it came and went under the button. Behind
                // it, for one that says a word is still wide as it comes.
                .background(alignment: .leading) {
                    if hasQuietMicrophone {
                        dictationButton
                            .motionTransition(.opacity)
                            .offset(x: -ComposerMetrics.target)
                            .accessibilitySortPriority(1)
                    }
                }
                .geometryGroup()
        }
        // The microphone is before the button, and after the text.
        .accessibilityElement(children: .contain)
        .geometryGroup()
    }

    /// Works without the computer too: what is said waits in the composer.
    private func toggleDictation() {
        if dictation.isOn {
            dictation.stop()
        } else {
            dictation.start(writing: store.writing(draft), hints: dictationHints)
        }
    }

    private var dictationA11y: String { L10n.t(dictation.isOn ? "dictation.stopA11y" : "dictation.title") }

    /// The microphone beside another button.
    private var dictationButton: some View {
        Button(action: toggleDictation) {
            switch dictation.phase {
            case .idle: quietAction(.microphone)
            case .listening: quietAction(.voiceHigh).modifier(Listening())
            case .starting, .downloading, .finishing:
                ProgressView().controlSize(.small)
                    .frame(width: ComposerMetrics.target, height: ComposerMetrics.target)
            }
        }
        .buttonStyle(.pressable)
        .accessibilityLabel(dictationA11y)
    }

    private func send(_ action: () -> Void) {
        dictation.sent(text)
        action()
    }

    /// One round button whatever it does: only what is drawn in it changes, and its width where it says a word. Two that took
    /// each other's place were both there for a while, and apart while the card closed.
    private var mainButton: some View {
        mainFace
            .opacity(pressed == mainAction ? 0.6 : 1)
            .animation(.easeOut(duration: 0.12), value: pressed)
            .accessibilityHidden(true)
            .overlay { mainControl }
            // The one that was pressed may be gone before the finger is.
            .onChange(of: mainAction) { pressed = nil }
    }

    /// Filled when it acts, quiet when it cannot (glass would sit on the card's glass).
    private var mainFace: some View {
        let action = mainAction
        let acts = action != .send(ready: false) && (action != .stop || isConnected)
        return ZStack {
            mainMark
                .id(mainMarkId)
                .motionTransition(.opacity.combined(with: .scale(scale: 0.7)))
        }
        .foregroundStyle(acts ? Color(uiColor: tone.onSend) : Color(.tertiaryLabel))
        .frame(minWidth: ComposerMetrics.buttonSize, minHeight: ComposerMetrics.buttonSize)
        .background(acts ? Color(uiColor: tone.send) : Color(.tertiarySystemFill))
        .clipShape(Capsule())
        // What it shows is in the middle of it, also while the microphone beside it comes and pushes it.
        .geometryGroup()
        .padding(ComposerMetrics.inset - ComposerMetrics.rowPadding)
    }

    private enum MainMark: Hashable { case microphone, listening, arrow, queue, stop, busy }

    private var mainMarkId: MainMark {
        switch mainAction {
        case .dictate:
            switch dictation.phase {
            case .idle: .microphone
            case .listening: .listening
            case .starting, .downloading, .finishing: .busy
            }
        case .send, .steer: .arrow
        case .queue: .queue
        case .stop: .stop
        case .stopping, .uploading: .busy
        }
    }

    @ViewBuilder
    private var mainMark: some View {
        switch mainMarkId {
        case .microphone: mainIcon(.microphoneFill)
        case .listening: mainIcon(.voiceHigh).modifier(Listening())
        case .arrow: mainIcon(.arrowUp, size: 16)
        case .stop: mainIcon(.stopFill, size: 12)
        case .busy: ProgressView().controlSize(.small).tint(Color(uiColor: tone.onSend))
        case .queue:
            HStack(spacing: 3) {
                Image(icon: .arrowUp)
                    .font(GookoFont.badgeSemibold)
                Text(L10n.t("composer.queueButton"))
                    .font(GookoFont.secondaryMedium)
            }
            .fixedSize()
            .padding(.horizontal, 12)
        }
    }

    private func mainIcon(_ icon: AppIcon, size: CGFloat = 15) -> some View {
        Image(icon: icon).font(.system(size: size, weight: .bold))
    }

    /// What a finger and VoiceOver meet, over what is drawn: a menu cannot be a button, and may not take its place on screen.
    @ViewBuilder
    private var mainControl: some View {
        let action = mainAction
        let touch = Color.clear.contentShape(Rectangle())
        let style = PressToldStyle { pressed = $0 ? action : nil }
        switch action {
        case .uploading:
            touch
                .accessibilityElement()
                .accessibilityLabel(L10n.t("composer.uploadingA11y"))
        case .steer, .queue:
            // A tap does what the person chose for messages sent meanwhile; held, it offers the other.
            Menu {
                Button {
                    send(onSendOther)
                } label: {
                    if queuesMidTurn {
                        Label(L10n.t("queue.steerNowA11y"), icon: .arrowUp)
                    } else {
                        Label(L10n.t("composer.enqueueA11y"), icon: .clock)
                    }
                }
            } label: {
                touch
            } primaryAction: {
                send(onSend)
            }
            .menuStyle(.button)
            .buttonStyle(style)
            .accessibilityLabel(L10n.t(action == .queue ? "composer.enqueueA11y" : "composer.sendA11y"))
        case .dictate, .send, .stop, .stopping:
            Button {
                switch action {
                case .dictate: toggleDictation()
                // Still a button while it stops, as on desktop: a second Stop takes back what was sent since, or tries again.
                case .stop, .stopping: onAbort()
                default: send(onSend)
                }
            } label: {
                touch
            }
            .buttonStyle(style)
            // A finger that came down on Stop does not start dictation because the turn ended before it went up.
            .id(action == .stopping ? .stop : action)
            .disabled(action == .send(ready: false) || (action == .stop || action == .stopping) && !isConnected)
            .accessibilityLabel(mainA11y)
        }
    }

    private var mainA11y: String {
        switch mainAction {
        case .dictate: dictationA11y
        case .stop: L10n.t("composer.stopA11y")
        case .stopping: L10n.t("composer.stoppingA11y")
        default: L10n.t("composer.sendA11y")
        }
    }

    private var isLow: Bool { verticalSizeClass == .compact }
    private var thumbSize: CGFloat { isLow ? ComposerMetrics.lowThumbSize : ComposerMetrics.thumbSize }

    @ViewBuilder
    private func stagedChip(_ item: StagedAttachment) -> some View {
        // As large while its picture is on its way, so that the tray never jumps from a file's card to a thumbnail.
        if item.previewImage != nil || item.lacksPreview
            || (item.isPicture && item.error == nil && item.uploadedFile == nil)
        {
            stagedImageChip(item)
        } else {
            stagedFileChip(item)
        }
    }

    @ViewBuilder
    private func stagedImageChip(_ item: StagedAttachment) -> some View {
        let shape = RoundedRectangle(cornerRadius: ComposerMetrics.innerRadius, style: .continuous)
        ZStack(alignment: .topTrailing) {
            Color(item.previewImage == nil ? .tertiarySystemFill : .clear)
                .overlay {
                    if let image = item.previewImage {
                        Image(uiImage: image)
                            .resizable()
                            .scaledToFill()
                            .allowsHitTesting(false)
                    }
                }
                .frame(width: thumbSize, height: thumbSize)
                .clipShape(shape)
                .overlay {
                    if item.previewImage == nil && item.error == nil {
                        if item.previewFailed && item.uploadedFile != nil {
                            Image(icon: .imageAlert)
                                .font(GookoFont.body)
                                .foregroundStyle(.secondary)
                        } else {
                            ProgressView()
                                .controlSize(.small)
                        }
                    } else if item.uploadedFile == nil && item.error == nil {
                        shape.fill(.black.opacity(0.42))
                        ProgressView(value: item.uploadProgress)
                            .progressViewStyle(.circular)
                            .controlSize(.small)
                            .tint(.white)
                    } else if item.error != nil {
                        shape.fill(.black.opacity(0.42))
                        Image(icon: item.canRetry ? .arrowRotateClockwise : .exclamationTriangleFill)
                            .font(GookoFont.meta)
                            .foregroundStyle(.white)
                    } else if item.isVideo {
                        Image(icon: .playFill)
                            .font(.system(size: 10, weight: .bold))
                            .foregroundStyle(.white)
                            .frame(width: 22, height: 22)
                            .background(.black.opacity(0.5), in: Circle())
                    }
                }
                .overlay {
                    shape.strokeBorder(
                        item.error != nil ? Color(Palette.dotWait).opacity(0.6) : Color.primary.opacity(0.1),
                        lineWidth: item.error != nil ? 1 : 0.5
                    )
                }
                .imageViewerSource(
                    item.id.uuidString, in: imageSources, cornerRadius: ComposerMetrics.innerRadius
                )
                .contentShape(shape)
                .onTapGesture {
                    if item.canRetry || (item.previewFailed && item.error == nil) {
                        onRetryAttachment(item.id)
                    } else if item.error == nil {
                        preview(item)
                    }
                }
                .accessibilityLabel(L10n.t(item.isVideo ? "attach.video" : "attach.photo"))
                .accessibilityValue(item.uploadState ?? (item.previewFailed ? L10n.t("media.loadFailed") : ""))
                .accessibilityHint(item.canRetry || item.previewFailed ? L10n.t("common.retry") : "")
                .accessibilityAddTraits(
                    item.canRetry || (item.error == nil && (!item.isVideo || item.previewFailed)) ? .isButton : [])

            // Inset close pill inside top-right corner (matching affectUI desktop `.composer-file-rm`), with generous hit target.
            Button {
                onRemoveAttachment(item.id)
            } label: {
                ZStack {
                    Circle()
                        .fill(Color.black.opacity(0.64))
                        .frame(width: 20, height: 20)
                    Image(icon: .crossLarge)
                        .font(.system(size: 9, weight: .bold))
                        .foregroundStyle(.white)
                }
                .frame(width: isLow ? 20 : 40, height: isLow ? 20 : 40, alignment: .topTrailing)
                .padding(.top, isLow ? 2 : 4)
                .padding(.trailing, isLow ? 2 : 4)
                .contentShape(Rectangle())
            }
            .buttonStyle(.pressable)
            .accessibilityLabel(L10n.t("composer.removeAttachmentA11y", item.name))
        }
        .frame(width: thumbSize, height: thumbSize)
    }

    /// The pictures in the tray, full screen from the one tapped: the host's copy once uploaded, the tray's until then.
    private func preview(_ item: StagedAttachment) {
        let pictures = stagedAttachments.filter { $0.previewImage != nil && !$0.isVideo && $0.error == nil }
        guard let index = pictures.firstIndex(where: { $0.id == item.id }) else { return }
        let items = pictures.map {
            ChatGalleryItem(
                source: $0.uploadedFile.map(ChatImageSource.file) ?? .pending(path: $0.id.uuidString),
                preview: $0.previewImage, place: { [imageSources, id = $0.id.uuidString] in imageSources.view(id) })
        }
        onPreviewImages(items, index)
    }

    @ViewBuilder
    private func stagedFileChip(_ item: StagedAttachment) -> some View {
        let shape = RoundedRectangle(cornerRadius: ComposerMetrics.innerRadius, style: .continuous)
        let isUploading = item.uploadedFile == nil && item.error == nil
        let subtitle: String = {
            if let state = item.uploadState { return state }
            if let size = item.byteSize {
                return FileSize.text(size)
            }
            return L10n.t("common.file")
        }()

        ZStack(alignment: .topTrailing) {
            HStack(spacing: 8) {
                ZStack {
                    RoundedRectangle(cornerRadius: Radius.small, style: .continuous)
                        .fill(item.error != nil ? Color(Palette.dotWait).opacity(0.12) : Color(.tertiarySystemFill))
                        .frame(width: 34, height: 34)
                    if isUploading {
                        ProgressView()
                            .controlSize(.mini)
                    } else if item.error != nil {
                        Image(icon: item.canRetry ? .arrowRotateClockwise : .exclamationTriangleFill)
                            .font(GookoFont.badge)
                            .foregroundStyle(Color(Palette.warn))
                    } else {
                        ChatLinkBrandView(icon: .forFile(item.name), size: 20)
                    }
                }

                VStack(alignment: .leading, spacing: 2) {
                    Text(item.name)
                        .font(GookoFont.metaMedium)
                        .foregroundStyle(.primary)
                        .lineLimit(1)
                        .truncationMode(.middle)
                    Text(subtitle)
                        .font(GookoFont.badgeDigits)
                        .foregroundStyle(.secondary)
                        .lineLimit(1)
                }
                .padding(.trailing, 18)
            }
            .padding(.horizontal, 10)
            .frame(
                minWidth: 138, maxWidth: 210, minHeight: thumbSize,
                maxHeight: thumbSize, alignment: .leading
            )
            .background(Color(.secondarySystemBackground).opacity(0.85), in: shape)
            .contentShape(shape)
            .onTapGesture {
                if item.canRetry { onRetryAttachment(item.id) }
            }
            .accessibilityElement(children: .combine)
            .accessibilityHint(item.canRetry ? L10n.t("common.retry") : "")
            .accessibilityAddTraits(item.canRetry ? .isButton : [])
            .overlay {
                shape.strokeBorder(
                    item.error != nil ? Color(Palette.dotWait).opacity(0.6) : Color.primary.opacity(0.1),
                    lineWidth: item.error != nil ? 1 : 0.5
                )
            }

            Button {
                onRemoveAttachment(item.id)
            } label: {
                ZStack {
                    Circle()
                        .fill(Color(.tertiarySystemFill))
                        .frame(width: 20, height: 20)
                    Image(icon: .crossLarge)
                        .font(.system(size: 9, weight: .bold))
                        .foregroundStyle(.secondary)
                }
                .frame(width: 40, height: 40, alignment: .topTrailing)
                .padding(.top, 5)
                .padding(.trailing, 5)
                .contentShape(Rectangle())
            }
            .buttonStyle(.pressable)
            .accessibilityLabel(L10n.t("composer.removeAttachmentA11y", item.name))
        }
        .frame(height: thumbSize)
    }
}

/// The microphone hears.
private struct Listening: ViewModifier {
    @Environment(\.accessibilityReduceMotion) private var reduceMotion

    func body(content: Content) -> some View {
        content.symbolEffect(.variableColor.iterative, options: .repeating, isActive: !reduceMotion)
    }
}

/// For a control without a look of its own: it says that a finger is on it.
private struct PressToldStyle: ButtonStyle {
    let tell: (Bool) -> Void

    func makeBody(configuration: Configuration) -> some View {
        configuration.label.onChange(of: configuration.isPressed) { tell($1) }
    }
}

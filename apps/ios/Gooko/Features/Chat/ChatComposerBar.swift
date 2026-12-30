import SwiftUI
import UIKit
import UniformTypeIdentifiers

/// iOS 26 Liquid Glass chat composer: a single-row 48 pt pill (`+`, input, microphone/send/stop) that expands smoothly for
/// multi-line text, staged attachments, and queue edits; native image paste via `UITextView`.
public struct ChatComposerBar: View {
    /// A staged picture in the tray: big enough to tell what it is; a tap opens it full screen.
    static let thumbSize: CGFloat = 88

    let placeholder: String
    /// The conversation's colors: its send button is an assistant's own.
    let tone: ChatBubbleTone
    @Binding var text: String
    @Binding var stagedAttachments: [StagedAttachment]
    @Binding var isInputFocused: Bool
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
    let isSending: Bool
    let editingQueueItem: QueuedMessage?
    /// What the message replies to.
    let quote: MessageQuote?
    let onRemoveQuote: () -> Void
    let onSend: () -> Void
    /// Sends mid-turn what `queuesMidTurn` would not do.
    let onSendOther: () -> Void
    let onSaveQueueEdit: () -> Void
    let onCancelQueueEdit: () -> Void
    let onAbort: () -> Void
    let onPickPhotos: (PhotoSelection) -> Void
    let onPickFiles: ([URL]) -> Void
    let onPasteImages: ([Data]) -> Void
    let onCapturePhoto: (UIImage) -> Void
    let onRetryAttachment: (UUID) -> Void
    let onRemoveAttachment: (UUID) -> Void
    let onPreviewImages: ([ChatGalleryItem], Int) -> Void
    let dictation: Dictation
    let dictationHints: Dictation.FetchHints
    let onSaveCorrection: @MainActor (DictationCorrection) async throws -> Void

    @Environment(\.accessibilityReduceMotion) private var reduceMotion
    @State private var showAttachSheet = false
    @State private var pendingAction: AttachAction?
    @Binding var attachNotice: String?
    @State private var showCamera = false
    @State private var showFileImporter = false
    /// The full library, opened once the attach sheet has closed, with what that sheet had chosen.
    @State private var library: LibraryRequest?

    init(
        placeholder: String,
        tone: ChatBubbleTone,
        text: Binding<String>,
        stagedAttachments: Binding<[StagedAttachment]>,
        isInputFocused: Binding<Bool>,
        maxAttachments: Int,
        isRunning: Bool,
        queuesMidTurn: Bool = false,
        canStop: Bool = false,
        isStopping: Bool = false,
        isConnected: Bool,
        isSending: Bool,
        editingQueueItem: QueuedMessage? = nil,
        quote: MessageQuote? = nil,
        onRemoveQuote: @escaping () -> Void = {},
        onSend: @escaping () -> Void,
        onSendOther: @escaping () -> Void = {},
        onSaveQueueEdit: @escaping () -> Void = {},
        onCancelQueueEdit: @escaping () -> Void = {},
        onAbort: @escaping () -> Void,
        attachNotice: Binding<String?>,
        onPickPhotos: @escaping (PhotoSelection) -> Void,
        onPickFiles: @escaping ([URL]) -> Void = { _ in },
        onPasteImages: @escaping ([Data]) -> Void = { _ in },
        onCapturePhoto: @escaping (UIImage) -> Void = { _ in },
        onRetryAttachment: @escaping (UUID) -> Void = { _ in },
        onRemoveAttachment: @escaping (UUID) -> Void,
        onPreviewImages: @escaping ([ChatGalleryItem], Int) -> Void = { _, _ in },
        dictation: Dictation,
        dictationHints: @escaping Dictation.FetchHints,
        onSaveCorrection: @escaping @MainActor (DictationCorrection) async throws -> Void
    ) {
        self.placeholder = placeholder
        self.tone = tone
        self._text = text
        self._stagedAttachments = stagedAttachments
        self._isInputFocused = isInputFocused
        self.maxAttachments = maxAttachments
        self.isRunning = isRunning
        self.queuesMidTurn = queuesMidTurn
        self.canStop = canStop
        self.isStopping = isStopping
        self.isConnected = isConnected
        self.isSending = isSending
        self.editingQueueItem = editingQueueItem
        self.quote = quote
        self.onRemoveQuote = onRemoveQuote
        self.onSend = onSend
        self.onSendOther = onSendOther
        self.onSaveQueueEdit = onSaveQueueEdit
        self.onCancelQueueEdit = onCancelQueueEdit
        self.onAbort = onAbort
        self._attachNotice = attachNotice
        self.onPickPhotos = onPickPhotos
        self.onPickFiles = onPickFiles
        self.onPasteImages = onPasteImages
        self.onCapturePhoto = onCapturePhoto
        self.onRetryAttachment = onRetryAttachment
        self.onRemoveAttachment = onRemoveAttachment
        self.onPreviewImages = onPreviewImages
        self.dictation = dictation
        self.dictationHints = dictationHints
        self.onSaveCorrection = onSaveCorrection
    }

    private var isEditingQueue: Bool {
        editingQueueItem != nil
    }

    private var hasSubmittableContent: Bool {
        !text.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty
            || stagedAttachments.contains { $0.uploadedFile != nil }
    }

    private var isUploadingAny: Bool {
        stagedAttachments.contains { $0.uploadedFile == nil && $0.error == nil }
    }

    private var isBusy: Bool {
        isSending || isUploadingAny
    }

    private var canSend: Bool {
        isConnected && hasSubmittableContent && !isBusy
    }

    private var showsStop: Bool {
        isStopping || isRunning || (canStop && !isBusy)
    }

    private var canAddAttachments: Bool {
        isConnected && stagedAttachments.count < maxAttachments
    }

    public var body: some View {
        VStack(spacing: 6) {
            DictationNotice(dictation: dictation, onSave: onSaveCorrection)
            bar
        }
        .animation(.snappy(duration: 0.22), value: dictation.notice)
        .modifier(DictationUpkeep(dictation: dictation, text: text))
        // What is said was not meant for that message, and there the microphone has no button.
        .onChange(of: isEditingQueue) { dictation.cancel() }
    }

    @ViewBuilder private var editingWords: some View {
        Text(L10n.t("composer.editingQueue"))
            .font(GookoFont.secondaryMedium)
            .foregroundStyle(.primary)
        Text(L10n.t("composer.clearToDelete"))
            .font(GookoFont.secondary)
            .foregroundStyle(.secondary)
    }

    private var bar: some View {
        VStack(alignment: .leading, spacing: 0) {
            if isEditingQueue {
                HStack(spacing: 6) {
                    Image(icon: .pencil)
                        .font(GookoFont.badgeSemibold)
                        .foregroundStyle(.primary)
                    // Side by side where both fit whole, else one under the other.
                    ViewThatFits(in: .horizontal) {
                        HStack(spacing: 6) { editingWords.lineLimit(1) }
                        VStack(alignment: .leading, spacing: 2) { editingWords }
                    }
                    Spacer(minLength: 4)
                    Button(L10n.t("common.cancel")) {
                        onCancelQueueEdit()
                    }
                    .font(GookoFont.secondaryMedium)
                    .foregroundStyle(.secondary)
                    // Being stored, it cannot be taken back.
                    .disabled(isSending)
                }
                .padding(.horizontal, 14)
                .padding(.top, 10)
                .padding(.bottom, 6)
                Divider().opacity(0.35)
            }

            if let quote {
                ChatQuoteBar(quote: quote, onRemove: isEditingQueue ? nil : onRemoveQuote)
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
                    .padding(.horizontal, 10)
                    .padding(.top, 10)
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

            // Single-row concentric pill: 34 pt circles inside 44 pt hit targets + 2 pt outer padding = 7 pt inset
            // (7 + 17 = 24 pt outer corner radius). Buttons stay bottom-aligned as multi-line text grows upward.
            HStack(alignment: .bottom, spacing: 0) {
                attachMenu
                PasteableComposerTextView(
                    text: $text,
                    isFocused: $isInputFocused,
                    placeholder: currentPlaceholder,
                    followsEnd: dictation.isOn,
                    canPasteImages: canAddAttachments,
                    onPasteImages: onPasteImages
                )
                actions
            }
            .padding(.horizontal, 2)
            .padding(.vertical, 2)
        }
        .glassEffect(.regular, in: .rect(cornerRadius: 24))
        .padding(.horizontal, PageMetrics.margin)
        .padding(.bottom, 8)
        .animation(.snappy(duration: 0.22), value: stagedAttachments.map(\.id))
        .animation(.snappy(duration: 0.22), value: quote)
        .animation(.snappy(duration: 0.2), value: canSend)
        .animation(.snappy(duration: 0.2), value: isRunning)
        .animation(.snappy(duration: 0.2), value: canStop)
        .animation(.snappy(duration: 0.2), value: isStopping)
        .animation(.snappy(duration: 0.2), value: isBusy)
        .animation(.snappy(duration: 0.2), value: dictation.phase)
        .fullScreenCover(isPresented: $showCamera) {
            // Downsample and JPEG-encode once off the main actor instead of double-encoding a full-res shot.
            CameraPicker { image in
                onCapturePhoto(image)
            }
            .ignoresSafeArea()
        }
        .sheet(isPresented: $showAttachSheet, onDismiss: finishSelection) {
            AttachSheet(staged: stagedAttachments, limit: maxAttachments, action: $pendingAction)
        }
        .sheet(item: $library) { request in
            LibraryPicker(selection: request.selection) { selection in
                library = nil
                onPickPhotos(selection)
            }
        }
        .task(id: attachNotice) {
            guard attachNotice != nil else { return }
            try? await Task.sleep(for: .seconds(3))
            if !Task.isCancelled { attachNotice = nil }
        }
        .fileImporter(
            isPresented: $showFileImporter,
            allowedContentTypes: [.item],
            allowsMultipleSelection: true
        ) { result in
            switch result {
            case .success(let urls): if !urls.isEmpty { onPickFiles(urls) }
            case .failure(let error): attachNotice = error.textUnlessCancelled
            }
        }
    }

    private var currentPlaceholder: String {
        if isEditingQueue { return L10n.t("composer.editPlaceholder") }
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

    private func finishSelection() {
        if let selection = pendingAction?.committedSelection {
            onPickPhotos(selection)
        } else if case .camera = pendingAction {
            showCamera = true
        } else if case .files = pendingAction {
            showFileImporter = true
        } else if case .library(let selection) = pendingAction {
            library = LibraryRequest(selection: selection)
        }
        pendingAction = nil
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

    /// A round control of the bottom row: filled when it acts, quiet when it cannot (glass would sit on the card's glass).
    private func roundAction(_ icon: AppIcon, size: CGFloat = 15, enabled: Bool = true) -> some View {
        Image(icon: icon)
            .font(.system(size: size, weight: .bold))
            .foregroundStyle(enabled ? Color(uiColor: tone.onSend) : Color(.tertiaryLabel))
            .frame(width: 34, height: 34)
            .background(
                Circle().fill(enabled ? Color(uiColor: tone.send) : Color(.tertiarySystemFill))
            )
            .frame(width: 44, height: 44)
            .contentShape(Rectangle())
    }

    /// One that is always there or beside another: no shape around it.
    private func quietAction(_ icon: AppIcon, enabled: Bool = true) -> some View {
        Image(icon: icon)
            .font(.system(size: 17, weight: .medium))
            .foregroundStyle(enabled ? Color.primary : Color(.tertiaryLabel))
            .frame(width: 44, height: 44)
            .contentShape(Rectangle())
    }

    private var queueCapsule: some View {
        HStack(spacing: 3) {
            Image(icon: .arrowUp)
                .font(GookoFont.badgeSemibold)
            Text(L10n.t("composer.queueButton"))
                .font(GookoFont.secondaryMedium)
        }
        .foregroundStyle(Color(uiColor: tone.onSend))
        .padding(.horizontal, 12)
        .frame(minHeight: 34)
        .background(Capsule().fill(Color(uiColor: tone.send)))
        .padding(5)
        .contentShape(Rectangle())
    }

    private var busyAction: some View {
        ProgressView()
            .controlSize(.small)
            .tint(Color(uiColor: tone.onSend))
            .frame(width: 34, height: 34)
            .background(Circle().fill(Color(uiColor: tone.send)))
            .frame(width: 44, height: 44)
    }

    /// The microphone stands where Send does until there is something to send. When Stop, or files that can go, need that
    /// place, it stands beside them, quiet: Stop is always there while AI works.
    @ViewBuilder
    private var actions: some View {
        if isEditingQueue || !(dictation.isOn || text.isEmpty) {
            actionButton
        } else if dictation.isOn {
            dictationButton(quiet: showsStop)
            if showsStop { stopButton }
        } else {
            let isTaken = showsStop || isBusy || hasSubmittableContent
            dictationButton(quiet: isTaken)
            if isTaken { actionButton }
        }
    }

    /// Works without the computer too: what is said waits in the composer.
    private func dictationButton(quiet: Bool) -> some View {
        Button {
            if dictation.isOn { dictation.stop() } else { dictation.start(writing: $text, hints: dictationHints) }
        } label: {
            switch dictation.phase {
            case .idle:
                if quiet { quietAction(.microphone) } else { roundAction(.microphoneFill) }
            case .listening:
                Group {
                    if quiet { quietAction(.voiceHigh) } else { roundAction(.voiceHigh) }
                }
                .symbolEffect(.variableColor.iterative, options: .repeating, isActive: !reduceMotion)
            case .starting, .downloading, .finishing:
                if quiet { ProgressView().controlSize(.small).frame(width: 44, height: 44) } else { busyAction }
            }
        }
        .buttonStyle(.pressable)
        .accessibilityLabel(L10n.t(dictation.isOn ? "dictation.stopA11y" : "dictation.title"))
    }

    private var stopButton: some View {
        // Still a button while it stops, as on desktop: a second Stop takes back what was sent since, or tries again.
        Button(action: onAbort) {
            if isStopping { busyAction } else { roundAction(.stopFill, size: 12, enabled: isConnected) }
        }
        .buttonStyle(.pressable)
        .disabled(!isConnected)
        .accessibilityLabel(L10n.t(isStopping ? "composer.stoppingA11y" : "composer.stopA11y"))
    }

    private func send(_ action: () -> Void) {
        dictation.sent(text)
        action()
    }

    @ViewBuilder
    private var actionButton: some View {
        if isEditingQueue {
            if isBusy {
                busyAction
            } else {
                Button(action: onSaveQueueEdit) {
                    roundAction(hasSubmittableContent ? .checkmark1 : .trashCan, size: 14, enabled: isConnected)
                }
                .buttonStyle(.pressable)
                .disabled(!isConnected)
                .accessibilityLabel(
                    hasSubmittableContent ? L10n.t("composer.saveEditA11y") : L10n.t("composer.clearDeleteA11y"))
            }
        } else if showsStop && !hasSubmittableContent {
            stopButton
        } else if isBusy {
            busyAction
                .accessibilityLabel(isUploadingAny ? L10n.t("composer.uploadingA11y") : L10n.t("composer.sendingA11y"))
        } else if canSend && isRunning {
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
                if queuesMidTurn { queueCapsule } else { roundAction(.arrowUp, size: 16) }
            } primaryAction: {
                send(onSend)
            }
            .buttonStyle(.plain)
            .accessibilityLabel(queuesMidTurn ? L10n.t("composer.enqueueA11y") : L10n.t("composer.sendA11y"))
        } else {
            Button {
                send(onSend)
            } label: {
                roundAction(.arrowUp, size: 16, enabled: canSend)
            }
            .buttonStyle(.pressable)
            .disabled(!canSend)
            .accessibilityLabel(L10n.t("composer.sendA11y"))
        }
    }

    @ViewBuilder
    private func stagedChip(_ item: StagedAttachment) -> some View {
        if let img = item.previewImage {
            stagedImageChip(item, image: img)
        } else if item.uploadedFile?.isRenderableInlineImage == true || item.uploadedFile?.isVideo == true
            || (item.isPicture && item.error == nil && item.uploadedFile == nil)
        {
            // Reserve the thumb frame while the host preview loads so the tray never jumps from a file card.
            let shape = RoundedRectangle(cornerRadius: 16, style: .continuous)
            ZStack(alignment: .topTrailing) {
                ZStack {
                    Color(.tertiarySystemFill)
                    ProgressView()
                        .controlSize(.small)
                }
                .frame(width: Self.thumbSize, height: Self.thumbSize)
                .clipShape(shape)
                .overlay {
                    shape.strokeBorder(Color.primary.opacity(0.1), lineWidth: 0.5)
                }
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
                    .frame(width: 40, height: 40, alignment: .topTrailing)
                    .padding(.top, 4)
                    .padding(.trailing, 4)
                    .contentShape(Rectangle())
                }
                .buttonStyle(.pressable)
                .accessibilityLabel(L10n.t("composer.removeAttachmentA11y", item.name))
            }
            .frame(width: Self.thumbSize, height: Self.thumbSize)
        } else {
            stagedFileChip(item)
        }
    }

    @ViewBuilder
    private func stagedImageChip(_ item: StagedAttachment, image: UIImage) -> some View {
        let shape = RoundedRectangle(cornerRadius: 16, style: .continuous)
        ZStack(alignment: .topTrailing) {
            Color.clear
                .overlay {
                    Image(uiImage: image)
                        .resizable()
                        .scaledToFill()
                        .allowsHitTesting(false)
                }
                .frame(width: Self.thumbSize, height: Self.thumbSize)
                .clipShape(shape)
                .overlay {
                    if item.uploadedFile == nil && item.error == nil {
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
                .contentShape(shape)
                .onTapGesture {
                    if item.canRetry {
                        onRetryAttachment(item.id)
                    } else if item.error == nil {
                        preview(item)
                    }
                }
                .accessibilityLabel(L10n.t(item.isVideo ? "attach.video" : "attach.photo"))
                .accessibilityValue(item.uploadState ?? "")
                .accessibilityHint(item.canRetry ? L10n.t("common.retry") : "")
                .accessibilityAddTraits(item.canRetry || (item.error == nil && !item.isVideo) ? .isButton : [])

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
                .frame(width: 40, height: 40, alignment: .topTrailing)
                .padding(.top, 4)
                .padding(.trailing, 4)
                .contentShape(Rectangle())
            }
            .buttonStyle(.pressable)
            .accessibilityLabel(L10n.t("composer.removeAttachmentA11y", item.name))
        }
        .frame(width: Self.thumbSize, height: Self.thumbSize)
    }

    /// The pictures in the tray, full screen from the one tapped: the host's copy once uploaded, the tray's until then.
    private func preview(_ item: StagedAttachment) {
        let pictures = stagedAttachments.filter { $0.previewImage != nil && !$0.isVideo && $0.error == nil }
        guard let index = pictures.firstIndex(where: { $0.id == item.id }) else { return }
        let items = pictures.map {
            ChatGalleryItem(
                source: $0.uploadedFile.map(ChatImageSource.file) ?? .pending(path: $0.id.uuidString),
                preview: $0.previewImage)
        }
        onPreviewImages(items, index)
    }

    @ViewBuilder
    private func stagedFileChip(_ item: StagedAttachment) -> some View {
        let shape = RoundedRectangle(cornerRadius: 16, style: .continuous)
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
                minWidth: 138, maxWidth: 210, minHeight: Self.thumbSize, maxHeight: Self.thumbSize, alignment: .leading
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
        .frame(height: Self.thumbSize)
    }
}

/// The library asked for from the attach sheet: a new one each time, so the picker starts from what that sheet had chosen.
private struct LibraryRequest: Identifiable {
    let id = UUID()
    let selection: PhotoSelection
}

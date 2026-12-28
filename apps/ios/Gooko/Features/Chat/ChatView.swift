import PhotosUI
import SwiftUI
import UIKit
import UniformTypeIdentifiers

public struct ChatView: View {
    @Bindable var appState: AppState
    @Environment(\.scenePhase) private var scenePhase
    let conversationId: String
    let initialJumpSeq: Int?
    /// What it is called until its own title is known (`HomeRoute.conversation`).
    let title: String?
    /// The chat it takes the place of (`ChatSwitchFade`).
    private let switchedFrom: ChatSwitchCover?

    @State private var draftText = ""
    @State var attachNotice: String?
    @State var stagedAttachments: [StagedAttachment] = []
    @State private var isSending = false
    @State private var sendError: String?
    /// Why the last Stop did not get through, or may not have: said while there is still something to stop.
    @State private var stopError: String?
    /// Something asked for that could not be done, said for a moment at the top.
    @State private var notice: String?
    /// For the composer's message (`sendSignature`), a quick prompt and "继续": each is sent on its own.
    @State private var messageRetry = RetryKey()
    @State private var quickPromptRetry = RetryKey()
    @State private var continueRetry = RetryKey()
    @State private var answerRetry = RetryKey()
    @State private var isNearBottom = true
    @State private var isNearTopEdge = false
    @State private var scrollToBottomTick = 0
    @State private var unseenWhileScrolledUp = 0
    @State private var lastSeenBottomItemId: String?
    @State private var hasLiveReplyBelow = false
    @State private var doneToastNonce = 0
    @State private var doneToast: String?
    @State private var jumpRowId: String?
    @State private var jumpNonce = 0
    @State private var showHistory = false
    @State private var historySearch = ChatHistorySearch()
    @State private var keepsHistorySearch = false
    @State private var historyJumpTask: Task<Void, Never>?
    /// Its messages are on screen, or it is known to have none to show.
    @State private var isShown = false
    @State private var safeFrame: CGRect = .zero
    @State private var listFrame: CGRect = .zero
    @State private var selectionText: ChatPresentedText?
    @State private var isSendingContinue = false
    @State private var isSendingQuickPrompt = false
    @State private var showSessionDetail = false
    @State private var showDecisionSheet = false
    @State private var autoPresentedDecisionCallId: String?
    @State private var submittingDecisionCallId: String?
    /// The answers were sent and the card's sheet slides away.
    @State private var isDecisionSheetClosing = false
    @State private var inFlightDecisionCallId: String?
    @State var queueEditor = ChatQueueEditor()

    @State private var sendHapticTick = 0
    @State private var warningHapticTick = 0
    @State var errorHapticTick = 0
    @State private var turnCompleteHapticTick = 0
    @State private var attentionHapticTick = 0

    @State var isInputFocused = false
    @Environment(\.dismiss) private var dismiss
    @Environment(\.switchConversation) private var switchConversation

    init(
        appState: AppState,
        conversationId: String,
        initialJumpSeq: Int? = nil,
        title: String? = nil,
        switchedFrom: ChatSwitchCover? = nil
    ) {
        self.appState = appState
        self.conversationId = conversationId
        self.initialJumpSeq = initialJumpSeq
        self.title = title
        self.switchedFrom = switchedFrom
        _draftText = State(initialValue: appState.draftStore.text(for: conversationId))
        _stagedAttachments = State(initialValue: appState.draftStore.attachments(for: conversationId))
    }

    private var viewModel: ConversationViewModel {
        appState.viewModel(for: conversationId)
    }

    /// The draft the composer shows: the conversation's, or the queued message's being edited.
    var composerKey: String {
        queueEditor.isEditing ? ComposerDraftStore.queueEditKey(conversationId) : conversationId
    }

    private var conversationInfo: ConversationInfo? {
        appState.conversations.first(where: { $0.id == conversationId }) ?? viewModel.info
    }

    var isReadOnly: Bool { conversationInfo?.isReadOnly == true }

    private var assistantInfo: AssistantInfo? {
        appState.assistants.first(where: { $0.conversationId == conversationId })
    }

    private var tone: ChatBubbleTone {
        .resolve(conversationId: conversationId, kind: conversationInfo?.kind, tint: assistantInfo?.tint)
    }

    private var isGenerating: Bool { viewModel.state.isTurnGoing }

    /// Whether a message sent now shows before the host has it: not one that belongs at the tail while an older part of the
    /// conversation is on screen.
    private var showsSendsAtOnce: Bool {
        !viewModel.sendStartsTurn || !viewModel.anchorHasNewer
    }

    private var showsQueue: Bool {
        !isReadOnly
            && (!viewModel.queuedMessages.isEmpty || !viewModel.queueing.isEmpty)
    }

    /// What stands over the composer now: its coming and going is animated, not what changes inside.
    private var barsOverComposer: [String] {
        [
            viewModel.unsent.isEmpty ? nil : "unsent", (stopError ?? sendError) == nil ? nil : "error",
            showsQueue ? "queue" : nil, activePendingDecisions?.callId,
            viewModel.pendingSecretRequest?.id,
        ].compactMap { $0 } + viewModel.routineSecretNotices.map(\.id) + viewModel.mcpSignInNotices.map(\.id)
    }

    /// The card to show: once its turn has ended, or now when the running turn waits on it or goes on without it (`inTurn`).
    private var activePendingDecisions: PendingDecisionBatch? {
        guard !isReadOnly,
            conversationInfo?.setup != "preparing",
            conversationInfo?.setup != "failed",
            let batch = viewModel.pendingDecisions,
            !isGenerating || batch.inTurn,
            (!batch.submitting || inFlightDecisionCallId == batch.callId),
            batch.callId != submittingDecisionCallId, batch.callId != viewModel.answeringCallId
        else { return nil }
        return batch
    }

    /// What the bars, the composer and the keyboard cover of the full-screen list.
    private var listInsets: EdgeInsets {
        guard safeFrame.height > 0, listFrame.height > 0 else { return EdgeInsets() }
        return EdgeInsets(
            top: max(0, safeFrame.minY - listFrame.minY), leading: 0, bottom: max(0, listFrame.maxY - safeFrame.maxY),
            trailing: 0)
    }

    /// An assistant's chat: the one before it, on a button in the bar.
    private var otherAssistant: ConversationInfo? {
        guard switchConversation != nil, !isReadOnly, ["main", "assistant"].contains(conversationInfo?.kind) else {
            return nil
        }
        return RecentAssistants.other(
            than: conversationId, recent: appState.recentAssistantIds, assistants: appState.conversations.homeAssistants
        )
    }

    /// On the back button. Not the assistants when the bar has their dots, nor finished tasks, which Home says nothing of.
    private var otherUnreadCount: Int {
        let shown = otherAssistant == nil ? [] : appState.conversations.homeAssistants.map(\.id)
        return appState.conversations.count {
            $0.unread && $0.id != conversationId && $0.doneAt == nil && $0.setup != "archived"
                && !shown.contains($0.id)
        }
    }

    private var composerPlaceholder: String {
        if let title = conversationInfo?.title, !title.isEmpty {
            return L10n.t("chat.askPlaceholder", title)
        }
        return L10n.t("chat.messagePlaceholder")
    }

    public var body: some View {
        // The safe region (between the bars, the composer and the keyboard), measured by a clear view that respects
        // it; the list runs full screen in front and keeps its messages inside that region with content insets.
        Color.clear
            .background(Color(uiColor: ChatPalette.canvasBackground).ignoresSafeArea())
            .onGeometryChange(for: CGRect.self) {
                $0.frame(in: .global)
            } action: {
                safeFrame = $0
            }
            .overlay {
                ChatHistoryList(
                    appState: appState,
                    viewModel: viewModel,
                    bubbleTone: tone,
                    mentions: MentionTarget.targets(
                        appState.assistants, home: appState.conversations.first { $0.kind == "main" }),
                    isGenerating: isGenerating,
                    scrollToBottomTick: scrollToBottomTick,
                    jumpRowId: jumpRowId,
                    jumpNonce: jumpNonce,
                    insets: listInsets,
                    onNearBottomChange: { near in
                        isNearBottom = near
                        if near {
                            unseenWhileScrolledUp = 0
                            hasLiveReplyBelow = false
                            lastSeenBottomItemId = viewModel.displayItems.last?.id
                        } else {
                            if lastSeenBottomItemId == nil {
                                lastSeenBottomItemId = viewModel.displayItems.last?.id
                            }
                            if isGenerating && !viewModel.anchorHasNewer {
                                hasLiveReplyBelow = true
                            }
                        }
                    },
                    onNearTopEdgeChange: { isNearTopEdge = $0 },
                    onNeedOlder: { loadOlderHistoryIfNeeded() },
                    onContinue: { Task { await sendContinue() } },
                    onSendFailed: fail,
                    onSelectText: { selectionText = $0 },
                    onQuote: replyToQuote,
                    onOpenQuote: { seq in Task { await jumpToSeq(seq) } },
                    onDone: { message in
                        doneToastNonce += 1
                        withAnimation(.snappy(duration: 0.2)) { doneToast = message }
                    },
                    onShown: { isShown = true }
                )
                .onGeometryChange(for: CGRect.self) {
                    $0.frame(in: .global)
                } action: {
                    listFrame = $0
                }
                // The list draws its own progressive blur under the bars and the composer (ChatEdgeBlurView).
                .ignoresSafeArea()
            }
            .overlay {
                ChatOpeningCover(
                    isReady: isShown, grace: switchedFrom == nil ? .milliseconds(100) : ChatSwitchFade.longest)
                if viewModel.loaded && viewModel.displayItems.isEmpty && viewModel.outgoing.isEmpty && !isGenerating
                    && !viewModel.state.isCompacting
                {
                    ContentUnavailableView(
                        conversationInfo?.title ?? L10n.t("chat.startConversation"),
                        systemImage: "bubble.left.and.bubble.right"
                    )
                }
            }
            // Overlays, not rows: nothing here moves the messages.
            .overlay(alignment: .top) {
                ZStack {
                    if let error = viewModel.compactionError {
                        Button {
                            viewModel.dismissCompactionError()
                        } label: {
                            Label(L10n.t("chat.compactionError", error), systemImage: "exclamationmark.circle")
                                .font(GookoFont.meta)
                                .lineLimit(2)
                                .padding(.horizontal, 12)
                                .padding(.vertical, 8)
                        }
                        .buttonStyle(.plain)
                        .glassEffect(.regular, in: .capsule)
                        .padding(.horizontal, 16)
                        .padding(.top, 8)
                        .motionTransition(.move(edge: .top).combined(with: .opacity))
                        .task(id: error) {
                            try? await Task.sleep(for: .seconds(5))
                            guard !Task.isCancelled else { return }
                            viewModel.dismissCompactionError()
                        }
                    } else if let shown = notice ?? queueEditor.noticeMessage {
                        ChatNoticeToast(message: shown) {
                            if notice == shown { notice = nil }
                            if queueEditor.noticeMessage == shown { queueEditor.noticeMessage = nil }
                        }
                    } else if let doneToast {
                        Label(doneToast, systemImage: "checkmark")
                            .font(GookoFont.metaMedium)
                            .padding(.horizontal, 12)
                            .padding(.vertical, 6)
                            .glassEffect(.regular, in: .capsule)
                            .padding(.top, 8)
                            .motionTransition(.move(edge: .top).combined(with: .opacity))
                            .task(id: doneToastNonce) {
                                try? await Task.sleep(for: .seconds(1.3))
                                guard !Task.isCancelled else { return }
                                withAnimation(.easeOut(duration: 0.2)) { self.doneToast = nil }
                            }
                    } else if viewModel.loadingHistory && isNearTopEdge {
                        ProgressView()
                            .controlSize(.small)
                            .padding(8)
                            .glassEffect(.regular, in: .circle)
                            .padding(.top, 8)
                            .transition(.opacity)
                    }
                }
                .animation(.easeOut(duration: 0.15), value: viewModel.loadingHistory && isNearTopEdge)
            }
            .overlay(alignment: .bottom) {
                ZStack {
                    if viewModel.anchorHasNewer && viewModel.loaded {
                        Button {
                            UIImpactFeedbackGenerator(style: .light).impactOccurred()
                            // The newest messages come from the host: this window is an older part of the conversation.
                            guard appState.connectionStatus == .connected else {
                                notice = L10n.t("error.notConnected")
                                return
                            }
                            appState.exitAnchorMode(conversation: conversationId)
                            unseenWhileScrolledUp = 0
                            hasLiveReplyBelow = false
                            lastSeenBottomItemId = viewModel.displayItems.last?.id
                            scrollToBottomTick += 1
                        } label: {
                            HStack(spacing: 5) {
                                Image(systemName: "arrow.down")
                                    .font(GookoFont.badgeSemibold)
                                Text(L10n.t("chat.jumpLatest"))
                                    .font(GookoFont.metaSemibold)
                            }
                            .padding(.horizontal, 14)
                            .frame(height: 34)
                        }
                        .buttonStyle(.glass)
                        .buttonBorderShape(.capsule)
                        .padding(.bottom, 12)
                        .motionTransition(.opacity.combined(with: .scale(scale: 0.9)))
                    }
                }
                .animation(.snappy(duration: 0.2), value: viewModel.anchorHasNewer)
            }
            .overlay(alignment: .bottomTrailing) {
                ZStack {
                    if !viewModel.anchorHasNewer && !isNearBottom && viewModel.loaded {
                        ChatScrollToBottomButton(
                            unseenCount: unseenWhileScrolledUp,
                            showLiveDot: isGenerating || hasLiveReplyBelow
                        ) {
                            UIImpactFeedbackGenerator(style: .light).impactOccurred()
                            unseenWhileScrolledUp = 0
                            hasLiveReplyBelow = false
                            lastSeenBottomItemId = viewModel.displayItems.last?.id
                            scrollToBottomTick += 1
                        }
                    }
                }
                .animation(.snappy(duration: 0.2), value: isNearBottom)
                .animation(.snappy(duration: 0.2), value: unseenWhileScrolledUp)
                .animation(.snappy(duration: 0.2), value: isGenerating || hasLiveReplyBelow)
                .onChange(of: DisplayItemsTailKey(viewModel.displayItems)) { _, _ in
                    if isNearBottom || viewModel.anchorHasNewer {
                        lastSeenBottomItemId = viewModel.displayItems.last?.id
                        unseenWhileScrolledUp = 0
                        hasLiveReplyBelow = false
                    } else {
                        unseenWhileScrolledUp = ChatUnseenTracker.countUnseen(
                            in: viewModel.displayItems, after: lastSeenBottomItemId)
                    }
                }
                .onChange(of: isGenerating) { _, generating in
                    if generating && !isNearBottom && !viewModel.anchorHasNewer {
                        hasLiveReplyBelow = true
                    }
                }
            }
            .safeAreaInset(edge: .top, spacing: 0) {
                VStack(spacing: 6) {
                    if appState.presentedStatus != .connected {
                        HStack(spacing: 10) {
                            if appState.presentedStatus.isTerminalError {
                                Image(systemName: "exclamationmark.triangle.fill")
                                    .font(GookoFont.meta)
                                    .foregroundStyle(AlertTone.unpaired.color)
                            } else if appState.presentedStatus == .connecting {
                                ProgressView()
                                    .controlSize(.mini)
                            } else {
                                Image(systemName: "wifi.slash")
                                    .font(GookoFont.badgeMedium)
                                    .foregroundStyle(.secondary)
                            }
                            Text(appState.presentedStatus.displayLabel)
                                .font(GookoFont.metaMedium)
                                .foregroundStyle(.primary)
                                .lineLimit(1)
                            if !appState.presentedStatus.isTerminalError {
                                Button {
                                    appState.reconnectNow()
                                } label: {
                                    HStack(spacing: 4) {
                                        Image(systemName: "arrow.clockwise")
                                            .font(GookoFont.badgeSemibold)
                                        Text(L10n.t("common.retry"))
                                            .font(GookoFont.badgeSemibold)
                                    }
                                    .foregroundStyle(.primary)
                                    .padding(.horizontal, 10)
                                    .padding(.vertical, 5)
                                    .background(Color(.tertiarySystemFill), in: Capsule())
                                }
                                .buttonStyle(.plain)
                            }
                        }
                        .padding(.leading, 14)
                        .padding(.trailing, appState.presentedStatus.isTerminalError ? 14 : 6)
                        .padding(.vertical, 6)
                        .glassEffect(.regular, in: .capsule)
                        .padding(.top, 6)
                        .frame(maxWidth: .infinity)
                        .motionTransition(.move(edge: .top).combined(with: .opacity))
                    }
                }
                .animation(.snappy(duration: 0.2), value: appState.presentedStatus)
            }
            .safeAreaInset(edge: .bottom, spacing: 0) {
                VStack(spacing: 6) {
                    ChatJobsPill(
                        appState: appState, conversationId: conversationId,
                        running: isReadOnly ? 0 : conversationInfo?.runningJobs ?? 0, isTyping: isInputFocused)
                    if !viewModel.unsent.isEmpty {
                        unsentBanner
                            .padding(.horizontal, 16)
                    }
                    if let failure = stopError ?? sendError {
                        ChatSendErrorRow(message: failure, onRetry: canRetrySend ? { retrySend() } : nil) {
                            if stopError != nil { stopError = nil } else { sendError = nil }
                        }
                        .padding(.horizontal, 16)
                    }
                    if showsQueue {
                        ChatQueueDockView(
                            appState: appState,
                            queue: viewModel.queuedMessages,
                            waiting: viewModel.queueing,
                            waitingLabel: viewModel.state.isCompacting
                                ? L10n.t("queue.afterCompaction") : L10n.t("queue.sending"),
                            editingId: queueEditor.editingItem?.id,
                            busyItemId: queueEditor.busyItemId,
                            onSteerNow: { item in
                                Task {
                                    if let e = await queueEditor.steerNow(
                                        item, appState: appState, conversationId: conversationId)
                                    {
                                        fail(e)
                                    }
                                }
                            },
                            onEdit: { item in
                                queueEditor.beginEdit(
                                    item, appState: appState, conversationId: conversationId, draftText: $draftText,
                                    stagedAttachments: $stagedAttachments, focus: $isInputFocused)
                            },
                            onCancelEdit: {
                                queueEditor.cancelEdit(
                                    appState: appState, conversationId: conversationId, draftText: $draftText,
                                    stagedAttachments: $stagedAttachments)
                            },
                            onDelete: { item in
                                Task {
                                    if let e = await queueEditor.deleteItem(
                                        item, appState: appState, conversationId: conversationId, draftText: $draftText,
                                        stagedAttachments: $stagedAttachments)
                                    {
                                        fail(e)
                                    }
                                }
                            },
                            onClearAll: {
                                Task {
                                    if let e = await queueEditor.clearAll(
                                        appState: appState, conversationId: conversationId, draftText: $draftText,
                                        stagedAttachments: $stagedAttachments)
                                    {
                                        fail(e)
                                    }
                                }
                            },
                            onPreviewImages: {
                                ChatImageViewerController.present($0, at: $1, appState: appState)
                            }
                        )
                    }
                    if let batch = activePendingDecisions {
                        Button {
                            isInputFocused = false
                            showDecisionSheet = true
                        } label: {
                            HStack(spacing: 8) {
                                Image(systemName: "questionmark.circle")
                                    .font(GookoFont.secondaryMedium)
                                    .foregroundStyle(.secondary)
                                Text(batch.questions.first?.header ?? L10n.t("chat.decisionPending"))
                                    .font(GookoFont.metaSemibold)
                                    .foregroundStyle(.primary)
                                    .lineLimit(1)
                                Spacer(minLength: 8)
                                Text(
                                    batch.questions.count > 1
                                        ? L10n.t("chat.decisionCount", batch.questions.count)
                                        : L10n.t("chat.decisionTapReply")
                                )
                                .font(GookoFont.metaMedium)
                                .foregroundStyle(.secondary)
                                Image(systemName: "chevron.up")
                                    .font(GookoFont.badgeSemibold)
                                    .foregroundStyle(.secondary)
                            }
                            .padding(.horizontal, 14)
                            .frame(height: 36)
                            .contentShape(Capsule())
                        }
                        .buttonStyle(.plain)
                        .glassEffect(.regular.interactive(), in: .capsule)
                        .padding(.horizontal, 16)
                    }

                    if !isReadOnly {
                        ChatDockNotices(appState: appState, conversationId: conversationId, viewModel: viewModel)
                    }

                    if !isReadOnly, let secretRequest = viewModel.pendingSecretRequest {
                        ChatSecretRequestCard(appState: appState, request: secretRequest)
                            .id(secretRequest.id)
                    }

                    if isReadOnly {
                        HStack(spacing: 6) {
                            Image(systemName: "eye")
                                .font(GookoFont.meta)
                            Text(L10n.t("chat.removedAssistant"))
                                .font(GookoFont.meta)
                        }
                        .foregroundStyle(.secondary)
                        .padding(.horizontal, 16)
                        .frame(height: 36)
                        .glassEffect(.regular, in: .capsule)
                        .padding(.bottom, 10)
                    } else {
                        ChatComposerBar(
                            placeholder: composerPlaceholder,
                            tone: tone,
                            text: $draftText,
                            stagedAttachments: $stagedAttachments,
                            isInputFocused: $isInputFocused,
                            maxAttachments: appState.uploadLimits.maxFiles,
                            isRunning: isGenerating,
                            canStop: viewModel.canStop,
                            isStopping: viewModel.isStopping,
                            isConnected: appState.connectionStatus == .connected,
                            isSending: isSending || queueEditor.busyItemId != nil,
                            editingQueueItem: queueEditor.editingItem,
                            quote: queueEditor.isEditing ? queueEditor.editingItem?.quote : draftQuote,
                            onRemoveQuote: { appState.draftStore.setQuote(nil, for: conversationId) },
                            onSend: { Task { await performSend(mode: .prompt) } },
                            onQueue: { Task { await performSend(mode: .followUp) } },
                            onSaveQueueEdit: {
                                Task {
                                    if let e = await queueEditor.saveEdit(
                                        appState: appState, conversationId: conversationId, draftText: $draftText,
                                        stagedAttachments: $stagedAttachments)
                                    {
                                        fail(e)
                                    } else {
                                        sendHapticTick += 1
                                    }
                                }
                            },
                            onCancelQueueEdit: {
                                queueEditor.cancelEdit(
                                    appState: appState, conversationId: conversationId, draftText: $draftText,
                                    stagedAttachments: $stagedAttachments)
                            },
                            onAbort: { Task { await performAbort() } },
                            attachNotice: $attachNotice,
                            onPickPhotos: handlePickedPhotos,
                            onPickFiles: { urls in Task { await handlePickedFiles(urls) } },
                            onPasteImages: { images in Task { await handlePastedImages(images) } },
                            onCapturePhoto: { image in Task { await handleCapturedPhoto(image) } },
                            onRetryAttachment: { id in retryStagedAttachment(id: id) },
                            onRemoveAttachment: { id in
                                UIImpactFeedbackGenerator(style: .light).impactOccurred()
                                appState.draftStore.removeAttachment(id: id, for: composerKey)
                                stagedAttachments = appState.draftStore.attachments(for: composerKey)
                            },
                            onPreviewImages: {
                                ChatImageViewerController.present($0, at: $1, appState: appState)
                            }
                        )
                        .syncComposerDraft(
                            store: appState.draftStore,
                            conversationId: composerKey,
                            text: $draftText,
                            stagedAttachments: $stagedAttachments,
                            isInputFocused: isInputFocused
                        )
                        .modifier(
                            SharedContentReceiver(
                                appState: appState, conversationId: conversationId, text: $draftText,
                                isInputFocused: $isInputFocused, paused: queueEditor.isEditing,
                                attach: handlePickedFiles)
                        )
                        .task(
                            id: stagedAttachments.filter {
                                $0.previewImage == nil
                                    && ($0.uploadedFile?.isRenderableInlineImage == true
                                        || $0.uploadedFile?.isVideo == true)
                            }.map(\.id)
                        ) {
                            await ComposerHostPreviews.load(stagedAttachments, appState: appState)
                        }
                    }
                }
                .padding(.top, 10)
                .animation(.snappy(duration: 0.22), value: barsOverComposer)
            }
            .modifier(ChatSwitchFade(from: switchedFrom, isReady: isShown))
            .navigationBarTitleDisplayMode(.inline)
            .navigationBarBackButtonHidden(otherUnreadCount > 0)
            .toolbar {
                if otherUnreadCount > 0 {
                    ToolbarItem(placement: .topBarLeading) {
                        ChatBackButton(unread: otherUnreadCount) { dismiss() }
                    }
                }
                ToolbarItem(placement: .principal) {
                    ChatTitleItem(
                        appState: appState,
                        conversationId: conversationId,
                        info: conversationInfo,
                        assistant: assistantInfo,
                        title: title,
                        isReadOnly: isReadOnly,
                        other: otherAssistant,
                        onSearch: openHistory,
                        onLeave: { isInputFocused = false },
                        onOpenDetail: { showSessionDetail = true }
                    )
                }
                .sharedBackgroundVisibility(.hidden)
                if let otherAssistant {
                    ToolbarItem(placement: .topBarTrailing) {
                        ChatSwitchButton(
                            other: otherAssistant,
                            spec: appState.assistants.first { $0.conversationId == otherAssistant.id }?.avatar)
                    }
                    .sharedBackgroundVisibility(.hidden)
                } else {
                    ToolbarItem(placement: .topBarTrailing) {
                        Button(action: openHistory) { Image(systemName: "magnifyingglass") }
                            .accessibilityLabel(L10n.t("chat.history.title"))
                    }
                }
            }
            .sheet(isPresented: $showSessionDetail) {
                if let info = conversationInfo {
                    SessionDetailSheet(
                        appState: appState,
                        conversation: info,
                        onSendPrompt: { prompt in
                            Task { await sendQuickPrompt(prompt) }
                        }
                    )
                }
            }
            .sheet(isPresented: $showDecisionSheet, onDismiss: decisionSheetClosed) {
                if let batch = activePendingDecisions {
                    DecisionSheetView(
                        batch: batch, draft: decisionDraft(for: batch.callId),
                        onSubmit: { sendDecisionAnswers($0, to: batch.callId) },
                        onApproveUpdate: { await approveUpdate($0) })
                }
            }
            .onChange(
                of:
                    "\(viewModel.pendingDecisions?.callId ?? "")|\(activePendingDecisions?.callId ?? "")|\(viewModel.anchorHasNewer)"
            ) { _, _ in
                if submittingDecisionCallId != nil && viewModel.pendingDecisions?.callId != submittingDecisionCallId {
                    submittingDecisionCallId = nil
                }
                // The card is gone: the answers did arrive.
                if viewModel.pendingDecisions == nil, sendError == L10n.t("decision.unconfirmed") { sendError = nil }
                guard let batch = activePendingDecisions else {
                    showDecisionSheet = false
                    return
                }
                let newCallId = batch.callId
                // Nothing waits on it: it does not cover what is being written. Its bar above the composer opens it.
                if batch.keepsWorking && isInputFocused { return }
                if !viewModel.anchorHasNewer && autoPresentedDecisionCallId != newCallId {
                    autoPresentedDecisionCallId = newCallId
                    isInputFocused = false
                    showDecisionSheet = true
                }
            }
            .task(id: conversationId) {
                if let seq = initialJumpSeq {
                    appState.subscribe(conversation: conversationId)
                    await jumpToSeq(seq)
                } else {
                    appState.exitAnchorMode(conversation: conversationId)
                    appState.subscribe(conversation: conversationId)
                }
                defer {
                    historyJumpTask?.cancel()
                    appState.unsubscribe(conversation: conversationId)
                }
                // A glimpse (the launch's Gooko under a notification tapped at launch) leaves its notifications.
                try? await Task.sleep(for: .milliseconds(400))
                guard !Task.isCancelled else { return }
                appState.pushManager.clearDeliveredNotifications(for: conversationId)
                if conversationInfo?.unread == true {
                    appState.markRead(conversation: conversationId)
                }
                while !Task.isCancelled {
                    try? await Task.sleep(for: .seconds(3600))
                }
            }
            .task(
                id:
                    "\(conversationId)|\(appState.connectionStatus == .connected)|\(conversationInfo?.unread == true)|\(scenePhase == .active)"
            ) {
                guard scenePhase == .active, !isReadOnly, appState.connectionStatus == .connected,
                    conversationInfo?.unread == true
                else { return }
                appState.markRead(conversation: conversationId)
            }
            .sheet(isPresented: $showHistory, onDismiss: historyClosed) {
                ChatHistorySheet(
                    appState: appState,
                    conversationId: conversationId,
                    assistantName: conversationInfo?.kind == "session" ? nil : conversationInfo?.title,
                    search: $historySearch,
                    onGoTo: goToRecord
                )
            }
            .sheet(item: $selectionText) { item in
                ChatTextSelectionSheet(item: item, onQuote: replyToQuote)
            }
            .onChange(of: viewModel.queuedMessages) { _, newQueue in
                queueEditor.reconcile(
                    queue: newQueue, appState: appState, conversationId: conversationId, draftText: $draftText,
                    stagedAttachments: $stagedAttachments)
            }
            .onChange(of: viewModel.canStop) { _, canStop in
                if !canStop { stopError = nil }
            }
            .onChange(of: isGenerating) { wasGenerating, nowGenerating in
                if wasGenerating && !nowGenerating && viewModel.loaded {
                    turnCompleteHapticTick += 1
                }
            }
            .onChange(of: viewModel.pendingSecretRequest?.id) { oldId, newId in
                if newId != nil && newId != oldId { attentionHapticTick += 1 }
            }
            .onChange(of: activePendingDecisions?.callId) { oldId, newId in
                if newId != nil && newId != oldId { attentionHapticTick += 1 }
            }
            .sensoryFeedback(.impact(flexibility: .soft), trigger: sendHapticTick)
            .sensoryFeedback(.warning, trigger: warningHapticTick)
            .sensoryFeedback(.error, trigger: errorHapticTick)
            .sensoryFeedback(.success, trigger: turnCompleteHapticTick)
            .sensoryFeedback(.impact(flexibility: .soft, intensity: 0.6), trigger: attentionHapticTick)
    }

    private func openHistory() {
        isInputFocused = false
        showHistory = true
    }

    /// Closed without going to a message: the next look starts afresh.
    private func historyClosed() {
        if !keepsHistorySearch { historySearch = ChatHistorySearch() }
        keepsHistorySearch = false
    }

    private func goToRecord(_ seq: Int) {
        keepsHistorySearch = true
        historyJumpTask?.cancel()
        historyJumpTask = Task { await jumpToSeq(seq) }
    }

    private func jumpToSeq(_ seq: Int) async {
        guard seq > 0 else { return }
        let failure = await appState.reach(seq: seq, conversation: conversationId)
        guard !Task.isCancelled else { return }
        // Not to the nearest message there is: that one is not what was asked for.
        if let failure {
            notice = failure
            errorHapticTick += 1
            return
        }
        if let rowId = viewModel.displayItemId(containingSeq: seq) {
            jumpRowId = rowId
            jumpNonce += 1
        }
    }

    /// Asks for the next older page when the reader nears the top, and again after each page it shows or one that ended
    /// without a page. A page asked for offline or before the snapshot is kept by AppState until it can be answered
    /// (EarlierHistory), so nothing has to ask again for that; the local cache serves pages seen before, offline too.
    private func loadOlderHistoryIfNeeded() {
        guard viewModel.hasMoreHistory, !viewModel.loadingHistory else { return }
        appState.loadOlderHistory(for: conversationId)
    }

    private var unsentBanner: some View {
        VStack(alignment: .leading, spacing: 6) {
            HStack {
                Label(L10n.t("chat.undeliveredSteer"), systemImage: "exclamationmark.circle")
                    .font(GookoFont.metaSemibold)
                    .foregroundStyle(AlertTone.waiting.ink)
                Spacer()
                if !isReadOnly {
                    Button(L10n.t("chat.unsentRestore")) { takeBack(viewModel.unsent) }
                        .font(GookoFont.metaMedium)
                }
                Button(L10n.t("common.dismiss")) {
                    appState.dismissUnsent(viewModel.unsent.map(\.id), conversation: conversationId)
                }
                .font(GookoFont.metaMedium)
            }
            ForEach(viewModel.unsent) { message in
                Text(message.text.isEmpty ? (message.files ?? []).map(\.name).joined(separator: ", ") : message.text)
                    .font(GookoFont.meta)
                    .foregroundStyle(.secondary)
                    .lineLimit(3)
            }
        }
        .padding(12)
        .background(AlertTone.waiting.color.opacity(0.08), in: RoundedRectangle(cornerRadius: 14, style: .continuous))
    }

    // MARK: - Actions

    private enum SendMode { case prompt, followUp }

    private func fail(_ reason: String) {
        sendError = reason
        errorHapticTick += 1
    }

    /// What is said is about a message, and the composer holds the one whose answer was lost: it goes again under its key.
    private var canRetrySend: Bool {
        stopError == nil
            && messageRetry.key(
                for: Self.sendSignature(draftText, stagedAttachments.compactMap(\.uploadedFile), draftQuote)) != nil
    }

    private func retrySend() {
        Task { await performSend(mode: isGenerating ? .followUp : .prompt) }
    }

    private func performSend(mode: SendMode) async {
        let rawDraft = draftText
        let trimmed = rawDraft.trimmingCharacters(in: .whitespacesAndNewlines)
        let readyItems = stagedAttachments.filter { $0.uploadedFile != nil }
        let files = readyItems.compactMap(\.uploadedFile)
        let submittedIds = Set(readyItems.map(\.id))
        let quote = draftQuote
        guard !trimmed.isEmpty || !files.isEmpty else { return }

        // A retry reuses the key of the attempt that may have arrived, only for that same message (text, files, quote).
        let signature = Self.sendSignature(rawDraft, files, quote)
        let retryKey = messageRetry.key(for: signature)
        let key = retryKey ?? UUID().uuidString
        // Not a "/" command (it may never become a message), not a retry (the first attempt may already be there). While
        // the conversation compacts it is drawn waiting.
        let showsAtOnce = retryKey == nil && showsSendsAtOnce && !trimmed.hasPrefix("/")
        if viewModel.anchorHasNewer {
            appState.exitAnchorMode(conversation: conversationId)
        }
        // Before anything else changes: the composer goes down with the keyboard, and the message with both.
        UIApplication.shared.sendAction(#selector(UIResponder.resignFirstResponder), to: nil, from: nil, for: nil)
        isInputFocused = false
        isSending = true
        sendError = nil
        defer { isSending = false }
        // The message leaves the composer at once (a failed send puts it back): the composer, the keyboard and the list
        // move together now instead of again after the round trip. A failure puts it back through the draft store, so it
        // is there even if the chat was left meanwhile.
        if showsAtOnce { viewModel.addSending(key: key, text: trimmed, files: files, quote: quote) }
        sendHapticTick += 1
        let store = appState.draftStore
        let conversationId = conversationId
        draftText = ""
        stagedAttachments.removeAll { submittedIds.contains($0.id) }
        store.clearSubmitted(
            for: conversationId, expectedText: rawDraft, submittedAttachmentIds: submittedIds, quote: quote)
        scrollToBottomTick += 1
        let putBack = {
            // Before whatever was typed or came back meanwhile. (Left meanwhile, the draft is in the store alone.)
            let since = store.text(for: conversationId)
            let text = since == rawDraft ? rawDraft : ComposerDraftStore.joined(rawDraft, since)
            store.setText(text, for: conversationId)
            if store.quote(for: conversationId) == nil { store.setQuote(quote, for: conversationId) }
            let current = store.attachments(for: conversationId)
            let missing = readyItems.filter { item in !current.contains { $0.id == item.id } }
            let room = appState.uploadLimits.room(beside: current)
            if !missing.isEmpty, room > 0 {
                store.setAttachments(Array(missing.prefix(room)) + current, for: conversationId)
            }
            // With a queued message open for editing, the composer shows the draft again once that ends.
            guard !queueEditor.isEditing else { return }
            draftText = text
            stagedAttachments = store.attachments(for: conversationId)
        }

        let optFileIds: [FileInputSpec]? =
            files.isEmpty ? nil : files.map { FileInputSpec(id: $0.id, name: $0.name) }
        let cmd: Command =
            switch mode {
            case .prompt: .prompt(message: trimmed, fileIds: optFileIds, quote: quote)
            case .followUp: .followUp(message: trimmed, fileIds: optFileIds, quote: quote)
            }

        let result = await appState.sendCommand(conversation: conversationId, command: cmd, key: key)
        messageRetry.settle(signature, key: key, result)
        viewModel.removeSending(key: key)
        if let reason = result.failure {
            putBack()
            fail(reason)
        }
    }

    /// A next step from the task's details.
    private func sendQuickPrompt(_ prompt: String) async {
        let trimmed = prompt.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !trimmed.isEmpty, !isSendingQuickPrompt else { return }
        isSendingQuickPrompt = true
        defer { isSendingQuickPrompt = false }
        await sendAlone(trimmed, retry: $quickPromptRetry)
    }

    /// Sends `message` without touching what the person is typing in the composer: a message from there that is still on
    /// its way does not hold it back.
    private func sendAlone(_ message: String, retry: Binding<RetryKey>) async {
        let showsAtOnce = showsSendsAtOnce
        appState.exitAnchorMode(conversation: conversationId)
        sendError = nil
        let seq = viewModel.latestSeq
        let retryKey = retry.wrappedValue.key(for: message, after: seq)
        let key = retryKey ?? UUID().uuidString
        // Not on a retry: the first attempt may already be there.
        if showsAtOnce && retryKey == nil { viewModel.addSending(key: key, text: message, files: []) }
        scrollToBottomTick += 1
        let result = await appState.sendCommand(
            conversation: conversationId, command: .prompt(message: message), key: key)
        retry.wrappedValue.settle(message, after: seq, key: key, result)
        viewModel.removeSending(key: key)
        if let reason = result.failure { fail(reason) } else { sendHapticTick += 1 }
    }

    private static func sendSignature(_ text: String, _ files: [FileObject], _ quote: MessageQuote?) -> String {
        ([text] + files.map { "\($0.id):\($0.name)" } + (quote.map { [$0.text] } ?? [])).joined(separator: "\u{0}")
    }

    /// "继续" after a failed turn.
    private func sendContinue() async {
        guard !isSendingContinue else { return }
        isSendingContinue = true
        defer { isSendingContinue = false }
        await sendAlone(L10n.t("common.continue"), retry: $continueRetry)
    }

    private func decisionDraft(for callId: String) -> Binding<DecisionDraft> {
        let viewModel = viewModel
        return Binding(
            get: { viewModel.decisionDraft(for: callId) }, set: { viewModel.decisionDraft = $0 })
    }

    /// Sends the answers to a card, whose sheet closes meanwhile: they show in the conversation as a message does. The card
    /// comes back with them if they did not go. False when they cannot be sent now.
    private func sendDecisionAnswers(_ answers: [AnsweredItem], to request: String) -> Bool {
        guard appState.connectionStatus == .connected else {
            errorHapticTick += 1
            viewModel.decisionDraft?.notSent = DecisionDraft.failure(of: .notSent(L10n.t("error.notConnected")))
            return false
        }
        // The same answers under the key they may have arrived with: the host takes them once.
        let signature = "\(request) \(answers)"
        let retryKey = answerRetry.key(for: signature)
        let key = retryKey ?? UUID().uuidString
        // An answer to a turn that runs is that turn's to take in: no message of its own.
        let startsTurn = viewModel.sendStartsTurn && !viewModel.anchorHasNewer
        if viewModel.anchorHasNewer { appState.exitAnchorMode(conversation: conversationId) }
        sendError = nil
        viewModel.decisionDraft?.notSent = nil
        (submittingDecisionCallId, isDecisionSheetClosing) = (request, showDecisionSheet)
        viewModel.answeringCallId = request
        if startsTurn && retryKey == nil { viewModel.addSending(key: key, text: "", files: [], answers: answers) }
        sendHapticTick += 1
        scrollToBottomTick += 1
        isSending = true
        Task {
            defer { isSending = false }
            let result = await appState.sendCommand(
                conversation: conversationId, command: .answer(request: request, answers: answers), key: key)
            answerRetry.settle(signature, key: key, result)
            viewModel.removeSending(key: key)
            if viewModel.answeringCallId == request { viewModel.answeringCallId = nil }
            guard let reason = DecisionDraft.failure(of: result) else { return }
            errorHapticTick += 1
            if submittingDecisionCallId == request { submittingDecisionCallId = nil }
            guard viewModel.decisionDraft?.callId == request else { return sendError = reason }
            viewModel.decisionDraft?.notSent = reason
            // One sheet at a time: while the card's own still slides away, it opens again once that is done.
            if !isDecisionSheetClosing { reopenDecisionSheet() }
        }
        return true
    }

    /// The card again, as it was filled in, with why its answers did not go. Not over what is being written, nor when the
    /// card is gone: then the reason stands above the composer.
    private func reopenDecisionSheet() {
        guard let draft = viewModel.decisionDraft, let reason = draft.notSent else { return }
        if activePendingDecisions?.callId == draft.callId && !isInputFocused {
            showDecisionSheet = true
        } else {
            sendError = reason
        }
    }

    private func decisionSheetClosed() {
        if isDecisionSheetClosing {
            isDecisionSheetClosing = false
            reopenDecisionSheet()
        } else {
            // Put away by the person, who has read the reason.
            viewModel.decisionDraft?.notSent = nil
        }
    }

    /// The sheet waits for this one: an update may well not start, and that is said on the card.
    private func approveUpdate(_ request: String) async -> String? {
        (isSending, inFlightDecisionCallId, sendError) = (true, request, nil)
        defer { (inFlightDecisionCallId, isSending) = (nil, false) }
        let result = await appState.startServerUpdate(request: request)
        if let reason = result.failure {
            errorHapticTick += 1
            if !showDecisionSheet { sendError = reason }
            return reason
        }
        submittingDecisionCallId = request
        sendHapticTick += 1
        return nil
    }

    /// Messages no agent got go back into the input.
    private func takeBack(_ messages: [QueuedMessage]) {
        queueEditor.takeBack(
            messages, appState: appState, conversationId: conversationId,
            draftText: $draftText, stagedAttachments: $stagedAttachments)
    }

    private func performAbort() async {
        warningHapticTick += 1
        stopError = nil
        // A queued message open for editing comes back with the rest of the queue.
        if queueEditor.isEditing {
            queueEditor.cancelEdit(
                appState: appState, conversationId: conversationId, draftText: $draftText,
                stagedAttachments: $stagedAttachments)
        }
        viewModel.beginStopping()
        let key = UUID().uuidString
        let result = await appState.sendCommand(conversation: conversationId, command: .abort, key: key)
        viewModel.stopAnswered(failed: result.failure != nil)
        // What was still waiting went with the run: back into the input, not lost.
        takeBack(appState.takeDropped(byStop: key))
        // Ended meanwhile, it needs no Stop any more, whatever became of this one.
        if let reason = result.failure, viewModel.canStop {
            stopError = L10n.t("error.abortFailed", reason)
            errorHapticTick += 1
        }
    }
}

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

    @State var draftText: String
    @State var attachNotice: String?
    @State var stagedAttachments: [StagedAttachment]
    @State private var isSending = false
    @State private var dictation = Dictation()
    /// Why the last Stop did not get through, or may not have: said while there is still something to stop.
    @State private var stopError: String?
    /// Something asked for that could not be done, said for a moment at the top.
    @State private var notice: String?
    /// It is on screen: not under another page, nor in the tab that is not open, where it lives on.
    @State private var isOnScreen = false
    /// It has gone to where it opens; from then on the reader's place is kept.
    @State private var hasOpened = false
    /// An older part of the conversation was on it when it left the screen.
    @State private var wasInOlderPart = false
    @State private var isNearBottom = true
    @State private var isNearTopEdge = false
    @State var scrollToBottomTick = 0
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
    @State private var steps: ChatStepsModel?
    @State private var isSendingContinue = false
    @State private var isSendingQuickPrompt = false
    @State private var showSessionDetail = false
    /// The search was asked for in the details: it opens when they are away.
    @State private var searchAfterDetail = false
    @State private var showDecisionSheet = false
    @State private var submittingDecisionCallId: String?
    /// The answers were sent and the card's sheet slides away.
    @State private var isDecisionSheetClosing = false
    @State private var inFlightDecisionCallId: String?

    @State private var sendHapticTick = 0
    @State private var warningHapticTick = 0
    @State var errorHapticTick = 0
    @State private var turnCompleteHapticTick = 0
    @State private var attentionHapticTick = 0

    @State var isInputFocused = false
    @Environment(\.dismiss) private var dismiss

    init(
        appState: AppState,
        conversationId: String,
        initialJumpSeq: Int? = nil,
        title: String? = nil
    ) {
        self.appState = appState
        self.conversationId = conversationId
        self.initialJumpSeq = initialJumpSeq
        self.title = title
        _draftText = State(initialValue: appState.draftStore.text(for: conversationId))
        _stagedAttachments = State(initialValue: appState.draftStore.attachments(for: conversationId))
    }

    var viewModel: ConversationViewModel {
        appState.viewModel(for: conversationId)
    }

    var queueEditor: ChatQueueEditor { viewModel.queueEditor }

    private var sendError: String? {
        get { viewModel.sends.error }
        nonmutating set { viewModel.sends.error = newValue }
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

    /// Whose picture and name are in the bar; nil for a task's chat, whose title is a pill of its own.
    private var headerAssistant: ConversationInfo? {
        conversationInfo.flatMap { ["main", "assistant"].contains($0.kind) ? $0 : nil }
    }

    private var tone: ChatBubbleTone {
        .resolve(conversationId: conversationId, kind: conversationInfo?.kind, tint: assistantInfo?.tint)
    }

    private var isGenerating: Bool { viewModel.state.isTurnGoing }

    private var showsQueue: Bool {
        !isReadOnly
            && (!viewModel.followUps.isEmpty || !viewModel.queueing.isEmpty)
    }

    /// What a message sent while AI works does, as this person chose; an older server has it wait.
    private var midTurn: String { appState.selfInfo?.midTurn ?? "follow_up" }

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

    /// On the back button. Not finished tasks, which Home says nothing of.
    private var otherUnreadCount: Int {
        appState.conversations.count {
            $0.unread && $0.id != conversationId && $0.doneAt == nil && $0.setup != "archived"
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
                    onOpenQuote: { goTo(seq: $0) },
                    onOpenSteps: {
                        isInputFocused = false
                        steps = $0
                    },
                    onDone: { message in
                        doneToastNonce += 1
                        withAnimation(.snappy(duration: 0.2)) { doneToast = message }
                    },
                    onEditSteer: { item in Task { await rewrite(item) } },
                    onDeleteSteer: { item in Task { await delete(item) } },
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
                ChatOpeningCover(isReady: isShown)
                if viewModel.loaded && viewModel.displayItems.isEmpty && viewModel.outgoing.isEmpty && !isGenerating
                    && !viewModel.state.isCompacting
                {
                    ContentUnavailableView(
                        conversationInfo?.title ?? L10n.t("chat.startConversation"),
                        icon: .bubbles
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
                            Label(L10n.t("chat.compactionError", error), icon: .exclamationCircle)
                                .font(GookoFont.meta)
                                .lineLimit(2)
                                .padding(.horizontal, 12)
                                .padding(.vertical, 8)
                        }
                        .buttonStyle(.pressable)
                        .glassEffect(.regular, in: .capsule)
                        .padding(.horizontal, PageMetrics.margin)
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
                        Label(doneToast, icon: .checkmark1)
                            .font(GookoFont.secondaryMedium)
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
                                Image(icon: .arrowDown)
                                    .font(GookoFont.badgeSemibold)
                                Text(L10n.t("chat.jumpLatest"))
                                    .font(GookoFont.secondaryMedium)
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
                    if !viewModel.showsOlderPart && !isNearBottom && viewModel.loaded {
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
                // A message still being fetched to go to is given up: it would put an older part in place of what was sent.
                .onChange(of: scrollToBottomTick) { historyJumpTask?.cancel() }
                .onChange(of: isGenerating) { _, generating in
                    if generating && !isNearBottom && !viewModel.anchorHasNewer {
                        hasLiveReplyBelow = true
                    }
                }
            }
            .safeAreaInset(edge: .top, spacing: 0) {
                VStack(spacing: 6) {
                    if let headerAssistant {
                        ChatAssistantTitle.Overhang(name: headerAssistant.title)
                    }
                    if appState.presentedStatus != .connected {
                        HStack(spacing: 10) {
                            if appState.presentedStatus.isTerminalError {
                                Image(icon: .exclamationTriangleFill)
                                    .font(GookoFont.meta)
                                    .foregroundStyle(AlertTone.unpaired.color)
                            } else if appState.presentedStatus == .connecting {
                                ProgressView()
                                    .controlSize(.mini)
                            } else {
                                Image(icon: .wifiOff)
                                    .font(GookoFont.badgeMedium)
                                    .foregroundStyle(.secondary)
                            }
                            Text(appState.presentedStatus.displayLabel)
                                .font(GookoFont.secondaryMedium)
                                .foregroundStyle(.primary)
                                .lineLimit(1)
                            if !appState.presentedStatus.isTerminalError {
                                PillButton(title: L10n.t("common.retry"), icon: .arrowRotateClockwise) {
                                    appState.reconnectNow()
                                }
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
                            .padding(.horizontal, PageMetrics.margin)
                    }
                    if let failure = stopError ?? sendError {
                        ChatSendErrorRow(message: failure, onRetry: canRetrySend ? { retrySend() } : nil) {
                            if stopError != nil { stopError = nil } else { sendError = nil }
                        }
                    }
                    if showsQueue {
                        queueDock
                    }
                    if let batch = activePendingDecisions {
                        Button {
                            isInputFocused = false
                            showDecisionSheet = true
                        } label: {
                            HStack(spacing: 8) {
                                Image(icon: .questionmarkCircle)
                                    .font(GookoFont.secondaryMedium)
                                    .foregroundStyle(.secondary)
                                Text(batch.questions.first?.header ?? L10n.t("chat.decisionPending"))
                                    .font(GookoFont.secondaryMedium)
                                    .foregroundStyle(.primary)
                                    .lineLimit(1)
                                Spacer(minLength: 8)
                                Text(
                                    batch.questions.count > 1
                                        ? L10n.t("chat.decisionCount", batch.questions.count)
                                        : L10n.t("chat.decisionTapReply")
                                )
                                .font(GookoFont.secondaryMedium)
                                .foregroundStyle(.secondary)
                                Image(icon: .chevronTopMedium)
                                    .font(GookoFont.badgeSemibold)
                                    .foregroundStyle(.secondary)
                            }
                            .padding(.horizontal, 14)
                            .frame(height: 36)
                            .contentShape(Capsule())
                        }
                        .buttonStyle(.plain)
                        .glassEffect(.regular.interactive(), in: .capsule)
                        .padding(.horizontal, PageMetrics.margin)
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
                            Image(icon: .eyeOpen)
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
                            queuesMidTurn: midTurn != "steer",
                            canStop: viewModel.canStop,
                            isStopping: viewModel.isStopping,
                            isConnected: appState.connectionStatus == .connected,
                            isSending: isSending || queueEditor.busyItemId != nil,
                            editingQueueItem: queueEditor.editingItem,
                            quote: queueEditor.isEditing ? queueEditor.editingItem?.quote : draftQuote,
                            onRemoveQuote: { appState.draftStore.setQuote(nil, for: conversationId) },
                            onSend: { Task { await performSend(mode: .prompt) } },
                            onSendOther: {
                                Task { await performSend(mode: midTurn == "steer" ? .followUp : .steer) }
                            },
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
                            },
                            dictation: dictation,
                            dictationHints: { await appState.dictationHints(for: conversationId) },
                            onSaveCorrection: { try await appState.saveDictationCorrection($0) }
                        )
                        .syncComposerDraft(
                            store: appState.draftStore,
                            conversationId: composerKey,
                            text: $draftText,
                            stagedAttachments: $stagedAttachments,
                            isInputFocused: isInputFocused || dictation.isOn
                        )
                        .modifier(
                            SharedContentReceiver(
                                appState: appState, conversationId: conversationId,
                                isInputFocused: $isInputFocused, paused: queueEditor.isEditing || !isOnScreen,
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
            .navigationBarTitleDisplayMode(.inline)
            .navigationBarBackButtonHidden(otherUnreadCount > 0)
            .toolbar {
                if otherUnreadCount > 0 {
                    ToolbarItem(placement: .topBarLeading) {
                        ChatBackButton(unread: otherUnreadCount) { dismiss() }
                    }
                }
                ToolbarItem(placement: .principal) {
                    if let assistant = headerAssistant {
                        ChatAssistantTitle(conversation: assistant, spec: assistantInfo?.avatar)
                    } else {
                        ChatHeaderTitlePill(
                            info: conversationInfo,
                            title: title,
                            onTap: conversationInfo?.kind == "session"
                                ? {
                                    isInputFocused = false
                                    showSessionDetail = true
                                } : nil
                        )
                    }
                }
                .sharedBackgroundVisibility(.hidden)
                ToolbarItem(placement: .topBarTrailing) {
                    // Quieter than Back: it is there on every chat and seldom needed.
                    if conversationInfo?.kind == "session" {
                        // Its search is in there.
                        Button {
                            isInputFocused = false
                            showSessionDetail = true
                        } label: {
                            Image(icon: .circleInfo).foregroundStyle(Color(uiColor: .secondaryLabel))
                        }
                        .accessibilityLabel(L10n.t("session.detail.open"))
                    } else {
                        Button(action: openHistory) {
                            Image(icon: .magnifyingGlass).foregroundStyle(Color(uiColor: .secondaryLabel))
                        }
                        .accessibilityLabel(L10n.t("chat.history.title"))
                    }
                }
            }
            .sheet(
                isPresented: $showSessionDetail,
                onDismiss: {
                    if searchAfterDetail { openHistory() }
                    searchAfterDetail = false
                }
            ) {
                if let info = conversationInfo {
                    SessionDetailSheet(
                        appState: appState,
                        conversation: info,
                        onSendPrompt: { prompt in
                            Task { await sendQuickPrompt(prompt) }
                        },
                        onSearch: { searchAfterDetail = true }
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
                presentDecisions(batch)
            }
            .onAppear(perform: appeared)
            .onDisappear {
                isOnScreen = false
                wasInOlderPart = viewModel.anchorHasNewer
                // Read by now. A message that did not go is in the draft again, and why stays with it.
                if !appState.draftStore.hasDraft(for: conversationId) { sendError = nil }
            }
            .task(id: conversationId) {
                // Again each time it comes back on screen.
                if let seq = appState.openChat(
                    conversationId, at: initialJumpSeq, isBack: hasOpened, wasInOlderPart: wasInOlderPart)
                {
                    goTo(seq: seq)
                    let jump = historyJumpTask
                    await withTaskCancellationHandler {
                        await jump?.value
                    } onCancel: {
                        jump?.cancel()
                    }
                }
                if !Task.isCancelled { hasOpened = true }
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
                // One that came while the page was not on screen.
                if let batch = activePendingDecisions { presentDecisions(batch) }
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
                ChatTextSelectionSheet(item: item, onQuote: item.isQuotable ? replyToQuote : nil)
            }
            .sheet(
                item: $steps,
                onDismiss: { if let batch = activePendingDecisions { presentDecisions(batch) } },
                content: { ChatStepsSheet(model: $0) }
            )
            .onChange(of: viewModel.queuedMessages) {
                if isOnScreen { reconcileQueueEdit() }
            }
            .onChange(of: viewModel.canStop) { _, canStop in
                if !canStop { stopError = nil }
            }
            .onChange(of: isGenerating) { wasGenerating, nowGenerating in
                if isOnScreen && wasGenerating && !nowGenerating && viewModel.loaded {
                    turnCompleteHapticTick += 1
                }
            }
            .onChange(of: viewModel.pendingSecretRequest?.id) { oldId, newId in
                if isOnScreen && newId != nil && newId != oldId { attentionHapticTick += 1 }
            }
            .onChange(of: activePendingDecisions?.callId) { oldId, newId in
                if isOnScreen && newId != nil && newId != oldId { attentionHapticTick += 1 }
            }
            .sensoryFeedback(.impact(flexibility: .soft), trigger: sendHapticTick)
            .sensoryFeedback(.warning, trigger: warningHapticTick)
            .sensoryFeedback(.error, trigger: errorHapticTick)
            .sensoryFeedback(.success, trigger: turnCompleteHapticTick)
            .sensoryFeedback(.impact(flexibility: .soft, intensity: 0.6), trigger: attentionHapticTick)
    }

    /// The page comes on screen, for the first time or again: from under another page, or as its tab is opened. What it
    /// shows of the draft may have been written on, or sent, from the other tab.
    private func appeared() {
        isOnScreen = true
        draftText = appState.draftStore.current(draftText, for: composerKey)
        stagedAttachments = appState.draftStore.attachments(for: composerKey)
        reconcileQueueEdit()
    }

    private func reconcileQueueEdit() {
        queueEditor.reconcile(
            queue: viewModel.queuedMessages, appState: appState, conversationId: conversationId,
            draftText: $draftText, stagedAttachments: $stagedAttachments)
    }

    /// The card comes up by itself, once.
    private func presentDecisions(_ batch: PendingDecisionBatch) {
        // Nothing waits on it: it does not cover what is being written. Its bar above the composer opens it.
        if batch.keepsWorking && (isInputFocused || dictation.isOn) { return }
        // A step that is being read is not taken away either: the card comes once its sheet is closed.
        guard isOnScreen, steps == nil, !viewModel.anchorHasNewer, viewModel.presentedDecisionCallId != batch.callId
        else { return }
        viewModel.presentedDecisionCallId = batch.callId
        isInputFocused = false
        dictation.stop()
        showDecisionSheet = true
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
        goTo(seq: seq)
    }

    private func goTo(seq: Int) {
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
                Label(L10n.t("chat.undeliveredSteer"), icon: .exclamationCircle)
                    .font(GookoFont.secondaryMedium)
                    .foregroundStyle(AlertTone.waiting.ink)
                Spacer()
                if !isReadOnly {
                    Button(L10n.t("chat.unsentRestore")) { takeBack(viewModel.unsent) }
                        .font(GookoFont.secondaryMedium)
                }
                Button(L10n.t("common.dismiss")) {
                    appState.dismissUnsent(viewModel.unsent.map(\.id), conversation: conversationId)
                }
                .font(GookoFont.secondaryMedium)
            }
            ForEach(viewModel.unsent) { message in
                Text(message.text.isEmpty ? (message.files ?? []).map(\.name).joined(separator: ", ") : message.text)
                    .font(GookoFont.meta)
                    .foregroundStyle(.secondary)
                    .lineLimit(3)
            }
        }
        .padding(12)
        .background(
            AlertTone.waiting.color.opacity(0.08), in: RoundedRectangle(cornerRadius: Radius.card, style: .continuous))
    }

    // MARK: - Actions

    func fail(_ reason: String) {
        sendError = reason
        errorHapticTick += 1
    }

    /// What is said is about a message, and the composer holds the one whose answer was lost: it goes again under its key.
    private var canRetrySend: Bool {
        stopError == nil
            && viewModel.sends.message.key(
                for: Self.sendSignature(draftText, stagedAttachments.compactMap(\.uploadedFile), draftQuote)) != nil
    }

    private func retrySend() {
        Task { await performSend(mode: viewModel.sends.messageMode) }
    }

    private func performSend(mode: ChatSendMode) async {
        let rawDraft = draftText
        let trimmed = rawDraft.trimmingCharacters(in: .whitespacesAndNewlines)
        let readyItems = stagedAttachments.filter { $0.uploadedFile != nil }
        let files = readyItems.compactMap(\.uploadedFile)
        let submittedIds = Set(readyItems.map(\.id))
        let quote = draftQuote
        guard !trimmed.isEmpty || !files.isEmpty else { return }

        // A retry reuses the key of the attempt that may have arrived, only for that same message (text, files, quote).
        let signature = Self.sendSignature(rawDraft, files, quote)
        let retryKey = viewModel.sends.message.key(for: signature)
        let key = retryKey ?? UUID().uuidString
        // Not a "/" command (it may never become a message), not a retry (the first attempt may already be there). While
        // the conversation compacts it is drawn waiting. Sent from an older part of it, it comes on screen with the latest
        // messages.
        let showsAtOnce = retryKey == nil && !trimmed.hasPrefix("/")
        if viewModel.anchorHasNewer {
            appState.exitAnchorMode(conversation: conversationId)
        }
        // Before anything else changes: the composer goes down with the keyboard, and the message with both.
        UIApplication.shared.sendAction(#selector(UIResponder.resignFirstResponder), to: nil, from: nil, for: nil)
        isInputFocused = false
        isSending = true
        viewModel.sends.messageMode = mode
        sendError = nil
        defer { isSending = false }
        // The message leaves the composer at once (a failed send puts it back): the composer, the keyboard and the list
        // move together now instead of again after the round trip. A failure puts it back through the draft store,
        // which the composer follows, so it is there even if the chat was left meanwhile.
        if showsAtOnce {
            viewModel.addSending(
                key: key, text: trimmed, files: files, quote: quote, midTurn: mode == .prompt ? midTurn : mode.rawValue)
        }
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
            store.replaceText(text, for: conversationId)
            // The store keeps only so much of a very long one; with a queued message open for editing, the composer
            // shows the draft again once that ends.
            if isOnScreen, !queueEditor.isEditing { draftText = text }
            if store.quote(for: conversationId) == nil { store.setQuote(quote, for: conversationId) }
            let current = store.attachments(for: conversationId)
            let missing = readyItems.filter { item in !current.contains { $0.id == item.id } }
            let room = appState.uploadLimits.room(beside: current)
            if !missing.isEmpty, room > 0 {
                store.setAttachments(Array(missing.prefix(room)) + current, for: conversationId)
            }
        }

        let optFileIds: [FileInputSpec]? =
            files.isEmpty ? nil : files.map { FileInputSpec(id: $0.id, name: $0.name) }
        let cmd: Command =
            switch mode {
            case .prompt: .prompt(message: trimmed, fileIds: optFileIds, quote: quote)
            case .steer: .steer(message: trimmed, fileIds: optFileIds, quote: quote)
            case .followUp: .followUp(message: trimmed, fileIds: optFileIds, quote: quote)
            }

        let result = await appState.sendCommand(conversation: conversationId, command: cmd, key: key)
        viewModel.sends.message.settle(signature, key: key, result)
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
        await sendAlone(trimmed, retry: \.quickPrompt)
    }

    /// Sends `message` without touching what the person is typing in the composer: a message from there that is still on
    /// its way does not hold it back.
    private func sendAlone(_ message: String, retry: WritableKeyPath<ChatSends, RetryKey>) async {
        appState.exitAnchorMode(conversation: conversationId)
        sendError = nil
        let seq = viewModel.latestSeq
        let retryKey = viewModel.sends[keyPath: retry].key(for: message, after: seq)
        let key = retryKey ?? UUID().uuidString
        // Not on a retry: the first attempt may already be there.
        if retryKey == nil {
            viewModel.addSending(key: key, text: message, files: [], midTurn: midTurn)
        }
        scrollToBottomTick += 1
        let result = await appState.sendCommand(
            conversation: conversationId, command: .prompt(message: message), key: key)
        viewModel.sends[keyPath: retry].settle(message, after: seq, key: key, result)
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
        await sendAlone(L10n.t("common.continue"), retry: \.goOn)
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
        let retryKey = viewModel.sends.answer.key(for: signature)
        let key = retryKey ?? UUID().uuidString
        // An answer to a turn that runs is that turn's to take in: no message of its own.
        let startsTurn = viewModel.sendStartsTurn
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
            viewModel.sends.answer.settle(signature, key: key, result)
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

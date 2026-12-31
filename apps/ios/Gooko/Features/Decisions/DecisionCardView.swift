import SwiftUI

/// The sheet of a question card: what is asked, what to choose from, and the bar at the bottom (`DecisionBar`). What a tap
/// does to the answer is `DecisionDraft.press`.
public struct DecisionSheetView: View {
    let batch: PendingDecisionBatch
    @Binding var draft: DecisionDraft
    /// The answer is complete. How it went is in the draft (`sending`, `notSent`), and who shows the sheet closes it.
    let onReply: (DecisionReply) -> Void
    @Environment(\.dismiss) private var dismiss
    @Environment(\.accessibilityReduceMotion) private var reduceMotion
    @Environment(\.dynamicTypeSize) private var typeSize

    /// The card that takes taps: from a moment after it came up (`tapDelay`).
    @State private var tappableCallId: String?
    @State private var selectionTick = 0
    @State private var contentHeight: CGFloat = 240
    @State private var bottomBarHeight: CGFloat = 68
    @State private var selectedDetent: PresentationDetent = .height(372)

    /// A card comes up by itself, over a conversation that is being read and tapped, and one tap can be its answer. The
    /// sheet takes about 0.3 s to stand; the rest is for a finger that was on its way.
    private static let tapDelay = Duration.milliseconds(700)

    /// Words that stand on no block begin where those on one do.
    private static let wordsInset = PageMetrics.sheetMargin - PageMetrics.sheetBlockMargin

    private var currentIndex: Int { min(draft.index, max(0, batch.questions.count - 1)) }

    private var currentQuestion: AskQuestion {
        batch.questions[currentIndex]
    }

    /// Hugs compact cards so a single-question sheet doesn't open with a tall empty void,
    /// while capping cleanly so taller multi-option cards stay scrollable and expandable to `.large`.
    private var fittedDetentHeight: CGFloat {
        min(max(ceil(contentHeight + bottomBarHeight + 64), 220), 540)
    }

    private var takesTaps: Bool { tappableCallId == batch.callId }

    /// Not to be used while the answer of another button is on its way. The one that sent it only turns.
    private func isHeldBack(_ button: DecisionButton) -> Bool { draft.sending != nil && draft.sending != button }

    private func press(_ button: DecisionButton) {
        guard draft.takesTaps() else { return }
        var pressed = draft
        let reply = pressed.press(button, on: currentQuestion, of: batch)
        show(pressed)
        if let reply { return onReply(reply) }
        selectionTick += 1
    }

    private func navigate(to nextIndex: Int) {
        var moved = draft
        moved.go(to: nextIndex, of: batch)
        show(moved)
    }

    private func show(_ next: DecisionDraft) {
        guard next.index != draft.index else { return draft = next }
        withAnimation(reduceMotion ? nil : .snappy(duration: 0.2)) { draft = next }
    }

    public var body: some View {
        NavigationStack {
            ScrollView {
                VStack(alignment: .leading, spacing: 14) {
                    if batch.questions.count > 1 || currentQuestion.multiSelect {
                        HStack(spacing: 8) {
                            if batch.questions.count > 1 {
                                Text(L10n.t("decision.progress", currentIndex + 1, batch.questions.count))
                                    .font(GookoFont.metaDigitsMedium)
                                    .foregroundStyle(.muted)
                            }
                            if currentQuestion.multiSelect {
                                Text(L10n.t("decision.multiSelect"))
                                    .font(GookoFont.meta)
                                    .foregroundStyle(.muted)
                            }
                            Spacer(minLength: 0)
                        }
                        .padding(.horizontal, Self.wordsInset)
                    }

                    VStack(alignment: .leading, spacing: 6) {
                        Text(currentQuestion.question)
                            .font(GookoFont.bodyMedium)
                            .foregroundStyle(.primary)
                            .lineSpacing(3)
                            .fixedSize(horizontal: false, vertical: true)

                        if let context = currentQuestion.context {
                            Text(context)
                                .font(GookoFont.secondary)
                                .foregroundStyle(.muted)
                                .lineSpacing(2)
                                .fixedSize(horizontal: false, vertical: true)
                        }
                    }
                    .padding(.horizontal, Self.wordsInset)

                    if !currentQuestion.facts.isEmpty {
                        Grid(alignment: .leadingFirstTextBaseline, horizontalSpacing: 12, verticalSpacing: 8) {
                            ForEach(Array(currentQuestion.facts.enumerated()), id: \.offset) { _, fact in
                                GridRow {
                                    Text(fact.label)
                                        .font(GookoFont.secondary)
                                        .foregroundStyle(.muted)
                                        .fixedSize(horizontal: false, vertical: true)
                                        .frame(maxWidth: 110, alignment: .leading)
                                        .gridColumnAlignment(.leading)
                                    Text(fact.value)
                                        .font(GookoFont.secondary)
                                        .foregroundStyle(.primary)
                                        .multilineTextAlignment(.leading)
                                        .fixedSize(horizontal: false, vertical: true)
                                        .frame(maxWidth: .infinity, alignment: .leading)
                                        .textSelection(.enabled)
                                }
                            }
                        }
                        .padding(.horizontal, 12)
                        .padding(.vertical, 12)
                        .background(
                            Color(.secondarySystemBackground),
                            in: RoundedRectangle(cornerRadius: Radius.card, style: .continuous))
                    }

                    if currentQuestion.kind == .decision {
                        optionControls(for: currentQuestion)
                    } else if !batch.isAnsweredByOneTap {
                        approvalControls(for: currentQuestion)
                    }

                    if currentQuestion.kind == .decision {
                        TextField(
                            L10n.t(batch.isAnsweredByOneTap ? "decision.ownWords" : "decision.notePlaceholder"),
                            text: Binding(
                                get: { draft.note(on: currentQuestion) },
                                set: { draft.write($0, on: currentQuestion) }
                            ), axis: .vertical
                        )
                        .lineLimit(1...4)
                        .font(GookoFont.body)
                        .sheetField()
                        .disabled(draft.sending != nil)
                    }
                }
                .padding(.horizontal, PageMetrics.sheetBlockMargin)
                .padding(.top, 8)
                .padding(.bottom, 14)
                .allowsHitTesting(takesTaps)
                .onGeometryChange(for: CGFloat.self) { proxy in
                    proxy.size.height
                } action: { newHeight in
                    if newHeight > 0, abs(newHeight - contentHeight) > 2 {
                        contentHeight = newHeight
                    }
                }
            }
            .scrollDismissesKeyboard(.interactively)
            .sheetGround()
            .navigationTitle(currentQuestion.header ?? L10n.t("decision.defaultTitle"))
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .cancellationAction) {
                    Button(L10n.t("common.later")) { dismiss() }
                }
            }
            .safeAreaInset(edge: .bottom, spacing: 0) {
                VStack(spacing: 8) {
                    if let failure = draft.notSent {
                        ProblemText(failure)
                            .frame(maxWidth: .infinity, alignment: .leading)
                            .padding(.horizontal, Self.wordsInset)
                    }
                    switch draft.bar(for: currentQuestion, of: batch) {
                    case .approval: approvalBar
                    case .skip: quietSkip
                    case .send:
                        WideButton(title: L10n.t("decision.send"), busy: draft.sending == .submit) { press(.submit) }
                            .disabled(isHeldBack(.submit))
                    case .steps: stepsBar
                    }
                }
                .allowsHitTesting(takesTaps)
                .padding(.horizontal, PageMetrics.sheetBlockMargin)
                .padding(.top, 6)
                .padding(.bottom, 10)
                // Words stand here without a ground of their own (Skip, why it did not go): what scrolls ends above them.
                .frame(maxWidth: .infinity)
                .background(Color(uiColor: PageMetrics.sheetGround))
                .onGeometryChange(for: CGFloat.self) { proxy in
                    proxy.size.height
                } action: { newHeight in
                    if newHeight > 0, abs(newHeight - bottomBarHeight) > 2 {
                        bottomBarHeight = newHeight
                    }
                }
            }
            .sensoryFeedback(.selection, trigger: selectionTick)
            .onChange(of: fittedDetentHeight) { _, newHeight in
                if selectedDetent != .large {
                    selectedDetent = .height(newHeight)
                }
            }
        }
        .presentationDetents([.height(fittedDetentHeight), .large], selection: $selectedDetent)
        .presentationDragIndicator(.visible)
        .task(id: batch.callId) {
            try? await Task.sleep(for: Self.tapDelay)
            if !Task.isCancelled { tappableCallId = batch.callId }
        }
    }

    /// Side by side, Approve the wider and where the thumb is; under each other once the words are too large for that.
    @ViewBuilder
    private var approvalBar: some View {
        if typeSize.isAccessibilitySize {
            VStack(spacing: 10) {
                approveButton
                declineButton(across: true)
            }
        } else {
            HStack(spacing: 10) {
                declineButton(across: false)
                approveButton
            }
        }
    }

    private var approveButton: some View {
        WideButton(title: L10n.t("decision.approve"), busy: draft.sending == .approve) { press(.approve) }
            .disabled(isHeldBack(.approve))
    }

    private func declineButton(across: Bool) -> some View {
        Button {
            press(.decline)
        } label: {
            SheetButtonLabel(title: L10n.t("decision.decline"), busy: draft.sending == .decline)
                .frame(maxWidth: across ? .infinity : nil)
        }
        .buttonStyle(.glass)
        .disabled(isHeldBack(.decline))
    }

    /// A word without a button's ground, no wider to the finger than it looks: the options are what the card is for.
    private var quietSkip: some View {
        Button {
            press(.skip)
        } label: {
            Text(L10n.t("common.skip"))
                .font(GookoFont.body)
                .foregroundStyle(.muted)
                .opacity(draft.sending == .skip ? 0 : 1)
                .overlay { if draft.sending == .skip { ProgressView().controlSize(.small) } }
                .padding(.horizontal, 24)
                .frame(minHeight: 44)
                .contentShape(Rectangle())
        }
        .buttonStyle(.pressable)
        .disabled(isHeldBack(.skip))
    }

    private var stepsBar: some View {
        HStack(spacing: 10) {
            if batch.questions.count > 1 && currentIndex > 0 {
                Button {
                    navigate(to: currentIndex - 1)
                } label: {
                    SheetButtonLabel(title: L10n.t("decision.prev"))
                }
                .buttonStyle(.glass)
                .disabled(draft.sending != nil)
            }

            let isSkipped = draft.isSkipped(currentQuestion)
            Button {
                press(.skip)
            } label: {
                SheetButtonLabel(
                    title: isSkipped ? L10n.t("decision.skipped") : L10n.t("common.skip"),
                    busy: draft.sending == .skip
                )
                .foregroundStyle(isSkipped ? .primary : .secondary)
            }
            .buttonStyle(.glass)
            .disabled(isHeldBack(.skip))
            .accessibilityAddTraits(isSkipped ? .isSelected : [])

            if currentIndex < batch.questions.count - 1 {
                WideButton(title: L10n.t("decision.next")) { navigate(to: currentIndex + 1) }
                    .disabled(draft.answer(to: currentQuestion) == nil || draft.sending != nil)
            } else {
                WideButton(title: L10n.t("decision.submit"), busy: draft.sending == .submit) { press(.submit) }
                    .disabled(draft.reply(to: batch) == nil || isHeldBack(.submit))
            }
        }
    }

    /// Of one question among several: chosen here, sent with the others.
    private func approvalControls(for question: AskQuestion) -> some View {
        HStack(spacing: 10) {
            approvalButton(
                L10n.t("decision.approve"), icon: .checkCircle2, chosen: .checkCircle2Fill, approves: true, question)
            approvalButton(L10n.t("decision.decline"), icon: .circleX, chosen: .circleXFill, approves: false, question)
        }
    }

    private func approvalButton(
        _ title: String, icon: AppIcon, chosen: AppIcon, approves: Bool, _ question: AskQuestion
    ) -> some View {
        let isChosen = draft.approval(of: question) == approves
        return Button {
            press(approves ? .approve : .decline)
        } label: {
            Label(title, icon: isChosen ? chosen : icon)
                .font(GookoFont.bodyMedium)
                .foregroundStyle(.primary)
                .frame(maxWidth: .infinity)
                .frame(minHeight: 44)
                .background(
                    isChosen ? Color(.tertiarySystemFill) : Color(.secondarySystemBackground),
                    in: RoundedRectangle(cornerRadius: Radius.card, style: .continuous)
                )
                .overlay(
                    RoundedRectangle(cornerRadius: Radius.card, style: .continuous)
                        .strokeBorder(isChosen ? Color.primary.opacity(0.45) : .clear, lineWidth: 1.5)
                )
        }
        .buttonStyle(.pressable)
        .disabled(draft.sending != nil)
        .accessibilityAddTraits(isChosen ? .isSelected : [])
    }

    @ViewBuilder
    private func optionControls(for question: AskQuestion) -> some View {
        VStack(spacing: 8) {
            ForEach(question.options) { option in
                let isSelected = draft.isChosen(option.id, in: question)
                Button {
                    press(.option(option.id))
                } label: {
                    HStack(alignment: .top, spacing: 11) {
                        // A circle to fill in would say that a button to submit it comes after.
                        if !batch.isAnsweredByOneTap {
                            Image(icon: selectionIcon(selected: isSelected, multi: question.multiSelect))
                                .font(GookoFont.body)
                                .foregroundStyle(isSelected ? Color.primary : .muted)
                                .padding(.top, 2)
                        }

                        VStack(alignment: .leading, spacing: 3) {
                            if option.recommended {
                                ViewThatFits(in: .horizontal) {
                                    HStack(alignment: .firstTextBaseline, spacing: 6) {
                                        Text(option.title)
                                            .font(GookoFont.bodyMedium)
                                            .foregroundStyle(.primary)
                                            .fixedSize(horizontal: true, vertical: false)
                                        TagLabel(text: L10n.t("decision.recommended"), onGray: isSelected)
                                    }
                                    VStack(alignment: .leading, spacing: 4) {
                                        Text(option.title)
                                            .font(GookoFont.bodyMedium)
                                            .foregroundStyle(.primary)
                                            .fixedSize(horizontal: false, vertical: true)
                                        TagLabel(text: L10n.t("decision.recommended"), onGray: isSelected)
                                    }
                                }
                            } else {
                                Text(option.title)
                                    // One weight either way: the mark and the fill say it's chosen, and the text doesn't shift.
                                    .font(GookoFont.bodyMedium)
                                    .foregroundStyle(.primary)
                                    .fixedSize(horizontal: false, vertical: true)
                            }
                            if let summary = option.summary {
                                Text(summary)
                                    .font(GookoFont.secondary)
                                    .foregroundStyle(.muted)
                                    .fixedSize(horizontal: false, vertical: true)
                            }
                        }
                        Spacer(minLength: 0)
                    }
                    // Room for what turns there, so that its words stay as they are.
                    .padding(.trailing, batch.isAnsweredByOneTap ? 24 : 0)
                    .overlay(alignment: .trailing) {
                        if draft.sending == .option(option.id) { ProgressView().controlSize(.small) }
                    }
                    .padding(.horizontal, 12)
                    .padding(.vertical, 11)
                    .frame(maxWidth: .infinity, minHeight: 46, alignment: .leading)
                    .background(
                        isSelected ? Color(.tertiarySystemFill) : Color(.secondarySystemBackground),
                        in: RoundedRectangle(cornerRadius: Radius.card, style: .continuous)
                    )
                    .overlay(
                        RoundedRectangle(cornerRadius: Radius.card, style: .continuous)
                            .strokeBorder(isSelected ? Color.primary.opacity(0.35) : .clear, lineWidth: 1.5)
                    )
                }
                // Not faded meanwhile: most answers are there in a moment, and it would only flash.
                .buttonStyle(.pressable)
                .disabled(isHeldBack(.option(option.id)))
                .accessibilityAddTraits(isSelected ? .isSelected : [])
            }
        }
    }

    private func selectionIcon(selected: Bool, multi: Bool) -> AppIcon {
        if multi {
            return selected ? .squareCheckFill : .formSquare
        }
        return selected ? .circleDot : .formCircle
    }
}

import SwiftUI

/// What a line of a turn's timeline stands for: its steps, and in each what it was given and what came back.
struct ChatStepsSheet: View {
    let model: ChatStepsModel
    let appState: AppState
    @Environment(\.dismiss) private var dismiss

    var body: some View {
        NavigationStack {
            root
                .sheetClose { dismiss() }
                .navigationDestination(for: String.self) { id in
                    if let step = model.step(id) {
                        ChatStepDetail(step: step, model: model, appState: appState)
                    }
                }
        }
        .presentationDetents([.medium, .large])
    }

    @ViewBuilder
    private var root: some View {
        if model.isList {
            GookoForm {
                ForEach(model.steps) { step in
                    if step.hasDetail {
                        NavigationLink(value: step.id) { ChatStepRow(step: step) }
                    } else {
                        ChatStepRow(step: step)
                    }
                }
            }
            .navigationTitle(L10n.plural("process.steps", count: model.steps.count))
            .navigationBarTitleDisplayMode(.inline)
        } else if let step = model.steps.first {
            ChatStepDetail(step: step, model: model, appState: appState)
        }
    }
}

private struct ChatStepRow: View {
    let step: ChatStep
    @Environment(\.dynamicTypeSize) private var typeSize

    var body: some View {
        // At the sizes for accessibility it would leave the name a column two words wide.
        let isStatusBelow = typeSize.isAccessibilitySize
        HStack(spacing: 12) {
            VStack(alignment: .leading, spacing: 4) {
                Text(words)
                    .font(GookoFont.body)
                    .foregroundStyle(.primary)
                    .lineLimit(isStatusBelow ? 4 : 2)
                // Never cut, and nothing of the name is cut for it.
                if case .tool(let tool) = step, !tool.risks.isEmpty {
                    Text(tool.risks)
                        .font(GookoFont.secondary)
                        .foregroundStyle(.muted)
                }
                if isStatusBelow, let status {
                    Text(status).font(GookoFont.secondaryDigits).foregroundStyle(.muted)
                }
            }
            Spacer(minLength: 0)
            if !isStatusBelow, let status {
                // In the middle of the row with the arrow, on the baseline a name of one line has there.
                ZStack(alignment: Alignment(horizontal: .trailing, vertical: .firstTextBaseline)) {
                    Text(verbatim: " ").font(GookoFont.body).accessibilityHidden(true)
                    Text(status).font(GookoFont.secondaryDigits).foregroundStyle(.muted)
                }
                .layoutPriority(1)
            }
        }
        .frame(minHeight: 28)
        .accessibilityElement(children: .combine)
    }

    private var status: String? { if case .tool(let tool) = step { tool.status } else { nil } }

    private var words: String {
        switch step {
        case .tool(let tool): tool.words
        case .thought(_, _, let ms): ProcessLive.thoughtTitle(ms)
        case .organized: L10n.t("chat.row.compacted")
        }
    }
}

private struct ChatStepDetail: View {
    let step: ChatStep
    let model: ChatStepsModel
    let appState: AppState

    var body: some View {
        ScrollView {
            VStack(alignment: .leading, spacing: 24) {
                switch step {
                case .thought(_, let text, _):
                    ThoughtText(text: text).padding(.horizontal, PageMetrics.sheetMargin)
                case .organized(_, let summary):
                    ThoughtText(text: summary).padding(.horizontal, PageMetrics.sheetMargin)
                case .tool(let tool): details(tool)
                }
            }
            .frame(maxWidth: .infinity, alignment: .leading)
            .padding(.top, 8)
            .padding(.bottom, 24)
        }
        .sheetGround()
        .navigationTitle(title)
        .navigationBarTitleDisplayMode(.inline)
    }

    private var title: String {
        switch step {
        case .thought: L10n.t("process.thinkingTitle")
        case .organized: L10n.t("process.memoryTitle")
        case .tool: L10n.t("process.stepDetail")
        }
    }

    @ViewBuilder
    private func details(_ tool: ChatToolRow) -> some View {
        VStack(alignment: .leading, spacing: 4) {
            Text(tool.words)
                .font(GookoFont.bodySemibold)
                .foregroundStyle(.primary)
                .textSelection(.enabled)
            if let status = tool.statusLine {
                Text(status).font(GookoFont.secondaryDigits).foregroundStyle(.muted)
            }
        }
        .padding(.horizontal, PageMetrics.sheetMargin)
        if !tool.images.isEmpty { ChatStepPictures(files: tool.images.map(\.file), appState: appState) }
        if !tool.thought.isEmpty {
            ChatStepPart(title: ProcessLive.thoughtTitle(tool.detail?.thoughtMs)) {
                ChatStepThought(text: tool.thought)
            }
        }
        if let detail = tool.detail, !detail.input.isEmpty {
            let isCommand = detail.isCommand
            ChatStepPart(
                title: L10n.t(isCommand ? "process.command" : "process.input"),
                about: detail.label.riskWords, code: String(detail.input.prefix(4000)))
        }
        if let detail = tool.detail, !detail.nestedCalls.isEmpty {
            let count = L10n.plural("process.nestedCalls", count: detail.nestedCalls.count)
            ChatStepPart(
                title: detail.nestedCallsComplete
                    ? count : L10n.t("process.callsNoted", count, L10n.t("process.callsIncomplete"))
            ) {
                VStack(alignment: .leading, spacing: 12) {
                    // A call has no id of its own; they only ever come after one another.
                    ForEach(Array(detail.nestedCalls.enumerated()), id: \.offset) { _, call in
                        ChatNestedCallRow(call: call)
                    }
                }
            }
        }
        if let output = tool.output {
            let lines = output.trimmingCharacters(in: .newlines)
                .split(omittingEmptySubsequences: false, whereSeparator: \.isNewline).count
            ChatStepPart(title: L10n.plural("process.outputLines", count: lines), code: output)
        } else if tool.isRunning, let tail = model.output(of: tool.id), !tail.isEmpty {
            ChatStepPart(title: L10n.t("jobs.output"), code: tail)
        }
    }
}

/// The pictures a call returned, beside each other. A tap opens them in the viewer.
private struct ChatStepPictures: View {
    let files: [FileObject]
    let appState: AppState
    @State private var width: CGFloat = 0
    @State private var sources = ImageViewerSources()

    var body: some View {
        ScrollView(.horizontal) {
            HStack(alignment: .top, spacing: 8) {
                ForEach(Array(files.enumerated()), id: \.element.id) { index, file in
                    ChatStepPicture(file: file, appState: appState, maxWidth: width - 2 * PageMetrics.sheetMargin) {
                        ChatImageViewerController.present(
                            files.map { file in
                                ChatGalleryItem(source: .file(file)) { [sources] in sources.view(file.id) }
                            }, at: index, appState: appState)
                    }
                    .imageViewerSource(file.id, in: sources, cornerRadius: Radius.small)
                }
            }
        }
        .contentMargins(.horizontal, PageMetrics.sheetMargin, for: .scrollContent)
        .scrollIndicators(.hidden)
        .scrollBounceBehavior(.basedOnSize, axes: .horizontal)
        .onGeometryChange(for: CGFloat.self, of: \.size.width) { width = $0 }
    }
}

private struct ChatStepPicture: View {
    let file: FileObject
    let appState: AppState
    let maxWidth: CGFloat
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
                        Image(icon: .images).foregroundStyle(.tertiary)
                    }
                }
                .frame(width: size.width, height: size.height)
                .clipShape(shape)
                .overlay { shape.strokeBorder(Color.primary.opacity(0.1), lineWidth: 0.5) }
                .contentShape(shape)
        }
        .buttonStyle(.pressable)
        .accessibilityLabel(L10n.t("chat.a11y.openImage"))
        .task(id: file.id) {
            let fileId = file.id
            // As the chat's, so one it has loaded is there at once.
            image = try? await appState.fileCache.image(for: "file:\(fileId)#thumb", maxPixelSize: 960, topOnly: true) {
                _ in
                try await appState.readFileData(fileId: fileId, thumb: true)
            }
        }
    }

    /// Its own shape in a box; a tall one is cut to its top, as in the chat.
    private var size: CGSize {
        let box = CGSize(width: max(1, maxWidth), height: 280)
        let aspect = file.aspectRatio ?? image.map { $0.size.width / $0.size.height } ?? 4 / 3
        if FilePreviewRules.isTall(aspect: aspect) {
            let side = min(FilePreviewRules.tallImageBox, box.width)
            return CGSize(width: side, height: side)
        }
        let height = min(box.height, box.width / aspect)
        return CGSize(width: height * aspect, height: height)
    }
}

/// A heading and what it is about.
private struct ChatStepPart<Content: View>: View {
    let title: String
    /// Beside the heading, what is to be said of it: what a command deletes, pushes or ends.
    var about = ""
    /// What the button beside the heading copies; none without it.
    var copies: String?
    var contentMargin = PageMetrics.sheetMargin
    @ViewBuilder let content: Content
    @Environment(\.dynamicTypeSize) private var typeSize

    var body: some View {
        VStack(alignment: .leading, spacing: 8) {
            HStack(alignment: .firstTextBaseline, spacing: 12) {
                // At the sizes for accessibility a column beside the heading is a word wide.
                let words =
                    typeSize.isAccessibilitySize
                    ? AnyLayout(VStackLayout(alignment: .leading, spacing: 4))
                    : AnyLayout(HStackLayout(alignment: .firstTextBaseline, spacing: 12))
                words {
                    gookoSectionHeader(title).fixedSize(horizontal: !about.isEmpty, vertical: false)
                    if !about.isEmpty { Text(about).font(GookoFont.meta).foregroundStyle(.muted) }
                }
                Spacer(minLength: 0)
                if let copies { ChatStepCopyButton(text: copies) }
            }
            .padding(.horizontal, PageMetrics.sheetMargin)
            content.padding(.horizontal, contentMargin)
        }
    }
}

extension ChatStepPart where Content == ChatStepCode {
    init(title: String, about: String = "", code: String) {
        self.init(title: title, about: about, copies: code, contentMargin: PageMetrics.sheetBlockMargin) {
            ChatStepCode(code: code)
        }
    }
}

/// A command, its arguments or what it printed, on the ground of code in a chat. Its lines are long: a size smaller than
/// there, more of them stay whole.
struct ChatStepCode: View {
    let code: String

    var body: some View {
        Text(code)
            .font(GookoFont.metaMono)
            .foregroundStyle(.primary)
            .textSelection(.enabled)
            .frame(maxWidth: .infinity, alignment: .leading)
            .padding(12)
            .background(
                Color(uiColor: ChatPalette.assistantBubbleFill),
                in: RoundedRectangle(cornerRadius: Radius.card, style: .continuous))
    }
}

private struct ChatStepCopyButton: View {
    let text: String
    @State private var copied = 0
    @State private var showsCopied = false

    var body: some View {
        IconButton(
            icon: showsCopied ? .checkmark1 : .squareBehindSquare1,
            label: L10n.t(showsCopied ? "common.copied" : "common.copy"), font: GookoFont.secondaryMedium
        ) {
            UIPasteboard.general.string = text
            copied += 1
        }
        // Its icon ends where the words under it do, and the heading's line stays as high as its words.
        .padding(.trailing, -14)
        .padding(.vertical, -14)
        .sensoryFeedback(.impact(flexibility: .soft), trigger: copied)
        .task(id: copied) {
            guard copied > 0 else { return }
            showsCopied = true
            try? await Task.sleep(for: .seconds(1.5))
            if !Task.isCancelled { showsCopied = false }
        }
    }
}

/// What was thought before a step: of a long one the first lines, so that the command under it stays in sight.
struct ChatStepThought: View {
    let text: String
    @State private var isWhole = false
    /// Eight lines. One that is higher is cut to five, so that the rest is more than the line that brings it.
    @ScaledMetric(relativeTo: .subheadline) private var room: CGFloat = 164

    var body: some View {
        if isWhole {
            ThoughtText(text: text)
        } else {
            AtMost(height: room) {
                ViewThatFits(in: .vertical) {
                    ThoughtText(text: text)
                    VStack(alignment: .leading, spacing: 8) {
                        ThoughtText(text: text).lineLimit(5)
                        PillButton(title: L10n.t("common.showAll")) { isWhole = true }
                    }
                }
            }
        }
    }
}

/// Offers what is in it no more than this height, where a page that scrolls offers any.
private struct AtMost: Layout {
    let height: CGFloat

    func sizeThatFits(proposal: ProposedViewSize, subviews: Subviews, cache: inout ()) -> CGSize {
        subviews.first?.sizeThatFits(ProposedViewSize(width: proposal.width, height: height)) ?? .zero
    }

    func placeSubviews(in bounds: CGRect, proposal: ProposedViewSize, subviews: Subviews, cache: inout ()) {
        subviews.first?.place(at: bounds.origin, proposal: ProposedViewSize(width: bounds.width, height: height))
    }
}

/// Quieter than what the agent says, its emphasis and its code too.
private struct ThoughtText: View {
    let text: String
    /// Made anew when the person changes the size of text.
    @Environment(\.dynamicTypeSize) private var typeSize

    var body: some View {
        Text(words)
            .foregroundStyle(.muted)
            .textSelection(.enabled)
            .id(typeSize)
    }

    private var words: AttributedString {
        let made = NSMutableAttributedString(
            attributedString: ChatMarkdown.thought(
                text, font: .preferredFont(forTextStyle: .subheadline), color: UIColor.label.cgColor))
        // The color it is given for the chat is fixed; here it follows light and dark.
        made.removeAttribute(.foregroundColor, range: NSRange(location: 0, length: made.length))
        return AttributedString(made)
    }
}

/// A call made inside a step.
private struct ChatNestedCallRow: View {
    let call: NestedToolCall

    var body: some View {
        VStack(alignment: .leading, spacing: 4) {
            HStack(alignment: .firstTextBaseline, spacing: 12) {
                Text(call.name)
                    .font(GookoFont.secondaryMedium)
                    .foregroundStyle(.primary)
                Spacer(minLength: 0)
                if call.status == .unfinished {
                    Text(L10n.t("process.unfinished")).font(GookoFont.secondary).foregroundStyle(.muted)
                } else if let took = call.durationMs.flatMap(ProcessLive.formatStepDuration) {
                    Text(took).font(GookoFont.secondaryDigits).foregroundStyle(.muted)
                }
            }
            if let summary = call.summary {
                Text(summary).font(GookoFont.secondary).foregroundStyle(.muted).lineLimit(3)
            }
            if let error = call.error {
                Text(error).font(GookoFont.metaMono).foregroundStyle(.primary)
            }
        }
        .textSelection(.enabled)
    }
}

extension ChatToolRow {
    var thought: String { detail?.thought ?? "" }

    /// Broken off by a stop. A call that failed is not said: the agent deals with it, and its output shows the error.
    var isInterrupted: Bool { detail?.interrupted == true }

    /// Whether a tap has more to show than the line itself.
    var hasDetail: Bool {
        !thought.isEmpty || !images.isEmpty || detail?.input.isEmpty == false
            || detail?.nestedCalls.isEmpty == false || output != nil
            || (isRunning && detail?.hasOutput == true)
    }

    /// At the end of its row.
    fileprivate var status: String? {
        if isInterrupted { return L10n.t("process.stepInterrupted") }
        if isRunning {
            return L10n.t(detail?.waitsForRoom == true ? "process.waitsForRoom" : "process.stepRunning")
        }
        return detail?.durationMs.flatMap(ProcessLive.formatStepDuration)
    }

    /// Under its name, where nothing else says what the time is.
    fileprivate var statusLine: String? {
        guard !isInterrupted, !isRunning else { return status }
        return status.map { L10n.t("process.stepTook", $0) }
    }
}

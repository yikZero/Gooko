import UIKit

// The process timeline of an assistant turn: thinking, narration and tool steps as quiet one-line rows.
// Mirrors Desktop `TurnProcess.tsx` (`foldThoughts`, `ThoughtRow`, live elapsed header, single quiet status line).

struct ChatToolRow: Equatable {
    let id: String
    let name: String
    let words: String
    let isError: Bool
    let output: String?
    let isRunning: Bool
    let detail: ToolStepDetail?
}

/// A line of the process timeline.
enum ChatProcessRow {
    case thinking(id: String, text: String)
    case narration(id: String, text: String)
    case tools([ChatToolRow])

    /// Steps as rows: thoughts before tools fold into those tool rows; adjacent finished reads, searches or listings
    /// share one row; while `streaming`, a trailing live thought stays off the timeline (the status line shows it).
    static func rows(_ steps: [ProcessStep], streaming: Bool = false, names: StepNames = StepNames())
        -> [ChatProcessRow]
    {
        let folded = ProcessLive.foldThoughts(steps)
        var rows: [ChatProcessRow] = []
        var lastGroup: ToolStepLabel.Group?
        for (index, step) in folded.enumerated() {
            // Preparation that worked (a tool lookup) gets no row unless nothing follows it or it carries a folded thought.
            if index < folded.count - 1, case .tool(_, _, _, false, _, false, let detail) = step,
                detail?.label.minor == true, detail?.thought == nil
            {
                continue
            }
            switch step {
            case .thinking(let id, let text):
                // A live thought at the tail is told by the quiet status line under the steps (matching Desktop TurnProcess).
                if streaming && index == folded.count - 1 { continue }
                rows.append(.thinking(id: id, text: text))
                lastGroup = nil
            case .narration(let id, let text):
                rows.append(.narration(id: id, text: text))
                lastGroup = nil
            case .tool(let id, let name, let summary, let isError, let output, let isRunning, let detail):
                // Worded here, not when the step was parsed: the names of the ids it was given may arrive later.
                let words = detail?.label.text(running: isRunning, names: names) ?? summary
                let tool = ChatToolRow(
                    id: id, name: name, words: words, isError: isError, output: output, isRunning: isRunning,
                    detail: detail)
                let group =
                    isError || isRunning || detail?.unanswered == true || detail?.interrupted == true
                    ? nil : detail?.label.group
                if let group, group == lastGroup, case .tools(let previous) = rows.last {
                    rows[rows.count - 1] = .tools(previous + [tool])
                } else {
                    rows.append(.tools([tool]))
                }
                lastGroup = group
            }
        }
        return rows
    }
}

extension ChatRowLayoutEngine.Builder {
    static func turnStopLabels(aborted: Bool, isCut: Bool, truncated: Bool, isLatest: Bool, hasProcess: Bool) -> (
        headerSuffix: String?, endLine: String?
    ) {
        guard aborted || isCut || truncated else { return (nil, nil) }
        if !isLatest, hasProcess {
            let suffix =
                aborted ? L10n.t("chat.row.stopped") : isCut ? L10n.t("chat.row.cut") : L10n.t("chat.row.truncated")
            return (suffix, nil)
        }
        let line =
            aborted
            ? L10n.t(isLatest ? "chat.row.stoppedResume" : "chat.row.stopped")
            : isCut
                ? L10n.t(isLatest ? "chat.row.cutResume" : "chat.row.cut")
                : L10n.t(isLatest ? "chat.row.truncatedResume" : "chat.row.truncated")
        return (nil, line)
    }

    mutating func process(
        key: String, steps: [ProcessStep], files: [String: FileObject], streaming: Bool, durationMs: Int?,
        folded: Bool, autoOpen: Bool = false, indicator: Bool = false, lead: String? = nil,
        images: [AssistantToolImage] = [], stoppedSuffix: String? = nil, triggers: [SystemTriggerItem] = [],
        unanswered: Bool = false
    ) {
        let open = autoOpen ? !context.collapsed.contains(key) : isOpen(key)
        let liveCapped = autoOpen && !isOpen(key)
        let toolCount = steps.reduce(0) { count, step in if case .tool = step { count + 1 } else { count } }
        let hasThinking = steps.contains { if case .thinking = $0 { true } else { false } }
        let runningTools = steps.compactMap { step -> (name: String, label: ToolStepLabel)? in
            if case .tool(_, let name, _, _, _, true, let detail) = step {
                return (name, detail?.label ?? .unlabeled(name))
            }
            return nil
        }
        let spinning = !runningTools.isEmpty || streaming
        /// Over a reply, which says how it went, a command is only named.
        let woke = triggers.last.map { unanswered ? $0.turnTitle : $0.turnNamed }
        var label: String
        if steps.isEmpty && !triggers.isEmpty && !spinning {
            label = woke ?? ""
        } else {
            if streaming, let sec = context.elapsedSec, sec >= 1, sec < 86_400 {
                label = L10n.t("process.workingFor", MessageParser.formatTurnDuration(sec * 1000))
            } else if spinning && open && liveCapped {
                // While open, the running tool row below already says what is running; avoid duplicating it in the header.
                label = L10n.t("process.working")
            } else if runningTools.count > 1 {
                label = L10n.t("process.usingTools")
            } else if let running = runningTools.first {
                label = running.label.runningHeadline(name: running.name)
            } else if streaming && hasThinking && toolCount == 0 {
                label = L10n.t("process.working")
            } else if !streaming, let durationMs, durationMs >= 1_000 {
                label = L10n.t("process.processed", MessageParser.formatTurnDuration(durationMs))
            } else if hasThinking && toolCount > 0 {
                label = L10n.plural("process.thoughtAndTools", count: toolCount)
            } else if toolCount > 0 {
                label = L10n.plural("process.usedTools", count: toolCount)
            } else {
                label = L10n.t("process.thought")
            }
            if let woke { label = "\(woke) · \(label)" }
        }
        if !spinning, let stoppedSuffix { label += " · \(stoppedSuffix)" }
        let triggerFailedDot: UIColor? =
            unanswered && !spinning && triggers.last?.turnFailed == true ? .tertiaryLabel : nil
        // Finished headers always stay icon-less (clean text + subtle chevron, matching Desktop TurnProcess).
        disclosureHeader(
            key: key,
            icon: nil,
            title: label,
            preview: nil,
            open: open,
            spin: spinning,
            dotColor: triggerFailedDot
        )
        guard open else { return }
        let bodyX = contentLeft + 4
        let textX = bodyX + 1 + 10
        let textWidth = contentRight - textX
        let top = y + 2
        var cy = top
        var stepNodes: [ChatNode] = []
        if !triggers.isEmpty && !liveCapped {
            for (tIndex, trigger) in triggers.enumerated() {
                if tIndex > 0 { cy += 6 }
                let detail = trigger.body.isEmpty ? trigger.title : trigger.body
                let startY = cy
                var trigStyle = style(text: palette.secondaryLabel)
                trigStyle.baseFont = palette.typography.footnote
                cy = appendMarkdownBlocks(
                    ChatMarkdown.blocks(detail, style: trigStyle), at: CGPoint(x: textX, y: cy), width: textWidth,
                    spacing: 6, rulePad: 4, files: [:],
                    imageMaxPixelSize: 960, imageMaxSize: CGSize(width: textWidth, height: 180),
                    imageFallbackSize: CGSize(width: min(200, textWidth), height: 120),
                    showUnknownImageFallback: false, into: &stepNodes
                )
                regions.append(
                    .init(
                        rect: CGRect(x: textX, y: startY, width: textWidth, height: cy - startY),
                        title: trigger.title, text: detail))
            }
            if !steps.isEmpty { cy += 6 }
        }
        // While live on iPhone, keep at most 3 compact rows (matching mobile viewport budget); manual tap expands all.
        var rows = ChatProcessRow.rows(steps, streaming: streaming, names: context.names)
        let hidden = liveCapped && rows.count > Self.liveRows
        if hidden { rows = Array(rows.suffix(Self.liveRows)) }
        var shownThoughts: Set<String> = []
        var imagesLeft = images
        // The pictures of these calls, under their row.
        func appendImages(of tools: [ChatToolRow]) {
            let ids = Set(tools.map(\.id))
            let mine = imagesLeft.filter { $0.callId.map(ids.contains) == true }
            guard !mine.isEmpty else { return }
            imagesLeft.removeAll { $0.callId.map(ids.contains) == true }
            cy += 4
            cy += toolImageNodes(mine, at: CGPoint(x: textX, y: cy), width: textWidth, into: &stepNodes) + 6
        }
        for (index, row) in rows.enumerated() {
            let faded = hidden && index == 0
            switch row {
            case .thinking(_, let text):
                cy += thoughtRow(
                    at: CGPoint(x: textX, y: cy), width: textWidth, text: text, faded: faded, into: &stepNodes)
                shownThoughts.insert(text)
            case .narration(_, let text):
                if liveCapped {
                    let rowH = stepRowHeight
                    let line = GookoURI.humanize(text.split(whereSeparator: \.isNewline).first.map(String.init) ?? text)
                    let frame = CGRect(x: textX, y: cy, width: textWidth, height: rowH)
                    stepNodes.append(labelNode(frame, line, faded ? .footnoteTertiary : .footnoteSecondary))
                    cy += rowH
                    continue
                }
                if index > 0 { cy += 4 }
                var narStyle = style(text: palette.secondaryLabel)
                narStyle.baseFont = palette.typography.secondary
                narStyle.files = files
                narStyle.linksChecked = !streaming
                let blocks = ChatMarkdown.blocks(text, style: narStyle)
                let startY = cy
                cy = appendMarkdownBlocks(
                    blocks, at: CGPoint(x: textX, y: cy), width: textWidth, spacing: 6, rulePad: 4,
                    files: files,
                    imageMaxPixelSize: 960, imageMaxSize: CGSize(width: textWidth, height: 220),
                    imageFallbackSize: CGSize(width: min(200, textWidth), height: 140),
                    showUnknownImageFallback: false, into: &stepNodes
                )
                if cy > startY {
                    regions.append(
                        .init(
                            rect: CGRect(x: textX, y: startY, width: textWidth, height: cy - startY),
                            title: L10n.t("process.intermediateTitle"),
                            text: GookoURI.humanize(text, files: files)))
                }
                cy += 4
            case .tools(let tools):
                defer { appendImages(of: tools) }
                if tools.count == 1 {
                    cy += toolRow(
                        at: CGPoint(x: textX, y: cy), width: textWidth, tool: tools[0], faded: faded, into: &stepNodes)
                    continue
                }
                // Adjacent reads, searches or listings share a row; a tap lists them.
                let targets = tools.compactMap { $0.detail?.label.listedTarget }.filter { !$0.isEmpty }
                let words = ToolStepLabel.text(
                    verb: tools[0].detail?.label.verb ?? .tool,
                    target: targets.joined(separator: L10n.t("tool.listSeparator")))
                cy += stepLine(
                    at: CGPoint(x: textX, y: cy), width: textWidth, text: words,
                    style: faded ? .footnoteTertiary : .footnoteSecondary, opens: .calls(tools), into: &stepNodes)
            }
        }
        // A call without a row of its own (a hidden lookup) still shows its pictures, at the end.
        if !imagesLeft.isEmpty {
            cy += 4
            cy += toolImageNodes(imagesLeft, at: CGPoint(x: textX, y: cy), width: textWidth, into: &stepNodes) + 6
        }
        if !stepNodes.isEmpty {
            nodes.append(
                .fill(
                    CGRect(x: bodyX, y: top + 3, width: 1, height: max(0, cy - top - 6)), color: .separator, radius: 0
                ))
            nodes.append(contentsOf: stepNodes)
            y = cy
        }
        // Under the steps, outside their rule: what the turn is thinking or working on. From the first
        // thought on the slot stays one line tall, so the list never shifts as words appear and clear.
        guard ProcessLive.hasStatusSlot(live: autoOpen && streaming, open: open, steps: steps, lead: lead) else {
            return
        }
        let slotH = stepRowHeight
        if let line = ProcessLive.statusLine(
            live: streaming, steps: steps, shownThoughts: shownThoughts, indicator: indicator, lead: lead)
        {
            nodes.append(
                labelNode(
                    CGRect(x: contentLeft, y: y, width: contentRight - contentLeft, height: slotH), line,
                    .footnoteSecondary))
        }
        y += slotH
    }

    /// The pictures of each process segment's calls, by segment id (in the turn's order).
    static func placeToolImages(_ images: [AssistantToolImage], in segments: [TurnSegment]) -> [String:
        [AssistantToolImage]]
    {
        var placed: [String: [AssistantToolImage]] = [:]
        for case .process(let id, let steps) in segments {
            let ids = Set(
                steps.compactMap { step -> String? in
                    if case .tool(let toolId, _, _, _, _, _, _) = step { toolId } else { nil }
                })
            let mine = images.filter { $0.callId.map(ids.contains) == true }
            if !mine.isEmpty { placed[id] = mine }
        }
        return placed
    }

    /// One picture at its size, several as a strip; returns the height used.
    func toolImageNodes(_ images: [AssistantToolImage], at origin: CGPoint, width: CGFloat, into out: inout [ChatNode])
        -> CGFloat
    {
        let fill = images.count > 1
        let sources: [ChatImageNode] = images.map { image in
            ChatImageNode(source: .file(image.file), alt: image.name, maxPixelSize: 960, fill: fill)
        }
        if sources.count == 1 {
            let size = fitted(
                sources[0].source, max: CGSize(width: min(240, width), height: 240),
                fallback: CGSize(width: min(200, width), height: 150))
            out.append(.image(CGRect(x: origin.x, y: origin.y, width: size.width, height: size.height), sources[0]))
            return size.height
        }
        guard !sources.isEmpty else { return 0 }
        out.append(.imageStrip(CGRect(x: origin.x, y: origin.y, width: width, height: 150), sources, side: 150))
        return 150
    }

    static let liveRows = 3
    /// Dynamic Type–scaled step row height (never clips `.footnote` at larger text sizes).
    static func stepRowHeight(for palette: ChatPalette) -> CGFloat {
        max(24, ceil(palette.typography.footnote.lineHeight) + 6)
    }
    private var stepRowHeight: CGFloat { Self.stepRowHeight(for: palette) }
    /// The output line under a running tool's row.
    static func tailRowHeight(for palette: ChatPalette) -> CGFloat {
        max(18, ceil(palette.typography.caption.lineHeight) + 4)
    }
    private var tailRowHeight: CGFloat { Self.tailRowHeight(for: palette) }

    /// Standalone thought as a single italic summary line; a tap shows it whole.
    private func thoughtRow(
        at origin: CGPoint, width: CGFloat, text: String, faded: Bool, into out: inout [ChatNode]
    ) -> CGFloat {
        let summary = ProcessLive.thoughtLine(text)
        return stepLine(
            at: origin, width: width, text: summary.isEmpty ? L10n.t("process.thought") : summary,
            style: faded ? .footnoteTertiary : .footnoteItalicSecondary, opens: .thought(text), into: &out)
    }

    /// One step as a plain line of words; a tap shows its thought, what it was given and what came back.
    private func toolRow(
        at origin: CGPoint, width: CGFloat, tool: ChatToolRow, faded: Bool, into out: inout [ChatNode]
    ) -> CGFloat {
        var words = tool.words.isEmpty ? tool.name : tool.words
        // A step broken off by a stop says so in a quiet word after it (Desktop `rowTag`). One that failed does not: the
        // agent deals with it, and its details show the error.
        if tool.isInterrupted { words += "  \(L10n.t("process.stepInterrupted"))" }
        let style: ChatLabelStyle =
            tool.isInterrupted
            ? .footnoteSecondary
            : (tool.isRunning ? .footnotePrimary : (faded ? .footnoteTertiary : .footnoteSecondary))
        var below: CGFloat = 0
        // A tool that has run for a second (`context.tails`) says the last line it printed under its own row.
        if tool.isRunning, context.tails.contains(tool.id),
            let tail = tool.detail?.tail?.split(whereSeparator: \.isNewline).last
        {
            below = tailRowHeight
            let frame = CGRect(x: origin.x, y: origin.y + stepRowHeight - 3, width: width, height: below)
            out.append(labelNode(frame, tail.trimmingCharacters(in: .whitespaces), .captionSecondary))
        }
        return stepLine(
            at: origin, width: width, text: words, style: style, opens: tool.hasDetail ? .calls([tool]) : nil,
            below: below, into: &out)
    }

    /// A line of the timeline, with a chevron after its words when a tap opens it in a sheet. `below`: what is drawn
    /// under the line and belongs to it. Returns the height of both.
    private func stepLine(
        at origin: CGPoint, width: CGFloat, text: String, style: ChatLabelStyle, opens steps: ChatStepsRef?,
        below: CGFloat = 0, into out: inout [ChatNode]
    ) -> CGFloat {
        let rowH = stepRowHeight
        guard let steps else {
            out.append(labelNode(CGRect(x: origin.x, y: origin.y, width: width, height: rowH), text, style))
            return rowH + below
        }
        let label = labelNode(
            CGRect(x: origin.x, y: origin.y, width: max(1, width - 16), height: rowH), text, style)
        out.append(label)
        let chevronX: CGFloat =
            if case .text(let frame, _) = label { frame.maxX + 4 } else { origin.x + max(0, width - 12) }
        out.append(
            .symbol(
                CGRect(x: chevronX, y: origin.y + (rowH - 12) / 2, width: 12, height: 12), name: .chevronRightMedium,
                size: 9.5, weight: .medium, color: .tertiaryLabel))
        out.append(
            .tap(CGRect(x: origin.x, y: origin.y, width: width, height: rowH + below), .openSteps(steps)))
        return rowH + below
    }

    /// One line: optional icon (or spinner), title, optional preview, inline chevron. The whole row toggles `key`.
    mutating func disclosureHeader(
        key: String, icon: AppIcon?, title: String, preview: String?, open: Bool, spin: Bool = false,
        dotColor: UIColor? = nil
    ) {
        let font = palette.typography.footnoteMedium
        let lineH = ceil(font.lineHeight)
        let height = max(22, lineH + 4)
        let x0 = contentLeft
        var x = x0
        if spin {
            let iconFrame = CGRect(x: x0, y: y + (height - 16) / 2, width: 16, height: 16)
            nodes.append(.spinner(iconFrame))
            x = iconFrame.maxX + 6
        } else if let dotColor {
            nodes.append(
                .fill(CGRect(x: x0, y: y + (height - 6) / 2, width: 6, height: 6), color: dotColor, radius: 3))
            x = x0 + 12
        } else if let icon {
            let iconFrame = CGRect(x: x0, y: y + (height - 16) / 2, width: 16, height: 16)
            nodes.append(.symbol(iconFrame, name: icon, size: 12.5, weight: .medium, color: .secondaryLabel))
            x = iconFrame.maxX + 6
        }
        let maxRight = contentRight
        let labelNodeItem = labelNode(
            CGRect(x: x, y: y, width: max(1, maxRight - x - 16), height: height), title, .footnoteMediumSecondary)
        nodes.append(labelNodeItem)
        if case .text(let frame, _) = labelNodeItem {
            x = frame.maxX + 4
        } else {
            x += min(maxRight - x - 16, Self.measureWidth(title, font: font)) + 4
        }
        if let preview, !preview.isEmpty, maxRight - x > 60 {
            x += 4
            let previewNode = labelNode(
                CGRect(x: x, y: y, width: max(1, maxRight - x - 16), height: height), preview, .footnoteSecondary)
            nodes.append(previewNode)
            if case .text(let frame, _) = previewNode {
                x = frame.maxX + 4
            }
        }
        let chevronName: AppIcon = open ? .chevronDownMedium : .chevronRightMedium
        nodes.append(
            .symbol(
                CGRect(x: x, y: y + (height - 12) / 2, width: 12, height: 12), name: chevronName, size: 9.5,
                weight: .medium, color: .tertiaryLabel))
        // Keep a comfortable tap strip (≥40pt when collapsed) without inflating visual spacing between segments.
        let tapTop: CGFloat = open ? max(0, y - 8) : max(0, y - 9)
        let tapHeight: CGFloat = open ? (y + height + 2 - tapTop) : max(40, height + 18)
        nodes.append(
            .tap(CGRect(x: contentLeft, y: tapTop, width: contentRight - contentLeft, height: tapHeight), .toggle(key)))
        y += height
    }

    mutating func thinkingPlaceholder(label: String, detail: String? = nil) {
        let font = palette.typography.footnoteMedium
        let lineH = ceil(font.lineHeight)
        let height = max(22, lineH + 4)
        let textWidth = min(contentRight - contentLeft - 22, Self.measureWidth(label, font: font))
        nodes.append(.spinner(CGRect(x: contentLeft, y: y + (height - 16) / 2, width: 16, height: 16)))
        nodes.append(
            labelNode(
                CGRect(x: contentLeft + 22, y: y + (height - lineH) / 2, width: textWidth, height: lineH),
                label,
                .footnoteMediumSecondary
            ))
        y += height
        if let detail, !detail.isEmpty {
            let x = contentLeft + 22
            let text = ChatTextLayout(
                ChatMarkdown.label(detail, font: palette.typography.footnote, color: palette.secondaryLabel),
                maxWidth: contentRight - x)
            nodes.append(.text(CGRect(x: x, y: y, width: text.size.width, height: text.size.height), text))
            y += text.size.height
        }
    }
}

import UIKit

// The process timeline of an assistant turn: what it said between its steps, and the steps in between as one quiet line
// each time (`docs/design-system-ios.md` §1). The rest of a step is in its sheet (`ChatStepsSheet`).

struct ChatToolRow: Equatable {
    let id: String
    let name: String
    let words: String
    /// What it deletes, pushes or publishes that its words do not say. What it ends is only in its details.
    var risks = ""
    let isError: Bool
    let output: String?
    let isRunning: Bool
    let detail: ToolStepDetail?
    /// The pictures it returned, for the opened steps and its details: never outside them.
    var images: [AssistantToolImage] = []
    /// What was thought once it was over and led to no call: before the words that follow, or at the end of the turn.
    var after = ""
}

/// A line of the process timeline.
enum ChatProcessRow {
    /// A thought of a turn without any call.
    case thinking(id: String, text: String)
    case narration(id: String, text: String)
    /// The calls between two things said.
    case tools([ChatToolRow])
    case organized(id: String, summary: String)
    case doing(words: String)

    /// Steps as rows. Calls with nothing said between them share one. A thought has no row: it goes with the call it led
    /// to, else with the one before it. While `streaming`, one at the end is still being thought and is left out.
    /// `images`: the turn's, each of which goes with its call. `lookups`: with the ones that worked, which are not worth
    /// a mention.
    static func rows(
        _ steps: [ProcessStep], images: [AssistantToolImage] = [], streaming: Bool = false,
        names: StepNames = StepNames(), lookups: Bool = false
    ) -> [ChatProcessRow] {
        let imagesByCall = Dictionary(grouping: images, by: \.callId)
        let folded = ProcessLive.foldThoughts(steps)
        var rows: [ChatProcessRow] = []
        var lastTools: Int?
        // Thoughts no call came before, for the first that does.
        var early: (id: String, text: String, at: Int)?
        for (index, step) in folded.enumerated() {
            // Preparation that worked (a tool lookup) is left out unless nothing but thoughts follows it or it carries one,
            // or a picture.
            if !lookups, case .tool(let id, _, _, false, _, false, let detail) = step, detail?.label.minor == true,
                detail?.thought == nil, imagesByCall[id] == nil,
                folded[(index + 1)...].contains(where: { if case .thinking = $0 { false } else { true } })
            {
                continue
            }
            switch step {
            case .thinking(let id, let text):
                if streaming && index == folded.count - 1 || joined("", text).isEmpty { continue }
                if let lastTools, case .tools(var tools) = rows[lastTools] {
                    tools[tools.count - 1].after = joined(tools[tools.count - 1].after, text)
                    rows[lastTools] = .tools(tools)
                } else {
                    early = (id, joined(early?.text ?? "", text), early?.at ?? rows.count)
                }
            case .narration(let id, let text):
                rows.append(.narration(id: id, text: text))
            case .organized(let id, let summary):
                rows.append(.organized(id: id, summary: summary))
            case .doing(let words):
                rows.append(.doing(words: words))
            case .tool(let id, let name, let summary, let isError, let output, let isRunning, var detail):
                if let thought = early?.text {
                    let own = detail ?? ToolStepDetail(label: .unlabeled(name), input: "")
                    detail = own.withThought(joined(thought, own.thought ?? ""))
                    early = nil
                }
                // Worded here, not when the step was parsed: the names of the ids it was given may arrive later. Whole:
                // what shows it cuts it to the room it has, and the step's details have room for all of it.
                let words = detail?.label.text(running: isRunning, names: names, upTo: .max) ?? summary
                let tool = ChatToolRow(
                    id: id, name: name, words: words,
                    risks: ToolStepLabel.said(detail?.label.notedRisks.map(\.words) ?? []), isError: isError,
                    output: output, isRunning: isRunning,
                    detail: detail, images: imagesByCall[id] ?? [])
                if case .tools(let previous) = rows.last {
                    rows[rows.count - 1] = .tools(previous + [tool])
                } else {
                    rows.append(.tools([tool]))
                }
                lastTools = rows.count - 1
            }
        }
        if let early { rows.insert(.thinking(id: early.id, text: early.text), at: early.at) }
        return rows
    }

    private static func joined(_ first: String, _ second: String) -> String {
        [first, second].map { $0.trimmingCharacters(in: .whitespacesAndNewlines) }.filter { !$0.isEmpty }
            .joined(separator: "\n\n")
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
        key: String, steps: [ProcessStep], files: [String: FileObject], streaming: Bool,
        work: ChatRow.HeadWork = .none, durationMs: Int?, autoOpen: Bool = false,
        images: [AssistantToolImage] = [], reported: Set<String> = [], stoppedSuffix: String? = nil,
        triggers: [SystemTriggerItem] = [],
        unanswered: Bool = false
    ) {
        let open = isOpen(key)
        let toolCount = steps.reduce(0) { count, step in if case .tool = step { count + 1 } else { count } }
        let hasThinking = steps.contains { if case .thinking = $0 { true } else { false } }
        let spinning = work != .none
        /// Over a reply, which says how a command went and which task it is about.
        let woke = triggers.last.map { unanswered ? $0.turnTitle : $0.turnNamed }
        var label: String
        if steps.isEmpty && !triggers.isEmpty && !spinning {
            label = woke ?? ""
        } else {
            if work == .waits {
                label = L10n.t("chat.row.waitingForAnswer")
            } else if spinning, let sec = context.elapsedSec, sec >= 1, sec < 86_400 {
                label = L10n.t("process.workingFor", MessageParser.formatTurnDuration(sec * 1000))
            } else if spinning {
                label = L10n.t("process.working")
            } else if let durationMs, durationMs >= 1_000 {
                label = L10n.t("process.processed", MessageParser.formatTurnDuration(durationMs))
            } else if hasThinking && toolCount > 0 {
                label = L10n.plural("process.thoughtAndTools", count: toolCount)
            } else if toolCount > 0 {
                label = L10n.plural("process.usedTools", count: toolCount)
            } else {
                label = L10n.t("process.thought")
            }
            label = Facts.line([woke, label])
        }
        if !spinning { label = Facts.line([label, stoppedSuffix]) }
        let triggerFailedDot: UIColor? =
            unanswered && !spinning && triggers.last?.turnFailed == true ? .tertiaryLabel : nil
        // Finished headers always stay icon-less (clean text + subtle chevron, matching Desktop TurnProcess).
        disclosureHeader(
            key: key,
            title: label,
            open: open,
            spin: spinning,
            opens: !steps.isEmpty || !triggers.isEmpty,
            dotColor: triggerFailedDot
        )
        let results = triggers.flatMap(\.cards)
        if open, !results.isEmpty { runReports(results) }
        // Closed, their pictures stay: the agent is told that they are seen here.
        defer { if !open { reportPictures(results) } }
        let triggers = triggers.filter(\.cards.isEmpty)
        guard open || autoOpen else { return }
        let bodyX = contentLeft + 4
        let textX = bodyX + 1 + 10
        let textWidth = contentRight - textX
        var cy = y
        var stepNodes: [ChatNode] = []
        if open, !triggers.isEmpty {
            cy = y + 8
            for (tIndex, trigger) in triggers.enumerated() {
                if tIndex > 0 { cy += 6 }
                let detail = trigger.body.isEmpty ? trigger.title : trigger.body
                let startY = cy
                var trigStyle = style(text: palette.muted)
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
        let rows = ChatProcessRow.rows(steps, images: images, streaming: streaming, names: context.names)
        if open {
            for (index, row) in rows.enumerated() {
                switch row {
                case .thinking(_, let text):
                    cy += thoughtLine(text, at: CGPoint(x: textX, y: cy), width: textWidth, into: &stepNodes)
                case .narration(_, let text):
                    // A line of steps has room of its own above and below its words.
                    if index == 0 {
                        if triggers.isEmpty { cy = y + 8 }
                    } else if case .narration = rows[index - 1] {
                        cy += 8
                    }
                    var narStyle = style(text: palette.label)
                    narStyle.baseFont = palette.typography.secondary
                    narStyle.files = files
                    narStyle.linksChecked = !streaming
                    let blocks = ChatMarkdown.blocks(text, style: narStyle)
                    let startY = cy
                    cy = appendMarkdownBlocks(
                        blocks, at: CGPoint(x: textX, y: cy), width: textWidth, spacing: 8, rulePad: 4,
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
                case .organized(let id, let summary):
                    cy += organizedLine(
                        id: id, summary: summary, at: CGPoint(x: textX, y: cy), width: textWidth, into: &stepNodes)
                case .doing(let words):
                    cy += stepLine(
                        words, at: CGPoint(x: textX, y: cy), width: textWidth, opens: nil, into: &stepNodes)
                case .tools(let tools):
                    cy += toolsLine(
                        tools, live: streaming && index == rows.count - 1,
                        at: CGPoint(x: textX, y: cy), width: textWidth, into: &stepNodes)
                    let pictures = tools.flatMap(\.images).filter { !reported.contains($0.id) }
                    if !pictures.isEmpty {
                        cy += Self.stepLineReach
                        cy +=
                            toolImageNodes(
                                pictures, at: CGPoint(x: textX, y: cy), width: textWidth, into: &stepNodes) + 8
                    }
                }
            }
        } else {
            cy += currentLine(
                rows, steps: steps, streaming: streaming, at: CGPoint(x: textX, y: cy), width: textWidth,
                into: &stepNodes)
        }
        ruled(stepNodes, to: cy)
    }

    /// The steps since the latest thing a turn at work said, under those words: the turn's head is above all of it.
    mutating func stepsUnderWords(_ steps: [ProcessStep], images: [AssistantToolImage], streaming: Bool) {
        let textX = contentLeft + 4 + 1 + 10
        let rows = ChatProcessRow.rows(steps, images: images, streaming: streaming, names: context.names)
        var stepNodes: [ChatNode] = []
        let height = currentLine(
            rows, steps: steps, streaming: streaming, isUnderHead: false, at: CGPoint(x: textX, y: y),
            width: contentRight - textX, into: &stepNodes)
        ruled(stepNodes, to: y + height)
    }

    /// Steps with the thin line down their side, from the top of the first words to the foot of the last.
    private mutating func ruled(_ steps: [ChatNode], to foot: CGFloat) {
        guard !steps.isEmpty else { return }
        let top: CGFloat = if case .text(let frame, _) = steps.first { frame.minY } else { y + 8 }
        nodes.append(
            .fill(
                CGRect(x: contentLeft + 4, y: top, width: 1, height: max(0, foot - 8 - top)), color: .separator,
                radius: 0))
        nodes.append(contentsOf: steps)
        y = foot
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

    /// A line of steps as it is drawn; a finger has 44 for it, `stepLineReach` more on each side at the usual size.
    static func stepLineHeight(for palette: ChatPalette) -> CGFloat {
        max(36, ceil(palette.typography.secondary.lineHeight) + 16)
    }
    private static let stepLineReach: CGFloat = 4

    /// All a turn at work shows under its head, one line and as high whatever it says: the step it is on, or that it
    /// thinks. A tap on the head brings the rest.
    private func currentLine(
        _ rows: [ChatProcessRow], steps: [ProcessStep], streaming: Bool, isUnderHead: Bool = true, at origin: CGPoint,
        width: CGFloat, into out: inout [ChatNode]
    ) -> CGFloat {
        switch steps.last {
        case .thinking(_, let text) where streaming:
            let heading = ProcessLive.thoughtLine(text, whole: true)
            return stepLine(
                heading.isEmpty ? L10n.t("process.thinking") : heading, at: origin, width: width, opens: .liveThought,
                isUnderHead: isUnderHead, into: &out)
        case .organized where streaming:
            // Its memory is in order: what it does next is not here yet.
            return stepLine(
                L10n.t("process.thinking"), at: origin, width: width, opens: nil, isUnderHead: isUnderHead, into: &out)
        case .doing(let words):
            return stepLine(words, at: origin, width: width, opens: nil, isUnderHead: isUnderHead, into: &out)
        default: break
        }
        for row in rows.reversed() {
            switch row {
            case .narration, .organized, .doing: continue
            case .thinking(_, let text):
                return thoughtLine(text, at: origin, width: width, isUnderHead: isUnderHead, into: &out)
            case .tools(let tools):
                return toolsLine(
                    tools, live: streaming, at: origin, width: width, isUnderHead: isUnderHead, into: &out)
            }
        }
        if case .organized(let id, let summary) = steps.last {
            return organizedLine(
                id: id, summary: summary, at: origin, width: width, isUnderHead: isUnderHead, into: &out)
        }
        // Nothing but words so far, or a thought that has stopped.
        guard let first = steps.first else { return 0 }
        let words: String =
            if case .narration(_, let text) = first {
                GookoURI.humanize(text.split(whereSeparator: \.isNewline).first.map(String.init) ?? text)
            } else {
                L10n.t("process.thought")
            }
        return stepLine(words, at: origin, width: width, opens: nil, isUnderHead: isUnderHead, into: &out)
    }

    /// Where the memory was organized on the way: what was carried forward is in its sheet.
    private func organizedLine(
        id: String, summary: String, at origin: CGPoint, width: CGFloat, isUnderHead: Bool? = nil,
        into out: inout [ChatNode]
    ) -> CGFloat {
        stepLine(
            L10n.t("chat.row.compacted"), at: origin, width: width, opens: summary.isEmpty ? nil : .organized(id),
            isUnderHead: isUnderHead, into: &out)
    }

    private func thoughtLine(
        _ text: String, at origin: CGPoint, width: CGFloat, isUnderHead: Bool? = nil, into out: inout [ChatNode]
    ) -> CGFloat {
        let heading = ProcessLive.thoughtLine(text)
        return stepLine(
            heading.isEmpty ? L10n.t("process.thought") : heading, at: origin, width: width, opens: .thought(text),
            isUnderHead: isUnderHead, into: &out)
    }

    /// Calls as one line. While they go on (`live`) it says the one it is on; of one alone, its words;
    /// of several that are over, how many of each kind (`ChatStepsTally`). A call that failed is not said: the agent
    /// deals with it.
    private func toolsLine(
        _ tools: [ChatToolRow], live: Bool, at origin: CGPoint, width: CGFloat, isUnderHead: Bool? = nil,
        into out: inout [ChatNode]
    ) -> CGFloat {
        let steps = tools.contains(where: \.hasDetail) ? ChatStepsRef.calls(tools) : nil
        let running = tools.lastIndex(where: \.isRunning)
        guard live || running != nil || tools.count == 1 else {
            let line = ChatStepsTally(tools).line { words, rest in
                Self.measureWidth(words, font: palette.typography.secondary)
                    <= stepWordsWidth(width, rest: rest, opens: steps != nil)
            }
            return stepLine(
                line.words, rest: line.rest, at: origin, width: width, opens: steps, isUnderHead: isUnderHead,
                into: &out)
        }
        let said = tools[running ?? tools.count - 1]
        let rest = ChatStepRest(risks: said.risks, isInterrupted: said.isInterrupted)
        return stepLine(
            said.words.isEmpty ? said.name : said.words, rest: rest, isRunning: said.isRunning,
            at: origin, width: width, opens: steps, isUnderHead: isUnderHead, into: &out)
    }

    /// The room a line has for its words beside `rest` and the chevron.
    private func stepWordsWidth(_ width: CGFloat, rest: ChatStepRest, opens: Bool) -> CGFloat {
        rest.parts.reduce(width) { $0 - $1.gap - Self.measureWidth($1.text, font: palette.typography.secondary) }
            - (opens ? chevronSpace(\.secondary) : 0)
    }

    /// A line of the timeline, with a chevron after its words when a tap opens it in a sheet. Of words that do not fit,
    /// `rest` stays whole. Where they would be cut to nothing the count goes, and if that is not enough the words do:
    /// what is risky and that it was broken off stand alone. The first of a block `isUnderHead`, if not said otherwise.
    /// Returns its height.
    private func stepLine(
        _ words: String, rest: ChatStepRest = ChatStepRest(), isRunning: Bool = false, at origin: CGPoint,
        width: CGFloat,
        opens steps: ChatStepsRef?, isUnderHead: Bool? = nil, into out: inout [ChatNode]
    ) -> CGFloat {
        let height = Self.stepLineHeight(for: palette)
        let isUnderHead = isUnderHead ?? out.isEmpty
        // A line of Chinese alone has another height than one with digits: they stand on one line all the same, beside each
        // other and when one takes the other's place.
        let font = palette.typography.secondary
        let baseline =
            origin.y + (height - ceil(font.ascender - font.descender + 1)) / 2 + ceil(font.ascender)
        var x = origin.x
        func say(_ text: String, width: CGFloat, _ style: ChatLabelStyle) {
            let label = labelNode(CGRect(x: x, y: origin.y, width: max(1, width), height: height), text, style)
            guard case .text(var frame, let line) = label else { return }
            frame.origin.y = baseline - line.firstBaseline
            out.append(.text(frame, line))
            x = frame.maxX
        }
        let right = origin.x + width - (steps != nil ? chevronSpace(\.secondary) : 0)
        let legible = font.pointSize * 3
        // As little as `ChatStepsTally` takes for enough.
        let least = min(
            legible, Self.measureWidth(words, font: font), Self.measureWidth("\(words.prefix(4))…", font: font))
        var rest = rest
        var room = stepWordsWidth(width, rest: rest, opens: steps != nil)
        if room < least {
            rest.count = ""
            room = stepWordsWidth(width, rest: rest, opens: steps != nil)
        }
        if room >= least || rest.parts.isEmpty {
            say(words, width: room, isRunning ? .secondary : .secondaryGray)
        }
        for part in rest.parts {
            if x > origin.x { x += part.gap }
            let whole = Self.measureWidth(part.text, font: font)
            // One that fits is said however short it is; a hair less is the rounding of the sums before it.
            guard right - x >= min(legible, whole) - 0.01 else { break }
            say(part.text, width: right - x >= whole - 0.01 ? whole + 6 : right - x, part.style)
        }
        guard let steps else { return height }
        out.append(
            chevron(.chevronRightMedium, after: x, midY: origin.y + height / 2, beside: \.secondary))
        let line = CGRect(x: origin.x, y: origin.y, width: width, height: height)
        out.append(
            .tap(
                line.inset(by: isUnderHead ? Self.firstLineReach : Self.lineReach), .openSteps(steps), drawn: line))
        return height
    }

    /// How far a finger may be from a head: 44 in all, most of it above, where there is room, so the first line can
    /// stand close under it. It gives way to the links and pictures there, and reaches out of its row where nothing else
    /// is (`ChatRowCell`).
    private static let headerReach = UIEdgeInsets(top: -17, left: 0, bottom: -3, right: 0)
    /// The line under a head begins where the head's reach ends, and takes the rest of its 44 below itself.
    private static let firstLineReach = UIEdgeInsets(top: 3, left: 0, bottom: -11, right: 0)
    private static let lineReach = UIEdgeInsets(top: -stepLineReach, left: 0, bottom: -stepLineReach, right: 0)
    /// Between the steps of one round and the head of the next, for a finger on both.
    static let roundGap: CGFloat = 28
    static func headerHeight(for palette: ChatPalette) -> CGFloat {
        max(24, ceil(palette.typography.secondaryMedium.lineHeight) + 4)
    }

    /// One line: a spinner or a dot, the words, a chevron. The whole row toggles `key`, if there is something it `opens`.
    mutating func disclosureHeader(
        key: String, title: String, open: Bool, spin: Bool = false, opens: Bool = true, dotColor: UIColor? = nil
    ) {
        let height = Self.headerHeight(for: palette)
        var x = contentLeft
        if spin {
            let side = markSide
            nodes.append(.spinner(CGRect(x: x, y: y + (height - side) / 2, width: side, height: side)))
            x += side + 6
        } else if let dotColor {
            nodes.append(.fill(CGRect(x: x, y: y + (height - 6) / 2, width: 6, height: 6), color: dotColor, radius: 3))
            x += 12
        }
        let label = labelNode(
            CGRect(x: x, y: y, width: max(1, contentRight - x - chevronSpace(\.secondaryMedium)), height: height),
            title, .secondaryMediumGray)
        nodes.append(label)
        if case .text(let frame, _) = label { x = frame.maxX }
        defer { y += height }
        guard opens else { return }
        nodes.append(
            chevron(
                open ? .chevronDownMedium : .chevronRightMedium, after: x, midY: y + height / 2,
                beside: \.secondaryMedium))
        let line = CGRect(x: contentLeft, y: y, width: contentRight - contentLeft, height: height)
        nodes.append(.tap(line.inset(by: Self.headerReach), .toggle(key), drawn: line))
    }

    /// The mark of a turn at work, before its words.
    private var markSide: CGFloat { 16 * palette.typography.scale(\.secondaryMedium) }

    mutating func thinkingPlaceholder(label: String, detail: String? = nil) {
        let font = palette.typography.secondaryMedium
        let lineH = ceil(font.lineHeight)
        let height = Self.headerHeight(for: palette)
        let side = markSide
        let textX = contentLeft + side + 6
        let textWidth = min(contentRight - textX, Self.measureWidth(label, font: font))
        nodes.append(.spinner(CGRect(x: contentLeft, y: y + (height - side) / 2, width: side, height: side)))
        nodes.append(
            labelNode(
                CGRect(x: textX, y: y + (height - lineH) / 2, width: textWidth, height: lineH),
                label,
                .secondaryMediumGray
            ))
        y += height
        if let detail, !detail.isEmpty {
            let x = textX
            let text = ChatTextLayout(
                ChatMarkdown.label(detail, font: palette.typography.footnote, color: palette.muted),
                maxWidth: contentRight - x)
            nodes.append(.text(CGRect(x: x, y: y, width: text.size.width, height: text.size.height), text))
            y += text.size.height
        }
    }
}

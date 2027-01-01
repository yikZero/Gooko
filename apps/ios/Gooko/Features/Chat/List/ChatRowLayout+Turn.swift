import UIKit

// How a turn works, in three layers that look the same wherever they stand (docs/design-system-ios.md §1):
//   1. the head: what state the turn is in and for how long
//   2. what the agent said, in ink
//   3. under each thing said, one line for the steps that came of it: at the same edge, muted
// At work it only grows: what shows once stays. Over, it folds into its head, and the answer stands under that. Opened
// again, it is what it was, set in behind a line down its side. What stands where is worked out in Store/TurnWork.swift.

extension ChatRowLayoutEngine.Builder {
    /// How a turn ended that did not come to its end: in its head, or, of the latest one, in a line under it that says how
    /// to go on.
    static func endWords(stop: EntryStop?, isCut: Bool, isLatest: Bool, hasWork: Bool) -> (head: String?, line: String?)
    {
        func said(_ short: String, _ resume: String) -> (String?, String?) {
            if isLatest { return (nil, resume) }
            return hasWork ? (short, nil) : (nil, short)
        }
        switch stop {
        case .aborted: return said(L10n.t("chat.row.stopped"), L10n.t("chat.row.stoppedResume"))
        case .length: return said(L10n.t("chat.row.truncated"), L10n.t("chat.row.truncatedResume"))
        case nil where isCut: return said(L10n.t("chat.row.cut"), L10n.t("chat.row.cutResume"))
        case nil, .error: return (nil, nil)
        }
    }

    /// As high as a line of what was said, whatever the row: with the same room between any two, they look equally far
    /// apart.
    static func rowHeight(for palette: ChatPalette) -> CGFloat { ceil(palette.typography.body.lineHeight) }
    /// Between two rows of a turn: a third of a line more than between two lines of what was said.
    static func rowGap(for palette: ChatPalette) -> CGFloat {
        let font = palette.typography.body
        return (ChatMetrics.lineSpacing(for: font) + font.pointSize / 2).rounded()
    }
    /// How far an opened turn is set in behind its line.
    static let railInset: CGFloat = 16
    /// From the head to the first row under it: the head is a little higher than its words.
    private static func headGap(for palette: ChatPalette) -> CGFloat {
        (rowGap(for: palette) - (headerHeight(for: palette) - rowHeight(for: palette)) / 2).onPixel
    }
    /// Further from how it got there than that is from itself.
    private static let answerMargin: CGFloat = 4

    /// What a turn did and said. `broken`: it did not finish, and nothing else says so.
    mutating func work(
        _ row: ChatRow, files: [String: FileObject], triggers: [SystemTriggerItem],
        broken: String?
    ) {
        guard case .assistant(_, _, _, _, let isWriting, let durationMs, let folded, _) = row.kind else { return }
        let fold = folded ? row.fold : nil
        let kept = fold?.kept
        var groups = row.groups
        // What it is at has its place from the start, when nothing was said or done yet.
        if groups.isEmpty, row.work != nil { groups = [WorkGroup(key: "after:", at: 0)] }
        let isFolded = fold.map { $0.hasWork || !triggers.isEmpty } ?? false
        let hides =
            isFolded && (!triggers.isEmpty || groups.contains { $0.key != kept || !$0.steps.isEmpty })
        let key = ChatRow.turnKey(row.id)
        let isOpened = hides && isOpen(key)

        let unanswered = !row.isLive && (row.fold?.answered != true || row.isCut || row.stopped)
        let reports = triggers.flatMap(\.cards)
        let facts = Facts.line([
            // Over a reply, which says how a command went and which task it is about.
            triggers.last.map { unanswered ? $0.turnTitle : $0.turnNamed },
            headWords(row, groups: groups, durationMs: durationMs), broken,
        ])
        // Words alone have none once they are all there is.
        let hasHead = (fold == nil || isFolded) && !facts.isEmpty
        if hasHead {
            disclosureHeader(
                key: key, title: facts, open: isOpened, spin: row.work != nil, isStill: row.work?.isAsking == true,
                opens: hides,
                dotColor: unanswered && triggers.last?.turnFailed == true ? .tertiaryLabel : nil)
        }
        // Closed, their pictures stay: the agent is told that they are seen here.
        if !isOpened { reportPictures(reports) }

        let gap = Self.rowGap(for: palette)
        let headGap = hasHead ? Self.headGap(for: palette) : 0
        var hasAbove = false
        var rail: (top: CGFloat, bottom: CGFloat)?
        func begin(rails: Bool, extra: CGFloat = 0, _ body: (inout Self) -> Void, in builder: inout Self) {
            builder.y += hasAbove ? gap + extra : headGap
            let top = builder.y
            builder.inset = rails ? Self.railInset : 0
            body(&builder)
            builder.inset = 0
            guard builder.y > top else { return }
            hasAbove = true
            if rails { rail = (rail?.top ?? top, builder.y) }
        }
        func cards(_ range: ClosedRange<Int>, rails: Bool, in builder: inout Self) {
            for card in row.cards where range.contains(card.at) {
                begin(rails: rails, { $0.decisionReceipt(card.answers, hasContentAbove: false) }, in: &builder)
            }
        }

        if isOpened, !triggers.isEmpty { begin(rails: true, { $0.woken(triggers) }, in: &self) }
        for (index, group) in groups.enumerated() {
            cards(
                (index == 0 ? 0 : groups[index - 1].at + 1)...max(group.at, index == 0 ? 0 : groups[index - 1].at + 1),
                rails: isOpened, in: &self)
            let isLast = index == groups.count - 1
            let isKept = group.key == kept
            guard !isFolded || isOpened || isKept else { continue }
            let rails = isOpened && !(isKept && isLast)
            if let words = group.words {
                begin(
                    rails: rails, extra: isOpened && !rails ? Self.answerMargin : 0,
                    { builder in
                        let top = builder.y
                        builder.proseBlock(words, files: files, streaming: isWriting && isLast)
                        // The row's own menu is about what it says in the end.
                        if let fold = row.fold, fold.hasWork, fold.kept != group.key {
                            builder.regions.append(
                                .init(
                                    rect: CGRect(
                                        x: builder.contentLeft, y: top,
                                        width: builder.contentRight - builder.contentLeft, height: builder.y - top),
                                    title: L10n.t("process.intermediateTitle"),
                                    text: GookoURI.humanize(words, files: files)))
                        }
                    }, in: &self)
            }
            guard !isFolded || isOpened else { continue }
            let standing = isLast && row.work != nil ? group.withoutOpenThought : group
            let steps = isFolded ? group.steps : standing.standingSteps(isLast: isLast)
            if let line = stepsLine(
                steps, of: group, row: row, now: isLast ? row.work?.line : nil,
                thought: isLast ? group.steps.last : nil, isUnderHead: hasHead && !hasAbove, rails: rails)
            {
                begin(rails: rails, { $0.step(line) }, in: &self)
            }
        }
        cards(
            (groups.last.map { $0.at + 1 } ?? 0)...Int.max, rails: isOpened && kept != groups.last?.key, in: &self)
        if let rail {
            nodes.append(
                .fill(
                    CGRect(x: contentLeft, y: rail.top, width: 1, height: rail.bottom - rail.top), color: .separator,
                    radius: 0))
        }
    }

    /// What the head says of the turn itself: what it is at, or how long it took, else what it did.
    private func headWords(_ row: ChatRow, groups: [WorkGroup], durationMs: Int?) -> String? {
        if let work = row.work {
            if work.isAsking { return L10n.t("chat.row.waitingForAnswer") }
            guard let seconds = context.elapsedSec, seconds >= 1 else { return L10n.t("process.working") }
            return L10n.t("process.workingFor", MessageParser.formatTurnDuration(seconds * 1000))
        }
        if let durationMs, durationMs >= 1000 {
            return L10n.t("process.processed", MessageParser.formatTurnDuration(durationMs))
        }
        let steps = groups.flatMap(\.steps)
        return ChatStepWords(names: context.names).of(steps)?.words
    }

    /// What woke the turn, which its head names: what came with it.
    private mutating func woken(_ triggers: [SystemTriggerItem]) {
        for (index, trigger) in triggers.enumerated() {
            if index > 0 { y += Self.rowGap(for: palette) }
            if !trigger.cards.isEmpty {
                for (index, card) in trigger.cards.enumerated() {
                    if index > 0 { y += 20 }
                    runReport(card, from: contentLeft)
                }
                continue
            }
            let detail = trigger.body.isEmpty ? trigger.title : trigger.body
            let width = contentRight - contentLeft
            let top = y
            var markdown = style(text: palette.muted)
            markdown.baseFont = palette.typography.secondary
            y = appendMarkdownBlocks(
                ChatMarkdown.blocks(detail, style: markdown), at: CGPoint(x: contentLeft, y: y), width: width,
                spacing: 6, rulePad: 4, files: [:],
                imageMaxPixelSize: 960, imageMaxSize: CGSize(width: width, height: 180),
                imageFallbackSize: CGSize(width: min(200, width), height: 120),
                showUnknownImageFallback: false, into: &nodes
            )
            regions.append(
                .init(
                    rect: CGRect(x: contentLeft, y: top, width: width, height: y - top), title: trigger.title,
                    text: detail))
        }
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

    // MARK: The line of steps

    /// A line of steps and what a tap on it opens.
    struct StepsLine: Sendable {
        var said: ChatStepLine
        var opens: ChatStepsRef?
        var isUnderHead = false
    }

    /// The line for the steps that came of one thing said, or while it goes on for what the turn is at. Nil for nothing.
    private func stepsLine(
        _ steps: [ProcessStep], of group: WorkGroup, row: ChatRow, now: NowLine?, thought: ProcessStep?,
        isUnderHead: Bool, rails: Bool
    ) -> StepsLine? {
        let images =
            if case .assistant(_, let images, _, _, _, _, _, _) = row.kind { images } else { [AssistantToolImage]() }
        guard let now else {
            var line = doneLine(steps, of: group, row: row, images: images, rails: rails)
            line?.isUnderHead = isUnderHead
            return line
        }
        let words = ChatStepWords(names: context.names)
        let list = ChatStepsRef.steps(steps, of: group, row: row.id, images: images)
        func line(_ said: ChatStepLine?, _ opens: ChatStepsRef?) -> StepsLine? {
            said.map { StepsLine(said: $0, opens: opens, isUnderHead: isUnderHead) }
        }
        switch now {
        case .step(let id, let others):
            guard let step = group.steps.first(where: { $0.id == id }) else { return nil }
            return line(words.of(step, others: others), list)
        case .thinking(let part):
            // What is thought is read as it is thought; where there is nothing to read, what was done is.
            let reads: ChatStepsRef? =
                if let part, case .thinking(part, let text, _)? = thought, !text.isEmpty { .thought(part) } else { nil }
            return line(ChatStepLine(words: L10n.t("process.thinking")), reads ?? list)
        case .writing(let label):
            return line(
                ChatStepLine(words: label.map { words.name($0, isRunning: true) } ?? L10n.t("process.preparing")), list)
        case .organizing(let overflow):
            return line(
                ChatStepLine(words: L10n.t(overflow ? "chat.row.compactingOverflow" : "chat.row.compacting")), list)
        case .retrying(let attempt, let of):
            return line(ChatStepLine(words: L10n.t("chat.row.retrying", attempt, of)), list)
        }
    }

    /// The line of steps that are done. At work a turn is laid out anew with every piece of text, and wording the lines of
    /// what was done before took most of that: each is kept for as long as it says the same.
    private func doneLine(
        _ steps: [ProcessStep], of group: WorkGroup, row: ChatRow, images: [AssistantToolImage], rails: Bool
    ) -> StepsLine? {
        let width = contentRight - contentLeft - (rails ? Self.railInset : 0)
        let of = DoneLines.Of(
            steps: steps, images: images, names: context.names, language: L10n.currentLanguage, width: width,
            size: palette.typography.contentSizeCategory)
        let key = "\(row.id)|\(group.key)"
        if row.isLive, let kept = DoneLines.shared.get(key), kept.of == of { return kept.line }
        let opens = ChatStepsRef.steps(steps, of: group, row: row.id, images: images)
        let said = ChatStepWords(names: context.names).of(steps) { said in
            let (font, room) = (palette.typography.secondary, stepWordsWidth(width, rest: said, opens: opens != nil))
            // No letter is wider than the font is high: most lines need no measuring.
            return CGFloat(said.words.utf16.count) * font.pointSize <= room
                || Self.measureWidth(said.words, font: font) <= room
        }
        let line = said.map { StepsLine(said: $0, opens: opens) }
        if row.isLive { DoneLines.shared.set(key, .init(of: of, line: line)) }
        return line
    }

    /// The room a line has for its words beside what stands after them and the chevron.
    private func stepWordsWidth(_ width: CGFloat, rest: ChatStepLine, opens: Bool) -> CGFloat {
        rest.parts.reduce(width) { $0 - $1.gap - Self.measureWidth($1.text, font: palette.typography.secondary) }
            - (opens ? chevronSpace(\.secondary) : 0)
    }

    /// A line, with a chevron after its words when a tap opens it in a sheet. Of words that do not fit, what stands after
    /// them stays whole. Where they would be cut to nothing the count goes, and if that is not enough the words do: what
    /// is risky stands alone.
    private mutating func step(_ line: StepsLine) {
        let height = Self.rowHeight(for: palette)
        let width = contentRight - contentLeft
        let cacheKey = "step|\(Int(width.rounded()))|\(palette.cacheKey)|\(line.opens != nil)|\(line.said.key)"
        let laid: StreamingProseBlockCache.Entry
        if let cached = StreamingProseBlockCache.shared.get(cacheKey) {
            laid = cached
        } else {
            var made: [ChatNode] = []
            lineNodes(line.said, opens: line.opens != nil, width: width, height: height, into: &made)
            StreamingProseBlockCache.shared.set(cacheKey, nodes: made, height: height)
            laid = .init(nodes: made, height: height)
        }
        for node in laid.nodes { nodes.append(node.offsetBy(dx: contentLeft, dy: y)) }
        if let opens = line.opens {
            let drawn = CGRect(x: contentLeft, y: y, width: width, height: height)
            // Under a head its reach begins where the head's ends, and takes the rest of its 44 below itself.
            let above = max(0, Self.headGap(for: palette) + Self.headerReach.bottom)
            let reach =
                line.isUnderHead ? drawn.reach(below: max(0, 44 - height - above)) : drawn.reach()
            nodes.append(.tap(reach, .openSteps(opens), drawn: drawn))
        }
        y += height
    }

    private func lineNodes(
        _ said: ChatStepLine, opens: Bool, width: CGFloat, height: CGFloat, into out: inout [ChatNode]
    ) {
        // A line of Chinese alone has another height than one with digits: they stand on one line all the same, beside each
        // other and when one takes the other's place.
        let font = palette.typography.secondary
        let baseline = stepBaseline(in: height)
        var x: CGFloat = 0
        func say(_ text: String, width: CGFloat, _ style: ChatLabelStyle) {
            let node = lineNode(x: x, width: width, baseline: baseline, text, style)
            out.append(node)
            if case .text(let frame, _) = node { x = frame.maxX }
        }
        let right = width - (opens ? chevronSpace(\.secondary) : 0)
        let legible = font.pointSize * 3
        let least = min(
            legible, Self.measureWidth(said.words, font: font),
            Self.measureWidth("\(said.words.prefix(4))…", font: font))
        var said = said
        var room = stepWordsWidth(width, rest: said, opens: opens)
        if room < least {
            said.count = ""
            said.facts = []
            room = stepWordsWidth(width, rest: said, opens: opens)
        }
        if room >= least || said.parts.isEmpty { say(said.words, width: room, .secondaryGray) }
        for part in said.parts {
            if x > 0 { x += part.gap }
            let whole = Self.measureWidth(part.text, font: font)
            // One that fits is said however short it is; a hair less is the rounding of the sums before it.
            guard right - x >= min(legible, whole) - 0.01 else { break }
            say(part.text, width: right - x >= whole - 0.01 ? whole + 6 : right - x, part.style)
        }
        if opens {
            out.append(
                chevron(.chevronRightMedium, after: x, midY: baseline - font.capHeight / 2, beside: \.secondary))
        }
    }

    /// Where the letters of a line of steps stand in it: smaller than those of what was said, they are in the middle
    /// between the ones above and below. Chinese lines are higher than Latin ones, and have more of it under the letters:
    /// it is right for what lies between the two.
    private func stepBaseline(in height: CGFloat) -> CGFloat {
        let (said, own) = (palette.typography.body, palette.typography.secondary)
        let middles = ["国", "H"].map { letter in
            let line = ChatTextLayout(
                ChatMarkdown.label(
                    letter, font: said, color: palette.label, lineSpacing: ChatMetrics.lineSpacing(for: said)),
                maxWidth: 200)
            return line.firstBaseline - said.capHeight / 2 - line.size.height / 2
        }
        return height / 2 + middles.reduce(0, +) / 2 + own.capHeight / 2
    }

    // MARK: The head

    /// How far a finger may be from a head: 44 in all, most of it above, where there is room, so the first line can
    /// stand close under it. It gives way to the links and pictures there, and reaches out of its row where nothing else
    /// is (`ChatRowCell`).
    private static let headerReach = UIEdgeInsets(top: -17, left: 0, bottom: -3, right: 0)
    static func headerHeight(for palette: ChatPalette) -> CGFloat {
        max(24, ceil(palette.typography.secondary.lineHeight) + 4)
    }

    /// One line: the words, a dot before them, and after them a chevron or the dots of work. The whole row toggles `key`, if
    /// there is something it `opens`.
    mutating func disclosureHeader(
        key: String, title: String, open: Bool, spin: Bool = false, isStill: Bool = false, opens: Bool = true,
        dotColor: UIColor? = nil
    ) {
        let height = Self.headerHeight(for: palette)
        let middle = y + height / 2
        defer { y += height }
        let left = dotColor.map { dot($0, middle: middle) } ?? contentLeft
        let label = lineNode(
            x: left, width: contentRight - left - (opens || spin ? chevronSpace(\.secondary) : 0),
            baseline: middle + palette.typography.secondary.capHeight / 2, title, .head)
        nodes.append(label)
        guard case .text(let frame, _) = label else { return }
        if spin {
            nodes.append(workMark(isStill: isStill, after: frame.maxX, middle: middle))
        } else if opens {
            nodes.append(
                chevron(
                    open ? .chevronDownMedium : .chevronRightMedium, after: frame.maxX, midY: middle,
                    beside: \.secondary))
        }
        guard opens else { return }
        let line = CGRect(x: contentLeft, y: y, width: contentRight - contentLeft, height: height)
        nodes.append(.tap(line.inset(by: Self.headerReach), .toggle(key), drawn: line))
    }
}

/// The lines of what turns at work did before, each with all that it depends on.
private final class DoneLines: @unchecked Sendable {
    struct Of: Equatable {
        let steps: [ProcessStep]
        let images: [AssistantToolImage]
        let names: StepNames
        let language: ResolvedLanguage
        let width: CGFloat
        let size: UIContentSizeCategory
    }
    final class Kept: Sendable {
        let of: Of
        let line: ChatRowLayoutEngine.Builder.StepsLine?
        init(of: Of, line: ChatRowLayoutEngine.Builder.StepsLine?) { (self.of, self.line) = (of, line) }
    }

    static let shared = DoneLines()
    private let lines = NSCache<NSString, Kept>()
    private init() { lines.countLimit = 128 }

    func get(_ key: String) -> Kept? { lines.object(forKey: key as NSString) }
    func set(_ key: String, _ kept: Kept) { lines.setObject(kept, forKey: key as NSString) }
}

extension ChatRow {
    /// Under which an opened turn is remembered.
    static func turnKey(_ row: String) -> String { "turn:\(row)" }

    /// It ended otherwise than with its last words.
    var stopped: Bool {
        if case .assistant(_, _, .some, _, _, _, _, _) = kind { true } else { false }
    }
}

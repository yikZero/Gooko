import CoreText
import ImageIO
import UIKit

// MARK: - Rows

/// One row of the chat list, built on the main thread from the view model (cheap) and laid out off it.
struct ChatRow: Sendable, Equatable {
    enum Kind: Sendable, Equatable {
        case user(
            text: String, files: [FileObject], answers: [AnsweredItem], sender: QueuedSender? = nil,
            quote: MessageQuote? = nil)
        case assistant(
            segments: [TurnSegment],
            toolImages: [AssistantToolImage],
            stop: EntryStop?,
            files: [String: FileObject],
            streaming: Bool,
            durationMs: Int? = nil,
            folded: Bool = false,
            triggers: [SystemTriggerItem] = []
        )
        /// `tag`: after the line, e.g. "Gooko 未读" for notes not read yet.
        case notice(
            title: String, preview: String, body: String, time: String? = nil, count: Int = 1, tag: String? = nil)
        case trigger(SystemTriggerItem)
        case runResultCards(
            cards: [RunResultCardItem], closed: SystemTriggerItem? = nil, rest: RunResultCardsRest? = nil,
            time: String? = nil)
        case compaction(summary: String, time: String? = nil)
        case routineResult(title: String, body: String)
        /// Generating, before the first token (or organizing conversation memory).
        /// `marked`: with the working mark; without one where a turn at work above it has its own.
        case thinking(label: String = L10n.t("chat.row.thinking"), detail: String? = nil, marked: Bool = true)
    }

    let id: String
    let kind: Kind
    /// Space between this row and the older one above it.
    let gapAbove: CGFloat
    /// Wall-clock timestamp in milliseconds (drives the floating glass date pill while scrolling).
    var timestampMs: Double? = nil

    /// Computed lazily only when opening the context menu instead of on every 55ms streaming tick across all rows.
    var copyableText: String? {
        switch kind {
        case .user(let text, _, let answers, _, _):
            if !answers.isEmpty {
                return ChatMarkdown.copyable(Self.formatCopyableAnswers(answers))
            }
            return text.isEmpty ? nil : ChatMarkdown.copyable(text)
        case .assistant:
            if let markdownText { return ChatMarkdown.copyable(markdownText) }
            if !decisionAnswers.isEmpty {
                return ChatMarkdown.copyable(Self.formatCopyableAnswers(decisionAnswers))
            }
            return nil
        case .notice(_, _, let body, _, _, _):
            return body
        case .trigger(let trigger):
            return trigger.body.isEmpty ? trigger.title : trigger.body
        case .runResultCards(let cards, _, let rest, _):
            let parts =
                cards.map { GookoURI.humanize($0.reply, files: $0.files) }.filter { !$0.isEmpty }
                + (rest.map { [$0.body] } ?? [])
            return parts.isEmpty ? nil : parts.joined(separator: "\n\n")
        case .compaction(let summary, _):
            return summary.isEmpty ? nil : summary
        case .routineResult(_, let body):
            return body
        case .thinking(_, let detail, _):
            return detail
        }
    }
    /// The latest finished turn's "需要你：…" line.
    var ownerTodo: String? = nil
    /// The quick replies the latest finished turn offers under that line (`Dock.next`).
    var quickReplies: DockNext? = nil
    /// Structured `ask_user` answers merged from the user's immediately following card submission.
    var decisionAnswers: [AnsweredItem] = []
    /// DisplayItem IDs absorbed into this row (used to resolve search jumps cleanly).
    var absorbedIds: [String] = []
    /// True on the newest settled assistant turn at the latest tail (drives `TurnEndLine` hints and stopped-turn preview).
    var isLatestTurn = false
    /// False while this row's turn still runs (what it writes now may be the row below): what the turn kept for good is
    /// said once, under its answer, when it has settled.
    var settled = true
    /// The words under its bar are the last it said, not an answer: steps came after them.
    var endsInSteps = false
    var livePart: LivePart? = nil
    /// The person wrote into this turn while it ran, and it goes on below their message: its steps stay as they were shown.
    var staysOpen = false
    /// A message the agent does not have yet: what it waits for, under the bubble (the row is drawn faded).
    var pendingNote: String? = nil
    /// On an assistant's message: what its person wrote that led to it, a text for each of theirs
    /// (`ProjectedUserEntry.said`).
    var said: [String] = []

    /// Shows images whose box may depend on sizes learned later (`ChatImageSizes`).
    var showsImages: Bool {
        switch kind {
        case .user(_, let files, _, _, _):
            files.contains { $0.isRenderableInlineImage || $0.isVideo }
        case .assistant(_, let toolImages, _, _, _, _, _, _):
            !toolImages.isEmpty || markdownTexts.contains { $0.contains("![") }
        case .runResultCards(let cards, _, _, _):
            cards.contains { !$0.galleryIds.isEmpty || !$0.files.isEmpty }
                || markdownTexts.contains { $0.contains("![") }
        case .trigger, .routineResult, .notice, .compaction:
            markdownTexts.contains { $0.contains("![") }
        case .thinking:
            false
        }
    }

    static func rows(
        items: [DisplayItem],
        draft: [TurnSegment],
        isGenerating: Bool,
        isCompacting: Bool = false,
        compactionReason: String? = nil,
        retry: RetryStatus? = nil,
        /// Up to where the turn at work has folded (`LiveTurnFold`).
        fold: ([TurnSegment], _ writes: Bool) -> MessageParser.LiveFold? = MessageParser.LiveFold.due,
        atLatest: Bool = true,
        pendingNotes: [PendingNoteSummary] = [],
        assistantName: String? = "Gooko",
        sending: [SendingMessage] = [],
        /// Messages the turn going on has not read, and the turns that were written into, which do not fold.
        steers: [SendingMessage] = [], steeredTurns: Set<String> = [],
        /// The row each turn was drawn in (`joinWordlessTurns`).
        places: [String: String] = [:],
        next: DockNext? = nil,
        /// A reply of `next` was tapped: its buttons go, and the to-do line does not come back in their place.
        replySent: Bool = false,
        /// The running turn waits on its `ask_user` card: its steps rest, and its head says it waits on the person.
        waitingForAnswer: Bool = false
    ) -> [ChatRow] {
        var rows: [ChatRow] = []
        let includeSending =
            !sending.isEmpty && atLatest
            && (draft.isEmpty
                || Self.hasInFlightDecisionAnswer(sending, atLatest: atLatest, isCompacting: isCompacting))
        let (items, joined) = joinWordlessTurns(
            includeSending ? items + sending.map(\.item) : items, places: places)
        // The draft continues the turn the list ends on: its steps join that turn's (Desktop draws the stored turn and
        // its draft as one). What follows those steps stays the draft's row, under the head of the stored one.
        var liveStored: [TurnSegment]?
        var draft = draft
        // That it waits is said by its head and the card, not by a step as well.
        if waitingForAnswer { draft = Self.withoutAsking(draft) }
        let steers = atLatest ? steers : []
        let givesWay =
            isGenerating && !isCompacting && retry == nil && !waitingForAnswer
            && Self.givesWay(draft: draft, to: steers)
        if givesWay { draft = Self.lastWords(of: draft) }
        let linked = Self.linkDecisionAnswers(items)
        if isGenerating, sending.isEmpty, let last = items.last,
            case .assistant(_, let segments, _, _, _, _, _, _, _) = last,
            !Self.isHiddenPendingAskTurn(
                last, hasMergedAnswers: linked.answersByAssistantIndex[items.count - 1]?.isEmpty == false)
        {
            let live = liveTurn(segments, draft: draft)
            liveStored = live.stored
            draft = live.draft
        }
        let retry = atLatest ? retry : nil
        var hasHead = false
        if isGenerating {
            if isCompacting {
                // A step like the one it becomes: what was said before it is whole.
                let words = L10n.t(
                    compactionReason == "overflow" ? "chat.row.compactingOverflow" : "chat.row.compacting")
                draft = Self.adding(.doing(words: words), to: draft)
                if let stored = liveStored {
                    let live = liveTurn(stored, draft: draft)
                    liveStored = live.stored
                    draft = live.draft
                }
            }
            // What woke it is told in the head.
            let isWoken =
                Self.linkSystemTriggers(items, hasLiveDraft: false)
                .triggersByAssistantIndex[items.count - 1] != nil
            let view = MessageParser.liveView(
                stored: liveStored ?? [], draft: draft, fold: fold((liveStored ?? []) + draft, !draft.isEmpty),
                inDraft: liveStored == nil, needsHead: liveStored != nil && (waitingForAnswer || isWoken),
                doing: retry.map { L10n.t("chat.row.retrying", $0.attempt, $0.maxAttempts) })
            if liveStored != nil { liveStored = view.stored }
            draft = view.draft
            hasHead = view.hasHead
        }
        // The owner's to-do shows under the newest turn only: the last item that is not a notice, when nothing newer is
        // beyond this window and nothing runs.
        let todoIndex =
            atLatest && !isGenerating
            ? items.lastIndex {
                switch $0 {
                case .notice, .compaction, .trigger, .runResultCards: return false
                default: return true
                }
            } : nil
        // The turn's row stands before its first word when something woke it, whose line is in its head from then on.
        let starting =
            isGenerating && sending.isEmpty && !isCompacting && retry == nil && !waitingForAnswer && !givesWay
        let triggerLinks = Self.linkSystemTriggers(items, hasLiveDraft: !draft.isEmpty || starting)
        var previousRendered: DisplayItem?
        var previousHadDecisionReceipt = false
        for (index, item) in items.enumerated() {
            if linked.absorbedUserIndices.contains(index) || triggerLinks.absorbedIndices.contains(index) { continue }
            let mergedAnswers = linked.answersByAssistantIndex[index] ?? []
            let mergedTriggers = triggerLinks.triggersByAssistantIndex[index] ?? []
            if Self.isHiddenPendingAskTurn(item, hasMergedAnswers: !mergedAnswers.isEmpty) { continue }
            let gap =
                previousRendered.map {
                    previousHadDecisionReceipt && { if case .assistant = item { true } else { false } }()
                        ? 16 : gapAbove(item, previous: $0)
                } ?? 0
            previousRendered = item
            previousHadDecisionReceipt = !mergedAnswers.isEmpty
            switch item {
            case .user:
                if let row = userRow(item, gapAbove: gap) { rows.append(row) }
            case .assistant(
                let id, let segments, let toolImages, let stop, let files, let durationMs, let todo,
                let timestampMs, _):
                let isLiveTrailingTurn = liveStored != nil && index == items.count - 1
                let staysOpen = !isLiveTrailingTurn && steeredTurns.contains(id)
                let shown = Self.shown(
                    segments, stop: stop, live: isLiveTrailingTurn ? liveStored ?? segments : nil, open: staysOpen)
                let absorbed =
                    (linked.absorbedIdsByAssistantIndex[index] ?? []) + mergedTriggers.map(\.id) + (joined[id] ?? [])
                rows.append(
                    ChatRow(
                        id: id,
                        kind: .assistant(
                            segments: shown.segments,
                            toolImages: toolImages,
                            stop: stop,
                            files: files,
                            streaming: isLiveTrailingTurn && draft.isEmpty && !waitingForAnswer && !givesWay,
                            durationMs: isLiveTrailingTurn && !givesWay ? nil : durationMs,
                            folded: shown.folded,
                            triggers: mergedTriggers
                        ),
                        gapAbove: gap,
                        timestampMs: timestampMs,
                        // Replies stand in for the to-do line, also once one was tapped and the turn moves on.
                        ownerTodo: index == todoIndex && next == nil ? todo : nil,
                        quickReplies: index == todoIndex && !replySent ? next : nil,
                        decisionAnswers: mergedAnswers,
                        absorbedIds: absorbed,
                        isLatestTurn: index == todoIndex,
                        settled: !isLiveTrailingTurn,
                        endsInSteps: shown.endsInSteps,
                        livePart: !isLiveTrailingTurn || !hasHead || givesWay
                            ? nil : waitingForAnswer ? .waits : draft.isEmpty ? nil : .goesOnBelow,
                        staysOpen: staysOpen || (isLiveTrailingTurn && givesWay && draft.isEmpty)
                    ))
                if isLiveTrailingTurn {
                    previousRendered = .assistant(id: id, segments: shown.segments, toolImages: [], files: [:])
                }
            case .notice(let id, let title, let preview, let body, let time, let count):
                rows.append(
                    ChatRow(
                        id: id, kind: .notice(title: title, preview: preview, body: body, time: time, count: count),
                        gapAbove: gap))
            case .trigger(let id, let trigger):
                rows.append(ChatRow(id: id, kind: .trigger(trigger), gapAbove: gap))
            case .runResultCards(let id, let cards, let closed, let rest, let time):
                rows.append(
                    ChatRow(
                        id: id, kind: .runResultCards(cards: cards, closed: closed, rest: rest, time: time),
                        gapAbove: gap))
            case .compaction(let id, let summary, let time):
                rows.append(ChatRow(id: id, kind: .compaction(summary: summary, time: time), gapAbove: gap))
            case .routineResult(let id, let title, let body):
                rows.append(ChatRow(id: id, kind: .routineResult(title: title, body: body), gapAbove: gap))
            }
        }
        // What woke it begins a turn of its own, though its line is in the head by now.
        let beginsAfterReply =
            !triggerLinks.liveTriggers.isEmpty
            && { if case .assistant = previousRendered { true } else { false } }()
        let draftGap: CGFloat =
            previousHadDecisionReceipt
            ? 16 : beginsAfterReply ? Self.turnGap : Self.draftGap(after: previousRendered, draft: draft)
        if !draft.isEmpty || !triggerLinks.liveTriggers.isEmpty {
            rows.append(
                ChatRow(
                    id: "live-draft",
                    kind: .assistant(
                        segments: draft, toolImages: [], stop: nil, files: [:], streaming: true,
                        durationMs: nil, folded: false, triggers: triggerLinks.liveTriggers),
                    gapAbove: draftGap,
                    livePart: hasHead && liveStored != nil ? .underHead : nil
                ))
        } else if isCompacting && !isGenerating {
            // In the place of the line that says so once it is done, from the start.
            let line = DisplayItem.compaction(id: "live-compacting", summary: "", time: nil)
            let label = L10n.t(
                compactionReason == "overflow" ? "chat.row.compactingOverflow" : "chat.row.compacting")
            rows.append(
                ChatRow(
                    id: "live-compacting", kind: .thinking(label: label),
                    gapAbove: previousRendered.map { gapAbove(line, previous: $0) } ?? 0))
            previousRendered = line
        } else if isGenerating && !hasHead && !givesWay {
            // Nothing to stand under a head yet, or words alone, which are over: that it goes on is said below them.
            let label = L10n.t(waitingForAnswer ? "chat.row.waitingForAnswer" : "chat.row.thinking")
            rows.append(ChatRow(id: "live-thinking", kind: .thinking(label: label), gapAbove: draftGap))
        } else if let retry, !isGenerating {
            rows.append(
                ChatRow(
                    id: "live-retrying",
                    kind: .thinking(label: L10n.t("chat.row.retrying", retry.attempt, retry.maxAttempts)),
                    gapAbove: draftGap))
        }
        rows += Self.steerRows(steers, after: previousRendered, draft: draft, givesWay: givesWay)
        if atLatest, let notes = PendingNotesRow.row(pendingNotes, assistantName: assistantName) { rows.append(notes) }
        return rows
    }
}

// MARK: - Nodes

/// What a tap on a node does.
enum ChatAction: Sendable, Hashable {
    case toggle(String)
    /// Shows the steps behind a line of a turn's timeline in a sheet.
    case openSteps(ChatStepsRef)
    case continueAfterError
    case copy(String)
    case openFile(HostFile)
    case openConversation(String)
    /// A quick reply under the latest turn (`Dock.next`): sends `label` as the owner's message naming `callId`.
    case quickReply(callId: String, label: String)
    /// Goes back to the passage a message replies to.
    case openQuote(seq: Int)
}

struct ChatImageNode: Sendable {
    let source: ChatImageSource
    let alt: String
    let maxPixelSize: CGFloat
    /// Fill the frame (square thumbnails) or fit inside it.
    let fill: Bool
    /// A video's poster: a tap plays the video, and it stays out of the image gallery.
    var video: ChatVideoInfo? = nil
}

struct ChatCodeNode: @unchecked Sendable {
    let language: String
    let code: String
    let text: ChatTextLayout
    let headerHeight: CGFloat
    let languageFont: UIFont
    /// The side of the icon that copies it.
    let markSize: CGFloat
    static let padding: CGFloat = 12

    init(language: String, code: String, text: ChatTextLayout, typography: ChatTypography) {
        self.language = language
        self.code = code
        self.text = text
        languageFont = typography.footnoteMono
        headerHeight = max(36, ceil(languageFont.lineHeight) + 16)
        markSize = 16 * typography.scale(\.footnoteMono)
    }
}

/// A laid-out table; immutable (and a class, so its bitmap can be cached by identity).
final class ChatTableNode: ChatDrawable, @unchecked Sendable {
    let cells: [[ChatTextLayout]]
    let columnWidths: [CGFloat]
    let rowHeights: [CGFloat]
    let palette: ChatPalette
    let size: CGSize
    let overflow: CGFloat = 0
    static let cellPadding = CGSize(width: 12, height: 8)

    init(cells: [[ChatTextLayout]], columnWidths: [CGFloat], rowHeights: [CGFloat], palette: ChatPalette) {
        self.cells = cells
        self.columnWidths = columnWidths
        self.rowHeights = rowHeights
        self.palette = palette
        self.size = CGSize(width: columnWidths.reduce(0, +), height: rowHeights.reduce(0, +))
    }

    /// Background, header, stripes, cell text and hairlines, in UIKit coordinates. Any thread. With `clip` (a tile),
    /// only the rows and columns that intersect it are drawn.
    func draw(in ctx: CGContext, clip: CGRect?) {
        let area = clip ?? CGRect(origin: .zero, size: size)
        ctx.setFillColor(palette.background)
        ctx.fill(area.intersection(CGRect(origin: .zero, size: size)))
        var y: CGFloat = 0
        for (row, height) in rowHeights.enumerated() {
            defer { y += height }
            guard y + height >= area.minY else { continue }
            if y > area.maxY { break }
            if row == 0 || row.isMultiple(of: 2) {
                ctx.setFillColor(row == 0 ? palette.tableHeader : palette.tableStripe)
                ctx.fill(CGRect(x: area.minX, y: y, width: area.width, height: height))
            }
            var x: CGFloat = 0
            for (column, width) in columnWidths.enumerated() {
                defer { x += width }
                guard x + width >= area.minX, x <= area.maxX else { continue }
                ctx.saveGState()
                ctx.translateBy(x: x + Self.cellPadding.width, y: y + Self.cellPadding.height)
                cells[row][column].draw(in: ctx)
                ctx.restoreGState()
            }
        }
        ctx.setFillColor(palette.separator)
        y = 0
        for height in rowHeights.dropLast() {
            y += height
            if y >= area.minY - 1, y <= area.maxY + 1 {
                ctx.fill(CGRect(x: area.minX, y: y - 0.25, width: area.width, height: 0.5))
            }
        }
        var x: CGFloat = 0
        for width in columnWidths.dropLast() {
            x += width
            if x >= area.minX - 1, x <= area.maxX + 1 {
                ctx.fill(CGRect(x: x - 0.25, y: area.minY, width: 0.5, height: area.height))
            }
        }
    }

    /// Hit-tests a point in table coordinates against every cell's link rects and returns highlight rects in table coordinates.
    func linkHit(at point: CGPoint) -> (url: URL, highlightRects: [CGRect])? {
        var y: CGFloat = 0
        for (row, height) in rowHeights.enumerated() {
            defer { y += height }
            guard point.y >= y - 4, point.y <= y + height + 4 else { continue }
            var x: CGFloat = 0
            for (column, width) in columnWidths.enumerated() {
                defer { x += width }
                guard point.x >= x - 4, point.x <= x + width + 4 else { continue }
                guard row < cells.count, column < cells[row].count else { continue }
                let origin = CGPoint(x: x + Self.cellPadding.width, y: y + Self.cellPadding.height)
                let local = CGPoint(x: point.x - origin.x, y: point.y - origin.y)
                if let hit = cells[row][column].linkHit(at: local) {
                    let translated = hit.highlightRects.map { $0.offsetBy(dx: origin.x, dy: origin.y) }
                    return (hit.url, translated)
                }
            }
        }
        return nil
    }
}

enum ChatLabelStyle: Sendable {
    case secondary
    case secondaryGray
    case secondaryMediumGray
    case secondaryMediumSecondary
    case footnoteSecondary
    case footnotePrimary
    case captionSecondary
    case captionTertiary
    case thinkingPlaceholder
    case expandToggle
    case expandToggleOnAssistant
}

enum ChatNode: @unchecked Sendable {
    case fill(CGRect, color: UIColor, radius: CGFloat, stroke: UIColor? = nil)
    case text(CGRect, ChatTextLayout)
    case symbol(CGRect, name: AppIcon, size: CGFloat, weight: UIImage.SymbolWeight, color: UIColor)
    /// The mark of a file, drawn at its frame's size.
    case fileMark(CGRect, ChatLinkIcon)
    /// An assistant's picture, or its initial.
    case avatar(CGRect, ChatMentionAvatar)
    case spinner(CGRect)
    case code(CGRect, ChatCodeNode)
    case table(CGRect, ChatTableNode)
    case image(CGRect, ChatImageNode)
    /// A horizontally scrolling strip of square thumbnails.
    case imageStrip(CGRect, [ChatImageNode], side: CGFloat)
    case button(CGRect, title: String, action: ChatAction, style: ChatButtonStyle)
    case tap(CGRect, ChatAction)
    /// A vertical fade from clear to `color` (the last lines of a collapsed message, over its bubble).
    case fade(CGRect, color: UIColor)
}

/// A row's laid-out content: its height and positioned nodes, in cell coordinates (y down, visual orientation).
final class ChatRowLayout: @unchecked Sendable {
    /// A part of the row with its own text to copy or select (what was said between steps, a notice), found by long press.
    struct Region {
        let rect: CGRect
        let title: String
        let text: String
    }

    let height: CGFloat
    let nodes: [ChatNode]
    let regions: [Region]
    let taskIds: [String]

    init(height: CGFloat, nodes: [ChatNode], regions: [Region] = [], taskIds: [String] = []) {
        self.height = height
        self.nodes = nodes
        self.regions = regions
        self.taskIds = taskIds
    }
}

// MARK: - Layout engine

/// Everything a row's layout depends on besides the row itself. Rows are laid out again when any of it changes.
struct ChatLayoutContext: Sendable, Equatable {
    let width: CGFloat
    let palette: ChatPalette
    /// Expansion keys that are open, restricted to the row's own keys when used as a cache key.
    let expanded: Set<String>
    /// The names tool rows say for the ids they were given.
    let names: StepNames
    /// The tasks a link in its text may name.
    let tasks: [String: TaskRef]
    /// Assistants whose `@Name` shows as a chip.
    let mentions: [MentionTarget]
    /// Whole elapsed seconds for an actively working row (`nil` for settled rows).
    let elapsedSec: Int?

    init(
        width: CGFloat, palette: ChatPalette, expanded: Set<String>, names: StepNames = StepNames(),
        tasks: [String: TaskRef] = [:],
        mentions: [MentionTarget] = [], elapsedSec: Int? = nil
    ) {
        self.width = width; self.palette = palette; self.expanded = expanded; self.names = names; self.tasks = tasks;
        self.mentions = mentions;
        self.elapsedSec = elapsedSec
    }
}

/// Pixel sizes of images seen so far, so a row reserves the right box on its next layout.
final class ChatImageSizes: @unchecked Sendable {
    static let shared = ChatImageSizes()
    private let lock = NSLock()
    private var sizes: [String: CGSize] = [:]
    private var counter = 0

    /// Bumped whenever a new size is learned.
    var version: Int {
        lock.lock()
        defer { lock.unlock() }
        return counter
    }

    func size(for key: String) -> CGSize? {
        lock.lock()
        defer { lock.unlock() }
        return sizes[key]
    }

    /// Returns true when the size was new (rows showing it should be laid out again).
    @discardableResult
    func record(_ size: CGSize, for key: String) -> Bool {
        guard size.width > 0, size.height > 0 else { return false }
        lock.lock()
        defer { lock.unlock() }
        if sizes[key] != nil { return false }
        sizes[key] = size
        counter += 1
        return true
    }
}

enum ChatRowLayoutEngine {
    static func layout(_ row: ChatRow, context: ChatLayoutContext) -> ChatRowLayout {
        var builder = Builder(context: context)
        switch row.kind {
        case .user(let text, let files, let answers, let sender, let quote):
            builder.user(
                rowId: row.id, text: text, files: files, answers: answers, sender: sender, quote: quote,
                said: row.said)
            if let note = row.pendingNote { builder.pendingNote(note) }
        case .assistant(
            let segments, let toolImages, let stop, let files, let streaming, let durationMs, let folded,
            let triggers):
            let endedIncomplete = builder.assistant(
                rowId: row.id, segments: segments, toolImages: toolImages, stop: stop,
                files: files, streaming: streaming, settled: row.settled, endsInSteps: row.endsInSteps,
                durationMs: durationMs, folded: folded,
                decisionAnswers: row.decisionAnswers, isLatest: row.isLatestTurn, staysOpen: row.staysOpen,
                livePart: row.livePart, triggers: triggers)
            // What a settled turn kept for good, above the line that says what the owner has to do. Not while it runs:
            // between two rounds the row is not streaming, and the receipts would show above what is written next.
            if row.settled, !streaming { builder.receipts(TurnReceipts.of(segments)) }
            if !endedIncomplete, let todo = row.ownerTodo { builder.ownerTodo(todo) }
            if !endedIncomplete, let next = row.quickReplies { builder.quickReplies(next) }
        case .notice(let title, let preview, let body, _, let count, let tag):
            builder.notice(rowId: row.id, title: title, preview: preview, body: body, count: count, tag: tag)
        case .trigger(let trigger):
            builder.quietLine(
                key: "notice:\(row.id)", label: trigger.title, body: trigger.body, copyTitle: trigger.title,
                dotColor: trigger.failed ? .tertiaryLabel : nil)
        case .runResultCards(let cards, let closed, let rest, _):
            builder.runResultCards(rowId: row.id, cards: cards, closed: closed, rest: rest)
        case .compaction(let summary, _):
            builder.compaction(rowId: row.id, summary: summary)
        case .routineResult(let title, let body):
            builder.routineResult(title: title, body: body)
        case .thinking(let label, _, false):
            builder.quietLine(key: "notice:\(row.id)", label: label, body: "", copyTitle: label)
        case .thinking(let label, let detail, _):
            let resolvedLabel: String = {
                if row.id == "live-thinking", let sec = context.elapsedSec, sec >= 1 {
                    return L10n.t("process.workingFor", MessageParser.formatTurnDuration(sec * 1000))
                }
                return label
            }()
            builder.thinkingPlaceholder(label: resolvedLabel, detail: detail)
        }
        return ChatRowLayout(
            height: ceil(builder.y), nodes: builder.nodes, regions: builder.regions, taskIds: row.linkedTaskIds)
    }

    struct Builder {
        let context: ChatLayoutContext
        var nodes: [ChatNode] = []
        var regions: [ChatRowLayout.Region] = []
        var y: CGFloat = 0

        static func measureWidth(_ text: String, font: UIFont) -> CGFloat {
            let line = CTLineCreateWithAttributedString(NSAttributedString(string: text, attributes: [.font: font]))
            return ceil(CGFloat(CTLineGetTypographicBounds(line, nil, nil, nil)))
        }

        var width: CGFloat { context.width }
        var palette: ChatPalette { context.palette }
        var contentLeft: CGFloat { ChatMetrics.sideInset }
        var contentRight: CGFloat { width - ChatMetrics.sideInset }

        init(context: ChatLayoutContext) {
            self.context = context
        }

        func isOpen(_ key: String) -> Bool { context.expanded.contains(key) }

        /// A one-line label as a precomputed text layout (drawn off the main thread like all text), cut with an ellipsis.
        func labelNode(
            _ frame: CGRect, _ string: String, _ style: ChatLabelStyle, truncation: NSLineBreakMode = .byTruncatingTail
        ) -> ChatNode {
            let typo = palette.typography
            let (font, color): (UIFont, CGColor) =
                switch style {
                case .secondary: (typo.secondary, palette.label)
                case .secondaryGray: (typo.secondary, palette.muted)
                case .secondaryMediumGray: (typo.secondaryMedium, palette.muted)
                case .secondaryMediumSecondary: (typo.secondaryMedium, palette.muted)
                case .footnoteSecondary: (typo.footnote, palette.muted)
                case .footnotePrimary: (typo.footnote, palette.label)
                case .captionSecondary: (typo.caption, palette.muted)
                case .captionTertiary: (typo.caption, palette.tertiaryLabel)
                case .thinkingPlaceholder: (typo.secondary, palette.muted)
                case .expandToggle:
                    (typo.secondaryMedium, palette.userBubbleText.copy(alpha: 0.85) ?? palette.userBubbleText)
                case .expandToggleOnAssistant: (typo.secondaryMedium, palette.label.copy(alpha: 0.85) ?? palette.label)
                }
            let attributed = NSAttributedString(string: string, attributes: [.font: font, .ctForegroundColor: color])
            let layout = ChatTextLayout(
                singleLine: attributed, maxWidth: max(1, frame.width),
                truncation: truncation == .byTruncatingMiddle ? .middle : .end)
            let y = frame.minY + max(0, (frame.height - layout.size.height) / 2)
            return .text(CGRect(x: frame.minX, y: y, width: layout.size.width, height: layout.size.height), layout)
        }

        func style(text: CGColor, streaming: Bool = false) -> ChatMarkdown.Style {
            ChatMarkdown.Style(
                textColor: text, secondaryColor: palette.muted, linkColor: palette.link, palette: palette,
                baseFont: palette.typography.body, mentions: context.mentions, tasks: context.tasks,
                linksChecked: !streaming, streaming: streaming)
        }

        // MARK: User

        mutating func user(
            rowId: String, text: String, files: [FileObject], answers: [AnsweredItem], sender: QueuedSender? = nil,
            quote: MessageQuote? = nil, said: [String] = []
        ) {
            let maxBubble = contentRight - contentLeft - ChatMetrics.userLeadingInset
            var first = true
            func gap(_ value: CGFloat, _ first: inout Bool) -> CGFloat {
                defer { first = false }; return first ? 0 : value
            }

            if let sender {
                senderLine(sender, said: said, key: ChatRow.saidKey(rowId), maxWidth: maxBubble)
                first = false
            }

            if let quote {
                quoteLine(quote)
                first = false
            }

            // SVG (`image/svg+xml`) is excluded from `isRenderableInlineImage` and routes to a tappable file chip below.
            let visualFiles = files.filter { $0.isRenderableInlineImage || $0.isVideo }
            let images: [ChatImageNode] = visualFiles.map { file in
                let video: ChatVideoInfo? =
                    file.isVideo
                    ? ChatVideoInfo(file)
                    : nil
                return ChatImageNode(
                    source: .file(file), alt: file.name, maxPixelSize: 960,
                    fill: visualFiles.count > 1, video: video)
            }
            if images.count == 1 {
                y += gap(6, &first)
                let size = fitted(
                    images[0].source, max: CGSize(width: min(240, maxBubble), height: 240),
                    fallback: CGSize(width: 200, height: 150))
                nodes.append(
                    .image(
                        CGRect(x: contentRight - size.width, y: y, width: size.width, height: size.height), images[0]))
                y += size.height
            } else if images.count > 1 {
                y += gap(6, &first)
                nodes.append(
                    .imageStrip(
                        CGRect(x: contentLeft + ChatMetrics.userLeadingInset, y: y, width: maxBubble, height: 150),
                        images, side: 150))
                y += 150
            }

            y = appendUserFileChips(files: files, maxBubble: maxBubble, startY: y, first: &first, into: &nodes)

            let padding = ChatMetrics.userBubblePadding
            let innerMax = maxBubble - padding.left - padding.right
            if !answers.isEmpty {
                decisionReceipt(answers, hasContentAbove: !first, alignTrailing: true)
                first = false
            } else if !text.isEmpty {
                // Under a file's chip as far as two chips are apart.
                y += gap(files.count > visualFiles.count ? 12 : 6, &first)
                let isFromAssistant = sender != nil
                let textInk = isFromAssistant ? palette.label : palette.userBubbleText
                let bubbleFill = isFromAssistant ? ChatPalette.assistantBubbleFill : palette.bubbleTone.fill
                let bubbleStroke = isFromAssistant ? ChatPalette.assistantBubbleStroke : palette.bubbleTone.stroke
                let inBubble = palette.onBubble(ink: textInk, own: !isFromAssistant)
                let attributed = ChatMarkdown.typed(text, style: style(text: textInk))
                let expanded = isOpen("user:\(rowId)")
                // Collapsible only when ten lines really cut it (not by character count, which misjudges both ways).
                let collapsed = ChatTextLayout(
                    attributed, maxWidth: innerMax, maxLines: ChatMetrics.collapsedUserLines, palette: inBubble,
                    role: .asWritten)
                let long = collapsed.isTruncated
                let layout =
                    long && expanded
                    ? ChatTextLayout(attributed, maxWidth: innerMax, palette: inBubble, role: .asWritten) : collapsed
                let font = palette.typography.secondaryMedium
                let chipHeight = max(26, ceil(font.lineHeight) + 10)
                let toggleHeight: CGFloat = long ? chipHeight + 10 : 0
                let innerWidth = long ? innerMax : layout.size.width
                let bubble = CGRect(
                    x: contentRight - innerWidth - padding.left - padding.right,
                    y: y,
                    width: innerWidth + padding.left + padding.right,
                    height: layout.size.height + toggleHeight + padding.top + padding.bottom
                )
                nodes.append(.fill(bubble, color: bubbleFill, radius: ChatMetrics.bubbleRadius, stroke: bubbleStroke))
                nodes.append(
                    .text(
                        CGRect(
                            origin: CGPoint(x: bubble.minX + padding.left, y: bubble.minY + padding.top),
                            size: layout.size), layout))
                if long {
                    let textFrame = CGRect(
                        origin: CGPoint(x: bubble.minX + padding.left, y: bubble.minY + padding.top), size: layout.size)
                    if !expanded {
                        // The last lines melt into the bubble instead of stopping at a hard edge.
                        nodes.append(
                            .fade(
                                CGRect(x: textFrame.minX, y: textFrame.maxY - 44, width: innerWidth, height: 46),
                                color: bubbleFill))
                    }
                    let title = expanded ? L10n.t("chat.row.collapse") : L10n.t("chat.row.expandAll")
                    let titleWidth = Self.measureWidth(title, font: font)
                    let chip = CGRect(
                        x: textFrame.minX, y: textFrame.maxY + 8,
                        width: 12 + titleWidth + chevronSpace(\.secondaryMedium) + 10,
                        height: chipHeight)
                    // The chip is drawn in the ink of the bubble it sits in: the owner's, or a lighter one from an assistant.
                    let chipInk: UIColor = isFromAssistant ? .label : ChatPalette.userBubbleTextColor
                    nodes.append(
                        .fill(chip, color: chipInk.fading(isFromAssistant ? 0.08 : 0.16), radius: chipHeight / 2))
                    nodes.append(
                        labelNode(
                            CGRect(x: chip.minX + 12, y: chip.minY, width: titleWidth + 2, height: chip.height), title,
                            isFromAssistant ? .expandToggleOnAssistant : .expandToggle))
                    nodes.append(
                        chevron(
                            expanded ? .chevronTopMedium : .chevronDownMedium, after: chip.minX + 12 + titleWidth,
                            midY: chip.midY, beside: \.secondaryMedium, color: chipInk.fading(0.8), size: 10,
                            weight: .bold))
                    // The chip, and the faded lines above it, toggle.
                    let target =
                        expanded
                        ? chip.insetBy(dx: -8, dy: -8)
                        : CGRect(
                            x: textFrame.minX, y: textFrame.maxY - 44, width: innerWidth,
                            height: chip.maxY + 8 - (textFrame.maxY - 44))
                    nodes.append(.tap(target, .toggle("user:\(rowId)")))
                }
                y = bubble.maxY
            }
        }

        // MARK: Assistant

        @discardableResult
        mutating func assistant(
            rowId: String,
            segments: [TurnSegment],
            toolImages: [AssistantToolImage],
            stop: EntryStop?,
            files: [String: FileObject],
            streaming: Bool,
            settled: Bool,
            endsInSteps: Bool,
            durationMs: Int?,
            folded: Bool,
            decisionAnswers: [AnsweredItem] = [],
            isLatest: Bool = false,
            staysOpen: Bool = false,
            livePart: ChatRow.LivePart? = nil,
            triggers: [SystemTriggerItem] = []
        ) -> Bool {
            // How it ended is said once it has: an answer that failed is asked for again while the turn goes on.
            let stop = streaming || livePart != nil ? nil : stop
            let isAborted: Bool = if case .aborted = stop { true } else { false }
            let isTruncated: Bool = if case .length = stop { true } else { false }
            let isError: Bool = if case .error = stop { true } else { false }
            let isLeaked: Bool = if case .aborted(let leaked, _) = stop, leaked != nil { true } else { false }
            let isCut = MessageParser.isCut(segments: segments, stop: stop, streaming: streaming)
            let processCount = segments.reduce(0) { count, seg in if case .process = seg { count + 1 } else { count } }
            let lastProcessIndex = segments.lastIndex { if case .process = $0 { true } else { false } }
            let stopLabels =
                !streaming && !isError && !isLeaked
                ? Self.turnStopLabels(
                    aborted: isAborted, isCut: isCut, truncated: isTruncated, isLatest: isLatest,
                    hasProcess: processCount > 0 || !triggers.isEmpty)
                : (headerSuffix: nil, endLine: nil)
            // Nothing says how what woke it went but its head.
            let answered: Bool = if case .text = segments.last { stop == nil && !isCut && !endsInSteps } else { false }
            let unanswered = settled && !streaming && !answered
            // One that a report handed back shows is over the steps already; the call's details still have it.
            let reports = triggers.flatMap(\.cards)
            let reportedIds = Set(reports.flatMap(\.embeddedFileIds))
            let reportedPaths = Set(
                reports.flatMap { card in card.embeddedFileIds.compactMap { card.files[$0]?.sourcePath } })
            let reported = Set(
                toolImages.filter { $0.isShown(byFiles: reportedIds, from: reportedPaths) }.map(\.id))
            var previousWasProcess: Bool? = nil
            var attachedTriggers = false
            // One head for all of the turn, over whatever it wrote.
            let work: ChatRow.HeadWork =
                livePart == .waits ? .waits : streaming || livePart == .goesOnBelow ? .works : .none
            var hasHead = livePart == .underHead
            if !triggers.isEmpty, processCount == 0 {
                hasHead = true
                process(
                    key: "proc:triggers:\(rowId)", steps: [], files: files, streaming: streaming, work: work,
                    durationMs: nil, stoppedSuffix: stopLabels.headerSuffix, triggers: triggers,
                    unanswered: unanswered)
                attachedTriggers = true
                previousWasProcess = true
            }
            for (segIndex, segment) in segments.enumerated() {
                switch segment {
                case .process(let segmentId, let steps):
                    if let prev = previousWasProcess {
                        y += ChatRow.intraTurnSegmentGap(previousWasProcess: prev, nextIsProcess: true)
                    }
                    let isLastSeg = segIndex == segments.count - 1
                    let isActiveSeg = streaming && isLastSeg
                    if hasHead {
                        stepsUnderWords(steps, images: toolImages, streaming: isActiveSeg)
                        previousWasProcess = true
                        continue
                    }
                    hasHead = true
                    let showDuration = work == .none ? durationMs : nil
                    let suffix = segIndex == lastProcessIndex ? stopLabels.headerSuffix : nil
                    let autoOpen =
                        isLastSeg && !steps.isEmpty
                        && (streaming || livePart == .waits || staysOpen || (isLatest && (isAborted || isCut)))
                    let segTriggers = attachedTriggers ? [] : triggers
                    attachedTriggers = true
                    process(
                        key: "proc:\(segmentId)", steps: steps, files: files, streaming: isActiveSeg, work: work,
                        durationMs: showDuration, autoOpen: autoOpen, images: toolImages, reported: reported,
                        stoppedSuffix: suffix,
                        triggers: segTriggers, unanswered: unanswered)
                    previousWasProcess = true
                case .text(_, let markdown):
                    if let prev = previousWasProcess {
                        y += ChatRow.intraTurnSegmentGap(previousWasProcess: prev, nextIsProcess: false)
                    }
                    proseBlock(markdown, files: files, streaming: streaming)
                    previousWasProcess = false
                }
            }

            if !decisionAnswers.isEmpty {
                decisionReceipt(decisionAnswers, hasContentAbove: y > 0)
            }

            if isLeaked {
                turnEndLine(
                    L10n.t(isLatest ? "chat.row.leakedToolCallResume" : "chat.row.leakedToolCall"),
                    dotColor: Palette.dotWait)
            } else if case .error(let errorKind, let message, let raw) = stop {
                y += 8
                let plain = ModelErrorText.describe(kind: errorKind, message: message)
                let rawTrimmed = raw.trimmingCharacters(in: .whitespacesAndNewlines)
                let hasRawDetails = !rawTrimmed.isEmpty && plain != rawTrimmed
                let copyableError = rawTrimmed.isEmpty ? plain : rawTrimmed
                let errKey = "err:\(rowId)"
                let errOpen = hasRawDetails && isOpen(errKey)
                let buttonTitle = L10n.t("common.continue")
                let buttonFont = palette.typography.secondaryMedium
                let buttonHeight = max(30, ceil(buttonFont.lineHeight) + 12)
                let buttonWidth = max(56, ceil(Self.measureWidth(buttonTitle, font: buttonFont)) + 24)
                let chevronWidth: CGFloat = hasRawDetails ? chevronSpace(\.secondary) : 0
                let labelWidth = max(40, contentRight - contentLeft - 4 - buttonWidth - 8 - 15 - chevronWidth)
                let text = ChatTextLayout(
                    ChatMarkdown.label(plain, font: palette.typography.secondary, color: palette.label),
                    maxWidth: labelWidth)
                let rowHeight = max(buttonHeight, text.size.height)
                nodes.append(
                    .fill(
                        CGRect(x: contentLeft, y: y + (rowHeight - 7) / 2, width: 7, height: 7), color: Palette.dotWait,
                        radius: 3.5))
                let textFrame = CGRect(
                    x: contentLeft + 15, y: y + (rowHeight - text.size.height) / 2, width: text.size.width,
                    height: text.size.height)
                nodes.append(.text(textFrame, text))
                regions.append(.init(rect: textFrame, title: L10n.t("chat.row.errorDetail"), text: copyableError))
                if hasRawDetails {
                    nodes.append(
                        chevron(
                            errOpen ? .chevronDownMedium : .chevronRightMedium, after: textFrame.maxX,
                            midY: y + rowHeight / 2, beside: \.secondary))
                    nodes.append(
                        .tap(
                            CGRect(
                                x: contentLeft, y: y, width: contentRight - contentLeft - buttonWidth - 8,
                                height: rowHeight
                            ).reach(), .toggle(errKey)))
                }
                nodes.append(
                    .button(
                        CGRect(
                            x: contentRight - buttonWidth, y: y + (rowHeight - buttonHeight) / 2, width: buttonWidth,
                            height: buttonHeight),
                        title: buttonTitle, action: .continueAfterError, style: .standard))
                y += rowHeight
                if errOpen {
                    y += 4
                    let detailWidth = contentRight - (contentLeft + 15)
                    let rawLayout = ChatTextLayout(
                        ChatMarkdown.label(
                            rawTrimmed, font: palette.typography.captionMono, color: palette.muted),
                        maxWidth: detailWidth, role: .asWritten)
                    let rawFrame = CGRect(x: contentLeft + 15, y: y, width: detailWidth, height: rawLayout.size.height)
                    nodes.append(.text(rawFrame, rawLayout))
                    regions.append(.init(rect: rawFrame, title: L10n.t("chat.row.errorDetail"), text: copyableError))
                    y += rawLayout.size.height + 2
                }
            } else if let endMessage = stopLabels.endLine {
                turnEndLine(endMessage, dotColor: Palette.dotWait)
            }
            return stop != nil || isCut
        }

        /// Desktop `TurnEndLine` parity: 7pt status dot + 13pt primary text that wraps cleanly on narrow screens.
        private mutating func turnEndLine(_ message: String, dotColor: UIColor, quiet: Bool = false) {
            y += 8
            let textX = contentLeft + 15
            let textWidth = contentRight - textX
            let layout = ChatTextLayout(
                ChatMarkdown.label(
                    message, font: palette.typography.footnote, color: quiet ? palette.muted : palette.label),
                maxWidth: textWidth)
            let lineHeight = ceil(palette.typography.footnote.lineHeight)
            nodes.append(
                .fill(
                    CGRect(x: contentLeft, y: y + (lineHeight - 7) / 2, width: 7, height: 7), color: dotColor,
                    radius: 3.5))
            nodes.append(.text(CGRect(x: textX, y: y, width: textWidth, height: layout.size.height), layout))
            y += max(lineHeight, layout.size.height)
        }

        /// What the turn kept for good (a project note, a skill…), one quiet line each: the desktop's receipts.
        mutating func receipts(_ receipts: [ToolReceipt]) {
            for receipt in receipts where receipt.isShownInTurn {
                turnEndLine(receipt.words(context.names), dotColor: .systemGray3, quiet: true)
            }
        }

        /// What the owner has to do next, under the latest turn (matching Desktop `TurnEndLine`).
        mutating func ownerTodo(_ todo: String) {
            turnEndLine(L10n.t("chat.row.needsYou", todo), dotColor: Palette.dotWait)
        }

        func appendMarkdownBlocks(
            _ blocks: [ChatMarkdownBlock], at origin: CGPoint, width: CGFloat, spacing: CGFloat, rulePad: CGFloat,
            files: [String: FileObject], streaming: Bool = false, imageMaxPixelSize: CGFloat, imageMaxSize: CGSize,
            imageFallbackSize: CGSize,
            showUnknownImageFallback: Bool, into target: inout [ChatNode]
        ) -> CGFloat {
            var cy = origin.y
            for block in blocks {
                let prevY = cy
                if prevY > origin.y { cy += spacing }
                let startY = cy
                switch block {
                case .text(let attributed):
                    let layout = ChatTextLayout(attributed, maxWidth: width, palette: palette, role: .prose)
                    target.append(.text(CGRect(x: origin.x, y: cy, width: width, height: layout.size.height), layout))
                    cy += layout.size.height
                case .code(let language, let code):
                    let paragraph = NSMutableParagraphStyle()
                    paragraph.lineSpacing = 3
                    let attributed = NSAttributedString(
                        string: code.isEmpty ? " " : code,
                        attributes: [
                            .font: palette.typography.codeBlock,
                            .ctForegroundColor: palette.label,
                            .foregroundColor: UIColor(cgColor: palette.label),
                            .paragraphStyle: paragraph,
                        ])
                    let text = ChatTextLayout(attributed, maxWidth: .greatestFiniteMagnitude, role: .asWritten)
                    let node = ChatCodeNode(
                        language: (language?.isEmpty == false ? language! : "code"), code: code, text: text,
                        typography: palette.typography)
                    let height = node.headerHeight + 0.5 + ChatCodeNode.padding * 2 + text.size.height
                    target.append(.code(CGRect(x: origin.x, y: cy, width: width, height: height), node))
                    cy += height
                case .table(let rows):
                    let node = table(rows, available: width)
                    target.append(.table(CGRect(x: origin.x, y: cy, width: width, height: node.size.height), node))
                    cy += node.size.height
                case .rule:
                    target.append(
                        .fill(
                            CGRect(x: origin.x, y: cy + rulePad, width: width, height: 1), color: .separator, radius: 0)
                    )
                    cy += rulePad * 2 + 1
                case .image(let alt, let source):
                    cy = appendMarkdownImage(
                        alt: alt, source: source, at: CGPoint(x: origin.x, y: cy), width: width, files: files,
                        streaming: streaming,
                        imageMaxPixelSize: imageMaxPixelSize, imageMaxSize: imageMaxSize,
                        imageFallbackSize: imageFallbackSize,
                        showUnknownImageFallback: showUnknownImageFallback, into: &target
                    )
                case .imageStrip(let items):
                    cy = appendTableImageStrip(
                        items, at: CGPoint(x: origin.x, y: cy), width: width, files: files, streaming: streaming,
                        imageMaxPixelSize: imageMaxPixelSize, into: &target)
                }
                if cy == startY { cy = prevY }
            }
            return cy
        }

        func table(_ rows: [[NSAttributedString]], available: CGFloat) -> ChatTableNode {
            let columns = rows.map(\.count).max() ?? 0
            let pad = ChatTableNode.cellPadding
            var layouts: [[ChatTextLayout]] = []
            var widths = [CGFloat](repeating: 0, count: columns)
            for row in rows {
                var line: [ChatTextLayout] = []
                for column in 0..<columns {
                    let cell = column < row.count ? row[column] : NSAttributedString(string: "")
                    let layout = ChatTextLayout(cell, maxWidth: 220, palette: palette, role: .prose)
                    line.append(layout)
                    widths[column] = max(widths[column], layout.size.width + pad.width * 2)
                }
                layouts.append(line)
            }
            widths = widths.map { max($0, 44) }
            let total = widths.reduce(0, +)
            if total < available, let last = widths.indices.last {
                widths[last] += available - total
            }
            let heights = layouts.map { line in (line.map(\.size.height).max() ?? 0) + pad.height * 2 }
            return ChatTableNode(cells: layouts, columnWidths: widths, rowHeights: heights, palette: palette)
        }

        // MARK: Disclosures (notice; the process timeline is in ChatRowLayout+Process.swift)

        /// Background notes, extension errors, or dream notices: headline already computed from server fields.
        mutating func notice(rowId: String, title: String, preview: String, body: String, count: Int, tag: String?) {
            let parts: [String?] = tag != nil ? [title, tag] : [title, preview]
            let label = parts.compactMap { $0 }.filter { !$0.isEmpty }.joined(separator: L10n.t("tool.pairSeparator"))
            quietLine(key: "notice:\(rowId)", label: label, body: body, copyTitle: title)
        }

        /// Where earlier context was organized into memory, its summary one tap away.
        mutating func compaction(rowId: String, summary: String) {
            let label = L10n.t("chat.row.compacted")
            quietLine(key: "compaction:\(rowId)", label: label, body: summary, copyTitle: label)
        }

        /// What happened around the conversation rather than in it: one quiet line on the left, the details under a thin
        /// rule when opened, out of the way of the replies around it (as on desktop).
        mutating func quietLine(
            key: String, label: String, body: String, copyTitle: String, dotColor: UIColor? = nil
        ) {
            let expandable = !body.isEmpty
            let open = expandable && isOpen(key)
            // The same header as a turn's "已处理 8 秒 ›": the words on the left edge, the chevron after them.
            if expandable {
                disclosureHeader(key: key, title: label, open: open, dotColor: dotColor)
            } else {
                let height = Self.headerHeight(for: palette)
                var x = contentLeft
                if let dotColor {
                    nodes.append(
                        .fill(CGRect(x: x, y: y + (height - 6) / 2, width: 6, height: 6), color: dotColor, radius: 3))
                    x += 12
                }
                nodes.append(
                    labelNode(
                        CGRect(x: x, y: y, width: contentRight - x, height: height), label, .secondaryMediumGray))
                y += height
            }
            guard open else { return }
            // Markdown as the desktop shows it (pictures and videos included), in the line's small gray type.
            let textX = contentLeft + 14
            let width = contentRight - textX
            let top = y + 6
            var markdown = style(text: palette.muted)
            markdown.baseFont = palette.typography.footnote
            let bottom = appendMarkdownBlocks(
                ChatMarkdown.blocks(body, style: markdown), at: CGPoint(x: textX, y: top), width: width, spacing: 8,
                rulePad: 4, files: [:],
                imageMaxPixelSize: 960, imageMaxSize: CGSize(width: min(width, 240), height: 240),
                imageFallbackSize: CGSize(width: min(width, 200), height: 150),
                showUnknownImageFallback: true, into: &nodes
            )
            nodes.append(
                .fill(
                    CGRect(x: contentLeft + 4, y: top, width: 1, height: bottom - top), color: UIColor.separator,
                    radius: 0))
            regions.append(
                .init(rect: CGRect(x: textX, y: top, width: width, height: bottom - top), title: copyTitle, text: body))
            y = bottom + 4
        }

        /// A routine's report: under a thin rule on the left, its name and time as a small heading, the report as written.
        mutating func routineResult(title: String, body: String) {
            let top = y
            let x = contentLeft + 14
            let inner = contentRight - x
            nodes.append(labelNode(CGRect(x: x, y: y, width: inner, height: 18), title, .footnoteSecondary))
            y += 24
            let blocks = ChatMarkdown.blocks(body, style: style(text: palette.label))
            let gap = ChatMetrics.blockGap(for: palette.typography.body)
            y = appendMarkdownBlocks(
                blocks, at: CGPoint(x: x, y: y), width: inner, spacing: gap, rulePad: 6, files: [:],
                imageMaxPixelSize: 1200, imageMaxSize: CGSize(width: inner, height: 320),
                imageFallbackSize: CGSize(width: inner, height: 200),
                showUnknownImageFallback: true, into: &nodes
            )
            nodes.append(
                .fill(CGRect(x: contentLeft, y: top, width: 2, height: y - top), color: UIColor.separator, radius: 1))
        }
    }
}

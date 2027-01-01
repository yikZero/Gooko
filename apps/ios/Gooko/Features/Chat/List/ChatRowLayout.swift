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
        /// The conversation's memory is being organized, outside of a turn.
        case organizing(label: String)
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
        case .organizing:
            return nil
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
    /// True on the newest settled assistant turn at the latest tail (drives `TurnEndLine` hints).
    var isLatestTurn = false
    /// The server has it as the turn that goes on.
    var isLive = false
    /// What it is at, while it works: not once it only ends its sentence, or its answer is given.
    var work: TurnAtWork? = nil
    /// What stands of it once it is over and its head closed.
    var fold: FoldedTurn? = nil
    /// Its last steps were broken off.
    var isCut = false
    /// The cards its person answered while it waited on them.
    var cards: [AnsweredCard] = []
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
        case .organizing:
            false
        }
    }
}

// MARK: - Nodes

/// What a tap on a node does.
enum ChatAction: Sendable, Hashable {
    case toggle(String)
    /// Shows the steps behind a line of a turn's timeline in a sheet.
    case openSteps(ChatStepsRef)
    case retry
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
    case footnoteSecondary
    case footnotePrimary
    case captionSecondary
    case captionTertiary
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
    /// The mark of what goes on. `isStill`: it waits.
    case spinner(CGRect, isStill: Bool = false)
    case code(CGRect, ChatCodeNode)
    case table(CGRect, ChatTableNode)
    case image(CGRect, ChatImageNode)
    /// A horizontally scrolling strip of square thumbnails.
    case imageStrip(CGRect, [ChatImageNode], side: CGFloat)
    case button(CGRect, title: String, action: ChatAction, style: ChatButtonStyle)
    /// `drawn`: what shows of it, which dims while a finger is on it. The area is larger where that is lower than 44.
    case tap(CGRect, ChatAction, drawn: CGRect)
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
    /// Its words are being written: the next layout is mostly this one with more at its end.
    let isLive: Bool

    init(
        height: CGFloat, nodes: [ChatNode], regions: [Region] = [], taskIds: [String] = [], isLive: Bool = false
    ) {
        self.height = height
        self.nodes = nodes
        self.regions = regions
        self.taskIds = taskIds
        self.isLive = isLive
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
        case .assistant(let segments, _, let stop, let files, _, _, _, let triggers):
            let endedIncomplete = builder.turn(row, segments: segments, stop: stop, files: files, triggers: triggers)
            // What the turn kept for good, above the line that says what the owner has to do.
            if !row.isLive { builder.receipts(TurnReceipts.of(segments)) }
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
        case .organizing(let label):
            builder.disclosureHeader(key: "", title: label, open: false, spin: true, opens: false)
        }
        return ChatRowLayout(
            height: ceil(builder.y), nodes: builder.nodes, regions: builder.regions, taskIds: row.linkedTaskIds,
            isLive: row.isLive)
    }

    struct Builder {
        let context: ChatLayoutContext
        var nodes: [ChatNode] = []
        var regions: [ChatRowLayout.Region] = []
        var y: CGFloat = 0
        /// How far what is laid out now is set in, behind the line down the side of an opened turn.
        var inset: CGFloat = 0

        static func measureWidth(_ text: String, font: UIFont) -> CGFloat {
            let line = CTLineCreateWithAttributedString(NSAttributedString(string: text, attributes: [.font: font]))
            return ceil(CGFloat(CTLineGetTypographicBounds(line, nil, nil, nil)))
        }

        var width: CGFloat { context.width }
        var palette: ChatPalette { context.palette }
        var contentLeft: CGFloat { ChatMetrics.sideInset + inset }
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
                case .footnoteSecondary: (typo.footnote, palette.muted)
                case .footnotePrimary: (typo.footnote, palette.label)
                case .captionSecondary: (typo.caption, palette.muted)
                case .captionTertiary: (typo.caption, palette.tertiaryLabel)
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
                    nodes.append(.tap(target, .toggle("user:\(rowId)"), drawn: chip))
                }
                y = bubble.maxY
            }
        }

        // MARK: Assistant

        /// Returns whether it did not come to its end.
        mutating func turn(
            _ row: ChatRow, segments: [TurnSegment], stop: EntryStop?, files: [String: FileObject],
            triggers: [SystemTriggerItem]
        ) -> Bool {
            let rowId = row.id
            let isLatest = row.isLatestTurn
            // How it ended is said once it has: an answer that failed is asked for again while the turn goes on.
            let stop = row.isLive ? nil : stop
            let isCut = row.isCut && stop == nil
            let isLeaked: Bool = if case .aborted(leakedToolCall: .some) = stop { true } else { false }
            let isError: Bool = if case .error = stop { true } else { false }
            let hasWork = row.fold?.hasWork == true || !triggers.isEmpty
            let ended =
                isError || isLeaked
                ? (head: nil, line: nil)
                : Self.endWords(stop: stop, isCut: isCut, isLatest: isLatest, hasWork: hasWork)
            work(row, segments: segments, files: files, triggers: triggers, broken: ended.head)
            if !row.decisionAnswers.isEmpty { decisionReceipt(row.decisionAnswers, hasContentAbove: y > 0) }

            if isLeaked {
                turnEndLine(
                    L10n.t(isLatest ? "chat.row.leakedToolCallResume" : "chat.row.leakedToolCall"),
                    dotColor: Palette.dotWait)
            } else if case .error(let errorKind, let message, let raw) = stop {
                let plain = ModelErrorText.describe(kind: errorKind, message: message)
                let rawTrimmed = raw.trimmingCharacters(in: .whitespacesAndNewlines)
                let hasRawDetails = !rawTrimmed.isEmpty && plain != rawTrimmed
                let copyableError = rawTrimmed.isEmpty ? plain : rawTrimmed
                let errKey = "err:\(rowId)"
                let errOpen = hasRawDetails && isOpen(errKey)
                let buttonTitle = L10n.t("common.retry")
                // A conversation that is too long for the model stays so, however often it is asked again.
                let retries = isLatest && errorKind != .contextLength
                let button =
                    retries
                    ? ChatButtonMetrics.size(
                        buttonTitle, font: palette.typography.secondaryMedium, maxWidth: contentRight - contentLeft)
                    : CGSize(width: -8, height: 0)
                let chevronWidth: CGFloat = hasRawDetails ? chevronSpace(\.secondary) : 0
                let labelWidth = max(40, contentRight - contentLeft - 4 - button.width - 8 - 15 - chevronWidth)
                let text = ChatTextLayout(
                    ChatMarkdown.label(plain, font: palette.typography.secondary, color: palette.label),
                    maxWidth: labelWidth)
                let rowHeight = max(button.height, text.size.height)
                y += endGap(lineHeight: rowHeight)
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
                    let line = CGRect(
                        x: contentLeft, y: y, width: contentRight - contentLeft - button.width - 8, height: rowHeight)
                    nodes.append(.tap(line.reach(), .toggle(errKey), drawn: line))
                }
                if retries {
                    nodes.append(
                        .button(
                            CGRect(
                                x: contentRight - button.width, y: y + (rowHeight - button.height) / 2,
                                width: button.width, height: button.height),
                            title: buttonTitle, action: .retry, style: .standard))
                }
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
            } else if let endMessage = ended.line {
                turnEndLine(endMessage, dotColor: Palette.dotWait)
            }
            return stop != nil || isCut
        }

        /// Above how the turn ended: as far from the turn as its rows look from each other, whatever the line is high.
        private func endGap(lineHeight: CGFloat) -> CGFloat {
            y > 0 ? max(8, Self.rowGap(for: palette) + (Self.rowHeight(for: palette) - lineHeight) / 2) : 0
        }

        /// Desktop `TurnEndLine` parity: a 7pt status dot and words that wrap cleanly on narrow screens. `quiet`: not for
        /// its person to act on.
        private mutating func turnEndLine(_ message: String, dotColor: UIColor, quiet: Bool = false) {
            let font = quiet ? palette.typography.footnote : palette.typography.secondary
            let lineHeight = ceil(font.lineHeight)
            y += quiet ? 8 : endGap(lineHeight: lineHeight)
            let textX = contentLeft + 15
            let textWidth = contentRight - textX
            let layout = ChatTextLayout(
                ChatMarkdown.label(message, font: font, color: quiet ? palette.muted : palette.label),
                maxWidth: textWidth)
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

        // MARK: Disclosures (a notice; what a turn did is in ChatRowLayout+Turn.swift)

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

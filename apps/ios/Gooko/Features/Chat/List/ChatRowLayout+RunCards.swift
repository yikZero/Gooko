import UIKit

// Mirrors Desktop `RunResultCards.tsx` on iOS:
// - Runs that ended are one quiet line, the pictures their reports show small under it, and open on a report each. A turn
//   that follows takes that line into its head (`ChatRow.linkSystemTriggers`).
// - One awaiting a decision (`asking` / `questions`) stands open as a 2pt left-rail card.
// Which one a card is, and the line, are the server's (src/run-card-view.ts, src/shared/system-trigger.ts).

extension ChatRowLayoutEngine.Builder {
    mutating func runResultCards(
        rowId: String, cards: [RunResultCardItem], closed: SystemTriggerItem?, rest: RunResultCardsRest?
    ) {
        if let closed {
            let key = "notice:\(rowId)"
            let open = isOpen(key)
            disclosureHeader(key: key, title: closed.title, open: open, dotColor: closed.failed ? .tertiaryLabel : nil)
            if open { runReports(closed.cards) } else { reportPictures(closed.cards) }
        }
        for card in cards where card.isExpanded {
            if y > 0 { y += 20 }
            let top = y
            runReport(card, from: contentLeft + 14)
            nodes.append(
                .fill(
                    CGRect(x: contentLeft, y: top, width: 2, height: max(4, y - top)), color: UIColor.separator,
                    radius: 1))
        }
        if let rest, !rest.body.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty {
            y += 20
            quietLine(key: "notice:\(rowId):rest", label: rest.label, body: rest.body, copyTitle: rest.label)
        }
    }

    /// What each run said last, under its task's name: what a line that says they came back opens on. Along the rule of a
    /// turn's steps.
    mutating func runReports(_ cards: [RunResultCardItem]) {
        // As far under the line, and from each other, as a finger needs.
        y += 15
        let top = y
        for (index, card) in cards.enumerated() {
            if index > 0 { y += 20 }
            runReport(card, from: contentLeft + 15)
        }
        nodes.append(
            .fill(CGRect(x: contentLeft + 4, y: top, width: 1, height: y - top), color: .separator, radius: 0))
        y += 8
    }

    /// The pictures their reports show, small and on one row.
    mutating func reportPictures(_ cards: [RunResultCardItem]) {
        var seen: Set<String> = []
        let pictures = cards.flatMap { card in
            card.embeddedFileIds.compactMap { id -> ChatImageNode? in
                guard seen.insert(id).inserted, let file = card.files[id], file.isRenderableInlineImage || file.isVideo
                else { return nil }
                return makeMarkdownImageNode(
                    alt: file.name, source: "gooko://files/\(id)", files: card.files, streaming: false,
                    imageMaxPixelSize: 480, fill: true)
            }
        }
        guard !pictures.isEmpty else { return }
        let side: CGFloat = 72
        y += 6
        nodes.append(
            .imageStrip(
                CGRect(x: contentLeft, y: y, width: contentRight - contentLeft, height: side), pictures, side: side))
        y += side + 8
    }

    private mutating func runReport(_ card: RunResultCardItem, from bodyX: CGFloat) {
        let bodyWidth = contentRight - bodyX
        let liveTitle = context.names.session[card.conversationId] ?? card.title
        let opens = !card.conversationId.isEmpty
        let headH = Self.headerHeight(for: palette)

        // Lay out trailing time + state + optional open icon first so a long title truncates without hiding metadata.
        let timeStr = card.formattedClock
        let timeW = Self.measureWidth(timeStr, font: palette.typography.secondary)
        let arrow = 12 * palette.typography.scale(\.secondary)
        let arrowW: CGFloat = opens ? arrow + 6 : 0
        let stateWord = Self.stateLabel(card.state)
        let stateW = stateWord.map { Self.measureWidth($0, font: palette.typography.secondary) + 8 } ?? 0
        let metaReserve = stateW + timeW + arrowW + 8
        let titleW = max(44, bodyWidth - metaReserve)

        let titleNode = labelNode(CGRect(x: bodyX, y: y, width: titleW, height: headH), liveTitle, .secondary)
        nodes.append(titleNode)

        var rx = contentRight
        if opens {
            rx -= arrow
            nodes.append(
                .symbol(
                    CGRect(x: rx, y: y + (headH - arrow) / 2, width: arrow, height: arrow),
                    name: .arrowUpRight, size: arrow * 0.85, weight: .medium, color: .tertiaryLabel))
            rx -= 6
        }
        rx -= timeW
        nodes.append(labelNode(CGRect(x: rx, y: y, width: timeW, height: headH), timeStr, .secondaryGray))
        rx -= stateW
        if card.state == .error || card.state == .asking {
            let dotColor: UIColor = card.state == .error ? .tertiaryLabel : Palette.dotWait
            nodes.append(
                .fill(CGRect(x: rx - 10, y: y + (headH - 6) / 2, width: 6, height: 6), color: dotColor, radius: 3))
        }
        if let stateWord {
            nodes.append(
                labelNode(
                    CGRect(x: rx, y: y, width: stateW - 8, height: headH), stateWord,
                    card.state == .error ? .secondary : .secondaryGray))
        }

        if opens {
            // It ends where `card.reply` begins, whose first line may hold a link.
            nodes.append(
                .tap(
                    CGRect(x: bodyX, y: y, width: bodyWidth, height: headH).reach(below: 8),
                    .openConversation(card.conversationId)))
        }
        y += headH + 8

        if !card.reply.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty {
            let replyStart = y
            var mdStyle = style(text: palette.label)
            mdStyle.files = card.files
            y = appendMarkdownBlocks(
                ChatMarkdown.blocks(card.reply, style: mdStyle),
                at: CGPoint(x: bodyX, y: y), width: bodyWidth, spacing: 8, rulePad: 4, files: card.files,
                imageMaxPixelSize: 1200, imageMaxSize: CGSize(width: bodyWidth, height: 280),
                imageFallbackSize: CGSize(width: min(bodyWidth, 240), height: 180),
                showUnknownImageFallback: true, into: &nodes
            )
            regions.append(
                .init(
                    rect: CGRect(x: bodyX, y: replyStart, width: bodyWidth, height: max(4, y - replyStart)),
                    title: liveTitle, text: GookoURI.humanize(card.reply, files: card.files)))
            if card.cut {
                y += 4
                let cutH = ceil(palette.typography.caption.lineHeight)
                nodes.append(
                    labelNode(
                        CGRect(x: bodyX, y: y, width: bodyWidth, height: cutH),
                        L10n.t("chat.result.cut"), .captionSecondary))
                y += cutH
            }
        }

        if !card.questions.isEmpty {
            y += 6
            let listText = card.questions.map { "- \($0)" }.joined(separator: "\n")
            y = appendMarkdownBlocks(
                ChatMarkdown.blocks(listText, style: style(text: palette.label)),
                at: CGPoint(x: bodyX, y: y), width: bodyWidth, spacing: 4, rulePad: 2, files: [:],
                imageMaxPixelSize: 960, imageMaxSize: CGSize(width: bodyWidth, height: 160),
                imageFallbackSize: CGSize(width: 160, height: 120),
                showUnknownImageFallback: false, into: &nodes
            )
        }

        // The screenshots its report does not show stay in its task, unless the person has to decide on them.
        let galleryFiles = card.isExpanded ? card.galleryFiles : []
        if !galleryFiles.isEmpty {
            let toolImgs = galleryFiles.map { file in
                AssistantToolImage(id: file.id, name: file.name, file: file, source: "path", callId: nil)
            }
            let imgH = toolImageNodes(toolImgs, at: CGPoint(x: bodyX, y: y + 6), width: bodyWidth, into: &nodes)
            if imgH > 0 { y += 6 + imgH }
        }
    }

    /// One that is done says nothing of it.
    private static func stateLabel(_ state: RunResultCardItem.State) -> String? {
        switch state {
        case .done: nil
        case .asking: L10n.t("chat.result.asking")
        case .error: L10n.t("chat.result.error")
        case .stopped: L10n.t("chat.result.stopped")
        }
    }
}

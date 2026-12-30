import UIKit

// Mirrors Desktop `RunResultCards.tsx` on iOS:
// - A run that ended sits as a quiet, borderless single line (`title › snippet`), the pictures its report shows small
//   under it, that expands into a 2pt left-rail Markdown quote with a link to open the original session.
// - One awaiting a decision (`asking` / `questions`) stands open as a 2pt left-rail card.
// Which one a card is, and a closed one's line, are the server's (src/run-card-view.ts).

extension ChatRowLayoutEngine.Builder {
    mutating func runResultCards(
        rowId: String, cards: [RunResultCardItem], rest: RunResultCardsRest?, answered: Bool = false
    ) {
        for (index, card) in cards.enumerated() {
            // The lines of two are as far apart as a finger needs.
            if index > 0 { y += 20 }
            let key = "card:\(rowId):\(index)"
            if card.isExpanded {
                expandedRunCard(card: card)
            } else {
                compactRunCard(key: key, card: card, answered: answered)
            }
        }
        if let rest, !rest.body.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty {
            y += 20
            quietLine(key: "notice:\(rowId):rest", label: rest.label, body: rest.body, copyTitle: rest.label)
        }
    }

    private mutating func compactRunCard(key: String, card: RunResultCardItem, answered: Bool) {
        let trimmedReply = card.reply.trimmingCharacters(in: .whitespacesAndNewlines)
        let hasDetail = !trimmedReply.isEmpty
        let open = hasDetail && isOpen(key)
        let liveTitle = context.names.session[card.conversationId] ?? card.title
        let opens = !card.conversationId.isEmpty
        let height = Self.headerHeight(for: palette)

        var x = contentLeft
        if card.state != .done {
            nodes.append(
                .fill(CGRect(x: x, y: y + (height - 6) / 2, width: 6, height: 6), color: .tertiaryLabel, radius: 3))
            x += 12
        }

        // The state and the chevron are measured before the title, so that a long one never clips them.
        let chevronW: CGFloat = hasDetail ? chevronSpace(\.secondary) : 0
        let rightBound = contentRight - chevronW

        let stateWord = Self.stateLabel(card.state)
        let stateW: CGFloat = stateWord.map { Self.measureWidth($0, font: palette.typography.secondary) } ?? 0
        let stateReserve: CGFloat = stateW > 0 ? stateW + 6 : 0

        let snippet = card.preview
        let showSnippet = !snippet.isEmpty && !open && !answered
        let availForTitle = max(1, rightBound - x - stateReserve)
        let titleMaxW = showSnippet ? min(availForTitle, max(44, availForTitle * 0.42)) : availForTitle
        let titleNode = labelNode(
            CGRect(x: x, y: y, width: titleMaxW, height: height), liveTitle, .secondary)
        nodes.append(titleNode)
        if case .text(let frame, _) = titleNode {
            x = frame.maxX
        } else {
            x += min(titleMaxW, Self.measureWidth(liveTitle, font: palette.typography.secondary))
        }

        if let stateWord, stateW > 0 {
            x += 6
            let stateBoxW = max(1, min(stateW, rightBound - x))
            nodes.append(
                labelNode(
                    CGRect(x: x, y: y, width: stateBoxW, height: height), stateWord,
                    card.state == .error ? .secondary : .secondaryGray))
            x += stateBoxW
        }

        if hasDetail {
            let chevronName: AppIcon = open ? .chevronDownMedium : .chevronRightMedium
            nodes.append(
                chevron(chevronName, after: x, midY: y + height / 2, beside: \.secondary))
            x += chevronW
            nodes.append(
                .tap(
                    // Up, as the head of a turn: its pictures or its report begin right under it.
                    CGRect(x: contentLeft, y: y, width: contentRight - contentLeft, height: height).reach(below: 3),
                    .toggle(key)))
        }
        if showSnippet, contentRight - x > 30 {
            nodes.append(
                labelNode(
                    CGRect(x: x + 6, y: y, width: contentRight - x - 6, height: height), snippet, .secondaryGray))
        }
        y += height

        if !open {
            var seen: Set<String> = []
            let pictures = card.embeddedFileIds.compactMap { id -> ChatImageNode? in
                guard seen.insert(id).inserted, let file = card.files[id], file.isRenderableInlineImage || file.isVideo
                else { return nil }
                return makeMarkdownImageNode(
                    alt: file.name, source: "gooko://files/\(id)", files: card.files, streaming: false,
                    imageMaxPixelSize: 480, fill: true)
            }
            if !pictures.isEmpty {
                let side: CGFloat = 72
                y += 6
                nodes.append(
                    .imageStrip(
                        CGRect(x: contentLeft, y: y, width: contentRight - contentLeft, height: side), pictures,
                        side: side))
                y += side + 8
            }
            return
        }
        let bodyX = contentLeft + 14
        let bodyWidth = contentRight - bodyX
        let top = y + 8
        var mdStyle = style(text: palette.label)
        mdStyle.files = card.files
        let bottom = appendMarkdownBlocks(
            ChatMarkdown.blocks(card.reply, style: mdStyle),
            at: CGPoint(x: bodyX, y: top), width: bodyWidth, spacing: 8, rulePad: 4, files: card.files,
            imageMaxPixelSize: 960, imageMaxSize: CGSize(width: min(bodyWidth, 240), height: 240),
            imageFallbackSize: CGSize(width: min(bodyWidth, 200), height: 150),
            showUnknownImageFallback: true, into: &nodes
        )
        var endY = bottom
        if card.cut {
            endY += 4
            let cutH = ceil(palette.typography.caption.lineHeight)
            nodes.append(
                labelNode(
                    CGRect(x: bodyX, y: endY, width: bodyWidth, height: cutH),
                    L10n.t("chat.result.cut"), .captionSecondary))
            endY += cutH
        }
        if opens {
            endY += 14
            let openTitle = L10n.t("chat.result.openSession")
            let openW = Self.measureWidth(openTitle, font: palette.typography.secondaryMedium)
            let linkH = max(24, ceil(palette.typography.secondaryMedium.lineHeight) + 4)
            let arrow = 12 * palette.typography.scale(\.secondaryMedium)
            let labelW = min(bodyWidth - arrow - 4, openW)
            nodes.append(
                labelNode(
                    CGRect(x: bodyX, y: endY, width: labelW, height: linkH),
                    openTitle, .secondaryMediumSecondary))
            nodes.append(
                .symbol(
                    CGRect(x: bodyX + labelW + 4, y: endY + (linkH - arrow) / 2, width: arrow, height: arrow),
                    name: .arrowUpRight, size: arrow * 0.85, weight: .medium, color: .tertiaryLabel))
            nodes.append(
                .tap(
                    CGRect(x: bodyX, y: endY, width: min(bodyWidth, labelW + arrow + 12), height: linkH).reach(),
                    .openConversation(card.conversationId)))
            endY += linkH + 4
        }
        nodes.append(
            .fill(
                CGRect(x: contentLeft, y: top, width: 2, height: max(4, endY - top)), color: UIColor.separator,
                radius: 1))
        regions.append(
            .init(
                rect: CGRect(x: bodyX, y: top, width: bodyWidth, height: max(4, bottom - top)),
                title: liveTitle, text: GookoURI.humanize(card.reply, files: card.files)))
        y = endY + 4
    }

    private mutating func expandedRunCard(card: RunResultCardItem) {
        let top = y
        let bodyX = contentLeft + 14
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
                    CGRect(x: bodyX, y: y, width: bodyWidth, height: headH).reach(below: 4),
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

        let galleryFiles = card.galleryFiles
        if !galleryFiles.isEmpty {
            let toolImgs = galleryFiles.map { file in
                AssistantToolImage(id: file.id, name: file.name, file: file, source: "path", callId: nil)
            }
            let imgH = toolImageNodes(toolImgs, at: CGPoint(x: bodyX, y: y + 6), width: bodyWidth, into: &nodes)
            if imgH > 0 { y += 6 + imgH }
        }

        nodes.append(
            .fill(
                CGRect(x: contentLeft, y: top, width: 2, height: max(4, y - top)), color: UIColor.separator, radius: 1))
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

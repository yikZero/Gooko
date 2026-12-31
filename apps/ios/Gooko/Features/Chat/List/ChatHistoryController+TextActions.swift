import UIKit

/// Where a row was pressed for its menu, and what "Select text" would select there.
struct ChatPress {
    let point: CGPoint
    /// The part of the row under the finger with its own text (thinking, tool output): the menu is about it alone. Nil
    /// for the message itself.
    var region: ChatRowLayout.Region?
    /// The paragraph, list item, code block or cell under the finger, or the nearest one; nil when the text is not drawn
    /// whole (a tool's output, a card).
    var target: ChatTextSelection.Target?
}

extension ChatHistoryController {
    func notifyCopied() { notifyDone(L10n.t("common.copied")) }

    func notifyDone(_ message: String) {
        UIImpactFeedbackGenerator(style: .light).impactOccurred()
        onDone(message)
    }

    func scrolledSideways(_ row: ChatRowView) { textSelection.scrolledSideways(row) }

    func press(at point: CGPoint, of row: ChatRow, _ layout: ChatRowLayout, in view: ChatRowView) -> ChatPress {
        let index = layout.regions.firstIndex { $0.rect.insetBy(dx: -4, dy: -4).contains(point) }
        var press = ChatPress(point: point)
        press.region = index.map { layout.regions[$0] }.flatMap { $0.text == row.copyableText ? nil : $0 }
        if let text = ChatSelectableText.all(in: layout).first(where: { $0.region == index }) {
            text.offsets = view.sidewaysOffsets
            press.target = text.block(at: point).map { .init(rowId: row.id, text: text, range: $0) }
        }
        return press
    }

    private func copyAction(_ title: String, icon: AppIcon, _ text: @escaping @MainActor () -> String) -> UIAction {
        UIAction(title: title, image: UIImage(icon: icon)) { [weak self] _ in
            UIPasteboard.general.string = text()
            self?.notifyCopied()
        }
    }

    /// The menu of a pressed row: the link under the finger, then the message, or the part of it pressed.
    func rowMenu(_ row: ChatRow, link: URL?, press: ChatPress?) -> UIMenu {
        var children: [UIMenuElement] = []
        if let link { children.append(linkMenu(link, rowId: row.id)) }
        let drawn = press?.target?.text
        if let region = press?.region {
            let actions = textActions(
                region.text, copying: { drawn?.wholeText ?? region.text }, quoting: nil, of: row, press?.target)
            children.append(
                UIMenu(
                    title: region.title, options: .displayInline, preferredElementSize: .medium, children: actions))
        } else if let text = row.copyableText {
            let actions = textActions(
                text, copying: { row.readableText ?? text }, quoting: row.quotableText, of: row, press?.target)
            children.append(UIMenu(options: .displayInline, preferredElementSize: .medium, children: actions))
        }
        if let item = viewModel.ownSteer(rowId: row.id) { children.append(steerMenu(item)) }
        return UIMenu(children: children)
    }

    /// What its person can do with a message the model has not read.
    private func steerMenu(_ item: QueuedMessage) -> UIMenu {
        UIMenu(
            options: .displayInline,
            children: [
                UIAction(title: L10n.t("queue.edit"), image: UIImage(icon: .pencil)) { [weak self] _ in
                    self?.onEditSteer(item)
                },
                UIAction(
                    title: L10n.t("common.delete"), image: UIImage(icon: .trashCan), attributes: .destructive
                ) { [weak self] _ in
                    self?.onDeleteSteer(item)
                },
            ])
    }

    /// - Parameters:
    ///   - text: as it was written: what the sheet shows, where it cannot be selected in place.
    ///   - copying: what "Copy" puts on the clipboard, made when it is chosen.
    ///   - quoting: that text as a quote of it reads; nil where it is not quoted.
    private func textActions(
        _ text: String, copying: @escaping @MainActor () -> String, quoting: String?, of row: ChatRow,
        _ target: ChatTextSelection.Target?
    ) -> [UIAction] {
        let seq = viewModel.quotedSeq(itemId: row.id)
        var actions = [copyAction(L10n.t("common.copy"), icon: .squareBehindSquare1, copying)]
        if let onQuote, let quoting {
            actions.append(
                UIAction(title: L10n.t("chat.quote"), image: UIImage(icon: .textQuote)) { _ in
                    onQuote(MessageQuote(text: quoting, seq: seq))
                })
        }
        actions.append(
            UIAction(title: L10n.t("chat.selectText"), image: UIImage(icon: .textIndicator)) {
                [weak self] _ in
                // VoiceOver cannot take hold of the handles over drawn text; the sheet's text view it can.
                if let target, !UIAccessibility.isVoiceOverRunning {
                    self?.textSelection.select(target)
                } else {
                    self?.onSelectText(ChatPresentedText(text: text, seq: seq, isQuotable: quoting != nil))
                }
            })
        return actions
    }

    /// What a pressed row lifts under its menu: the picture or the part pressed, else the message.
    func targetedPreview(for indexPath: IndexPath) -> UITargetedPreview? {
        guard let cell = collectionView.cellForItem(at: indexPath) as? ChatRowCell else { return nil }
        let press = contextMenuPreview?.indexPath == indexPath ? contextMenuPreview?.press : nil
        let local = press?.point ?? CGPoint(x: cell.rowView.bounds.midX, y: cell.rowView.bounds.midY)
        let screen = cell.rowView.convert(collectionView.bounds, from: collectionView)
        if cell.rowView.imageNode(at: local) == nil, displayed[cell.rowView.currentRowId]?.file(at: local) == nil,
            let region = press?.region, let preview = cell.rowView.preview(of: region, on: screen)
        {
            return preview
        }
        return cell.rowView.contextMenuTargetedPreview(at: local)
    }

    /// The row an earlier row became: the streaming draft becomes the stored message in the same place (the last row,
    /// if it is an answer; a draft cleared without one has none).
    func successor(of id: String) -> String? { successor(of: id, in: rows) }

    func successor(of id: String, in rows: [ChatRow]) -> String? {
        guard id == "live-draft", !rows.contains(where: { $0.id == id }) else { return id }
        guard let last = rows.last, case .assistant = last.kind else { return nil }
        return last.id
    }

    /// After collapsing a long message from its end: if its top is above the screen, bring it back to the top edge.
    func revealTop(of id: String) {
        guard let index = rows.firstIndex(where: { $0.id == id }), let frame = listLayout.frame(at: index) else {
            return
        }
        guard let target = revealPlace(of: frame, from: scroll.place) else { return }
        reader.scrolled(nearBottom: false)
        scroll.go(to: target, row: id)
    }

    /// Where a row jumped to is read. Tall messages land near their top so the reader isn't dropped into the middle of a long
    /// reply.
    func jumpPlace(of frame: CGRect) -> CGFloat {
        let inset = collectionView.contentInset
        let visibleHeight = max(1, collectionView.bounds.height - inset.top - inset.bottom)
        return frame.height > visibleHeight * 0.75
            ? frame.minY - inset.top - 16 : frame.midY - inset.top - visibleHeight * 0.45
    }

    /// The row that holds an entry, itself or folded into it.
    func resolvedRowId(for id: String, in rows: [ChatRow]) -> String? {
        rows.first(where: { $0.id == id || $0.absorbedIds.contains(id) })?.id
    }

    /// Where a row whose top is above the screen goes; nil when the top shows with the list at `place`.
    func revealPlace(of frame: CGRect, from place: CGFloat) -> CGFloat? {
        let inset = collectionView.contentInset.top
        return frame.minY < place + inset ? frame.minY - inset - 8 : nil
    }

    func rowFrame(_ id: String) -> CGRect? {
        rows.firstIndex { $0.id == id }.flatMap { listLayout.frame(at: $0) }
    }
}

extension ChatRowView {
    /// A picture of one part of the row; the rest stays where it is. Nil when it is not on screen.
    func preview(of region: ChatRowLayout.Region, on screen: CGRect) -> UITargetedPreview? {
        let shown = region.rect.insetBy(dx: -10, dy: -6).intersection(screen)
        guard !shown.isEmpty,
            let picture = resizableSnapshotView(from: shown, afterScreenUpdates: false, withCapInsets: .zero)
        else { return nil }
        let parameters = UIPreviewParameters()
        // A step above the dimmed page in the dark, where a shadow does not show.
        let dark = traitCollection.userInterfaceStyle == .dark
        parameters.backgroundColor = dark ? ChatPalette.assistantBubbleFill : ChatPalette.canvasBackground
        parameters.visiblePath = UIBezierPath(roundedRect: picture.bounds, cornerRadius: Radius.card)
        return UITargetedPreview(
            view: picture, parameters: parameters,
            target: UIPreviewTarget(container: self, center: CGPoint(x: shown.midX, y: shown.midY)))
    }
}

extension ChatRow {
    /// A reply as it reads, for a quote of it. Nil for all else: a turn of steps alone, a notice, the person's own words.
    var quotableText: String? {
        guard case .assistant(let segments, _, _, _, _, _, _, _) = kind,
            segments.contains(where: { if case .text = $0 { true } else { false } })
        else { return nil }
        return copyableText.map(MarkdownPlainText.lines)
    }
}

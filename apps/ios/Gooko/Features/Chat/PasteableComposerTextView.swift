import SwiftUI
import UIKit
import UniformTypeIdentifiers

/// Auto-sizing 1–6 line `UITextView` that supports zero-prompt image pasting via UIKit's native `paste(_:)` and
/// `paste(itemProviders:)` responder chain (covering edit menu Paste, 3-finger paste, and hardware Cmd+V).
struct PasteableComposerTextView: UIViewRepresentable {
    @Binding var text: String
    /// Another number once `text` changed other than by typing (`ComposerDraftStore.textRevision`): that text is shown
    /// though an input method is composing, or the next key would write what the view still holds over it.
    var revision = 0
    @Binding var isFocused: Bool
    let placeholder: String
    /// Text is written into it by something other than the keyboard: its last line stays in sight.
    var followsEnd = false
    let canPasteImages: Bool
    let onPasteImages: ([Data]) -> Void

    func makeCoordinator() -> Coordinator {
        Coordinator(parent: self)
    }

    func makeUIView(context: Context) -> PasteableUITextView {
        let view = PasteableUITextView()
        view.delegate = context.coordinator
        view.backgroundColor = .clear
        view.font = PasteableUITextView.composerFont()
        view.adjustsFontForContentSizeCategory = true
        view.textColor = .label
        view.tintColor = .label
        view.isScrollEnabled = false
        view.showsVerticalScrollIndicator = false
        view.textContainer.lineFragmentPadding = 0
        view.setContentCompressionResistancePriority(.defaultLow, for: .horizontal)
        view.setContentHuggingPriority(.required, for: .vertical)
        view.pasteConfiguration = UIPasteConfiguration(acceptableTypeIdentifiers: [
            UTType.image.identifier,
            UTType.utf8PlainText.identifier,
            UTType.plainText.identifier,
        ])
        view.onPasteImages = { images in
            context.coordinator.parent.onPasteImages(images)
        }
        applyVisualProps(to: view)
        return view
    }

    func updateUIView(_ uiView: PasteableUITextView, context: Context) {
        context.coordinator.parent = self
        uiView.onPasteImages = { images in
            context.coordinator.parent.onPasteImages(images)
        }
        applyVisualProps(to: uiView)

        // Else text is never overwritten while a Chinese/Japanese IME composition (`markedTextRange`) is active.
        let isOther = uiView.text != text
        if uiView.markedTextRange == nil || (isOther && revision != context.coordinator.shownRevision) {
            context.coordinator.shownRevision = revision
            if isOther {
                uiView.text = text
                uiView.showsEndNext = followsEnd
                uiView.updatePlaceholderVisibility()
                uiView.invalidateIntrinsicContentSize()
            }
        }
        if uiView.text == text { context.coordinator.shown = text }

        // After this update: the keyboard has the page laid out again at once, and in the middle of an update that puts the
        // composer where it will be, without the way there. Only what the page asks for anew: what the person did to the
        // field may not be in `isFocused` yet.
        if uiView.window != nil, isFocused != context.coordinator.wasFocused {
            if isFocused == uiView.isFirstResponder {
                context.coordinator.wasFocused = isFocused
            } else {
                Task { @MainActor in
                    let isFocused = context.coordinator.parent.isFocused
                    guard uiView.window != nil, isFocused != uiView.isFirstResponder else { return }
                    _ = isFocused ? uiView.becomeFirstResponder() : uiView.resignFirstResponder()
                    // Here and not at the next update: there may be none before the page asks for the opposite.
                    if isFocused == uiView.isFirstResponder { context.coordinator.wasFocused = isFocused }
                }
            }
        }
    }

    func sizeThatFits(_ proposal: ProposedViewSize, uiView: PasteableUITextView, context _: Context) -> CGSize? {
        let minHeight: CGFloat = 44
        if let proposedWidth = proposal.width {
            if proposedWidth <= 0 {
                return CGSize(width: 0, height: minHeight)
            }
            if !proposedWidth.isFinite {
                return CGSize(width: CGFloat.greatestFiniteMagnitude, height: minHeight)
            }
        }
        let width = proposal.width ?? uiView.bounds.width
        let effectiveWidth = width > 1 ? width : 240
        let room = proposal.height ?? .infinity
        // Nothing and endless only ask how far it would go.
        if room > 0, room.isFinite { uiView.room = room }
        let maxHeight = uiView.maxComposerHeight(in: room)
        let fitting = uiView.sizeThatFits(CGSize(width: effectiveWidth, height: .greatestFiniteMagnitude))
        let clamped = min(max(ceil(fitting.height), minHeight), maxHeight)
        return CGSize(width: effectiveWidth, height: clamped)
    }

    private func applyVisualProps(to view: PasteableUITextView) {
        view.syncTypographyMetrics()
        if view.placeholderText != placeholder {
            view.placeholderText = placeholder
        }
        view.isPasteImageEnabled = canPasteImages
    }

    final class Coordinator: NSObject, UITextViewDelegate {
        var parent: PasteableComposerTextView
        var shownRevision: Int
        /// What the view held as the text last changed, or was last the same.
        var shown = ""
        /// `isFocused` as the field last was what it says.
        var wasFocused = false

        init(parent: PasteableComposerTextView) {
            self.parent = parent
            shownRevision = parent.revision
        }

        func textViewDidChange(_ textView: UITextView) {
            let current = textView.text ?? ""
            let next = Self.typed(current, over: shown, into: parent.text)
            shown = current
            if parent.text != next {
                parent.text = next
            }
            if let pasteable = textView as? PasteableUITextView {
                pasteable.updatePlaceholderVisibility()
                pasteable.updateScrollEnabledIfNeeded()
            }
            textView.invalidateIntrinsicContentSize()
        }

        /// The text after a key that made `current` of `shown`. It may have got more by then than the view shows (a message
        /// put back before or after what is there): that stays, or the key would write over it. It may have got less (a
        /// message in it arrived): that stays away, and only what was typed is added.
        static func typed(_ current: String, over shown: String, into text: String) -> String {
            guard text != shown else { return current }
            // The spaces at its end are gone where something was put under it (`ComposerDraftStore.joined`).
            var head = shown[...]
            while head.last?.isWhitespace == true { head.removeLast() }
            if head.isEmpty { return ComposerDraftStore.joined(text, current) }
            if text.hasSuffix(shown) { return text.dropLast(shown.count) + current }
            if text.hasPrefix(head) { return current + text.dropFirst(head.count) }
            if shown.hasSuffix(text), current.hasPrefix(shown.dropLast(text.count)) {
                return String(current.dropFirst(shown.count - text.count))
            }
            let before = zip(current, shown).prefix { $0 == $1 }.count
            let after = zip(current.dropFirst(before).reversed(), shown.dropFirst(before).reversed())
                .prefix { $0 == $1 }.count
            guard shown.prefix(before).hasSuffix(text) else { return current }
            return text + current.dropFirst(before).dropLast(after)
        }

        func textViewDidBeginEditing(_ textView: UITextView) { focusChanged(textView) }

        func textViewDidEndEditing(_ textView: UITextView) { focusChanged(textView) }

        private func focusChanged(_ textView: UITextView) {
            Task { @MainActor in
                let isFocused = textView.isFirstResponder
                if self.parent.isFocused != isFocused { self.parent.isFocused = isFocused }
            }
        }
    }
}

final class PasteableUITextView: UITextView {
    var isPasteImageEnabled = true
    var onPasteImages: (([Data]) -> Void)?
    /// Scrolls to the last line once it is laid out.
    var showsEndNext = false

    private let placeholderLabel = UILabel()

    var placeholderText: String = "" {
        didSet {
            placeholderLabel.text = placeholderText
            setNeedsLayout()
        }
    }

    override init(frame: CGRect, textContainer: NSTextContainer?) {
        super.init(frame: frame, textContainer: textContainer)
        placeholderLabel.font = Self.composerFont()
        placeholderLabel.adjustsFontForContentSizeCategory = true
        placeholderLabel.textColor = .tertiaryLabel
        placeholderLabel.numberOfLines = 1
        placeholderLabel.lineBreakMode = .byTruncatingTail
        placeholderLabel.isUserInteractionEnabled = false
        addSubview(placeholderLabel)
        registerForTraitChanges([UITraitPreferredContentSizeCategory.self]) { (self: Self, _) in
            self.syncTypographyMetrics()
            self.setNeedsLayout()
        }
    }

    @available(*, unavailable)
    required init?(coder: NSCoder) { fatalError() }

    static func composerFont() -> UIFont {
        UIFontMetrics(forTextStyle: .body).scaledFont(
            for: .systemFont(ofSize: 17), maximumPointSize: 28
        )
    }

    func syncTypographyMetrics() {
        let targetFont = Self.composerFont()
        if font != targetFont {
            font = targetFont
        }
        let lineH = ceil(targetFont.lineHeight)
        let topPad = max(8, floor((44 - lineH) / 2))
        let bottomPad = max(8, 44 - lineH - topPad)
        let targetInset = UIEdgeInsets(top: topPad, left: 4, bottom: bottomPad, right: 4)
        if textContainerInset != targetInset {
            textContainerInset = targetInset
            invalidateIntrinsicContentSize()
        }
    }

    /// What the page has for it, over the keyboard: on its side an iPhone has less than six lines.
    var room: CGFloat = .infinity

    func maxComposerHeight(in room: CGFloat) -> CGFloat {
        let lineH = (font ?? Self.composerFont()).lineHeight
        return min(
            ceil(lineH * 6 + textContainerInset.top + textContainerInset.bottom), max(room, ComposerMetrics.target))
    }

    func updateScrollEnabledIfNeeded() {
        guard bounds.width > 1 else { return }
        let maxHeight = maxComposerHeight(in: room)
        let fitting = sizeThatFits(CGSize(width: bounds.width, height: .greatestFiniteMagnitude))
        let shouldScroll = fitting.height > maxHeight + 1
        if isScrollEnabled != shouldScroll {
            isScrollEnabled = shouldScroll
        }
    }

    override func layoutSubviews() {
        super.layoutSubviews()
        syncTypographyMetrics()
        updateScrollEnabledIfNeeded()
        if showsEndNext {
            showsEndNext = false
            if isScrollEnabled { scrollRangeToVisible(NSRange(location: text.utf16.count, length: 0)) }
        }
        placeholderLabel.font = font
        let left = textContainerInset.left + textContainer.lineFragmentPadding
        let right = textContainerInset.right + textContainer.lineFragmentPadding
        let lineHeight = ceil((font ?? Self.composerFont()).lineHeight)
        placeholderLabel.frame = CGRect(
            x: left,
            y: textContainerInset.top,
            width: max(0, bounds.width - left - right),
            height: lineHeight
        )
        updatePlaceholderVisibility()
    }

    func updatePlaceholderVisibility() {
        placeholderLabel.isHidden = !(text ?? "").isEmpty
    }

    override func canPerformAction(_ action: Selector, withSender sender: Any?) -> Bool {
        if action == #selector(paste(_:)), isPasteImageEnabled, UIPasteboard.general.hasImages {
            return true
        }
        return super.canPerformAction(action, withSender: sender)
    }

    override func paste(_ sender: Any?) {
        guard isPasteImageEnabled else {
            super.paste(sender)
            return
        }
        let imageProviders = UIPasteboard.general.itemProviders.filter {
            $0.hasItemConformingToTypeIdentifier(UTType.image.identifier)
        }
        if !imageProviders.isEmpty {
            deliverImages(from: imageProviders)
            return
        }
        super.paste(sender)
    }

    override func paste(itemProviders: [NSItemProvider]) {
        guard isPasteImageEnabled else {
            super.paste(itemProviders: itemProviders)
            return
        }
        let imageProviders = itemProviders.filter {
            $0.hasItemConformingToTypeIdentifier(UTType.image.identifier)
        }
        if !imageProviders.isEmpty {
            deliverImages(from: imageProviders)
            return
        }
        super.paste(itemProviders: itemProviders)
    }

    private func deliverImages(from providers: [NSItemProvider]) {
        Task { @MainActor [weak self] in
            var results: [Data] = []
            for provider in providers {
                if let data = await Self.loadImageData(from: provider), !data.isEmpty {
                    results.append(data)
                }
            }
            guard !results.isEmpty, let self else { return }
            UIImpactFeedbackGenerator(style: .light).impactOccurred()
            self.onPasteImages?(results)
        }
    }

    @MainActor
    private static func loadImageData(from provider: NSItemProvider) async -> Data? {
        let rawData: Data? = await withCheckedContinuation { cont in
            _ = provider.loadDataRepresentation(forTypeIdentifier: UTType.image.identifier) { data, _ in
                cont.resume(returning: data)
            }
        }
        if let rawData, !rawData.isEmpty { return rawData }
        guard provider.canLoadObject(ofClass: UIImage.self) else { return nil }
        return await withCheckedContinuation { cont in
            _ = provider.loadObject(ofClass: UIImage.self) { object, _ in
                cont.resume(returning: (object as? UIImage)?.pngData())
            }
        }
    }
}

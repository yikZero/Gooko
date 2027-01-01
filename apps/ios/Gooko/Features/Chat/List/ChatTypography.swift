import UIKit

/// Dynamic Type fonts resolved on the main thread for one `UITraitCollection`, then handed as a `Sendable` snapshot
/// to off-main Core Text layout work (sizes: `docs/design-system-ios.md` §2).
struct ChatTypography: @unchecked Sendable, Equatable {
    let contentSizeCategory: UIContentSizeCategory
    /// Markdown H1 (`.title2`, 22pt semibold).
    let heading1: UIFont
    /// Markdown H2 (`.title3`, 20pt semibold).
    let heading2: UIFont
    /// Chat prose, user bubbles, blockquotes (`.body`, 17pt).
    let body: UIFont
    /// Markdown H3 & emphasized prose (`.headline`, 17pt semibold).
    let bodySemibold: UIFont
    /// Table cells, the head, the steps and the end of a turn, notices & secondary chat text (`.subheadline`, 15pt).
    let secondary: UIFont
    /// The same with digits of one width, for a time that counts: what stands after it stays where it is.
    let secondaryDigits: UIFont
    let secondaryMedium: UIFont
    /// Markdown H4–H6 (`.subheadline` semibold, 15pt).
    let secondarySemibold: UIFont
    /// Inline code & code blocks (15pt monospaced, optically matched to 17pt prose, scaled with `.subheadline`).
    let mono: UIFont
    let codeBlock: UIFont
    /// The heading over what was answered (`.footnote`, 13pt).
    let footnote: UIFont
    let footnoteMedium: UIFont
    let footnoteSemibold: UIFont
    /// What a machine said (a provider's error), inline code in tables and in text smaller than a message, the language of a
    /// block of code (`.footnote` monospaced, 13pt).
    let footnoteMono: UIFont
    /// Compact metadata, tool card headings (`.caption1`, 12pt).
    let caption: UIFont

    static let `default` = resolve(UITraitCollection(preferredContentSizeCategory: .large))

    static func resolve(_ traits: UITraitCollection) -> ChatTypography {
        let category =
            traits.preferredContentSizeCategory == .unspecified ? .large : traits.preferredContentSizeCategory
        let title2Metrics = UIFontMetrics(forTextStyle: .title2)
        let title3Metrics = UIFontMetrics(forTextStyle: .title3)
        let headlineMetrics = UIFontMetrics(forTextStyle: .headline)
        let bodyMetrics = UIFontMetrics(forTextStyle: .body)
        let subheadlineMetrics = UIFontMetrics(forTextStyle: .subheadline)
        let footnoteMetrics = UIFontMetrics(forTextStyle: .footnote)
        let captionMetrics = UIFontMetrics(forTextStyle: .caption1)

        func scaled(_ font: UIFont, metrics: UIFontMetrics, maxPointSize: CGFloat) -> UIFont {
            metrics.scaledFont(for: font, maximumPointSize: maxPointSize, compatibleWith: traits)
        }

        let monoFont = scaled(
            .monospacedSystemFont(ofSize: 15, weight: .regular), metrics: subheadlineMetrics, maxPointSize: 24)
        return ChatTypography(
            contentSizeCategory: category,
            heading1: scaled(.systemFont(ofSize: 22, weight: .semibold), metrics: title2Metrics, maxPointSize: 32),
            heading2: scaled(.systemFont(ofSize: 20, weight: .semibold), metrics: title3Metrics, maxPointSize: 30),
            body: scaled(.systemFont(ofSize: 17), metrics: bodyMetrics, maxPointSize: 28),
            bodySemibold: scaled(
                .systemFont(ofSize: 17, weight: .semibold), metrics: headlineMetrics, maxPointSize: 28),
            secondary: scaled(.systemFont(ofSize: 15), metrics: subheadlineMetrics, maxPointSize: 24),
            secondaryDigits: scaled(
                .monospacedDigitSystemFont(ofSize: 15, weight: .regular), metrics: subheadlineMetrics, maxPointSize: 24),
            secondaryMedium: scaled(
                .systemFont(ofSize: 15, weight: .medium), metrics: subheadlineMetrics, maxPointSize: 24),
            secondarySemibold: scaled(
                .systemFont(ofSize: 15, weight: .semibold), metrics: subheadlineMetrics, maxPointSize: 24),
            mono: monoFont,
            codeBlock: monoFont,
            footnote: scaled(.systemFont(ofSize: 13), metrics: footnoteMetrics, maxPointSize: 21),
            footnoteMedium: scaled(
                .systemFont(ofSize: 13, weight: .medium), metrics: footnoteMetrics, maxPointSize: 21),
            footnoteSemibold: scaled(
                .systemFont(ofSize: 13, weight: .semibold), metrics: footnoteMetrics, maxPointSize: 21),
            footnoteMono: scaled(
                .monospacedSystemFont(ofSize: 13, weight: .regular), metrics: footnoteMetrics, maxPointSize: 21),
            caption: scaled(.systemFont(ofSize: 12), metrics: captionMetrics, maxPointSize: 19)
        )
    }

    static func == (lhs: ChatTypography, rhs: ChatTypography) -> Bool {
        lhs.contentSizeCategory == rhs.contentSizeCategory
    }
}

extension ChatTypography {
    /// How much larger than usual the person has a font: a mark beside its words grows by as much.
    func scale(_ font: KeyPath<ChatTypography, UIFont>) -> CGFloat {
        self[keyPath: font].pointSize / Self.default[keyPath: font].pointSize
    }
}

extension CGRect {
    /// Where a finger hits what is drawn lower than 44: `below` of what it lacks goes under it (half when not said), the
    /// rest above.
    func reach(below: CGFloat? = nil) -> CGRect {
        let lacks = max(0, 44 - height)
        let under = min(lacks, below ?? lacks / 2)
        return CGRect(x: minX, y: minY - (lacks - under), width: width, height: height + lacks)
    }
}

/// Before the words of a quiet line.
enum ChatLineMark {
    case dot(UIColor)
    /// The turn is at work; `isStill`: it waits for its person.
    case work(isStill: Bool)
}

extension CGFloat {
    /// On a pixel of a phone's screen: letters between two are blurred.
    var onPixel: CGFloat { (self * 3).rounded() / 3 }
}

extension ChatRowLayoutEngine.Builder {
    /// A mark before words of 15 pt, and where those begin. Its ink stands where the letters of the other lines begin, and as
    /// far from its own words whatever it is. `middle`: of the capitals of its line.
    mutating func mark(_ mark: ChatLineMark, middle: CGFloat) -> CGFloat {
        let font = palette.typography.secondary
        let scale = palette.typography.scale(\.secondary)
        // What a letter leaves free at its left.
        let x = contentLeft + (font.pointSize / 20).onPixel
        let side: CGFloat
        switch mark {
        case .dot(let color):
            side = 6 * scale
            nodes.append(
                .fill(CGRect(x: x, y: middle - side / 2, width: side, height: side), color: color, radius: side / 2))
        case .work(let isStill):
            side = ChatThinkingMarkView.gridSide * scale
            let box = ChatThinkingMarkView.boxSide * scale
            nodes.append(
                .spinner(
                    CGRect(x: x - (box - side) / 2, y: middle - box / 2, width: box, height: box), isStill: isStill))
        }
        return contentLeft + side + 6 * scale
    }

    /// One line of words with its letters on `baseline`, whatever script they are in.
    func lineNode(x: CGFloat, width: CGFloat, baseline: CGFloat, _ text: String, _ style: ChatLabelStyle) -> ChatNode {
        let label = labelNode(CGRect(x: x, y: 0, width: max(1, width), height: 0), text, style)
        guard case .text(var frame, let line) = label else { return label }
        frame.origin.y = (baseline - line.firstBaseline).onPixel
        return .text(frame, line)
    }

    /// A chevron and the room before it, beside words of a font.
    func chevronSpace(_ font: KeyPath<ChatTypography, UIFont>) -> CGFloat {
        ceil(16 * palette.typography.scale(font))
    }

    /// A chevron after words that end at `x`, in the middle of their line.
    func chevron(
        _ icon: AppIcon, after x: CGFloat, midY: CGFloat, beside font: KeyPath<ChatTypography, UIFont>,
        color: UIColor = .tertiaryLabel, size: CGFloat = 9.5, weight: UIImage.SymbolWeight = .medium
    ) -> ChatNode {
        let scale = palette.typography.scale(font)
        let side = 12 * scale
        return .symbol(
            CGRect(x: x + 4 * scale, y: midY - side / 2, width: side, height: side), name: icon, size: size * scale,
            weight: weight, color: color)
    }
}

extension ChatTextView {
    /// Exposes inline links in Core Text layouts as VoiceOver custom actions so screen-reader users can activate them.
    func updateAccessibilityLinkActions(from layout: ChatTextLayout?) {
        guard let layout, !layout.linkEntries.isEmpty else {
            accessibilityCustomActions = nil
            return
        }
        var seen = Set<URL>()
        var actions: [UIAccessibilityCustomAction] = []
        for entry in layout.linkEntries where seen.insert(entry.url).inserted {
            let url = entry.url
            let label = url.host ?? url.lastPathComponent.nilIfEmpty ?? url.absoluteString
            actions.append(
                UIAccessibilityCustomAction(name: label) { [weak self] _ in
                    self?.onLink?(url)
                    return true
                }
            )
        }
        accessibilityCustomActions = actions.isEmpty ? nil : actions
    }
}

enum ChatImageSource: Sendable, Hashable {
    case file(FileObject)
    case fs(path: String)
    case pending(path: String)

    var cacheKey: String {
        switch self {
        case .file(let f): "file:\(f.id)"
        case .fs(let path): "fs:\(path)"
        case .pending(let path): "pending:\(path)"
        }
    }

    var thumbCacheKey: String {
        switch self {
        case .file(let f): "file:\(f.id)#thumb"
        case .fs(let path): "fs:\(path)"
        case .pending(let path): "pending:\(path)"
        }
    }

    var aspectRatio: CGFloat? {
        if case .file(let f) = self { return f.aspectRatio }
        return nil
    }

    /// A long screenshot or poster, by the host's size for it or the one seen when it loaded.
    var isTall: Bool {
        let aspect = aspectRatio ?? ChatImageSizes.shared.size(for: cacheKey).map { $0.width / $0.height }
        return aspect.map(FilePreviewRules.isTall(aspect:)) ?? false
    }

    var isPending: Bool {
        if case .pending = self { return true }
        return false
    }

    static func == (lhs: ChatImageSource, rhs: ChatImageSource) -> Bool { lhs.cacheKey == rhs.cacheKey }
    func hash(into hasher: inout Hasher) { hasher.combine(cacheKey) }
}

private extension String {
    var nilIfEmpty: String? { isEmpty ? nil : self }
}

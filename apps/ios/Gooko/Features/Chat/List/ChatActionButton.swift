import UIKit

/// How a button in a row looks: `standard` for a row's own action, `primary` and `outline` for the quick replies (the
/// one the agent recommends, and the other).
enum ChatButtonStyle: Equatable {
    case standard, primary, outline
}

/// The room of a button in a row, which its layout reserves before there is a button: both sides take it from here.
enum ChatButtonMetrics {
    /// At each side of the words, and over and under them.
    static let side: CGFloat = 12
    static let above: CGFloat = 6

    static func lineHeight(_ font: UIFont) -> CGFloat { max(30, ceil(font.lineHeight) + 2 * above) }

    /// As wide as its title, and as many lines high as that takes within `maxWidth`.
    static func size(_ title: String, font: UIFont, maxWidth: CGFloat) -> CGSize {
        let line = ChatRowLayoutEngine.Builder.measureWidth(title, font: font)
        let width = min(maxWidth, max(56, line + 2 * side))
        guard line > width - 2 * side else { return CGSize(width: width, height: lineHeight(font)) }
        let words = (title as NSString).boundingRect(
            with: CGSize(width: width - 2 * side, height: .greatestFiniteMagnitude),
            options: [.usesLineFragmentOrigin, .usesFontLeading], attributes: [.font: font], context: nil)
        return CGSize(width: width, height: max(lineHeight(font), ceil(words.height) + 2 * above))
    }
}

final class ChatActionButton: UIButton {
    private var handler: (() -> Void)?

    override func point(inside point: CGPoint, with _: UIEvent?) -> Bool { bounds.reach().contains(point) }

    func configure(title: String, style: ChatButtonStyle, handler: @escaping () -> Void) {
        self.handler = handler
        let font = ChatTypography.resolve(traitCollection).secondaryMedium
        var config: UIButton.Configuration
        switch style {
        case .standard:
            config = .bordered()
        case .primary:
            // Ink, like the desktop's primary button: black in light, white in dark.
            config = .filled()
            config.baseBackgroundColor = .label
            config.baseForegroundColor = .systemBackground
        case .outline:
            config = .plain()
            config.baseForegroundColor = .label
            config.background.strokeColor = .separator
            config.background.strokeWidth = 1
        }
        config.title = title
        config.buttonSize = .small
        // The system's own room grows with the text, past what the layout has for it: the title then broke into lines
        // that were cut. A little less at the sides than the layout has, so that no rounding breaks a line.
        config.contentInsets = NSDirectionalEdgeInsets(
            top: 0, leading: ChatButtonMetrics.side - 2, bottom: 0, trailing: ChatButtonMetrics.side - 2)
        config.titleAlignment = .center
        // A capsule with one line, which keeps its corners when it has more.
        config.cornerStyle = .fixed
        config.background.cornerRadius = ChatButtonMetrics.lineHeight(font) / 2
        config.titleTextAttributesTransformer = UIConfigurationTextAttributesTransformer { attrs in
            var attrs = attrs
            attrs.font = font
            return attrs
        }
        configuration = config
        if allTargets.isEmpty {
            addTarget(self, action: #selector(tapped), for: .touchUpInside)
        }
    }

    @objc private func tapped() { handler?() }
}

import UIKit

/// Copies a block of code: an icon at the end of its head, a check once it did. The two swap with a quick fade and
/// never overlap. It is as wide and high as a finger needs, which is more than the head is high.
final class CodeCopyButton: UIControl {
    private let idle = UIImageView()
    private let done = UIImageView()
    private var copied = false

    /// The height of the head it is drawn in the middle of.
    var headHeight: CGFloat = 36 {
        didSet { if headHeight != oldValue { setNeedsLayout() } }
    }
    var markSize: CGFloat = 0 {
        didSet {
            guard markSize != oldValue else { return }
            let config = UIImage.SymbolConfiguration(pointSize: markSize - 2, weight: .medium)
            idle.image = UIImage(icon: .squareBehindSquare1, with: config)
            done.image = UIImage(icon: .checkmark1, with: config)
            setNeedsLayout()
        }
    }

    override init(frame: CGRect) {
        super.init(frame: frame)
        isAccessibilityElement = true
        accessibilityTraits = .button
        accessibilityLabel = L10n.t("chat.a11y.copyCode")
        idle.tintColor = Palette.muted
        done.tintColor = .label
        done.alpha = 0
        for mark in [idle, done] {
            mark.contentMode = .scaleAspectFit
            addSubview(mark)
        }
    }

    @available(*, unavailable)
    required init?(coder: NSCoder) { fatalError() }

    override func layoutSubviews() {
        super.layoutSubviews()
        for mark in [idle, done] {
            // Not the frame: it may be drawn smaller just now.
            mark.bounds = CGRect(x: 0, y: 0, width: markSize, height: markSize)
            mark.center = CGPoint(x: bounds.maxX - ChatCodeNode.padding - markSize / 2, y: headHeight / 2)
        }
    }

    override var isHighlighted: Bool {
        didSet {
            UIView.animate(withDuration: 0.1, delay: 0, options: [.beginFromCurrentState, .allowUserInteraction]) {
                self.alpha = self.isHighlighted ? 0.45 : 1
            }
        }
    }

    func setCopied(_ copied: Bool, animated: Bool) {
        accessibilityLabel = copied ? L10n.t("common.copied") : L10n.t("chat.a11y.copyCode")
        // Not animated, it also ends a change under way: the block is about to show other code.
        guard copied != self.copied || !animated else { return }
        self.copied = copied
        let outgoing = copied ? idle : done
        let incoming = copied ? done : idle
        let small = CGAffineTransform(scaleX: 0.88, y: 0.88)

        if !animated {
            for mark in [outgoing, incoming] {
                mark.layer.removeAllAnimations()
                mark.transform = .identity
            }
            outgoing.alpha = 0
            incoming.alpha = 1
            return
        }

        UIView.animate(
            withDuration: 0.09, delay: 0, options: [.curveEaseIn, .beginFromCurrentState, .allowUserInteraction]
        ) {
            outgoing.alpha = 0
            outgoing.transform = small
        }
        incoming.transform = small
        UIView.animate(
            withDuration: 0.2,
            delay: 0.08,
            usingSpringWithDamping: 0.82,
            initialSpringVelocity: 0.4,
            options: [.beginFromCurrentState, .allowUserInteraction]
        ) {
            incoming.alpha = 1
            incoming.transform = .identity
        }
    }
}

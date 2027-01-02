import UIKit

/// Subtle top gradient scrim so white status bar icons and floating glass buttons stay legible over bright screenshots.
final class TopGradientView: UIView {
    override class var layerClass: AnyClass { CAGradientLayer.self }

    override init(frame: CGRect) {
        super.init(frame: frame)
        guard let gradient = layer as? CAGradientLayer else { return }
        gradient.colors = [
            UIColor.black.withAlphaComponent(0.48).cgColor,
            UIColor.black.withAlphaComponent(0.16).cgColor,
            UIColor.clear.cgColor,
        ]
        gradient.locations = [0, 0.65, 1]
    }

    @available(*, unavailable)
    required init?(coder: NSCoder) { fatalError() }
}

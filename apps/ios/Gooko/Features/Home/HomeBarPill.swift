import SwiftUI
import UIKit

/// What `HomeBar` draws: the icons, the pill under the open one, and the filled icons, seen as far as the pill has come
/// over them. In UIKit, as its animations go on while the app builds a page; SwiftUI's would stand still meanwhile.
struct HomeBarPill: UIViewRepresentable {
    struct Place: Equatable {
        var x: CGFloat
        /// Glass rather than gray, and a little larger.
        var isLifted: Bool
        var moves: Moves
    }

    enum Moves: Equatable {
        case atOnce
        case withFinger
        /// To another icon: it stretches on the way.
        case across
    }

    let place: Place
    let symbols: [(outline: String, filled: String)]
    let size: CGSize
    let step: CGFloat
    /// How far it grows on each side when it is lifted.
    let lift: CGFloat

    func makeUIView(context: Context) -> PillView {
        PillView(symbols: symbols, size: size, step: step, lift: lift, place: place)
    }

    func updateUIView(_ view: PillView, context: Context) {
        view.setTextSize(UIContentSizeCategory(context.environment.dynamicTypeSize))
        view.move(to: place)
    }

    func sizeThatFits(_ proposal: ProposedViewSize, uiView: PillView, context: Context) -> CGSize? {
        CGSize(width: CGFloat(symbols.count - 1) * step + size.width, height: size.height)
    }

    final class PillView: UIView {
        private let size: CGSize
        private let lift: CGFloat
        private let gray = UIView()
        private let glass = UIVisualEffectView(effect: nil)
        private let filled = UIView()
        private let uncovered = UIView()
        private var icons: [UIImageView] = []
        private var outlines: [UIImageView] = []
        private var place: Place
        private var textSize: UIContentSizeCategory?

        init(
            symbols: [(outline: String, filled: String)], size: CGSize, step: CGFloat, lift: CGFloat, place: Place
        ) {
            self.size = size
            self.lift = lift
            self.place = place
            super.init(frame: .zero)
            isUserInteractionEnabled = false
            gray.backgroundColor = .secondarySystemFill
            glass.cornerConfiguration = .capsule()
            uncovered.backgroundColor = .black
            for view in [gray, uncovered] { view.layer.cornerRadius = size.height / 2 }
            addSubview(glass)
            addSubview(gray)
            for (index, symbol) in symbols.enumerated() {
                let frame = CGRect(origin: CGPoint(x: CGFloat(index) * step, y: 0), size: size)
                let outline = icon(symbol.outline, tint: .secondaryLabel, frame: frame)
                outlines.append(outline)
                addSubview(outline)
                filled.addSubview(icon(symbol.filled, tint: .label, frame: frame))
            }
            filled.mask = uncovered
            addSubview(filled)
            for view in pills {
                view.bounds.size = size
                view.center = center(at: place.x)
            }
            coverOutlines(at: place.x)
        }

        @available(*, unavailable)
        required init?(coder: NSCoder) { fatalError("init(coder:) has not been implemented") }

        private var pills: [UIView] { [gray, glass, uncovered] }

        override func layoutSubviews() {
            super.layoutSubviews()
            filled.frame = bounds
        }

        private func icon(_ name: String, tint: UIColor, frame: CGRect) -> UIImageView {
            let view = UIImageView(image: UIImage(systemName: name))
            view.contentMode = .center
            view.tintColor = tint
            view.frame = frame
            icons.append(view)
            return view
        }

        /// The filled icon has holes, through which the outline under it would show.
        private func coverOutlines(at x: CGFloat) {
            for outline in outlines { outline.alpha = abs(outline.frame.minX - x) < size.width / 4 ? 0 : 1 }
        }

        private func center(at x: CGFloat) -> CGPoint { CGPoint(x: x + size.width / 2, y: size.height / 2) }

        func setTextSize(_ category: UIContentSizeCategory) {
            guard category != textSize else { return }
            textSize = category
            let font = UIFont.preferredFont(
                forTextStyle: .body, compatibleWith: UITraitCollection(preferredContentSizeCategory: category))
            for icon in icons {
                icon.preferredSymbolConfiguration = .init(pointSize: font.pointSize, weight: .medium)
            }
        }

        func move(to next: Place) {
            guard next != place else { return }
            let before = place
            place = next
            if next.x != before.x { slide(to: next.x, next.moves) }
            if next.isLifted != before.isLifted { setLifted(next.isLifted, next.moves) }
        }

        private func slide(to x: CGFloat, _ moves: Moves) {
            let go = { [self] in
                for view in pills { view.center = center(at: x) }
                coverOutlines(at: x)
            }
            switch moves {
            case .atOnce:
                UIView.performWithoutAnimation(go)
            case .withFinger:
                UIView.animate(springDuration: 0.18, bounce: 0, options: Self.interruptible, animations: go)
            case .across:
                UIView.animate(springDuration: 0.3, bounce: 0.12, options: Self.interruptible, animations: go)
                UIView.animate(withDuration: 0.14, delay: 0, options: [Self.interruptible, .curveEaseOut]) { [self] in
                    for view in pills { view.bounds.size.width = size.width * 1.28 }
                }
                UIView.animate(springDuration: 0.34, bounce: 0.1, delay: 0.14, options: Self.interruptible) { [self] in
                    for view in pills { view.bounds.size.width = size.width }
                }
            }
        }

        private func setLifted(_ isLifted: Bool, _ moves: Moves) {
            let grown = CGAffineTransform(
                scaleX: 1 + 2 * lift / size.width, y: 1 + 2 * lift / size.height)
            let shape = { [self] in
                glass.effect = isLifted ? UIGlassEffect(style: .regular) : nil
                glass.transform = isLifted ? grown : .identity
                gray.transform = isLifted ? grown : .identity
            }
            let shade = { [self] in gray.alpha = isLifted ? 0 : 1 }
            guard moves != .atOnce else {
                return UIView.performWithoutAnimation {
                    shape()
                    shade()
                }
            }
            // Put down once it has come to where it goes.
            UIView.animate(
                withDuration: isLifted ? 0.16 : 0.24, delay: isLifted ? 0 : 0.22,
                options: [Self.interruptible, .curveEaseOut], animations: shape)
            guard moves == .across else {
                return UIView.animate(withDuration: 0.16, delay: 0, options: Self.interruptible, animations: shade)
            }
            // Clear on its way, also after a tap too short to have lifted it.
            let clear = CAKeyframeAnimation(keyPath: "opacity")
            clear.values = [gray.layer.presentation()?.opacity ?? 1, 0, 0, 1]
            clear.keyTimes = [0, 0.15, 0.5, 1]
            clear.duration = 0.46
            gray.layer.removeAnimation(forKey: "opacity")
            UIView.performWithoutAnimation(shade)
            gray.layer.add(clear, forKey: "opacity")
        }

        private static let interruptible: UIView.AnimationOptions = [.beginFromCurrentState, .allowUserInteraction]
    }
}

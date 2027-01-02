import SwiftUI
import UIKit

/// The icons of `HomeBar` and the pill under the open one, which is the system's own: the glass of a segmented control
/// with empty segments, so it glides, stretches and bends what is under its edge as that does. What is drawn here follows
/// it frame by frame: the gray pill it is at rest, the outlines cut where it is, the filled icons seen through it.
///
/// It finds that glass among the control's views by its class. Should a system come without it, the gray pill is simply
/// under the open icon.
///
/// After https://github.com/sunniekapar/tabs (MIT, © Sunnie Kapar), without its menus, labels and pages.
struct HomeBarLens: UIViewRepresentable {
    let symbols: [(title: String, outline: AppIcon, filled: AppIcon)]
    let selected: Int
    let pill: CGSize
    let step: CGFloat
    let iconSize: CGFloat
    /// How far around the bar a finger may be: above and below it to touch it, and on every side to stay on it.
    let touchRoom: CGFloat
    let slack: CGFloat
    /// The finger was lifted on this one, and whether it had stayed where it went down.
    let onPick: (_ index: Int, _ isTap: Bool) -> Void
    /// What a long press on one opens, if anything; made once it does.
    let menu: (_ index: Int) -> (() -> UIMenu)?

    func makeUIView(context: Context) -> LensControl { LensControl(self) }

    func updateUIView(_ control: LensControl, context: Context) {
        control.bar = self
        control.setIconSize(iconSize)
        for (view, symbol) in zip(control.large, symbols) { view.largeContentTitle = symbol.title }
        control.select(selected)
    }

    func sizeThatFits(_ proposal: ProposedViewSize, uiView: LensControl, context: Context) -> CGSize? {
        size
    }

    private var size: CGSize {
        CGSize(width: CGFloat(symbols.count - 1) * step + pill.width + 2 * inset, height: pill.height + 2 * inset)
    }

    /// The system's glass is this much smaller than its segment on every side.
    private let inset: CGFloat = 2

    final class LensControl: UISegmentedControl, UILargeContentViewerInteractionDelegate {
        var bar: HomeBarLens
        private let gray = UIView()
        /// The icons at rest: over the gray pill, and outside of it.
        private let resting = UIView()
        let outlines = UIView()
        /// The filled icons under the glass, which bends them.
        private let lifted = UIView()
        /// All but the pill: a frame around it, wide enough to cover the bar.
        private let hole = UIView()
        private var icons: [UIImageView] = []
        /// What a long press shows of each at the largest text sizes.
        fileprivate private(set) var large: [UIView] = []
        private var iconSize: CGFloat = 0
        private weak var lens: UIView?
        private weak var systemPill: UIView?
        private weak var backdrop: UIView?
        private var drawn: (glass: CGRect, flat: CGFloat)?
        private var stillFrames = 0

        init(_ bar: HomeBarLens) {
            self.bar = bar
            super.init(items: bar.symbols.map { _ in UIImage() })
            for index in bar.symbols.indices { setWidth(bar.pill.width + 2 * bar.inset, forSegmentAt: index) }
            let gap = CGSize(width: bar.step - bar.pill.width - 2 * bar.inset, height: 1)
            setDividerImage(
                UIGraphicsImageRenderer(size: gap).image { _ in }, forLeftSegmentState: .normal,
                rightSegmentState: .normal, barMetrics: .default)
            selectedSegmentTintColor = .clear
            accessibilityElementsHidden = true
            gray.backgroundColor = .secondarySystemFill
            hole.layer.borderWidth = 200
            for view in [gray, resting, lifted, hole] { view.cornerConfiguration = .capsule() }
            for view in [resting, lifted] { view.clipsToBounds = true }
            for view in [gray, resting, outlines, lifted] { view.isUserInteractionEnabled = false }
            for (index, symbol) in bar.symbols.enumerated() {
                let named = UIView(frame: segment(index))
                named.showsLargeContentViewer = true
                named.largeContentTitle = symbol.title
                named.largeContentImage = UIImage(icon: symbol.outline)
                large.append(named)
                for (row, symbol, tint) in [
                    (outlines, symbol.outline, UIColor.secondaryLabel), (lifted, symbol.filled, .label),
                    (resting, symbol.filled, .label),
                ] {
                    let icon = UIImageView(image: UIImage(icon: symbol))
                    icon.contentMode = .center
                    icon.tintColor = tint
                    icon.frame = segment(index)
                    icons.append(icon)
                    row.addSubview(icon)
                }
            }
            insertSubview(gray, at: 0)
            addSubview(outlines)
            addSubview(resting)
            // Its own way to name a segment there would show an empty one.
            traitOverrides.preferredContentSizeCategory = .large
            for interaction in interactions where interaction is UILargeContentViewerInteraction {
                removeInteraction(interaction)
            }
            addInteraction(UILargeContentViewerInteraction(delegate: self))
            isContextMenuInteractionEnabled = true
            selectedSegmentIndex = bar.selected
        }

        @available(*, unavailable)
        required init?(coder: NSCoder) { fatalError("init(coder:) has not been implemented") }

        func setIconSize(_ size: CGFloat) {
            guard size != iconSize else { return }
            iconSize = size
            for icon in icons { icon.preferredSymbolConfiguration = .init(pointSize: size, weight: .medium) }
        }

        func select(_ index: Int) {
            if press == nil, selectedSegmentIndex != index { selectedSegmentIndex = index }
        }

        /// SwiftUI rounds it up by a point, and the glass is as tall as the control.
        override var frame: CGRect {
            get { super.frame }
            set { super.frame = CGRect(origin: newValue.origin, size: bar.size) }
        }

        override var selectedSegmentIndex: Int { didSet { follow() } }

        // MARK: Drawing

        private func segment(_ index: Int) -> CGRect {
            CGRect(
                x: CGFloat(index) * bar.step, y: 0, width: bar.pill.width + 2 * bar.inset,
                height: bar.pill.height + 2 * bar.inset)
        }

        override func layoutSubviews() {
            super.layoutSubviews()
            // Its own track and dividers.
            for view in subviews where view is UIImageView { view.alpha = 0 }
            if lens == nil { lens = descendant(named: "_UILiquidLensView") }
            hangIcons()
            draw()
        }

        /// In the control's own part that has the glass in it, which is as large as the control and stays. Not in what the
        /// glass is in itself: under Reduce Motion that is the open segment, and the icons would move along with it.
        func hangIcons() {
            guard let lens,
                let ground = sequence(first: lens, next: \.superview).first(where: { $0.superview === self }),
                outlines.superview !== ground
            else { return }
            ground.insertSubview(outlines, at: 0)
            ground.descendant(named: "UISegment")?.superview?.addSubview(lifted)
        }

        private lazy var link: UIUpdateLink = {
            let link = UIUpdateLink(view: self)
            link.addAction(to: .afterCATransactionCommit) { [unowned self] link, _ in
                if draw() {
                    stillFrames = 0
                    CATransaction.flush()
                } else {
                    stillFrames += 1
                    if stillFrames > 10 { link.isEnabled = false }
                }
            }
            link.requiresContinuousUpdates = true
            link.preferredFrameRateRange = CAFrameRateRange(minimum: 80, maximum: 120, preferred: 120)
            return link
        }()

        private func follow() {
            stillFrames = 0
            link.isEnabled = true
        }

        /// Puts everything where the glass is seen now; false when it has not moved.
        @discardableResult
        private func draw() -> Bool {
            var glass = segment(max(selectedSegmentIndex, 0)).insetBy(dx: bar.inset, dy: bar.inset)
            var flat: CGFloat = 1
            if let lens, let group = lens.superview {
                let layer = lens.layer.presentation() ?? lens.layer
                let shape = layer.affineTransform()
                let size = CGSize(width: layer.bounds.width * shape.a, height: layer.bounds.height * shape.d)
                glass = group.convert(
                    CGRect(
                        x: layer.position.x + shape.tx - size.width / 2,
                        y: layer.position.y + shape.ty - size.height / 2, width: size.width, height: size.height),
                    to: self)
                // Its own pill, clear here, is as opaque as it is flat.
                if systemPill == nil {
                    systemPill = lens.subviews.first?.subviews.first { $0.backgroundColor != nil }
                }
                if let systemPill { flat = CGFloat((systemPill.layer.presentation() ?? systemPill.layer).opacity) }
                if backdrop == nil { backdrop = lens.descendant(named: "BackdropView") }
                if backdrop?.isHidden == false { backdrop?.isHidden = true }
            }
            if let drawn, drawn == (glass, flat) { return false }
            drawn = (glass, flat)
            for view in [gray, resting, lifted] {
                view.bounds = glass
                view.center = CGPoint(x: glass.midX, y: glass.midY)
            }
            // On black the glass alone would not be seen.
            gray.alpha = traitCollection.userInterfaceStyle == .dark ? max(flat, 0.5) : flat
            resting.isHidden = flat < 0.5
            // The glass cuts what is under it by itself.
            outlines.mask = flat < 0.5 ? nil : hole
            hole.frame = glass.insetBy(dx: -hole.layer.borderWidth, dy: -hole.layer.borderWidth)
            return true
        }

        // MARK: Menu

        private var menuIndex = 0

        /// None at the largest text sizes, where a long press names the icon.
        private func menu(at index: Int) -> (() -> UIMenu)? {
            UILargeContentViewerInteraction.isEnabled ? nil : bar.menu(index)
        }

        override func contextMenuInteraction(
            _ interaction: UIContextMenuInteraction, configurationForMenuAtLocation location: CGPoint
        ) -> UIContextMenuConfiguration? {
            guard let index = index(under: location), let menu = menu(at: index) else { return nil }
            menuIndex = index
            let made = menu()
            let configuration = UIContextMenuConfiguration(actionProvider: { _ in made })
            // The first is the nearest to the finger.
            configuration.preferredMenuElementOrder = .priority
            return configuration
        }

        override func contextMenuInteraction(
            _ interaction: UIContextMenuInteraction, configuration: UIContextMenuConfiguration,
            highlightPreviewForItemWithIdentifier identifier: any NSCopying
        ) -> UITargetedPreview? { menuPlace }

        override func contextMenuInteraction(
            _ interaction: UIContextMenuInteraction, configuration: UIContextMenuConfiguration,
            dismissalPreviewForItemWithIdentifier identifier: any NSCopying
        ) -> UITargetedPreview? { menuPlace }

        /// The menu stands over its icon, and nothing is lifted from the bar.
        private var menuPlace: UITargetedPreview? {
            // The bar can go while the menu is open, as when the pairing ends.
            guard window != nil else { return nil }
            let place = segment(menuIndex)
            let parameters = UIPreviewParameters()
            parameters.backgroundColor = .clear
            parameters.shadowPath = UIBezierPath()
            return UITargetedPreview(
                view: UIView(frame: place), parameters: parameters,
                target: UIPreviewTarget(container: self, center: CGPoint(x: place.midX, y: place.midY)))
        }

        // MARK: Touches

        private var press: (touch: UITouch, event: UIEvent?, downX: CGFloat, isTap: Bool)?
        /// The glass is under the finger. The system takes it along only from the open icon.
        private var isDragging = false
        private var hold: Task<Void, Error>?

        func largeContentViewerInteraction(
            _ interaction: UILargeContentViewerInteraction, itemAt point: CGPoint
        ) -> (any UILargeContentViewerItem)? {
            index(under: point).map { large[$0] }
        }

        func largeContentViewerInteraction(
            _ interaction: UILargeContentViewerInteraction, didEndOn item: (any UILargeContentViewerItem)?,
            at point: CGPoint
        ) {
            if item != nil, let index = index(under: point) { bar.onPick(index, true) }
        }

        /// The icon a finger lifted at `point` opens. Away from the bar it lets go of it, as of a button: nil.
        func index(under point: CGPoint) -> Int? {
            bounds.insetBy(dx: -bar.slack, dy: -bar.slack).contains(point) ? index(at: point.x) : nil
        }

        private func index(at x: CGFloat) -> Int {
            min(max(Int(((x - segment(0).midX) / bar.step).rounded()), 0), numberOfSegments - 1)
        }

        override func point(inside point: CGPoint, with event: UIEvent?) -> Bool {
            bounds.insetBy(dx: 0, dy: -bar.touchRoom).contains(point)
        }

        override func touchesBegan(_ touches: Set<UITouch>, with event: UIEvent?) {
            guard press == nil, let touch = touches.first else { return }
            let x = touch.location(in: self).x
            press = (touch, event, x, true)
            isDragging = index(at: x) == selectedSegmentIndex
            super.touchesBegan([touch], with: event)
            follow()
            // The glass does not come to a finger that is about to get a menu there.
            guard isDragging || menu(at: index(at: x)) == nil else { return }
            hold = Task { [weak self] in
                try await Task.sleep(for: .milliseconds(150))
                self?.grab()
            }
        }

        /// Brings the glass to a finger that stays on another icon, or slides from there.
        private func grab() {
            guard !isDragging, let press else { return }
            isDragging = true
            super.touchesCancelled([press.touch], with: press.event)
            selectedSegmentIndex = index(at: press.touch.location(in: self).x)
            super.touchesBegan([press.touch], with: press.event)
        }

        override func touchesMoved(_ touches: Set<UITouch>, with event: UIEvent?) {
            // Another finger on the bar does nothing.
            guard let press, touches.contains(press.touch) else { return }
            if abs(press.touch.location(in: self).x - press.downX) > 10 {
                self.press?.isTap = false
                grab()
            }
            super.touchesMoved([press.touch], with: event)
            follow()
        }

        override func touchesEnded(_ touches: Set<UITouch>, with event: UIEvent?) {
            guard let press, touches.contains(press.touch) else { return }
            guard let target = index(under: press.touch.location(in: self)) else {
                return touchesCancelled(touches, with: event)
            }
            release()
            super.touchesEnded([press.touch], with: event)
            select(target)
            bar.onPick(target, press.isTap)
        }

        override func touchesCancelled(_ touches: Set<UITouch>, with event: UIEvent?) {
            guard let press, touches.contains(press.touch) else { return }
            release()
            super.touchesCancelled([press.touch], with: event)
            selectedSegmentIndex = bar.selected
        }

        private func release() {
            hold?.cancel()
            press = nil
            follow()
        }
    }
}

extension UIView {
    fileprivate func descendant(named name: String) -> UIView? {
        if NSStringFromClass(type(of: self)).hasSuffix(name) { return self }
        return subviews.lazy.compactMap { $0.descendant(named: name) }.first
    }
}

// Tabs (https://github.com/sunniekapar/tabs):
//
// MIT License
//
// Copyright (c) 2026 Sunnie Kapar
//
// Permission is hereby granted, free of charge, to any person obtaining a copy
// of this software and associated documentation files (the "Software"), to deal
// in the Software without restriction, including without limitation the rights
// to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
// copies of the Software, and to permit persons to whom the Software is
// furnished to do so, subject to the following conditions:
//
// The above copyright notice and this permission notice shall be included in all
// copies or substantial portions of the Software.
//
// THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
// IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
// FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
// AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
// LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
// OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE
// SOFTWARE.

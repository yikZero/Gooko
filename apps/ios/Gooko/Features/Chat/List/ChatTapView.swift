import UIKit

/// Where a finger hits something drawn in a row (`ChatNode.tap`). It draws nothing: the row dims what shows of it.
final class ChatTapView: UIView {
    var action: (() -> Void)?
    /// What shows of it, in the row's coordinates.
    var drawn: CGRect = .zero
    /// A finger is on it, or no longer, as it has begun to move away.
    var onPress: ((_ isDown: Bool) -> Void)?
    private var isPressed = false
    private var pressedAt: CGPoint = .zero

    override init(frame: CGRect) {
        super.init(frame: frame)
        backgroundColor = .clear
        isAccessibilityElement = true
        accessibilityTraits = .button
        addGestureRecognizer(UITapGestureRecognizer(target: self, action: #selector(tapped)))
    }

    @available(*, unavailable)
    required init?(coder: NSCoder) { fatalError() }

    override func accessibilityActivate() -> Bool {
        action?()
        return true
    }

    @objc private func tapped() { action?() }

    // The list holds a touch back until it is not the start of a scroll, and takes it away once it scrolls.
    override func touchesBegan(_ touches: Set<UITouch>, with event: UIEvent?) {
        super.touchesBegan(touches, with: event)
        pressedAt = touches.first?.location(in: nil) ?? .zero
        press(true)
    }

    override func touchesMoved(_ touches: Set<UITouch>, with event: UIEvent?) {
        super.touchesMoved(touches, with: event)
        guard let at = touches.first?.location(in: nil) else { return }
        if hypot(at.x - pressedAt.x, at.y - pressedAt.y) > 10 { press(false) }
    }

    override func touchesEnded(_ touches: Set<UITouch>, with event: UIEvent?) {
        super.touchesEnded(touches, with: event)
        press(false)
    }

    override func touchesCancelled(_ touches: Set<UITouch>, with event: UIEvent?) {
        super.touchesCancelled(touches, with: event)
        press(false)
    }

    private func press(_ down: Bool) {
        guard isPressed != down else { return }
        isPressed = down
        onPress?(down)
    }
}

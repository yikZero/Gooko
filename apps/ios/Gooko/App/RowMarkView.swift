import SwiftUI

/// The one mark of a row, before a task's title or at the end of any other: a dot for what asks for the person (`AlertTone`), a spinner for work under way. As
/// wide for each, so marks down a list stand in one column. Drawn only: its row says it in words (`accessibilityValue`).
struct RowMarkView: View {
    nonisolated static let width: CGFloat = 12

    let mark: RowMark
    /// Where it stands in its width: at the end of a row its edge is the row's.
    var alignment: Alignment = .center

    var body: some View {
        ZStack {
            if let tone = mark.alert {
                AlertDot(tone: tone)
            } else if mark == .running {
                RunningSpinner()
            }
        }
        .frame(width: Self.width, alignment: alignment)
        .accessibilityHidden(true)
    }
}

/// Quiet gray spinner for work under way, small enough for the column of dots (the system's smallest is not). Drawn only:
/// the words beside it say the same.
struct RunningSpinner: UIViewRepresentable {
    nonisolated static let size: CGFloat = 11
    var color = Palette.muted

    @Environment(\.accessibilityReduceMotion) private var reduceMotion

    func makeUIView(context: Context) -> RunningSpinnerView { RunningSpinnerView() }

    func updateUIView(_ view: RunningSpinnerView, context: Context) {
        view.color = color
        // Reduce Motion: it stands still.
        view.turns = !reduceMotion
    }

    func sizeThatFits(_ proposal: ProposedViewSize, uiView: RunningSpinnerView, context: Context) -> CGSize? {
        CGSize(width: Self.size, height: Self.size)
    }
}

/// Turned by one Core Animation under a fixed key, on screen only. SwiftUI adds a new `repeatForever` to the one that
/// still runs when its state was put back without an animation, so a spinner turned faster each time its page came back.
final class RunningSpinnerView: UIView {
    private static let turnKey = "gooko.turn"
    override static var layerClass: AnyClass { CAShapeLayer.self }

    var color: UIColor = .clear {
        didSet { if color != oldValue { updateColor() } }
    }
    var turns = false {
        didSet { if turns != oldValue { updateTurning() } }
    }

    private var arc: CAShapeLayer { layer as! CAShapeLayer }

    override init(frame: CGRect) {
        super.init(frame: frame)
        isUserInteractionEnabled = false
        arc.fillColor = nil
        arc.lineWidth = 1.5
        arc.lineCap = .round
        registerForTraitChanges([UITraitUserInterfaceStyle.self, UITraitAccessibilityContrast.self]) {
            (self: RunningSpinnerView, _) in
            self.updateColor()
        }
    }

    @available(*, unavailable)
    required init?(coder: NSCoder) { fatalError() }

    override func layoutSubviews() {
        super.layoutSubviews()
        arc.path =
            UIBezierPath(
                arcCenter: CGPoint(x: bounds.midX, y: bounds.midY), radius: (bounds.width - arc.lineWidth) / 2,
                startAngle: 0, endAngle: 0.7 * 2 * .pi, clockwise: true
            ).cgPath
    }

    override func didMoveToWindow() {
        super.didMoveToWindow()
        updateTurning()
    }

    private func updateColor() {
        arc.strokeColor = color.resolvedColor(with: traitCollection).cgColor
    }

    private func updateTurning() {
        guard turns, window != nil else { return layer.removeAnimation(forKey: Self.turnKey) }
        let turn = CABasicAnimation(keyPath: "transform.rotation.z")
        turn.fromValue = 0
        turn.toValue = 2 * CGFloat.pi
        turn.duration = 1
        turn.repeatCount = .infinity
        // Counted from a whole second, so those of a list turn as one.
        turn.beginTime = layer.convertTime(CACurrentMediaTime(), from: nil).rounded(.down)
        // Kept while the app is in the background, where nothing is drawn.
        turn.isRemovedOnCompletion = false
        layer.add(turn, forKey: Self.turnKey)
    }
}

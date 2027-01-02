import UIKit

/// How a picture gets from one pose to another: the layers are at the end of the way at once, and a spring of the
/// system's is added to what they show, from as far off as they were down to nothing. Core Animation plays it outside the
/// app, so it goes on while the main thread is busy, and a layer whose end moves meanwhile is there by then.
@MainActor
enum ImageViewerTravel {
    /// Ends a little before the spring, once what is left is less than a point.
    static let duration: CFTimeInterval = 0.34
    private static let prefix = "travel "

    /// `offset`: how far `property` is from its end. `velocity`: how fast a finger let go of it, per second.
    static func add(_ property: String, to layer: CALayer, offset: CGFloat, velocity: CGFloat = 0) {
        // A spring takes its speed as a share of its way: without a way there is none to take on.
        guard abs(offset) > 0.001 else { return }
        let spring = CASpringAnimation(perceptualDuration: 0.24, bounce: 0)
        spring.keyPath = property
        spring.fromValue = offset
        spring.toValue = 0
        spring.initialVelocity = -velocity / offset
        spring.isAdditive = true
        spring.duration = duration
        // Not asked for, an iPhone with 120 Hz may show 60. Apple's range for a picture that opens to the whole screen.
        spring.preferredFrameRateRange = CAFrameRateRange(minimum: 80, maximum: 120, preferred: 120)
        layer.add(spring, forKey: prefix + property)
    }

    static func remove(from layer: CALayer) {
        for key in layer.animationKeys() ?? [] where key.hasPrefix(prefix) { layer.removeAnimation(forKey: key) }
    }
}

/// Draws the picture in a pose.
final class ImageViewerPictureView: UIView {
    private let box = UIView()
    private let picture = UIImageView()

    var image: UIImage? {
        get { picture.image }
        set { picture.image = newValue }
    }

    override init(frame: CGRect) {
        super.init(frame: frame)
        isUserInteractionEnabled = false
        clipsToBounds = true
        box.clipsToBounds = true
        box.layer.cornerCurve = .continuous
        addSubview(box)
        // It grows from its top: the rest of a tall one can come in on the way without bending it.
        picture.layer.anchorPoint = .zero
        box.addSubview(picture)
    }

    @available(*, unavailable)
    required init?(coder: NSCoder) { fatalError() }

    func show(_ pose: ImageViewerPose, isTall: Bool) {
        let frames = frames(in: pose, isTall: isTall)
        frame = frames.clip
        box.frame = frames.box
        box.layer.cornerRadius = pose.cornerRadius
        picture.frame = frames.picture
    }

    /// Each in the one around it.
    private func frames(in pose: ImageViewerPose, isTall: Bool) -> (clip: CGRect, box: CGRect, picture: CGRect) {
        var whole = pose.picture.offsetBy(dx: -pose.box.minX, dy: -pose.box.minY)
        if isTall, let size = image?.size, size.width > 0 { whole.size.height = whole.width * size.height / size.width }
        return (pose.clip, pose.box.offsetBy(dx: -pose.clip.minX, dy: -pose.clip.minY), whole)
    }

    /// Lets what is shown at `end` get there from `start`.
    func travel(from start: ImageViewerPose, to end: ImageViewerPose, velocity: CGPoint, isTall: Bool) {
        let (from, to) = (frames(in: start, isTall: isTall), frames(in: end, isTall: isTall))
        for (layer, from, to, velocity) in [
            (layer, from.clip, to.clip, CGPoint.zero), (box.layer, from.box, to.box, velocity),
        ] {
            ImageViewerTravel.add("position.x", to: layer, offset: from.midX - to.midX, velocity: velocity.x)
            ImageViewerTravel.add("position.y", to: layer, offset: from.midY - to.midY, velocity: velocity.y)
            ImageViewerTravel.add("bounds.size.width", to: layer, offset: from.width - to.width)
            ImageViewerTravel.add("bounds.size.height", to: layer, offset: from.height - to.height)
        }
        ImageViewerTravel.add("cornerRadius", to: box.layer, offset: start.cornerRadius - end.cornerRadius)
        ImageViewerTravel.add("position.x", to: picture.layer, offset: from.picture.minX - to.picture.minX)
        ImageViewerTravel.add("position.y", to: picture.layer, offset: from.picture.minY - to.picture.minY)
        ImageViewerTravel.add(
            "transform.scale", to: picture.layer, offset: from.picture.width / max(to.picture.width, 1) - 1)
    }

    func stop() {
        for layer in [layer, box.layer, picture.layer] { ImageViewerTravel.remove(from: layer) }
    }

    /// Where the screen shows it now, on its way to `pose`.
    func seen(towards pose: ImageViewerPose) -> ImageViewerPose {
        guard let clip = layer.presentation(), let box = box.layer.presentation(),
            let picture = picture.layer.presentation()
        else { return pose }
        var seen = pose
        seen.clip = clip.frame
        seen.box = box.frame.offsetBy(dx: clip.frame.minX, dy: clip.frame.minY)
        seen.picture = picture.frame.offsetBy(dx: seen.box.minX, dy: seen.box.minY)
        seen.cornerRadius = box.cornerRadius
        return seen
    }
}

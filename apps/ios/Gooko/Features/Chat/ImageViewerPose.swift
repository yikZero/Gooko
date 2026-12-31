import UIKit

/// How the picture between its page and its small one stands on screen, and what is around it. The viewer moves one pose
/// toward another for everything it does with a picture: opening, a drag, letting go of it, closing.
struct ImageViewerPose: Equatable {
    /// The whole picture. Of a tall one the height goes by the picture there is (its preview is only its top).
    var picture: CGRect
    /// The part of it that shows: all of it on its page, the box of the small one.
    var box: CGRect
    /// What shows of the place it is in: a small picture half under a bar, or half out of its row, is cut off there.
    var clip: CGRect
    var cornerRadius: CGFloat = 0
    var backdrop: CGFloat = 0
    var chrome: CGFloat = 0

    /// `picture` filling `box`, a tall one from its top.
    static func filling(_ box: CGRect, with picture: CGSize, isTall: Bool) -> CGRect {
        guard picture.width > 0, picture.height > 0 else { return box }
        let scale = max(box.width / picture.width, box.height / picture.height)
        let size = CGSize(width: picture.width * scale, height: picture.height * scale)
        return CGRect(
            x: box.midX - size.width / 2, y: isTall ? box.minY : box.midY - size.height / 2,
            width: size.width, height: size.height)
    }

    /// Under a finger that has moved by `translation`: smaller and with less behind it the farther it is.
    func dragged(by translation: CGPoint) -> ImageViewerPose {
        let progress = min(1, abs(translation.y) / 260)
        let transform = CGAffineTransform(
            translationX: box.midX + translation.x * 0.55, y: box.midY + translation.y
        )
        .scaledBy(x: 1 - progress * 0.2, y: 1 - progress * 0.2)
        .translatedBy(x: -box.midX, y: -box.midY)
        var pose = self
        pose.picture = picture.applying(transform)
        pose.box = box.applying(transform)
        pose.cornerRadius = max(cornerRadius, progress * 12)
        pose.backdrop = backdrop * (1 - progress * 0.95)
        pose.chrome = chrome * (1 - min(1, abs(translation.y) / 40))
        return pose
    }

    /// How much of the small picture at `place` shows while this comes down on it: nothing until it all but covers it,
    /// or there would be two. What of the small one lies under a bar comes up there by the end, and does not pop up.
    func presence(at place: ImageViewerPose) -> CGFloat {
        let off = max(
            abs(box.minX - place.box.minX), abs(box.maxX - place.box.maxX), abs(box.minY - place.box.minY),
            abs(box.maxY - place.box.maxY))
        return max(0, 1 - off / 16)
    }

    /// Whether a finger that lets go there closes the viewer: it moved far enough, or fast, and is not on its way back.
    static func closes(translation: CGFloat, velocity: CGFloat) -> Bool {
        let goesBack = translation * velocity < 0 && abs(velocity) > 150
        return !goesBack && (abs(translation) > 95 || abs(velocity) > 800)
    }
}

/// The way from one pose to another: a spring without overshoot, that takes on the speed of the finger. Where it goes is
/// given anew for every frame, because the place in the chat can move meanwhile (a reply comes in, the keyboard comes
/// back): the picture is there at the end wherever that is by then.
struct ImageViewerMotion {
    static let duration: CFTimeInterval = 0.34
    private static let frequency: CGFloat = 26

    let from: ImageViewerPose
    var velocity: CGPoint = .zero
    let startedAt: CFTimeInterval

    func isOver(at now: CFTimeInterval) -> Bool { now - startedAt >= Self.duration }

    func pose(at now: CFTimeInterval, toward end: ImageViewerPose) -> ImageViewerPose {
        guard !isOver(at: now) else { return end }
        let time = max(0, now - startedAt)
        let decay = exp(-Self.frequency * time)
        let left = (1 + Self.frequency * time) * decay
        let thrown = CGPoint(x: velocity.x * time * decay, y: velocity.y * time * decay)

        func mix(_ a: CGFloat, _ b: CGFloat) -> CGFloat { b + (a - b) * left }
        func mix(_ a: CGRect, _ b: CGRect) -> CGRect {
            CGRect(
                x: mix(a.minX, b.minX), y: mix(a.minY, b.minY),
                width: mix(a.width, b.width), height: mix(a.height, b.height))
        }
        return ImageViewerPose(
            picture: mix(from.picture, end.picture).offsetBy(dx: thrown.x, dy: thrown.y),
            box: mix(from.box, end.box).offsetBy(dx: thrown.x, dy: thrown.y),
            clip: mix(from.clip, end.clip),
            cornerRadius: mix(from.cornerRadius, end.cornerRadius),
            backdrop: mix(from.backdrop, end.backdrop),
            chrome: mix(from.chrome, end.chrome))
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
        box.addSubview(picture)
    }

    @available(*, unavailable)
    required init?(coder: NSCoder) { fatalError() }

    func show(_ pose: ImageViewerPose, isTall: Bool) {
        frame = pose.clip
        box.frame = pose.box.offsetBy(dx: -pose.clip.minX, dy: -pose.clip.minY)
        box.layer.cornerRadius = pose.cornerRadius
        var whole = pose.picture.offsetBy(dx: -pose.box.minX, dy: -pose.box.minY)
        if isTall, let size = image?.size, size.width > 0 { whole.size.height = whole.width * size.height / size.width }
        picture.frame = whole
    }
}

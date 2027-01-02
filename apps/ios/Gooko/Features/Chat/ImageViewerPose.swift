import UIKit

/// How the picture between its page and its small one stands on screen, and what is around it. Everything the viewer does
/// with a picture goes from one pose to another: opening, a drag, letting go of it, closing.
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

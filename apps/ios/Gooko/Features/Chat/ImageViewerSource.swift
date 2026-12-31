import SwiftUI
import UIKit

/// A small picture that opens in the full-screen viewer, and into which it closes again.
@MainActor
protocol ImageViewerSource: UIView {
    /// How much of it shows: nothing while its picture is in the viewer, all of it (1) once that is back.
    var presence: CGFloat { get set }
}

extension ImageViewerSource {
    /// Where it is on screen now, also on its way, in `target`'s coordinates, and what the bars, the edges of its row
    /// and the like leave of that. Nil when nothing of it shows.
    func place(in target: UIView) -> (box: CGRect, visible: CGRect)? {
        guard window != nil, bounds.width > 1, bounds.height > 1 else { return nil }
        let box = onScreen(in: target)
        var visible = target.bounds
        var ancestor = superview
        while let view = ancestor {
            if let scroll = view as? UIScrollView {
                // A list runs on under the bars and the composer; its insets say how far.
                let inset = scroll.adjustedContentInset
                let clear = UIEdgeInsets(top: inset.top, left: 0, bottom: inset.bottom, right: 0)
                visible = visible.intersection(scroll.onScreen(insetBy: clear, in: target))
            } else if view.clipsToBounds {
                visible = visible.intersection(view.onScreen(in: target))
            }
            ancestor = view.superview
        }
        let shown = box.intersection(visible)
        guard !shown.isNull, shown.width >= 1, shown.height >= 1 else { return nil }
        return (box, visible)
    }

    /// Brings it into view in a row that scrolls sideways. The list the row is in stays where the reader left it.
    func revealSideways() {
        var ancestor = superview
        while let view = ancestor {
            if let row = view as? UIScrollView, row.contentSize.width > row.bounds.width,
                row.contentSize.height <= row.bounds.height
            {
                row.scrollRectToVisible(convert(bounds, to: row), animated: false)
            }
            ancestor = view.superview
        }
    }
}

extension UIView {
    /// Where the screen shows it now: in the middle of an animation, not yet at its end.
    fileprivate func onScreen(insetBy insets: UIEdgeInsets = .zero, in target: UIView) -> CGRect {
        guard let from = layer.presentation(), let to = target.layer.presentation() else {
            return convert(bounds.inset(by: insets), to: target)
        }
        return from.convert(from.bounds.inset(by: insets), to: to)
    }
}

/// The small pictures of a SwiftUI view that open in the viewer, by a name of the view's choosing.
@MainActor
final class ImageViewerSources {
    private struct Entry { weak var view: ImageViewerAnchorView? }
    private var entries: [String: Entry] = [:]

    func view(_ name: String) -> (any ImageViewerSource)? {
        entries[name]?.view
    }

    fileprivate func add(_ view: ImageViewerAnchorView, as name: String) {
        entries = entries.filter { $0.value.view != nil && $0.value.view !== view }
        entries[name] = Entry(view: view)
    }
}

extension View {
    /// Lets the viewer open out of this picture and close into it (`ChatGalleryItem.place`).
    func imageViewerSource(_ name: String, in sources: ImageViewerSources, cornerRadius: CGFloat = 0) -> some View {
        modifier(ImageViewerSourceModifier(name: name, sources: sources, cornerRadius: cornerRadius))
    }
}

private struct ImageViewerSourceModifier: ViewModifier {
    let name: String
    let sources: ImageViewerSources
    let cornerRadius: CGFloat
    @State private var presence: CGFloat = 1

    func body(content: Content) -> some View {
        content
            .opacity(presence)
            .background {
                ImageViewerAnchor(name: name, sources: sources, cornerRadius: cornerRadius) { presence = $0 }
            }
    }
}

private struct ImageViewerAnchor: UIViewRepresentable {
    let name: String
    let sources: ImageViewerSources
    let cornerRadius: CGFloat
    let onPresence: (CGFloat) -> Void

    func makeUIView(context _: Context) -> ImageViewerAnchorView { ImageViewerAnchorView() }

    func updateUIView(_ view: ImageViewerAnchorView, context _: Context) {
        view.layer.cornerRadius = cornerRadius
        view.onPresence = onPresence
        sources.add(view, as: name)
    }
}

/// Stands behind a SwiftUI picture and is as large: SwiftUI's own views have no frame to ask for.
private final class ImageViewerAnchorView: UIView, ImageViewerSource {
    var onPresence: ((CGFloat) -> Void)?
    var presence: CGFloat = 1 {
        didSet { if presence != oldValue { onPresence?(presence) } }
    }

    override init(frame: CGRect) {
        super.init(frame: frame)
        isUserInteractionEnabled = false
    }

    @available(*, unavailable)
    required init?(coder: NSCoder) { fatalError() }
}

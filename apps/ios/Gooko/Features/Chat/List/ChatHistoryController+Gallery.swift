import UIKit

// Opening a picture in the full-screen viewer, with every picture in the conversation to swipe through.

extension ChatHistoryController {
    func openImage(_ source: ChatImageSource, from sourceView: ChatImageNodeView) {
        let tapped = visibleRowCells.lazy.compactMap { cell in
            cell.rowView.orderIndex(of: sourceView).map { (cell.rowView.currentRowId, $0) }
        }.first
        var items: [ChatGalleryItem] = []
        var opened: Int?
        for row in rows {
            guard let layout = displayed[row.id] else { continue }
            for (index, node) in layout.images.enumerated() where node.video == nil && !node.source.isPending {
                // By row and order, so that of one picture shown twice the copy that was tapped opens.
                if let tapped, tapped == (row.id, index) { opened = items.count }
                items.append(
                    ChatGalleryItem(source: node.source) { [weak self] in self?.imageNodeView(rowId: row.id, at: index)
                    })
            }
        }
        if opened == nil { opened = items.firstIndex { $0.source == source } }
        if let opened {
            items[opened].preview = sourceView.currentImage
        } else {
            items = [
                ChatGalleryItem(source: source, preview: sourceView.currentImage) { [weak sourceView] in sourceView }
            ]
        }
        ChatImageViewerController.present(items, at: opened ?? 0, appState: appState)
    }

    private var visibleRowCells: [ChatRowCell] { collectionView.visibleCells.compactMap { $0 as? ChatRowCell } }

    private func imageNodeView(rowId: String, at index: Int) -> ChatImageNodeView? {
        visibleRowCells.first { $0.rowView.currentRowId == rowId }?.rowView.imageNode(atOrderIndex: index)
    }

    func topMostPresenter() -> UIViewController {
        view.window?.topPresenter ?? self
    }
}

extension ChatRowLayout {
    /// Its pictures and videos in the order of `ChatRowView.imageNode(atOrderIndex:)`.
    fileprivate var images: [ChatImageNode] {
        nodes.flatMap { node -> [ChatImageNode] in
            switch node {
            case .image(_, let image): [image]
            case .imageStrip(_, let images, _): images
            default: []
            }
        }
    }
}

extension UIWindow {
    /// The window the person is looking at, for SwiftUI, which has none at hand.
    static var current: UIWindow? {
        let scenes = UIApplication.shared.connectedScenes.compactMap { $0 as? UIWindowScene }
        return (scenes.first { $0.activationState == .foregroundActive } ?? scenes.first)?.keyWindow
    }

    /// The controller on top of everything shown in this window: the one to present from.
    var topPresenter: UIViewController? {
        var top = rootViewController
        while let presented = top?.presentedViewController, !presented.isBeingDismissed { top = presented }
        return top
    }
}

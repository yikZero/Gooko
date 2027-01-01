import Photos
import SwiftUI
import UIKit

/// The whole photo library, the newest first, for a person who lets the app see it. A collection view: it keeps a screen
/// of pictures however far one scrolls, and pulls the sheet up before it scrolls itself.
struct PhotoGrid: UIViewRepresentable {
    @Binding var selection: PhotoSelection
    /// What stands over the pictures at the bottom: the last row can be scrolled out from under it.
    let bottomRoom: CGFloat

    func makeCoordinator() -> Coordinator { Coordinator(self) }

    func makeUIView(context: Context) -> UICollectionView {
        let layout = PhotoGridLayout()
        let view = UICollectionView(frame: .zero, collectionViewLayout: layout)
        view.backgroundColor = .clear
        view.alwaysBounceVertical = true
        view.contentInsetAdjustmentBehavior = .always
        view.register(PhotoCell.self, forCellWithReuseIdentifier: PhotoCell.id)
        view.dataSource = context.coordinator
        view.delegate = context.coordinator
        context.coordinator.view = view
        context.coordinator.load()
        return view
    }

    func updateUIView(_ view: UICollectionView, context: Context) {
        context.coordinator.parent = self
        view.contentInset.bottom = bottomRoom
        context.coordinator.showSelection()
    }

    static func dismantleUIView(_: UICollectionView, coordinator: Coordinator) {
        coordinator.stop()
    }

    @MainActor
    final class Coordinator: NSObject, UICollectionViewDataSource, UICollectionViewDelegate,
        PHPhotoLibraryChangeObserver
    {
        var parent: PhotoGrid
        weak var view: UICollectionView?
        private var photos: PHFetchResult<PHAsset>?
        /// The library changed while it was being read: what was read may be from before.
        private var isOutdated = false

        init(_ parent: PhotoGrid) { self.parent = parent }

        func load() {
            PHPhotoLibrary.shared().register(self)
            Task {
                await read()
                if isOutdated { await read() }
            }
        }

        private func read() async {
            photos = await PhotoLibrary.all()
            view?.reloadData()
            showEmpty()
        }

        func stop() {
            PHPhotoLibrary.shared().unregisterChangeObserver(self)
        }

        /// A screenshot taken a moment ago is saved only once its preview in the corner is gone: it comes in here.
        nonisolated func photoLibraryDidChange(_ change: PHChange) {
            nonisolated(unsafe) let change = change
            DispatchQueue.main.async {
                MainActor.assumeIsolated { self.apply(change) }
            }
        }

        private func showEmpty() {
            var empty = UIContentUnavailableConfiguration.empty()
            empty.image = UIImage(icon: .images)
            empty.text = L10n.t("attach.empty")
            view?.backgroundView = photos?.count == 0 ? UIContentUnavailableView(configuration: empty) : nil
        }

        private func apply(_ change: PHChange) {
            guard let photos else {
                isOutdated = true
                return
            }
            guard let view, let details = change.changeDetails(for: photos) else { return }
            defer { showEmpty() }
            let after = details.fetchResultAfterChanges
            guard details.hasIncrementalChanges, !details.hasMoves else {
                self.photos = after
                return view.reloadData()
            }
            let gone = details.removedIndexes ?? []
            let new = details.insertedIndexes ?? []
            view.performBatchUpdates {
                self.photos = after
                view.deleteItems(at: gone.map { IndexPath(item: $0, section: 0) })
                view.insertItems(at: new.map { IndexPath(item: $0, section: 0) })
            }
            view.reconfigureItems(at: (details.changedIndexes ?? []).map { IndexPath(item: $0, section: 0) })
        }

        func showSelection() {
            guard let view else { return }
            for case let cell as PhotoCell in view.visibleCells { show(cell) }
        }

        private func show(_ cell: PhotoCell) {
            guard let asset = cell.asset else { return }
            let number = parent.selection.number(for: asset.localIdentifier)
            cell.show(number: number, of: parent.selection.entries.count, canChoose: !parent.selection.full)
        }

        func collectionView(_: UICollectionView, numberOfItemsInSection _: Int) -> Int { photos?.count ?? 0 }

        func collectionView(_ view: UICollectionView, cellForItemAt path: IndexPath) -> UICollectionViewCell {
            let cell = view.dequeueReusableCell(withReuseIdentifier: PhotoCell.id, for: path)
            if let cell = cell as? PhotoCell, let asset = photos?.object(at: path.item) {
                cell.load(asset, pixels: pixels(in: view))
                UIView.performWithoutAnimation { show(cell) }
            }
            return cell
        }

        func collectionView(_ view: UICollectionView, didSelectItemAt path: IndexPath) {
            view.deselectItem(at: path, animated: false)
            guard let cell = view.cellForItem(at: path) as? PhotoCell, let asset = cell.asset else { return }
            guard !parent.selection.full || parent.selection.number(for: asset.localIdentifier) != nil else {
                return UINotificationFeedbackGenerator().notificationOccurred(.error)
            }
            parent.selection.toggle(asset, preview: cell.picture)
        }

        private func pixels(in view: UICollectionView) -> CGFloat {
            let side = (view.collectionViewLayout as? PhotoGridLayout)?.itemSize.width ?? 0
            return side * max(1, view.traitCollection.displayScale)
        }
    }
}

/// Square pictures from edge to edge, three in a row on an upright iPhone and more where there is more width.
final class PhotoGridLayout: UICollectionViewFlowLayout {
    static let gap: CGFloat = 2

    static func columns(in width: CGFloat) -> Int { max(3, Int(width / 140)) }

    override func prepare() {
        if let view = collectionView {
            let width = view.bounds.width - view.safeAreaInsets.left - view.safeAreaInsets.right
            let columns = CGFloat(Self.columns(in: width))
            let scale = max(1, view.traitCollection.displayScale)
            let side = max(1, floor((width - (columns - 1) * Self.gap) / columns * scale) / scale)
            itemSize = CGSize(width: side, height: side)
            minimumInteritemSpacing = Self.gap
            minimumLineSpacing = Self.gap
        }
        super.prepare()
    }

    override func shouldInvalidateLayout(forBoundsChange bounds: CGRect) -> Bool {
        bounds.width != collectionView?.bounds.width
    }
}

final class PhotoCell: UICollectionViewCell {
    static let id = "photo"
    private static let options: PHImageRequestOptions = {
        let options = PHImageRequestOptions()
        options.isNetworkAccessAllowed = true
        options.resizeMode = .fast
        return options
    }()

    private(set) var asset: PHAsset?
    private let image = UIImageView()
    /// The picture again, upside down above itself: in the first row the photos run on under the sheet's bar this way, and
    /// are all to be seen below it.
    private let mirror = UIImageView()
    private var isFirstRow = false
    private let edge = UIView()
    private let veil = UIView()
    private let badge = UILabel()
    private let length = UILabel()
    private var request: PHImageRequestID?

    var picture: UIImage? {
        get { image.image }
        set {
            image.image = newValue
            mirror.image = newValue
        }
    }

    override init(frame: CGRect) {
        super.init(frame: frame)
        contentView.backgroundColor = .tertiarySystemFill
        for view in [image, mirror] {
            view.contentMode = .scaleAspectFill
            view.clipsToBounds = true
        }
        mirror.transform = CGAffineTransform(scaleX: 1, y: -1)
        veil.backgroundColor = UIColor.black.withAlphaComponent(0.28)
        badge.textAlignment = .center
        badge.font = UIFontMetrics(forTextStyle: .caption1).scaledFont(
            for: .monospacedDigitSystemFont(ofSize: 13, weight: .semibold), maximumPointSize: 17)
        badge.adjustsFontSizeToFitWidth = true
        badge.textColor = ChatPalette.composerActionIcon
        badge.backgroundColor = ChatPalette.composerActionFill
        badge.layer.borderWidth = 2
        badge.clipsToBounds = true
        length.font = UIFontMetrics(forTextStyle: .caption1).scaledFont(
            for: .monospacedDigitSystemFont(ofSize: 12, weight: .semibold), maximumPointSize: 17)
        length.textColor = .white
        length.layer.shadowColor = UIColor.black.cgColor
        length.layer.shadowOpacity = 0.6
        length.layer.shadowRadius = 2
        length.layer.shadowOffset = .zero
        // A white screenshot would run into the next one and into the sheet.
        edge.layer.borderWidth = 0.5
        edge.isUserInteractionEnabled = false
        for view in [image, mirror, edge, veil, length, badge] { contentView.addSubview(view) }
        veil.alpha = 0
        badge.alpha = 0
        badge.adjustsFontForContentSizeCategory = true
        length.adjustsFontForContentSizeCategory = true
        isAccessibilityElement = true
        registerForTraitChanges([UITraitUserInterfaceStyle.self, UITraitPreferredContentSizeCategory.self]) {
            (cell: PhotoCell, _) in cell.setNeedsLayout()
        }
    }

    @available(*, unavailable)
    required init?(coder _: NSCoder) { fatalError("made in code") }

    override func layoutSubviews() {
        super.layoutSubviews()
        image.frame = contentView.bounds
        mirror.isHidden = !isFirstRow
        mirror.bounds = contentView.bounds
        mirror.center = CGPoint(x: bounds.midX, y: bounds.height * (isFirstRow ? -0.5 : 0.5))
        let whole = contentView.bounds.union(mirror.frame)
        edge.frame = whole
        edge.layer.borderColor = UIColor.label.withAlphaComponent(0.12).resolvedColor(with: traitCollection).cgColor
        veil.frame = whole
        let size = max(24, ceil(badge.font.lineHeight) + 8)
        badge.bounds.size = CGSize(width: size, height: size)
        badge.center = CGPoint(x: bounds.width - 6 - size / 2, y: 6 + size / 2)
        badge.layer.cornerRadius = size / 2
        badge.layer.borderColor = UIColor.white.cgColor
        let text = length.sizeThatFits(bounds.size)
        length.frame = CGRect(
            x: bounds.width - 6 - text.width, y: bounds.height - 5 - text.height, width: text.width, height: text.height
        )
    }

    override func apply(_ attributes: UICollectionViewLayoutAttributes) {
        super.apply(attributes)
        isFirstRow = attributes.frame.minY <= 0
        setNeedsLayout()
    }

    override func prepareForReuse() {
        super.prepareForReuse()
        cancel()
        picture = nil
        asset = nil
    }

    private func cancel() {
        if let request { PHImageManager.default().cancelImageRequest(request) }
        request = nil
    }

    func load(_ asset: PHAsset, pixels: CGFloat) {
        cancel()
        self.asset = asset
        let isVideo = asset.mediaType == .video
        length.text =
            isVideo ? Duration.seconds(asset.duration.rounded()).formatted(.time(pattern: .minuteSecond)) : nil
        accessibilityLabel = [L10n.t(isVideo ? "attach.video" : "attach.photo"), asset.creationDate?.formatted()]
            .compactMap { $0 }.joined(separator: ", ")
        // Only for cells there are: a manager told to prepare what comes next keeps all it has prepared, a gigabyte after a
        // dozen screens, and the collection view asks for the next rows ahead by itself.
        request = PHImageManager.default().requestImage(
            for: asset, targetSize: CGSize(width: pixels, height: pixels), contentMode: .aspectFill,
            options: Self.options
        ) { [weak self, id = asset.localIdentifier] picture, _ in
            // What Photos has at hand comes within this call and is in the cell's first frame; the rest mostly, but not
            // always, on the main thread.
            if Thread.isMainThread {
                MainActor.assumeIsolated { self?.show(picture, of: id) }
            } else {
                DispatchQueue.main.async { self?.show(picture, of: id) }
            }
        }
        setNeedsLayout()
    }

    private func show(_ picture: UIImage?, of id: String) {
        if let picture, asset?.localIdentifier == id { self.picture = picture }
    }

    func show(number: Int?, of count: Int, canChoose: Bool) {
        let isChosen = number != nil
        if let number { badge.text = String(number) }
        accessibilityValue = number.map { L10n.t("attach.selected", $0, count) }
        accessibilityTraits = isChosen ? [.button, .selected] : canChoose ? .button : [.button, .notEnabled]
        let wasChosen = badge.alpha == 1
        let change = {
            self.veil.alpha = isChosen ? 1 : 0
            self.badge.alpha = isChosen ? 1 : 0
            for view in [self.image, self.mirror] { view.alpha = isChosen || canChoose ? 1 : 0.4 }
        }
        guard wasChosen != isChosen, UIView.areAnimationsEnabled, window != nil else { return change() }
        if isChosen, !UIAccessibility.isReduceMotionEnabled {
            badge.transform = CGAffineTransform(scaleX: 0.6, y: 0.6)
        }
        UIView.animate(withDuration: 0.25, delay: 0, usingSpringWithDamping: 0.7, initialSpringVelocity: 0) {
            change()
            self.badge.transform = .identity
        }
    }

    override var isHighlighted: Bool {
        didSet { contentView.alpha = isHighlighted ? 0.6 : 1 }
    }
}

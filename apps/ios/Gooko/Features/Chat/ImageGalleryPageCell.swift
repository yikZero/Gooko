import UIKit

/// One zoomable, lazily HD-upgraded page inside `ChatImageViewerController`'s horizontal pager.
@MainActor
final class ImageGalleryPageCell: UICollectionViewCell, UIScrollViewDelegate, UIGestureRecognizerDelegate {
    static let reuseId = "ImageGalleryPageCell"

    private let zoomScrollView = UIScrollView()
    private let imageView = ImageViewerPagePicture()
    private let spinner = UIActivityIndicatorView(style: .large)
    private let failureStack = FailureStackView()

    private weak var appState: AppState?
    private var source: ChatImageSource?
    private var horizontalInset: CGFloat = 10
    private var loadTask: Task<Void, Never>?
    private var onClose: (() -> Void)?
    private var onPinchedAway: ((CGRect) -> Void)?
    private var onZoomedChange: ((Bool) -> Void)?
    /// Whether the pager beside this page is at rest, asked when a finger lands.
    private var pagerIsStill: () -> Bool = { true }
    private var onImageReady: ((UIImage) -> Void)?
    /// Whether the picture is on this page, and not on its way or under a finger.
    private var pictureRests: () -> Bool = { true }
    private var waitingImage: UIImage?
    /// Whether this is the page on screen, and nothing on its way.
    private var isStill: () -> Bool = { false }
    private lazy var text = ImageViewerText(imageView: imageView) { [weak self] in self?.readText() }
    /// How far over the bottom of the page the counter of the pictures reaches; the system's buttons stay clear of it.
    private var counterTop: () -> CGFloat = { 0 }
    private let doubleTap = UITapGestureRecognizer()
    /// Does nothing itself: a finger held on the picture, to select words say, is no tap when it is lifted, nor one of two.
    private let hold = UILongPressGestureRecognizer()
    /// Where in the window two fingers have the picture, and how large.
    private var pinched: (frame: CGRect, scale: CGFloat)?
    private var isZoomed = false
    /// When the picture last moved under a finger or by its own momentum.
    private var lastMovedAt: CFTimeInterval = 0

    private(set) var currentImage: UIImage?

    /// A long screenshot or poster: as wide as the page, read by scrolling from its top.
    private(set) var isTall = false
    /// Not yet scrolled or zoomed: kept at its top while its size is still being settled.
    private var isAtOpening = true

    var isAtMinimumZoom: Bool {
        zoomScrollView.zoomScale <= zoomScrollView.minimumZoomScale + 0.01
    }

    /// The viewer shows the picture itself, on its way or under a finger. The page still takes what fingers do.
    var hidesPicture = false {
        didSet {
            imageView.alpha = hidesPicture ? 0 : 1
            updateTextButtons()
        }
    }

    override init(frame: CGRect) {
        super.init(frame: frame)
        backgroundColor = .clear
        contentView.backgroundColor = .clear

        zoomScrollView.delegate = self
        zoomScrollView.minimumZoomScale = 1
        zoomScrollView.maximumZoomScale = 5
        zoomScrollView.showsVerticalScrollIndicator = false
        zoomScrollView.showsHorizontalScrollIndicator = false
        zoomScrollView.indicatorStyle = .white
        zoomScrollView.contentInsetAdjustmentBehavior = .never
        zoomScrollView.backgroundColor = .clear
        contentView.addSubview(zoomScrollView)

        zoomScrollView.addSubview(imageView)

        doubleTap.addTarget(self, action: #selector(handleDoubleTap(_:)))
        doubleTap.numberOfTapsRequired = 2
        doubleTap.delegate = self
        zoomScrollView.addGestureRecognizer(doubleTap)

        let singleTap = UITapGestureRecognizer(target: self, action: #selector(handleSingleTap))
        singleTap.require(toFail: doubleTap)
        // Of a tap it fails as the finger is lifted, so that is not kept waiting.
        singleTap.require(toFail: hold)
        doubleTap.require(toFail: hold)
        singleTap.delegate = self
        zoomScrollView.addGestureRecognizer(singleTap)

        // A tap may drift further than the 10 points a hold is given by itself.
        hold.allowableMovement = .greatestFiniteMagnitude
        hold.cancelsTouchesInView = false
        hold.delegate = self
        zoomScrollView.addGestureRecognizer(hold)

        zoomScrollView.pinchGestureRecognizer?.addTarget(self, action: #selector(handlePinch(_:)))

        spinner.color = .white
        spinner.hidesWhenStopped = true
        contentView.addSubview(spinner)

        configureFailureView()
    }

    @available(*, unavailable)
    required init?(coder: NSCoder) { fatalError() }

    override func prepareForReuse() {
        super.prepareForReuse()
        loadTask?.cancel()
        loadTask = nil
        source = nil
        currentImage = nil
        waitingImage = nil
        text.forget()
        imageView.image = nil
        hidesPicture = false
        zoomScrollView.zoomScale = 1
        spinner.stopAnimating()
        failureStack.isHidden = true
    }

    override func didMoveToWindow() {
        super.didMoveToWindow()
        // The safe area is known from here on.
        setNeedsLayout()
    }

    override func layoutSubviews() {
        super.layoutSubviews()
        let viewport = contentView.bounds.insetBy(dx: horizontalInset, dy: 0)
        let sizeChanged = zoomScrollView.bounds.size != viewport.size
        zoomScrollView.frame = viewport
        spinner.center = CGPoint(x: viewport.midX, y: viewport.midY)
        failureStack.center = CGPoint(x: viewport.midX, y: viewport.midY)
        if sizeChanged && !isAtMinimumZoom {
            zoomScrollView.zoomScale = zoomScrollView.minimumZoomScale
        }
        if sizeChanged || isAtMinimumZoom {
            layoutRestImage()
        }
    }

    func configure(
        appState: AppState,
        source: ChatImageSource,
        initialImage: UIImage?,
        isWhole: Bool,
        horizontalInset: CGFloat,
        textReader: @escaping ImageViewerText.Reader,
        pagerIsStill: @escaping () -> Bool,
        pictureRests: @escaping () -> Bool,
        isStill: @escaping () -> Bool,
        counterTop: @escaping () -> CGFloat,
        onClose: @escaping () -> Void,
        onPinchedAway: @escaping (CGRect) -> Void,
        onZoomedChange: @escaping (Bool) -> Void,
        onImageReady: @escaping (UIImage) -> Void
    ) {
        stopLoading()
        text.forget()
        text.reader = textReader
        self.appState = appState
        self.source = source
        self.horizontalInset = horizontalInset
        self.pagerIsStill = pagerIsStill
        self.pictureRests = pictureRests
        self.isStill = isStill
        self.counterTop = counterTop
        self.onClose = onClose
        self.onPinchedAway = onPinchedAway
        self.onZoomedChange = onZoomedChange
        self.isZoomed = false
        self.onImageReady = onImageReady
        self.pinched = nil
        self.isTall = source.isTall || (isWhole && initialImage.map(Self.isTall) == true)
        self.isAtOpening = true
        self.zoomScrollView.showsVerticalScrollIndicator = isTall
        self.currentImage = initialImage
        self.imageView.image = initialImage
        self.zoomScrollView.zoomScale = 1
        self.failureStack.isHidden = true

        setNeedsLayout()
        layoutIfNeeded()
        layoutRestImage()

        spinner.stopAnimating()
        // Decoded while the page beside it was open: not a second time.
        if !isWhole { startLoad() }
    }

    private static func isTall(_ image: UIImage) -> Bool {
        FilePreviewRules.isTall(aspect: image.size.width / image.size.height)
    }

    func resetZoom() {
        if !isAtMinimumZoom {
            zoomScrollView.setZoomScale(zoomScrollView.minimumZoomScale, animated: false)
            layoutRestImage()
        }
    }

    func imageFrame(in targetView: UIView) -> CGRect {
        zoomScrollView.convert(imageView.frame, to: targetView)
    }

    /// Whether a drag moving by `dy` (down is positive) has more of a tall picture to show.
    func scrolls(toward dy: CGFloat) -> Bool {
        guard isTall else { return false }
        let offset = zoomScrollView.contentOffset.y
        let insets = zoomScrollView.contentInset
        if dy > 0 { return offset > 1 - insets.top }
        return offset + zoomScrollView.bounds.height < zoomScrollView.contentSize.height + insets.bottom - 1
    }

    func owns(_ gesture: UIGestureRecognizer) -> Bool { gesture === zoomScrollView.panGestureRecognizer }

    /// The viewer closes: nothing new comes in any more.
    func stopLoading() {
        loadTask?.cancel()
        loadTask = nil
    }

    /// The pages turned away from this one, or the viewer closes.
    func stopReading() { text.stop() }

    /// Out of sight.
    func forgetText() { text.forget() }

    /// The picture came to rest, scrolled and zoomed as it is, or its file is in: its words can be read, or shown.
    func readText() {
        let size = imageView.bounds.size
        guard isStill(), !isMoving, loadTask == nil, waitingImage == nil, size.width > 0, size.height > 0 else {
            return
        }
        let seen = imageView.convert(zoomScrollView.bounds, from: zoomScrollView)
        let shares = CGRect(
            x: seen.minX / size.width, y: seen.minY / size.height, width: seen.width / size.width,
            height: seen.height / size.height)
        let visible = shares.intersection(CGRect(x: 0, y: 0, width: 1, height: 1))
        guard !visible.isEmpty else { return }
        updateTextButtons()
        text.rest(showing: visible) { [weak self] in self.map { $0.isStill() && !$0.isMoving } ?? false }
    }

    /// The phone was turned, and a long picture shows another part. Words that stayed would have the system's button where
    /// it was before (iOS 27.2).
    func turned() {
        text.forget()
        readText()
    }

    private var isMoving: Bool {
        zoomScrollView.isDragging || zoomScrollView.isDecelerating || zoomScrollView.isZooming
            || zoomScrollView.isZoomBouncing
    }

    private func updateTextButtons() {
        text.hidesButtons = hidesPicture || !isAtMinimumZoom
        let free = max(0, contentView.bounds.maxY - zoomScrollView.convert(imageView.frame, to: contentView).maxY)
        // Of the safe area the system takes care itself.
        let safe = max(0, (window?.safeAreaInsets.bottom ?? 0) - free)
        text.bottomInset = max(ImageViewerText.buttonMargin, counterTop() - free - safe)
    }

    private func startLoad() {
        stopLoading()
        failureStack.isHidden = true
        guard let source, let appState else { return }
        if currentImage == nil {
            spinner.startAnimating()
        }
        let targetKey = source.cacheKey
        loadTask = Task { [weak self] in
            let image = await ChatImageViewerController.loadFullResolution(source: source, appState: appState)
            guard !Task.isCancelled, let self, self.source?.cacheKey == targetKey else { return }
            self.loadTask = nil
            self.spinner.stopAnimating()
            guard let image else {
                if self.currentImage == nil { self.failureStack.isHidden = false }
                // What there is of it has words too.
                return self.readText()
            }
            // The same picture, only sharper, can wait: a large one that comes in on the way costs a frame of it.
            if !self.pictureRests(), !self.isReshaped(by: image) {
                self.waitingImage = image
            } else {
                self.take(image)
                self.readText()
            }
        }
    }

    /// The picture is on the page, and not on its way or under a finger any more.
    func takeWaitingImage() {
        guard let image = waitingImage else { return }
        waitingImage = nil
        take(image)
    }

    private func take(_ image: UIImage) {
        let hadImage = currentImage != nil
        let reshaped = isReshaped(by: image)
        isTall = isTall || Self.isTall(image)
        currentImage = image
        text.forget()
        if !hadImage, !UIAccessibility.isReduceMotionEnabled {
            UIView.transition(
                with: imageView, duration: 0.18, options: [.transitionCrossDissolve, .allowUserInteraction]
            ) {
                self.imageView.image = image
            }
            layoutRestImage()
        } else {
            imageView.image = image
            if reshaped {
                zoomScrollView.zoomScale = 1
                layoutRestImage()
            }
        }
        onImageReady?(image)
    }

    /// A tall picture's preview is only its top: the whole one is laid out anew.
    private func isReshaped(by image: UIImage) -> Bool {
        let shape = currentImage.map { $0.size.width / $0.size.height } ?? 0
        return abs(shape - image.size.width / image.size.height) > 0.01
    }

    private func configureFailureView() {
        let icon = UIImageView(
            image: UIImage(
                icon: .imageAlert,
                with: UIImage.SymbolConfiguration(pointSize: 32, weight: .regular)))
        icon.tintColor = .white.withAlphaComponent(0.85)

        let label = UILabel()
        label.text = L10n.t("media.loadFailed")
        label.font = .preferredFont(forTextStyle: .subheadline)
        label.textColor = .white.withAlphaComponent(0.9)

        let retry = UIButton(type: .system)
        var config = UIButton.Configuration.glass()
        config.title = L10n.t("common.retry")
        config.baseForegroundColor = .white
        config.cornerStyle = .capsule
        retry.configuration = config
        retry.addTarget(self, action: #selector(retryTapped), for: .touchUpInside)

        failureStack.axis = .vertical
        failureStack.alignment = .center
        failureStack.spacing = 12
        [icon, label, retry].forEach(failureStack.addArrangedSubview)
        failureStack.bounds.size = CGSize(width: 200, height: 130)
        failureStack.isHidden = true
        contentView.addSubview(failureStack)
    }

    private func layoutRestImage() {
        let layout = ImageViewerLayout(
            page: zoomScrollView.bounds.size, safeArea: window?.safeAreaInsets ?? .zero, isTall: isTall)
        let size = layout.size(of: currentImage?.size ?? .zero)
        imageView.frame = CGRect(origin: .zero, size: size)
        zoomScrollView.contentSize = size
        zoomScrollView.contentInset = layout.insets
        centerImage()
        updateTextButtons()
        if isAtOpening { zoomScrollView.contentOffset = CGPoint(x: 0, y: -layout.insets.top) }
    }

    private func centerImage() {
        let x = max((zoomScrollView.bounds.width - zoomScrollView.contentSize.width) / 2, 0)
        let y = isTall ? 0 : max((zoomScrollView.bounds.height - zoomScrollView.contentSize.height) / 2, 0)
        imageView.center = CGPoint(
            x: zoomScrollView.contentSize.width / 2 + x,
            y: zoomScrollView.contentSize.height / 2 + y
        )
    }

    func scrollViewWillBeginDragging(_: UIScrollView) {
        isAtOpening = false
    }

    func scrollViewWillBeginZooming(_: UIScrollView, with _: UIView?) {
        isAtOpening = false
    }

    func viewForZooming(in _: UIScrollView) -> UIView? {
        imageView
    }

    func scrollViewDidScroll(_ scrollView: UIScrollView) {
        if scrollView.isTracking || scrollView.isDecelerating { lastMovedAt = CACurrentMediaTime() }
    }

    func scrollViewDidZoom(_: UIScrollView) {
        lastMovedAt = CACurrentMediaTime()
        centerImage()
        if isZoomed == isAtMinimumZoom {
            isZoomed.toggle()
            onZoomedChange?(isZoomed)
            updateTextButtons()
        }
    }

    func scrollViewDidEndZooming(_: UIScrollView, with _: UIView?, atScale _: CGFloat) { readText() }

    func scrollViewDidEndDragging(_: UIScrollView, willDecelerate decelerate: Bool) {
        if !decelerate { readText() }
    }

    func scrollViewDidEndDecelerating(_: UIScrollView) { readText() }

    /// VoiceOver scrolls this way.
    func scrollViewDidEndScrollingAnimation(_: UIScrollView) { readText() }

    func scrollViewDidScrollToTop(_: UIScrollView) { readText() }

    /// Let go of while small, the picture leaves from there. Asked of the gesture: the scroll view says that the zoom is
    /// over only once it has sprung back to a whole page.
    @objc private func handlePinch(_ gesture: UIPinchGestureRecognizer) {
        switch gesture.state {
        case .began, .changed:
            pinched = (zoomScrollView.convert(imageView.frame, to: nil), zoomScrollView.zoomScale)
        case .ended:
            if let pinched, pinched.scale < 0.78 { onPinchedAway?(pinched.frame) }
            pinched = nil
        default:
            pinched = nil
        }
    }

    /// A finger that lands on a moving picture stops it, and closes nothing. One on a button of the system's, or on words
    /// that stand out, is for these.
    func gestureRecognizer(_ gesture: UIGestureRecognizer, shouldReceive touch: UITouch) -> Bool {
        if let words = text.words, words.takesTap(at: touch.location(in: imageView)) { return false }
        return gesture === doubleTap || (CACurrentMediaTime() - lastMovedAt > 0.15 && pagerIsStill())
    }

    /// Two taps zoom, on words too: those are selected by holding a finger on them.
    func gestureRecognizer(
        _ gesture: UIGestureRecognizer, shouldBeRequiredToFailBy other: UIGestureRecognizer
    ) -> Bool {
        gesture === doubleTap && other is UITapGestureRecognizer && other.view?.isDescendant(of: imageView) == true
    }

    /// A finger that was held can still drag the picture, or select words in it.
    func gestureRecognizer(
        _ gesture: UIGestureRecognizer, shouldRecognizeSimultaneouslyWith _: UIGestureRecognizer
    ) -> Bool {
        gesture === hold
    }

    /// One step back: out of a selection, out of a zoom, then out of the viewer.
    @objc private func handleSingleTap() {
        if text.words?.stepBack() == true { return readText() }
        if isAtMinimumZoom { onClose?() } else { zoomOut() }
    }

    private func zoomOut() {
        zoomScrollView.setZoomScale(zoomScrollView.minimumZoomScale, animated: true)
    }

    @objc private func handleDoubleTap(_ gesture: UITapGestureRecognizer) {
        isAtOpening = false
        if !isAtMinimumZoom {
            zoomOut()
        } else {
            let point = gesture.location(in: imageView)
            let targetScale: CGFloat = 2.5
            let w = zoomScrollView.bounds.width / targetScale
            let h = zoomScrollView.bounds.height / targetScale
            zoomScrollView.zoom(to: CGRect(x: point.x - w / 2, y: point.y - h / 2, width: w, height: h), animated: true)
        }
    }

    @objc private func retryTapped() {
        startLoad()
    }
}

/// Only its button takes a finger: a tap on the words is one on the page, which closes the viewer.
private final class FailureStackView: UIStackView {
    override func hitTest(_ point: CGPoint, with event: UIEvent?) -> UIView? {
        let hit = super.hitTest(point, with: event)
        return hit === self ? nil : hit
    }
}

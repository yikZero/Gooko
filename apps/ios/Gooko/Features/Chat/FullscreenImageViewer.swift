import UIKit

/// One picture of the full-screen viewer.
struct ChatGalleryItem {
    let source: ChatImageSource
    /// What is here of it, shown until its file is in: the small one tapped, or all there is of one still being sent.
    var preview: UIImage?
    /// The small picture it opens out of and closes into; nil while that is not there (its message scrolled away).
    /// Asked whenever it is needed, not once: lists use their views again for other pictures. Has no default, so that
    /// whatever opens pictures says where they are.
    let place: @MainActor () -> (any ImageViewerSource)?
}

/// Telegram / Apple Photos style full-screen horizontal gallery viewer presented directly from UIKit with:
/// - Horizontal paging across all images in the conversation with a 20 pt inter-page gutter and `i / N` glass pill
/// - Opens out of the small picture tapped and closes into that of the picture shown then, wherever it is by the end
///   (`ImageViewerTravel`); without one in sight, or with Reduce Motion, it fades
/// - Guaranteed `.lightContent` status bar over the dark backdrop (never black-on-black)
/// - A tap goes one step back: out of a zoom, else out of the viewer; also a vertical drag or pinching the picture small
/// - Per-page double tap & 5x pinch zoom, with the buttons out of the way while zoomed in
/// - What can be done with the picture in one menu, the one its file has everywhere
/// - Seamless background upgrade to 2560 px HD and neighbor preloading
/// - A tall picture opens as wide as the page, at its top, and scrolls (`ImageViewerLayout`)
@MainActor
final class ChatImageViewerController: UIViewController, UICollectionViewDataSource, UICollectionViewDelegate,
    UIGestureRecognizerDelegate
{
    private static let pageGap: CGFloat = 20

    private let appState: AppState
    private let items: [ChatGalleryItem]
    private var currentIndex: Int
    private let clock: ChatFrameClock
    private let textReader: ImageViewerText.Reader

    private let backdropView = UIView()
    private let flowLayout = UICollectionViewFlowLayout()
    private lazy var pagerView = UICollectionView(frame: .zero, collectionViewLayout: flowLayout)
    private let topScrim = TopGradientView()
    private let topBar = UIView()
    private let closeButton = UIButton(type: .system)
    /// Around its glass: that itself does not fade, it is there or not.
    private let counterPill = UIView()
    /// Not a button's title: the first one of an app with a font of its own takes 13 ms, just when a picture sets off.
    private let counterLabel = UILabel()
    private let moreButton = UIButton(type: .system)

    private lazy var dismissPan = UIPanGestureRecognizer(target: self, action: #selector(handleDismissPan(_:)))
    private var doneResetTask: Task<Void, Never>?
    private var prefetchTasks: [Int: Task<Void, Never>] = [:]
    /// Whole pictures, of the current page and the ones beside it.
    private var loadedImages: [Int: UIImage] = [:]

    private enum Phase {
        /// The picture is on its way to its page: out of its place, or back after a drag that did not close.
        case arriving
        /// It rests on its page, which has its fingers.
        case open
        /// It is under a finger that found it in this pose.
        case dragged(from: ImageViewerPose)
        /// On its way out: nothing turns that around.
        case leaving
    }

    private var phase = Phase.arriving
    /// The one picture there is on screen while it is not at rest. Its page and its place in the chat stay empty then.
    private let movingPicture = ImageViewerPictureView()
    /// Where it is, or on its way to (`seen`).
    private var pose = ImageViewerPose(picture: .zero, box: .zero, clip: .zero)
    /// The way it is on; nil when it is on none.
    private var travel: UUID?
    private var stopFrames: (() -> Void)?
    /// The last known place of a picture on its way back: its message can be gone from the screen before it is there.
    private var lastPlace: ImageViewerPose?
    /// The small picture whose place stands empty.
    private weak var takenOut: (any ImageViewerSource)?
    /// What had the keyboard, which steps aside for the viewer and comes back as it leaves.
    private weak var typing: UIView?

    private var lastLaidOutSize: CGSize = .zero
    private var isRelayouting = false
    private var hasOpened = false
    /// Until the picture has been on its page once.
    private var isOpening = true
    /// While zoomed in, the picture has the screen to itself.
    private var chromeHidden = false
    /// When the pages last moved under a finger or by their own momentum.
    private var lastPagedAt: CFTimeInterval = 0
    private var darkStatusBar = true

    private var isLeaving: Bool { if case .leaving = phase { true } else { false } }

    init(
        appState: AppState, items: [ChatGalleryItem], initialIndex: Int, clock: ChatFrameClock = DisplayFrameClock(),
        textReader: @escaping ImageViewerText.Reader = ImageViewerText.read
    ) {
        self.appState = appState
        self.items = items
        self.currentIndex = max(0, min(initialIndex, max(0, items.count - 1)))
        self.clock = clock
        self.textReader = textReader
        super.init(nibName: nil, bundle: nil)
        modalPresentationStyle = .overFullScreen
        modalPresentationCapturesStatusBarAppearance = true
        overrideUserInterfaceStyle = .dark
    }

    /// Shows `items` over whatever is on screen, from the one at `index`.
    static func present(_ items: [ChatGalleryItem], at index: Int, appState: AppState) {
        guard let window = UIWindow.current, let presenter = window.topPresenter,
            !(presenter is ChatImageViewerController)
        else { return }
        let viewer = ChatImageViewerController(appState: appState, items: items, initialIndex: index)
        viewer.setOut(from: window)
        presenter.present(viewer, animated: false)
    }

    /// Notes where the picture is before anything moves, then sends the keyboard away. Left to UIKit, the keyboard would
    /// go and come back in one frame, and the chat jump with it.
    func setOut(from window: UIWindow) {
        if let place = placePose(in: window) { pose = place }
        typing = window.firstResponder
        window.endEditing(true)
    }

    @available(*, unavailable)
    required init?(coder: NSCoder) { fatalError() }

    override var preferredStatusBarStyle: UIStatusBarStyle {
        darkStatusBar ? .lightContent : .default
    }

    override var prefersStatusBarHidden: Bool {
        chromeHidden
    }

    override var preferredStatusBarUpdateAnimation: UIStatusBarAnimation {
        .fade
    }

    private var currentItem: ChatGalleryItem? {
        items.indices.contains(currentIndex) ? items[currentIndex] : nil
    }

    private var currentImage: UIImage? {
        if let active = activePageCell()?.currentImage { return active }
        return loadedImages[currentIndex] ?? preview(at: currentIndex)
    }

    /// What there is of a picture until the whole one is in.
    private func preview(at index: Int) -> UIImage? {
        guard items.indices.contains(index) else { return nil }
        return items[index].preview ?? appState.fileCache.anyCachedImage(for: items[index].source.cacheKey)
    }

    private var pageStride: CGFloat {
        view.bounds.width + Self.pageGap
    }

    override func viewDidLoad() {
        super.viewDidLoad()
        view.backgroundColor = .clear

        backdropView.backgroundColor = .black
        backdropView.alpha = 0
        view.addSubview(backdropView)

        flowLayout.scrollDirection = .horizontal
        flowLayout.minimumLineSpacing = 0
        flowLayout.minimumInteritemSpacing = 0

        pagerView.backgroundColor = .clear
        pagerView.isPagingEnabled = true
        pagerView.showsHorizontalScrollIndicator = false
        pagerView.showsVerticalScrollIndicator = false
        pagerView.contentInsetAdjustmentBehavior = .never
        pagerView.dataSource = self
        pagerView.delegate = self
        pagerView.register(ImageGalleryPageCell.self, forCellWithReuseIdentifier: ImageGalleryPageCell.reuseId)
        pagerView.alpha = 0
        view.addSubview(pagerView)
        movingPicture.isHidden = true
        view.addSubview(movingPicture)

        dismissPan.delegate = self
        view.addGestureRecognizer(dismissPan)

        configureTopChrome()
        updateCounterAndActions()
    }

    override func viewDidLayoutSubviews() {
        super.viewDidLayoutSubviews()
        backdropView.frame = view.bounds

        let safeTop = view.safeAreaInsets.top
        topScrim.frame = CGRect(x: 0, y: 0, width: view.bounds.width, height: safeTop + 68)
        topBar.frame = CGRect(x: 0, y: safeTop + 6, width: view.bounds.width, height: 44)
        let btnSize: CGFloat = 42
        closeButton.frame = CGRect(x: 16, y: 1, width: btnSize, height: btnSize)
        moreButton.frame = CGRect(x: view.bounds.width - 16 - btnSize, y: 1, width: btnSize, height: btnSize)
        layoutCounterPill()

        if view.bounds.size != lastLaidOutSize, view.bounds.width > 0, view.bounds.height > 0 {
            let targetIndex = currentIndex
            isRelayouting = true
            defer { isRelayouting = false }
            lastLaidOutSize = view.bounds.size
            let stride = pageStride
            flowLayout.itemSize = CGSize(width: stride, height: view.bounds.height)
            flowLayout.invalidateLayout()
            pagerView.frame = CGRect(x: -Self.pageGap / 2, y: 0, width: stride, height: view.bounds.height)
            pagerView.layoutIfNeeded()
            if !items.isEmpty {
                pagerView.contentOffset = CGPoint(x: CGFloat(targetIndex) * stride, y: 0)
            }
            if travel != nil, case .arriving = phase { show(pagePose) }
            // The phone was turned: the pages were taken anew, and a long picture shows another part.
            pagerView.layoutIfNeeded()
            activePageCell()?.readText()
        }
    }

    override func viewDidAppear(_ animated: Bool) {
        super.viewDidAppear(animated)
        if !hasOpened { open() }
    }

    override func viewDidDisappear(_ animated: Bool) {
        super.viewDidDisappear(animated)
        doneResetTask?.cancel()
        doneResetTask = nil
        for task in prefetchTasks.values { task.cancel() }
        prefetchTasks.removeAll()
        appState.fileCache.clearPinned()
        stopMoving()
        giveBack()
    }

    // MARK: - Chrome setup

    private func configureTopChrome() {
        topScrim.alpha = 0
        topScrim.isUserInteractionEnabled = false
        view.addSubview(topScrim)

        topBar.alpha = 0
        view.addSubview(topBar)

        configureCircleGlassButton(closeButton, icon: .crossLarge, accessibility: L10n.t("common.close"))
        closeButton.addTarget(self, action: #selector(closeTapped), for: .touchUpInside)
        configureCircleGlassButton(moreButton, icon: .dotGrid1x3Horizontal, accessibility: L10n.t("common.more"))
        moreButton.showsMenuAsPrimaryAction = true

        counterLabel.font = .monospacedDigitSystemFont(ofSize: 13, weight: .semibold)
        counterLabel.textColor = .white
        counterLabel.textAlignment = .center
        counterLabel.autoresizingMask = [.flexibleWidth, .flexibleHeight]
        let glass = UIVisualEffectView(effect: UIGlassEffect())
        glass.cornerConfiguration = .capsule()
        glass.autoresizingMask = [.flexibleWidth, .flexibleHeight]
        glass.contentView.addSubview(counterLabel)
        counterPill.addSubview(glass)
        counterPill.isUserInteractionEnabled = false
        counterPill.alpha = 0

        [closeButton, moreButton].forEach(topBar.addSubview)
        view.addSubview(counterPill)
    }

    private static func buttonSymbol(_ icon: AppIcon) -> UIImage? {
        UIImage(icon: icon, with: UIImage.SymbolConfiguration(pointSize: 15, weight: .semibold))
    }

    private func configureCircleGlassButton(_ button: UIButton, icon: AppIcon, accessibility: String) {
        var config = UIButton.Configuration.glass()
        config.image = Self.buttonSymbol(icon)
        config.baseForegroundColor = .white
        config.cornerStyle = .capsule
        config.contentInsets = .zero
        button.configuration = config
        button.accessibilityLabel = accessibility
    }

    private func layoutCounterPill() {
        guard !counterPill.isHidden else { return }
        let w = max(56, ceil(counterLabel.intrinsicContentSize.width) + 24)
        let h: CGFloat = 32
        let bottomInset = max(view.safeAreaInsets.bottom, 16)
        counterPill.frame = CGRect(
            x: (view.bounds.width - w) / 2,
            y: view.bounds.height - bottomInset - 10 - h,
            width: w,
            height: h
        )
    }

    private func updateCounterAndActions() {
        let file = currentImage == nil ? nil : currentFile
        moreButton.isHidden = file == nil
        moreButton.menu = file.map { actions.menu(for: $0) }

        counterPill.isHidden = items.count <= 1
        counterLabel.text = "\(currentIndex + 1) / \(items.count)"
        layoutCounterPill()
    }

    // MARK: - Opening, closing and what is between

    private func open() {
        hasOpened = true
        view.layoutIfNeeded()
        pagerView.alpha = 1
        guard !UIAccessibility.isReduceMotionEnabled, currentImage != nil, pose.box.width > 1 else {
            rest()
            pagerView.alpha = 0
            UIView.animate(withDuration: 0.24, delay: 0, options: [.curveEaseOut, .allowUserInteraction]) {
                self.pagerView.alpha = 1
                self.showSurroundings(self.pagePose)
            } completion: { _ in
                self.isOpening = false
            }
            return
        }
        lift(from: pose)
        arrive()
    }

    /// Takes the picture off its page, or out of its place in the chat, to be moved.
    private func lift(from start: ImageViewerPose) {
        movingPicture.image = currentImage
        movingPicture.isHidden = false
        activePageCell()?.hidesPicture = true
        if let place = currentItem?.place(), place.place(in: view) != nil { takeOut(place) }
        show(start)
    }

    private func show(_ pose: ImageViewerPose) {
        self.pose = pose
        movingPicture.show(pose, isTall: isTall)
        showSurroundings(pose)
    }

    private func showSurroundings(_ pose: ImageViewerPose) {
        backdropView.alpha = pose.backdrop
        // At 0 the system takes the glass away at once, while the rest of a button is still on its way out.
        for chrome in chrome { chrome.alpha = max(pose.chrome, isLeaving ? min(chrome.alpha, 0.01) : 0) }
    }

    private var chrome: [UIView] { [topBar, topScrim, counterPill] }

    private func arrive(velocity: CGPoint = .zero) {
        phase = .arriving
        setDarkStatusBar(true)
        move(velocity: velocity)
    }

    /// Sends it from where it is to its page, or to its place in the chat. Core Animation plays that, and says when it is over.
    private func move(velocity: CGPoint) {
        let start = pose
        stopMoving()
        show(isLeaving ? lastPlace ?? pose : pagePose)
        let travel = UUID()
        self.travel = travel
        // Only these in it: the glass of the buttons, once shown, has animations of its own that never end.
        CATransaction.begin()
        CATransaction.setCompletionBlock { [weak self] in
            MainActor.assumeIsolated { self?.arrived(by: travel) }
        }
        movingPicture.travel(from: start, to: pose, velocity: velocity, isTall: isTall)
        ImageViewerTravel.add("opacity", to: backdropView.layer, offset: start.backdrop - pose.backdrop)
        for chrome in chrome { ImageViewerTravel.add("opacity", to: chrome.layer, offset: start.chrome - pose.chrome) }
        CATransaction.commit()
        // Nothing says when the small picture moves (a reply comes in, the keyboard comes back): while this comes down on
        // it, every frame has to ask where it is. Only the end of the way is moved by that, not the picture on it.
        if isLeaving { stopFrames = clock.frames { [weak self] _ in self?.followPlace() } }
    }

    private func arrived(by travel: UUID) {
        guard self.travel == travel else { return }
        self.travel = nil
        // On its way out it stays for a frame, over the small picture that is back there: nothing blinks.
        if isLeaving { giveBack() } else { settle() }
    }

    private func stopMoving() {
        travel = nil
        movingPicture.stop()
        for view in chrome + [backdropView] { ImageViewerTravel.remove(from: view.layer) }
        stopFrames?()
        stopFrames = nil
    }

    /// Where the screen shows it now, which is not yet `pose` while it is on its way.
    private var seen: ImageViewerPose {
        guard travel != nil else { return pose }
        var seen = movingPicture.seen(towards: pose)
        seen.backdrop = CGFloat(backdropView.layer.presentation()?.opacity ?? Float(pose.backdrop))
        seen.chrome = CGFloat(topBar.layer.presentation()?.opacity ?? Float(pose.chrome))
        return seen
    }

    private func followPlace() {
        guard travel != nil else {
            stopMoving()
            return dismiss(animated: false)
        }
        if let place = currentItem?.place(), let pose = placePose(in: view) {
            takeOut(place)
            lastPlace = pose
        } else {
            // Out of sight. Its view may already show another picture, in another row.
            giveBack()
        }
        if let lastPlace, lastPlace != pose { show(lastPlace) }
        takenOut?.presence = seen.presence(at: pose)
    }

    /// The page has its picture, and what waited for that goes on.
    private func rest() {
        phase = .open
        activePageCell()?.takeWaitingImage()
        activePageCell()?.readText()
        prefetchNeighbors(around: currentIndex)
    }

    /// The picture is on its page: at the end of its way, or at once when a finger begins something else with the page.
    private func settle() {
        guard case .arriving = phase else { return }
        stopMoving()
        isOpening = false
        showSurroundings(pagePose)
        activePageCell()?.hidesPicture = false
        movingPicture.isHidden = true
        // Under the opaque backdrop: nothing is left empty however the page is left.
        giveBack()
        rest()
    }

    private func takeOut(_ place: any ImageViewerSource) {
        guard takenOut !== place else { return }
        giveBack()
        place.presence = 0
        takenOut = place
    }

    private func giveBack() {
        takenOut?.presence = 1
        takenOut = nil
    }

    private func close(from start: ImageViewerPose? = nil, velocity: CGPoint = .zero) {
        guard !isLeaving else { return }
        let isMoving = !movingPicture.isHidden
        let start = start ?? (isMoving ? seen : pagePose)
        phase = .leaving
        for task in prefetchTasks.values { task.cancel() }
        prefetchTasks.removeAll()
        activePageCell()?.stopLoading()
        activePageCell()?.stopReading()
        chromeHidden = false
        setDarkStatusBar(false)
        typing?.becomeFirstResponder()
        // The pages stay on the picture that leaves. The viewer itself still takes what fingers do, or a second tap on
        // the close button would land in the chat.
        pagerView.isUserInteractionEnabled = false
        pagerView.setContentOffset(pagerView.contentOffset, animated: false)

        lastPlace = placePose(in: view)
        guard !UIAccessibility.isReduceMotionEnabled, currentImage != nil, lastPlace != nil else {
            if isMoving {
                stopMoving()
                show(start)
            }
            return fadeAway(velocity: velocity)
        }
        lift(from: start)
        pagerView.isHidden = true
        move(velocity: velocity)
    }

    /// Without a place to go to the picture goes from where it is.
    private func fadeAway(velocity: CGPoint) {
        giveBack()
        var away = CGAffineTransform.identity
        if !UIAccessibility.isReduceMotionEnabled {
            let throwY: CGFloat = abs(velocity.y) > 80 ? max(-240, min(240, velocity.y * 0.16)) : 0
            away = CGAffineTransform(translationX: 0, y: throwY).scaledBy(x: 0.88, y: 0.88)
        }
        UIView.animate(withDuration: 0.22, delay: 0, options: .curveEaseIn) {
            self.showSurroundings(ImageViewerPose(picture: .zero, box: .zero, clip: .zero))
            for picture in [self.pagerView, self.movingPicture] {
                picture.alpha = 0
                picture.transform = away
            }
        } completion: { _ in
            self.dismiss(animated: false)
        }
    }

    private var isTall: Bool { activePageCell()?.isTall ?? currentItem?.source.isTall ?? false }

    /// The current picture on its page, as it is scrolled and zoomed there.
    private var pagePose: ImageViewerPose {
        let picture =
            activePageCell()?.imageFrame(in: view)
            ?? ImageViewerLayout(page: view.bounds.size, safeArea: view.safeAreaInsets, isTall: isTall)
            .frame(of: currentImage?.size ?? .zero)
        return ImageViewerPose(
            picture: picture, box: isTall ? picture.intersection(view.bounds) : picture, clip: view.bounds,
            backdrop: 1, chrome: chromeHidden ? 0 : 1)
    }

    /// The current picture in its place in the chat, as far as that shows.
    private func placePose(in target: UIView) -> ImageViewerPose? {
        guard let source = currentItem?.place(), let place = source.place(in: target) else { return nil }
        return ImageViewerPose(
            picture: ImageViewerPose.filling(place.box, with: currentImage?.size ?? .zero, isTall: isTall),
            box: place.box,
            clip: place.visible, cornerRadius: source.layer.cornerRadius)
    }

    private func setDarkStatusBar(_ dark: Bool) {
        darkStatusBar = dark
        UIView.animate(withDuration: 0.2) { self.setNeedsStatusBarAppearanceUpdate() }
    }

    // MARK: - Pager DataSource & Delegate

    private func activePageCell() -> ImageGalleryPageCell? {
        pagerView.cellForItem(at: IndexPath(item: currentIndex, section: 0)) as? ImageGalleryPageCell
    }

    func collectionView(_: UICollectionView, numberOfItemsInSection _: Int) -> Int {
        items.count
    }

    func collectionView(_ collectionView: UICollectionView, cellForItemAt indexPath: IndexPath) -> UICollectionViewCell
    {
        let cell =
            collectionView.dequeueReusableCell(withReuseIdentifier: ImageGalleryPageCell.reuseId, for: indexPath)
            as! ImageGalleryPageCell
        let index = indexPath.item
        let item = items[index]
        let whole = loadedImages[index]
        cell.configure(
            appState: appState,
            source: item.source,
            initialImage: whole ?? preview(at: index),
            isWhole: whole != nil,
            horizontalInset: Self.pageGap / 2,
            textReader: textReader,
            pagerIsStill: { [weak self] in
                // Nor a tap while it opens: that is the second one of a double tap on the small picture.
                self.map { !$0.isOpening && CACurrentMediaTime() - $0.lastPagedAt > 0.15 } ?? false
            },
            pictureRests: { [weak self] in
                guard let self, index == self.currentIndex else { return true }
                if case .open = self.phase { return true } else { return false }
            },
            isStill: { [weak self] in self?.isStill(on: index) ?? false },
            counterTop: { [weak self] in
                guard let self, !self.counterPill.isHidden else { return 0 }
                return self.view.bounds.height - self.counterPill.frame.minY + 8
            },
            onClose: { [weak self] in self?.close() },
            onPinchedAway: { [weak self] in self?.closePinched(at: $0) },
            onZoomedChange: { [weak self] zoomed in self?.setChromeHidden(zoomed) },
            onImageReady: { [weak self] image in
                guard let self else { return }
                if abs(index - self.currentIndex) <= 1 {
                    self.loadedImages[index] = image
                }
                if index == self.currentIndex {
                    if !self.movingPicture.isHidden {
                        self.movingPicture.image = image
                        // In its own shape from the same frame on.
                        if case .arriving = self.phase { self.show(self.pagePose) } else { self.show(self.pose) }
                    }
                    self.updateCounterAndActions()
                }
            }
        )
        cell.hidesPicture = index == currentIndex && !movingPicture.isHidden
        return cell
    }

    func collectionView(
        _: UICollectionView, didEndDisplaying cell: UICollectionViewCell, forItemAt _: IndexPath
    ) {
        (cell as? ImageGalleryPageCell)?.forgetText()
    }

    func scrollViewWillBeginDragging(_: UIScrollView) {
        settle()
    }

    func scrollViewDidEndDragging(_: UIScrollView, willDecelerate decelerate: Bool) {
        if !decelerate { activePageCell()?.readText() }
    }

    func scrollViewDidEndDecelerating(_: UIScrollView) { activePageCell()?.readText() }

    /// VoiceOver turns the pages this way.
    func scrollViewDidEndScrollingAnimation(_: UIScrollView) { activePageCell()?.readText() }

    /// Whether the page at `index` is the one on screen, and its picture on it.
    private func isStill(on index: Int) -> Bool {
        guard index == currentIndex, case .open = phase else { return false }
        return !pagerView.isDragging && !pagerView.isDecelerating
    }

    func scrollViewDidScroll(_ scrollView: UIScrollView) {
        guard !isRelayouting, !isLeaving, scrollView === pagerView, pageStride > 0, !items.isEmpty else { return }
        lastPagedAt = CACurrentMediaTime()
        let page = max(0, min(items.count - 1, Int(round(scrollView.contentOffset.x / pageStride))))
        guard page != currentIndex else { return }
        let previousIndex = currentIndex
        currentIndex = page
        if let prevCell = pagerView.cellForItem(at: IndexPath(item: previousIndex, section: 0)) as? ImageGalleryPageCell
        {
            prevCell.resetZoom()
            prevCell.stopReading()
        }
        doneResetTask?.cancel()
        setMoreButtonIcon(done: false)
        updateCounterAndActions()
        evictDistantLoadedImages(keepingAround: page)
        prefetchNeighbors(around: page)
        // Behind the backdrop, where nobody sees the row move.
        currentItem?.place()?.revealSideways()
    }

    private func evictDistantLoadedImages(keepingAround index: Int) {
        let keep = (index - 1)...(index + 1)
        for key in Array(loadedImages.keys) where !keep.contains(key) {
            loadedImages.removeValue(forKey: key)
        }
        for key in Array(prefetchTasks.keys) where !keep.contains(key) {
            prefetchTasks.removeValue(forKey: key)?.cancel()
        }
    }

    private func prefetchNeighbors(around index: Int) {
        let candidates = [index - 1, index + 1].filter { items.indices.contains($0) }
        for target in candidates {
            guard loadedImages[target] == nil, prefetchTasks[target] == nil else { continue }
            let source = items[target].source
            let appState = self.appState
            prefetchTasks[target] = Task { [weak self] in
                let image = await Self.loadFullResolution(source: source, appState: appState)
                guard !Task.isCancelled, let self else { return }
                self.prefetchTasks.removeValue(forKey: target)
                if let image, abs(target - self.currentIndex) <= 1 {
                    self.loadedImages[target] = image
                }
            }
        }
    }

    static func loadFullResolution(source: ChatImageSource, appState: AppState) async -> UIImage? {
        switch source {
        case .file(let file):
            return try? await appState.fileCache.image(for: "file:\(file.id)", maxPixelSize: 2560) { _ in
                try await appState.readFileData(fileId: file.id, thumb: false)
            }
        case .fs(let path):
            return try? await appState.fileCache.image(for: "fs:\(path)", maxPixelSize: 2560, persistOnDisk: false) {
                _ in
                try await appState.readFsData(path: path)
            }
        case .pending:
            return nil
        }
    }

    // MARK: - Gestures & Actions

    private func setChromeHidden(_ hidden: Bool) {
        guard !isLeaving, hidden != chromeHidden else { return }
        settle()
        chromeHidden = hidden
        UIView.animate(withDuration: 0.22, delay: 0, options: [.curveEaseInOut, .allowUserInteraction]) {
            let alpha: CGFloat = self.chromeHidden ? 0 : 1
            self.topBar.alpha = alpha
            self.topScrim.alpha = alpha
            self.counterPill.alpha = alpha
            self.setNeedsStatusBarAppearanceUpdate()
        }
    }

    func gestureRecognizerShouldBegin(_ gesture: UIGestureRecognizer) -> Bool {
        guard gesture === dismissPan else { return true }
        guard !isLeaving, hasOpened,
            !pagerView.isDragging,
            !pagerView.isDecelerating,
            let active = activePageCell(),
            active.isAtMinimumZoom
        else { return false }
        let velocity = dismissPan.velocity(in: view)
        return abs(velocity.y) > abs(velocity.x) && !active.scrolls(toward: velocity.y)
    }

    /// A tall page scrolls only once the drag turned out not to be one that closes the viewer (past its first or last line).
    func gestureRecognizer(
        _ gesture: UIGestureRecognizer, shouldBeRequiredToFailBy other: UIGestureRecognizer
    ) -> Bool {
        guard gesture === dismissPan, let active = activePageCell() else { return false }
        return active.isTall && active.owns(other)
    }

    @objc private func handleDismissPan(_ gesture: UIPanGestureRecognizer) {
        drag(
            gesture.state, by: gesture.translation(in: view), velocity: gesture.velocity(in: view))
    }

    func drag(_ state: UIGestureRecognizer.State, by translation: CGPoint, velocity: CGPoint) {
        switch (state, phase) {
        case (.began, .open), (.began, .arriving):
            let start = movingPicture.isHidden ? pagePose : seen
            stopMoving()
            phase = .dragged(from: start)
            lift(from: start)
        case (.changed, .dragged(let start)):
            show(start.dragged(by: translation))
            let wantsDark = pose.backdrop > 0.35
            if wantsDark != darkStatusBar { setDarkStatusBar(wantsDark) }
        case (.ended, .dragged) where ImageViewerPose.closes(translation: translation.y, velocity: velocity.y):
            close(velocity: velocity)
        case (.ended, .dragged), (.cancelled, .dragged):
            arrive(velocity: velocity)
        default:
            break
        }
    }

    /// `frame`: where in the window the fingers let go of it.
    private func closePinched(at frame: CGRect) {
        var start = pagePose
        start.picture = view.convert(frame, from: nil)
        start.box = isTall ? start.picture.intersection(view.bounds) : start.picture
        close(from: start)
    }

    @objc private func closeTapped() {
        close()
    }

    override func accessibilityPerformEscape() -> Bool {
        close()
        return true
    }

    /// The picture's file, which the menu acts on, not the picture as it was decoded for this screen; nil for
    /// one the host does not have yet.
    private var currentFile: HostFile? { currentItem.flatMap { HostFile(image: $0.source) } }

    private var actions: HostFileActions {
        HostFileActions(
            appState: appState, presenter: { [weak self] in self?.presentedViewController ?? self },
            done: { [weak self] message in self?.showDone(message) })
    }

    private func showDone(_ message: String) {
        UINotificationFeedbackGenerator().notificationOccurred(.success)
        UIAccessibility.post(notification: .announcement, argument: message)
        setMoreButtonIcon(done: true)
        doneResetTask?.cancel()
        doneResetTask = Task { [weak self] in
            try? await Task.sleep(for: .seconds(1.5))
            guard !Task.isCancelled else { return }
            self?.setMoreButtonIcon(done: false)
        }
    }

    private func setMoreButtonIcon(done: Bool) {
        guard var config = moreButton.configuration else { return }
        config.image = Self.buttonSymbol(done ? .checkmark1 : .dotGrid1x3Horizontal)
        moreButton.configuration = config
    }
}

extension UIView {
    fileprivate var firstResponder: UIView? {
        if isFirstResponder { return self }
        for view in subviews {
            if let found = view.firstResponder { return found }
        }
        return nil
    }
}

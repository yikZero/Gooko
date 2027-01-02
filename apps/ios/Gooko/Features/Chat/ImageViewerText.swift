import UIKit
@preconcurrency import VisionKit

/// The words in a picture of the full-screen viewer, to select, copy and tap as in the system's own viewers. The system
/// does all of it, on this iPhone (VisionKit); nothing of it is kept or logged.
///
/// Reading begins once the picture rests on its page. What it finds is also put on the picture only while that rests, as
/// this takes the main thread for some frames. Nothing is put on a picture without words: it is the one it was.
@MainActor
final class ImageViewerText {
    typealias Reader = @Sendable (_ image: UIImage, _ section: CGRect) async -> ImageAnalysis?

    /// Pictures flipped past, and one closed right after it opened, are not read at all.
    private static let delay: Duration = .milliseconds(250)

    private let imageView: ImageViewerPagePicture
    var reader: Reader = ImageViewerText.read
    /// What is read or was: the part of the picture, as shares of its width and height.
    private(set) var section: CGRect?
    private var task: Task<Void, Never>?
    private var found: ImageAnalysis?
    private(set) var words: ImageViewerWords?

    /// What the system leaves free around its button by itself.
    static let buttonMargin: CGFloat = 12

    /// Kept under the system's button and its row of actions.
    var bottomInset = ImageViewerText.buttonMargin {
        didSet { if bottomInset != oldValue { words?.bottomInset = bottomInset } }
    }
    /// The picture has the screen to itself, or is not on its page.
    var hidesButtons = false {
        didSet { if hidesButtons != oldValue { words?.hidesButtons = hidesButtons } }
    }

    init(imageView: ImageViewerPagePicture) { self.imageView = imageView }

    /// The picture rests, with `visible` of it on screen (as shares of its width and height).
    func rest(showing visible: CGRect, isStill: @escaping @MainActor () -> Bool) {
        guard let image = imageView.image else { return }
        if let section, section.insetBy(dx: -0.001, dy: -0.001).contains(visible) {
            return show()
        }
        // What is selected stays until it is let go of.
        guard words?.hasSelection != true else { return }
        task?.cancel()
        found = nil
        let section = Self.section(of: image.size, around: visible)
        self.section = section
        task = Task { [weak self, reader] in
            try? await Task.sleep(for: Self.delay)
            guard !Task.isCancelled else { return }
            let analysis = await reader(image, section)
            guard !Task.isCancelled, let self else { return }
            self.task = nil
            guard let analysis else { return self.removeWords() }
            self.found = analysis
            if isStill() { self.show() }
        }
    }

    /// The picture is left: what is not read yet will not be. The system itself finishes what it has begun.
    func stop() {
        guard task != nil else { return }
        task?.cancel()
        task = nil
        section = nil
    }

    /// Another picture comes in its place, or its page is out of sight.
    func forget() {
        stop()
        found = nil
        section = nil
        removeWords()
    }

    private func show() {
        guard let found, let section else { return }
        self.found = nil
        let isHighlighted = words?.isHighlighted == true
        removeWords()
        let words = ImageViewerWords(found, section: section)
        self.words = words
        words.bottomInset = bottomInset
        words.hidesButtons = hidesButtons
        imageView.words = words
        imageView.isUserInteractionEnabled = true
        words.show(on: imageView)
        words.isHighlighted = isHighlighted
    }

    private func removeWords() {
        words?.remove()
        words = nil
        imageView.isUserInteractionEnabled = false
    }

    /// The system makes a picture small before it reads it, and then finds nothing in a long screenshot. Up to 3.5 times
    /// as tall as wide it finds every line, so of a taller one only what is on screen is read, with some above and below.
    static func section(of image: CGSize, around visible: CGRect) -> CGRect {
        let whole = CGRect(x: 0, y: 0, width: 1, height: 1)
        guard image.width > 0, image.height > image.width * 3 else { return whole }
        let height = image.width * 3 / image.height
        return CGRect(x: 0, y: min(max(0, visible.midY - height / 2), 1 - height), width: 1, height: height)
    }

    /// One for the app, as Apple asks for.
    private nonisolated static let analyzer = ImageAnalyzer()

    /// nil: no words in it, or an iPhone that cannot read them.
    nonisolated static func read(_ image: UIImage, _ section: CGRect) async -> ImageAnalysis? {
        guard ImageAnalyzer.isSupported, let whole = image.cgImage else { return nil }
        var part = image
        if section.height < 1 {
            guard image.imageOrientation == .up else { return nil }
            let (width, height) = (CGFloat(whole.width), CGFloat(whole.height))
            let pixels = CGRect(x: 0, y: section.minY * height, width: width, height: section.height * height)
            guard let cut = whole.cropping(to: pixels) else { return nil }
            part = UIImage(cgImage: cut)
        }
        var configuration = ImageAnalyzer.Configuration([.text])
        // By itself the system reads in the iPhone's first language. With English first it makes Latin letters of the
        // Chinese in a line that has both; with Chinese first it reads both.
        if L10n.currentLanguage == .zhHans { configuration.locales = ["zh-Hans", "en-US"] }
        guard let analysis = try? await analyzer.analyze(part, configuration: configuration),
            analysis.hasResults(for: .text)
        else { return nil }
        return analysis
    }
}

/// What was found in a part of a picture, on the view that shows it: what the system takes of the picture for its menus has
/// to be in there.
@MainActor
final class ImageViewerWords: ImageAnalysisInteractionDelegate {
    fileprivate let section: CGRect
    private let interaction = ImageAnalysisInteraction()

    fileprivate init(_ analysis: ImageAnalysis, section: CGRect) {
        self.section = section
        interaction.delegate = self
        interaction.preferredInteractionTypes = .automaticTextOnly
        interaction.analysis = analysis
    }

    fileprivate func show(on view: UIView) {
        // Shown from the start, in a long picture the button is in the middle of the screen until that is scrolled.
        interaction.isSupplementaryInterfaceHidden = true
        view.addInteraction(interaction)
        updateButtons()
    }

    fileprivate func remove() { interaction.view?.removeInteraction(interaction) }

    fileprivate var bottomInset = ImageViewerText.buttonMargin {
        didSet { interaction.supplementaryInterfaceContentInsets.bottom = bottomInset }
    }

    fileprivate var hidesButtons = false {
        didSet { updateButtons() }
    }

    /// The system's button is on: the words stand out, and a tap on a number or an address is for that.
    fileprivate(set) var isHighlighted: Bool {
        get { interaction.selectableItemsHighlighted }
        set { if newValue != isHighlighted { interaction.selectableItemsHighlighted = newValue } }
    }

    var hasSelection: Bool { interaction.hasActiveTextSelection }

    /// Whether a finger there, in the picture's view, can be for the words. All others are the page's.
    fileprivate func takesTouch(at point: CGPoint) -> Bool {
        hasSelection || interaction.hasInteractiveItem(at: point)
    }

    /// Whether a tap there is for the words, and not one on the page.
    func takesTap(at point: CGPoint) -> Bool {
        interaction.hasSupplementaryInterface(at: point)
            || (isHighlighted && interaction.hasInteractiveItem(at: point))
    }

    /// What a tap on the page puts away first; false when there is nothing.
    func stepBack() -> Bool {
        if hasSelection {
            interaction.resetTextSelection()
        } else if isHighlighted {
            isHighlighted = false
            // Without this the lines under numbers and addresses stay (iOS 27.2).
            interaction.preferredInteractionTypes = .automaticTextOnly
        } else {
            return false
        }
        return true
    }

    /// While the words stand out the button stays, as it is the way back.
    private func updateButtons() {
        let hidden = hidesButtons && !isHighlighted
        guard hidden != interaction.isSupplementaryInterfaceHidden else { return }
        interaction.setSupplementaryInterfaceHidden(hidden, animated: true)
    }

    func interaction(_: ImageAnalysisInteraction, highlightSelectedItemsDidChange _: Bool) {
        updateButtons()
    }

    func contentsRect(for _: ImageAnalysisInteraction) -> CGRect { section }

    func presentingViewController(for interaction: ImageAnalysisInteraction) -> UIViewController? {
        interaction.view?.window?.topPresenter
    }
}

/// Shows the picture on its page. No image view itself: of one the system works out where its words are, and does not ask
/// (`contentsRect`), which is wrong for a part of a long picture.
final class ImageViewerPagePicture: UIView {
    private let picture = UIImageView()
    fileprivate weak var words: ImageViewerWords?

    var image: UIImage? {
        get { picture.image }
        set { picture.image = newValue }
    }

    override init(frame: CGRect) {
        super.init(frame: frame)
        isUserInteractionEnabled = false
        clipsToBounds = true
        picture.contentMode = .scaleAspectFit
        picture.frame = bounds
        picture.autoresizingMask = [.flexibleWidth, .flexibleHeight]
        addSubview(picture)
    }

    @available(*, unavailable)
    required init?(coder: NSCoder) { fatalError() }

    override func hitTest(_ point: CGPoint, with event: UIEvent?) -> UIView? {
        guard let words, words.takesTouch(at: point) else { return nil }
        return super.hitTest(point, with: event)
    }
}

import UIKit

/// Shows a drawable as a bitmap rendered off the main thread, with room around it for pill outlines and quote bars.
/// Tiny ones render inline (cheaper than a round trip); large ones arrive from the background, usually prefetched by
/// the list; very large ones are split into strips. Once the list says where the screen is (`visibleRect`, then
/// `updateVisibleRect` as it scrolls), only bitmaps and strips near it are drawn and kept: a long answer holds what is
/// near the screen, not all of itself.
class ChatBitmapView: UIView {
    private(set) var drawable: ChatDrawable?

    /// Bitmaps this small draw at once when not cached; a few lines too when on screen and blank meanwhile (`onScreen…`).
    private static let inlineRenderArea: CGFloat = 4_000
    private static let onScreenInlineArea: CGFloat = 40_000
    private let contentLayer = CALayer()
    private var strips: [ChatStrip] = []
    private var stripLayers: [CALayer] = []
    /// Tracks which `ChatStrip` object is currently drawn into each `stripLayers[i]`, so reused layers during
    /// streaming keep showing the previous frame until the new strip finishes rendering.
    private var renderedStripIds: [ObjectIdentifier?] = []
    private var lastVisibleRect: CGRect?
    /// Strips within this distance of the visible rect are drawn; the rest let go of their bitmaps.
    private static let stripMargin: CGFloat = 1200
    /// A whole bitmap is shown within this distance of the visible rect and let go beyond it. Let go, it usually stays in
    /// the renderer's cache, so coming back near shows it again without drawing.
    private static let margin: CGFloat = 900
    /// The drawable whose bitmap `contentLayer` shows, and the one being drawn for it.
    private var shown: ObjectIdentifier?
    private var requested: ObjectIdentifier?
    /// The drawable `strips` belong to (while streaming they stay up until a single bitmap replaces them).
    private var stripsOf: ObjectIdentifier?

    /// Where the screen is, in this view's coordinates; nil (draw everything) until the list says. Set before
    /// `setDrawable` so a reused view decides by where it is now.
    var visibleRect: CGRect? {
        get { lastVisibleRect }
        set { lastVisibleRect = newValue }
    }

    override init(frame: CGRect) {
        super.init(frame: frame)
        isOpaque = false
        backgroundColor = .clear
        contentLayer.contentsGravity = .topLeft
        contentLayer.actions = ["contents": NSNull(), "bounds": NSNull(), "position": NSNull()]
        layer.addSublayer(contentLayer)
    }

    @available(*, unavailable)
    required init?(coder: NSCoder) { fatalError() }

    var isStriped: Bool { !strips.isEmpty }
    /// Bytes of bitmap this view holds on to (the scroll lab checks a long answer lets go of what is off screen).
    var heldBytes: Int {
        ([contentLayer] + stripLayers).reduce(0) { sum, layer in
            guard let contents = layer.contents else { return sum }
            let image = contents as! CGImage
            return sum + image.bytesPerRow * image.height
        }
    }
    var hasRenderedContent: Bool {
        contentLayer.contents != nil || stripLayers.contains { $0.contents != nil }
    }

    /// What shows may be this much shorter or longer than the text it stands for: a line behind while a reply streams.
    private static let lag: CGFloat = 48

    /// Whether `part` (this view's coordinates) shows text all the way: the drawable's, or what it takes the place of. One
    /// strip drawn somewhere else is not enough, nor are the first lines of what is now many.
    func isFilled(in part: CGRect) -> Bool {
        let part = part.intersection(bounds)
        guard part.height > 0, drawable != nil else { return true }
        let pad = drawable?.overflow ?? 0
        if let bottom = Self.bottom(of: contentLayer) {
            return bottom - pad >= part.maxY - Self.lag && bottom - pad <= bounds.maxY + pad + Self.lag
        }
        let there = stripLayers.filter { $0.frame.intersects(part) }
        guard !there.isEmpty, (stripLayers.last?.frame.maxY ?? 0) <= bounds.maxY + pad + Self.lag else { return false }
        return there.allSatisfy { layer in
            Self.bottom(of: layer).map { $0 >= min(part.maxY, layer.frame.maxY) - Self.lag } ?? false
        }
    }

    /// Where the bitmap a layer shows ends, in this view's coordinates.
    private static func bottom(of layer: CALayer) -> CGFloat? {
        guard let contents = layer.contents else { return nil }
        return layer.frame.minY + CGFloat((contents as! CGImage).height) / layer.contentsScale
    }

    /// Draws here and now what would be blank in `part`, so it is there in the frame that shows it. Next to nothing to do
    /// when it was drawn ahead.
    func drawNow(in part: CGRect) {
        guard let drawable, !isFilled(in: part) else { return }
        let renderer = ChatTextRenderer.shared
        let scale = contentLayer.contentsScale
        guard stripsOf == ObjectIdentifier(drawable) else {
            if let image = renderer.renderNow(drawable, scale: scale) { show(image) }
            return
        }
        for (index, strip) in strips.enumerated()
        where strip.rect.intersects(part) && renderedStripIds[index] != ObjectIdentifier(strip) {
            if let image = renderer.renderNow(strip, scale: scale) { show(image, inStrip: index) }
        }
        replaceWithStrips(in: part)
    }

    override func layoutSubviews() {
        super.layoutSubviews()
        CATransaction.begin()
        CATransaction.setDisableActions(true)
        syncContentLayerFrame()
        CATransaction.commit()
    }

    private func show(_ image: CGImage?) {
        CATransaction.begin()
        CATransaction.setDisableActions(true)
        removeStrips()
        syncContentLayerFrame()
        contentLayer.contents = image
        CATransaction.commit()
        shown = image == nil ? nil : drawable.map(ObjectIdentifier.init)
    }

    private func clearContent() {
        CATransaction.begin()
        CATransaction.setDisableActions(true)
        removeStrips()
        contentLayer.contents = nil
        CATransaction.commit()
        shown = nil
    }

    /// Within `margin` of the screen (always, while the list has not said where the screen is).
    private func isNear(_ margin: CGFloat) -> Bool {
        guard let visible = lastVisibleRect else { return true }
        return bounds.intersects(visible.insetBy(dx: -400, dy: -margin))
    }

    private func syncContentLayerFrame() {
        let pad = drawable?.overflow ?? 0
        contentLayer.frame = CGRect(x: -pad, y: -pad, width: bounds.width + pad * 2, height: bounds.height + pad * 2)
    }

    /// - Parameter keepStale: keep showing the previous bitmap or strips until the new ones are ready (the same text
    ///   updating while it streams); otherwise clear at once (a reused view now showing something else).
    func setDrawable(_ drawable: ChatDrawable?, keepStale: Bool = false) {
        guard drawable !== self.drawable else { return }
        self.drawable = drawable
        // A render asked for the previous drawable no longer stands for this one.
        requested = nil
        setNeedsLayout()
        guard let drawable else {
            clearContent()
            lastVisibleRect = nil
            requested = nil
            return
        }
        let scale = window?.screen.scale ?? UITraitCollection.current.displayScale
        contentLayer.contentsScale = scale
        guard ChatTextRenderer.fitsBitmap(drawable, scale: scale) else {
            showStrips(of: drawable, scale: scale, keepStale: keepStale)
            return
        }
        guard isNear(Self.margin) else {
            // Far from the screen: drawn when it comes near (`updateVisibleRect`).
            clearContent()
            return
        }
        draw(drawable, scale: scale, keepStale: keepStale)
    }

    private func draw(_ drawable: ChatDrawable, scale: CGFloat, keepStale: Bool) {
        let renderer = ChatTextRenderer.shared
        if let image = renderer.cached(drawable) {
            show(image)
            return
        }
        let area = drawable.size.width * drawable.size.height
        let onScreen =
            lastVisibleRect.map { bounds.intersects($0) }
            ?? window.map { convert(bounds, to: $0).intersects($0.bounds) } ?? false
        let blankMeanwhile = (!keepStale || !hasRenderedContent) && onScreen
        if area <= Self.inlineRenderArea || (area <= Self.onScreenInlineArea && blankMeanwhile),
            let image = renderer.renderNow(drawable, scale: scale)
        {
            show(image)
            return
        }
        if !keepStale { clearContent() }
        let id = ObjectIdentifier(drawable)
        guard requested != id else { return }
        requested = id
        renderer.render(drawable, scale: scale) { [weak self] image in
            MainActor.assumeIsolated {
                guard let self else { return }
                if self.requested == id { self.requested = nil }
                guard self.drawable === drawable else { return }
                // Scrolled far away meanwhile: not kept, nor what it was to replace.
                guard self.isNear(Self.margin) else { return self.clearContent() }
                self.show(image)
            }
        }
    }

    private func showStrips(of drawable: ChatDrawable, scale: CGFloat, keepStale: Bool) {
        let newStrips = ChatStrip.strips(for: drawable)
        strips = newStrips
        stripsOf = ObjectIdentifier(drawable)
        let renderer = ChatTextRenderer.shared

        CATransaction.begin()
        CATransaction.setDisableActions(true)
        if !keepStale {
            contentLayer.contents = nil
        }
        if stripLayers.count > newStrips.count {
            for stripLayer in stripLayers[newStrips.count...] {
                stripLayer.removeFromSuperlayer()
            }
            stripLayers.removeSubrange(newStrips.count...)
        }
        var nextIds: [ObjectIdentifier?] = Array(repeating: nil, count: newStrips.count)
        for (index, strip) in newStrips.enumerated() {
            let stripLayer: CALayer
            if index < stripLayers.count {
                stripLayer = stripLayers[index]
            } else {
                stripLayer = CALayer()
                stripLayer.contentsGravity = .topLeft
                stripLayer.actions = ["contents": NSNull(), "bounds": NSNull(), "position": NSNull()]
                layer.insertSublayer(stripLayer, above: contentLayer)
                stripLayers.append(stripLayer)
            }
            stripLayer.contentsScale = scale
            stripLayer.frame = strip.rect
            if let image = renderer.cached(strip) {
                stripLayer.contents = image
                nextIds[index] = ObjectIdentifier(strip)
            } else if !keepStale {
                stripLayer.contents = nil
            }
        }
        renderedStripIds = nextIds
        CATransaction.commit()

        let fallbackWidth = min(max(bounds.width, drawable.size.width), ChatStrip.tileWidth)
        let initialVisible: CGRect
        if let lastVisibleRect {
            initialVisible = lastVisibleRect
        } else if keepStale {
            let h = max(bounds.height, 800)
            initialVisible = CGRect(x: 0, y: max(0, drawable.size.height - h), width: fallbackWidth, height: h)
        } else {
            initialVisible = CGRect(x: 0, y: 0, width: fallbackWidth, height: 1)
        }
        refreshStrips(in: initialVisible)
    }

    private func removeStrips() {
        for stripLayer in stripLayers { stripLayer.removeFromSuperlayer() }
        stripLayers = []
        strips = []
        stripsOf = nil
        renderedStripIds = []
    }

    /// The part of this view on screen (its own coordinates): draws the strips near it and drops the far ones.
    func updateVisibleRect(_ visible: CGRect) {
        lastVisibleRect = visible
        guard let drawable else { return }
        if stripsOf == ObjectIdentifier(drawable) { return refreshStrips(in: visible) }
        if isNear(Self.margin) {
            if shown != ObjectIdentifier(drawable) {
                draw(drawable, scale: contentLayer.contentsScale, keepStale: true)
            }
        } else if hasRenderedContent {
            clearContent()
        }
    }

    private func refreshStrips(in visible: CGRect) {
        guard !strips.isEmpty else { return }
        let scale = contentLayer.contentsScale
        let near = visible.insetBy(dx: -400, dy: -Self.stripMargin)
        for (index, strip) in strips.enumerated() {
            guard strip.rect.intersects(near) else {
                show(nil, inStrip: index)
                continue
            }
            if renderedStripIds[index] == ObjectIdentifier(strip), stripLayers[index].contents != nil { continue }
            if let image = ChatTextRenderer.shared.cached(strip) {
                show(image, inStrip: index)
                continue
            }
            ChatTextRenderer.shared.render(strip, scale: scale) { [weak self] image in
                MainActor.assumeIsolated {
                    guard let self, let index = self.strips.firstIndex(where: { $0 === strip }) else { return }
                    let visible = self.lastVisibleRect ?? visible
                    guard strip.rect.intersects(visible.insetBy(dx: -400, dy: -Self.stripMargin)) else { return }
                    self.show(image, inStrip: index)
                    self.replaceWithStrips(in: visible)
                }
            }
        }
        replaceWithStrips(in: visible)
    }

    private func show(_ image: CGImage?, inStrip index: Int) {
        guard image != nil || stripLayers[index].contents != nil else { return }
        CATransaction.begin()
        CATransaction.setDisableActions(true)
        stripLayers[index].contents = image
        CATransaction.commit()
        renderedStripIds[index] = image == nil ? nil : ObjectIdentifier(strips[index])
    }

    /// The strips take the place of the single bitmap that showed before them in one go: once all of them in `visible` are
    /// drawn. Until then they stay hidden, so no part of the text is missing or drawn twice.
    private func replaceWithStrips(in visible: CGRect) {
        guard contentLayer.contents != nil || stripLayers.contains(where: \.isHidden) else { return }
        let waits =
            contentLayer.contents != nil
            && strips.indices.contains {
                strips[$0].rect.intersects(visible) && renderedStripIds[$0] != ObjectIdentifier(strips[$0])
            }
        CATransaction.begin()
        CATransaction.setDisableActions(true)
        for stripLayer in stripLayers { stripLayer.isHidden = waits }
        if !waits {
            contentLayer.contents = nil
            shown = nil
        }
        CATransaction.commit()
    }
}

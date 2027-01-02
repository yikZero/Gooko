import Observation
import SwiftUI
import Testing
import UIKit

@testable import Gooko

/// The composer as it closes: a message goes, and what was open to write it with. Here as it is looked at frame by frame,
/// in real time: beside other tests it gets too few of them.
extension ChatDockTests {
    @Observable @MainActor
    final class Chat {
        var isRunning = false
        var canStop = false
        var isStopping = false
        var queues = false
    }

    private struct Page: View {
        let store: ComposerDraftStore
        let chat: Chat
        let dictation = Dictation()
        @State private var isFocused = false

        var body: some View {
            Color.clear.overlay(alignment: .bottom) {
                ChatComposerBar(
                    placeholder: "", tone: .session, store: store, draft: "s-1", isInputFocused: $isFocused,
                    maxAttachments: 9, isRunning: chat.isRunning, queuesMidTurn: chat.queues, canStop: chat.canStop,
                    isStopping: chat.isStopping, isConnected: true, onSend: {}, onAbort: {},
                    attachNotice: .constant(nil), onAttach: { _ in }, onRemoveAttachment: { _ in },
                    dictation: dictation, dictationHints: { DictationHints() }, onSaveCorrection: { _ in })
            }
        }
    }

    /// What the composer is before, and what comes of it.
    enum Change: CaseIterable {
        case linesSent, picturesSent, queued, stopping, uploaded

        /// Closed again, it is as high as one line.
        var closes: Bool { self == .linesSent || self == .picturesSent || self == .queued }
    }

    // The button and the one in its place were two: as the card closed, the old one dropped out of its edge and the new one
    // came down from its corner. The pictures stood over the plus and the words.
    @Test(
        "The card closes or what it does changes: one button, in its place in every frame", arguments: Change.allCases)
    func oneButton(_ change: Change) async throws {
        let suite = "gooko.tests.button.\(UUID().uuidString)"
        let defaults = try #require(UserDefaults(suiteName: suite))
        defer { defaults.removePersistentDomain(forName: suite) }
        let store = ComposerDraftStore(defaults: defaults, cloudDebounceMs: 0)
        let chat = Chat()
        let lines = change == .linesSent || change == .queued ? "one\ntwo\nthree" : ""
        store.setText(lines, for: "s-1")
        let side = CGRect(x: 0, y: 0, width: 90, height: 90)
        let picture = UIGraphicsImageRenderer(size: side.size).image { context in
            UIColor.systemTeal.setFill()
            context.fill(side)
        }
        let hasPicture = change == .picturesSent || change == .uploaded
        let item = StagedAttachment(name: "a.jpg", previewImage: picture, byteSize: 10)
        let upload = {
            store.finishUpload(
                item.id,
                as: FileObject(
                    id: String(repeating: "a", count: 64), name: "a.jpg", mediaType: "image/jpeg", size: 10))
        }
        if hasPicture { store.setAttachments([item], for: "s-1") }
        if change == .picturesSent { upload() }
        if change == .queued { (chat.isRunning, chat.queues) = (true, true) }
        if change == .stopping { chat.canStop = true }

        let window = UIWindow(
            windowScene: try #require(UIApplication.shared.connectedScenes.first as? UIWindowScene))
        window.overrideUserInterfaceStyle = .light
        window.rootViewController = UIHostingController(rootView: Page(store: store, chat: chat))
        window.makeKeyAndVisible()
        defer { window.isHidden = true }
        let page = ComposerLayers(window)
        await waitUntil { page.buttons.count == 1 && (!hasPicture || page.picture != nil) }
        // What comes on screen with the page is over.
        try await Task.sleep(for: .milliseconds(500))
        let place = try #require(page.buttons.first)
        #expect(window.bounds.maxX - place.maxX < 40, "at the end of the row")

        switch change {
        case .linesSent, .picturesSent:
            store.clearSubmitted(for: "s-1", expectedText: lines, submittedAttachmentIds: [item.id])
            chat.canStop = true
        case .queued: store.clearSubmitted(for: "s-1", expectedText: lines, submittedAttachmentIds: [])
        case .stopping: chat.isStopping = true
        case .uploaded: upload()
        }
        let rowTop = place.midY - ComposerMetrics.target / 2
        var (frames, sawPicture) = (0, false)
        let end = ContinuousClock.now + .milliseconds(450)
        while ContinuousClock.now < end {
            RunLoop.main.pass()
            try await Task.sleep(for: .milliseconds(8))
            frames += 1
            let buttons = page.buttons
            #expect(buttons.count == 1, "frame \(frames): \(buttons.count) buttons: \(buttons)")
            for button in buttons {
                #expect(
                    abs(button.maxX - place.maxX) <= 1 && abs(button.maxY - place.maxY) <= 1,
                    "frame \(frames): the button is at \(button), not \(place)")
                for mark in page.marks(in: button) {
                    #expect(
                        abs(mark.midX - button.midX) <= 3 || change == .queued,
                        "frame \(frames): \(mark) is not in the middle of \(button)")
                }
            }
            if change != .queued, let button = buttons.first {
                for microphone in page.quiet(before: button) {
                    let beside = (ComposerMetrics.target - ComposerMetrics.buttonSize) / 2 + ComposerMetrics.target / 2
                    #expect(
                        abs(button.minX - microphone.midX - beside) <= 2,
                        "frame \(frames): the microphone is at \(microphone), not beside \(button)")
                }
            }
            if change == .picturesSent, let picture = page.picture {
                sawPicture = true
                #expect(picture.maxY <= rowTop + 1, "frame \(frames): the picture is over the row: \(picture)")
            }
        }
        #expect(frames > 8 && sawPicture == (change == .picturesSent), "it is looked at on its way")
        if change.closes { #expect(page.picture == nil) }
    }
}

/// What the composer shows, in the layers it is drawn by, on the window. SwiftUI sets them anew for every frame.
@MainActor
private struct ComposerLayers {
    private let window: UIWindow

    init(_ window: UIWindow) { self.window = window }

    /// The button at the end of the row, filled with the ink of a session's.
    var buttons: [CGRect] {
        shown { layer in
            guard let fill = layer.backgroundColor?.components, layer.cornerRadius > 12 else { return false }
            return fill.count == 4 && fill.dropLast().allSatisfy { $0 < 0.1 } && fill[3] > 0.9
        }
    }

    /// The staged picture, as much of it as is not cut off.
    var picture: CGRect? { shown { $0.contents != nil && $0.masksToBounds && $0.bounds.width > 80 }.first }

    /// The symbols on a button.
    func marks(in button: CGRect) -> [CGRect] {
        shown { layer in
            guard let fill = (layer as? CAShapeLayer)?.fillColor?.components else { return false }
            return fill.dropLast().allSatisfy { $0 > 0.9 } && layer.bounds.width < 30
        }.filter { $0.midY > button.minY && $0.midY < button.maxY && $0.minX > button.minX - 60 }
    }

    /// The symbol without a shape around it, before the button.
    func quiet(before button: CGRect) -> [CGRect] {
        shown { $0.contents != nil && $0.bounds.width < 30 }
            .filter { $0.midX > button.midX - 100 && abs($0.midX - button.midX) > 3 }
    }

    private func shown(_ fits: (CALayer) -> Bool) -> [CGRect] {
        var found: [CGRect] = []
        func look(_ layer: CALayer, cut: CGRect, opacity: Float) {
            let place = layer.convert(layer.bounds, to: window.layer)
            let opacity = opacity * layer.opacity
            guard !layer.isHidden, opacity > 0.05 else { return }
            if fits(layer) {
                let part = place.intersection(cut)
                if !part.isEmpty { found.append(part) }
            }
            var cut = cut
            if layer.masksToBounds { cut = cut.intersection(place) }
            if let mask = layer.mask {
                // A mask of SwiftUI's has no size of its own: it holds every shape that cuts here, and what is in all
                // of them shows.
                let shapes = mask.sublayers ?? []
                let shape =
                    shapes.isEmpty
                    ? mask.frame : shapes.dropFirst().reduce(shapes[0].frame) { $0.intersection($1.frame) }
                cut = cut.intersection(layer.convert(shape, to: window.layer))
            }
            for sub in layer.sublayers ?? [] { look(sub, cut: cut, opacity: opacity) }
        }
        look(window.layer, cut: window.bounds, opacity: 1)
        return found
    }
}

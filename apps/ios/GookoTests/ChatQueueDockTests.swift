import SwiftUI
import Testing
import UIKit

@testable import Gooko

/// The messages that wait, between the pill of background work and the composer, as the page stacks them.
@MainActor
private struct QueueOnScreen {
    enum Kind: CaseIterable {
        case short, chinese, long, fromAssistant, onItsWay, afterMemory, quote, nothingWritten
        case files, picturesOnly
        case several, many
        /// Two messages, the second of them only pictures, or not with the agent yet.
        case secondOnlyPictures, secondOnItsWay

        /// One message without files.
        static let single: [Kind] = [
            .short, .chinese, .long, .fromAssistant, .onItsWay, .afterMemory, .quote, .nothingWritten,
        ]
    }

    static let long =
        "Have a look at `export.sh` too: it is not in line with the one beside it\n\nand its hint is too long"
    private static let pictures = ["p1", "p2"].map {
        FileObject(id: $0, name: "\($0).png", mediaType: "image/png", size: 1, width: 40, height: 30)
    }
    private static let sheet = FileObject(id: "f", name: "checklist.pdf", mediaType: "application/pdf", size: 1)

    private static func own(_ id: String, _ text: String, files: [FileObject]? = nil, quote: String? = nil)
        -> QueuedMessage
    {
        QueuedMessage(
            id: id, mode: "follow_up", text: text, files: files, ownWords: true,
            quote: quote.map { MessageQuote(text: $0) })
    }

    private static func fromAssistant(_ id: String, _ text: String) -> QueuedMessage {
        QueuedMessage(
            id: id, mode: "follow_up", text: text,
            sender: QueuedSender(kind: "assistant", id: "nova", conversationId: "a-nova", name: "Nova"))
    }

    let window: UIWindow
    let reader: ScreenReader
    /// Of the card.
    let height: CGFloat

    init(_ kind: Kind, size: UIContentSizeCategory = .large) async throws {
        var queue: [QueuedMessage] = []
        var waiting: [QueuedMessage] = []
        switch kind {
        case .short: queue = [Self.own("1", "Align it")]
        case .chinese: queue = [Self.own("1", "\u{5BF9}\u{9F50}")]
        case .long: queue = [Self.own("1", Self.long)]
        case .fromAssistant: queue = [Self.fromAssistant("1", Self.long)]
        case .onItsWay, .afterMemory: waiting = [Self.own("1", Self.long)]
        case .quote: queue = [Self.own("1", "Align it", quote: Self.long)]
        case .nothingWritten: queue = [Self.own("1", "")]
        case .files: queue = [Self.own("1", "Like these", files: Self.pictures + [Self.sheet])]
        case .picturesOnly: queue = [Self.own("1", "", files: Self.pictures)]
        case .several:
            queue = [Self.own("1", Self.long), Self.fromAssistant("2", "All merged"), Self.own("3", "Align it")]
        case .secondOnlyPictures: queue = [Self.own("1", "Align it"), Self.own("2", "", files: Self.pictures)]
        case .secondOnItsWay: (queue, waiting) = ([Self.own("1", "Align it")], [Self.own("2", "Shorter")])
        case .many: queue = (1...9).map { Self.own("\($0)", "Number \($0)") }
        }
        let scene = try #require(UIApplication.shared.connectedScenes.first as? UIWindowScene)
        let window = UIWindow(windowScene: scene)
        window.overrideUserInterfaceStyle = .light
        window.traitOverrides.preferredContentSizeCategory = size
        let app = AppState(
            storage: InMemoryPairingStorage(pairing: nil), historyCache: HistoryCacheStore(databaseURL: nil))
        var card: CGFloat = 0
        window.rootViewController = UIHostingController(
            rootView: Color(.systemBackground).chatDock(.constant(ChatDockHeights())) {
                VStack(spacing: ChatDockHeights.spacing) {
                    ChatJobsPill(
                        appState: app, conversationId: "s", running: 2, name: nil, showJobs: .constant(false))
                    ChatQueueDockView(
                        appState: app, queue: queue, waiting: waiting,
                        waitingLabel: L10n.t(kind == .afterMemory ? "queue.afterCompaction" : "queue.sending"),
                        busyItemId: nil, onSteerNow: { _ in }, onEdit: { _ in }, onDelete: { _ in }, onClearAll: {},
                        onPreviewImages: { _, _ in }
                    )
                    .onHeight { card = $0 }
                }
            } composer: { bars in
                ChatComposerBar(
                    placeholder: "", tone: .session, store: app.draftStore, draft: "s",
                    isInputFocused: .constant(false), maxAttachments: 9, isRunning: true, isConnected: true, onSend: {},
                    onAbort: {}, attachNotice: .constant(nil), onAttach: { _ in }, onRemoveAttachment: { _ in },
                    dictation: Dictation(), dictationHints: { DictationHints() }, onSaveCorrection: { _ in },
                    bars: { bars })
            })
        window.makeKeyAndVisible()
        self.window = window
        reader = try ScreenReader(window)
        // The card takes the height of its rows once they are measured.
        var last: CGFloat = -1
        var stands = 0
        await waitUntil {
            window.layoutIfNeeded()
            stands = card > 0 && card == last ? stands + 1 : 0
            last = card
            return stands > 5
        }
        height = card
    }

    func close() {
        window.isHidden = true
        window.rootViewController = nil
    }

    /// What VoiceOver comes to, once each: a part of a list is found both as its view and as the element of its parent.
    func elements(where matches: (NSObject) -> Bool) -> [(words: String, frame: CGRect)] {
        var found: [(words: String, frame: CGRect)] = []
        _ = reader.first {
            guard let words = $0.accessibilityLabel, !words.isEmpty, matches($0) else { return false }
            let frame = $0.accessibilityFrame
            if !frame.isEmpty, !found.contains(where: { $0.words == words && $0.frame == frame }) {
                found.append((words, frame))
            }
            return false
        }
        return found.sorted { ($0.frame.minY, $0.frame.minX) < ($1.frame.minY, $1.frame.minX) }
    }

    /// Everything a finger can press, from the top.
    var buttons: [(words: String, frame: CGRect)] { elements { $0.accessibilityTraits.contains(.button) } }

    func frames(_ words: String) -> [CGRect] { buttons.filter { $0.words.contains(words) }.map(\.frame) }

    var spinner: CGRect? {
        func find(_ view: UIView) -> UIView? {
            view as? RunningSpinnerView ?? view.subviews.lazy.compactMap { find($0) }.first
        }
        return find(window).map { $0.convert($0.bounds, to: nil) }
    }

    /// Where the first thing drawn in `band` begins, once it is drawn and stays there: what is on the glass can come a few
    /// frames after its place is known.
    func inkBegins(in band: CGRect) async -> CGFloat? {
        var last: CGFloat?
        await waitUntil {
            let now = inkNow(in: band)
            defer { last = now }
            return now != nil && now == last
        }
        return last
    }

    /// The same in a picture of this moment. `band` starts on the bare glass.
    private func inkNow(in band: CGRect) -> CGFloat? {
        let format = UIGraphicsImageRendererFormat()
        format.scale = 3
        let drawn = UIGraphicsImageRenderer(bounds: CGRect(origin: .zero, size: band.size), format: format).image { _ in
            window.drawHierarchy(
                in: window.bounds.offsetBy(dx: -band.minX, dy: -band.minY), afterScreenUpdates: true)
        }
        guard let image = drawn.cgImage else { return nil }
        let (width, height) = (image.width, image.height)
        var pixels = [UInt8](repeating: 0, count: width * height)
        guard
            let context = CGContext(
                data: &pixels, width: width, height: height, bitsPerComponent: 8, bytesPerRow: width,
                space: CGColorSpaceCreateDeviceGray(), bitmapInfo: CGImageAlphaInfo.none.rawValue)
        else { return nil }
        context.draw(image, in: CGRect(x: 0, y: 0, width: width, height: height))
        let first = (0..<width).first { x in
            (0..<height).contains { abs(Int(pixels[$0 * width + x]) - Int(pixels[$0 * width])) > 40 }
        }
        return first.map { band.minX + CGFloat($0) / format.scale }
    }
}

@Suite("The messages that wait, over the composer", .serialized)
@MainActor
struct ChatQueueDockTests {
    nonisolated private static let sizes: [UIContentSizeCategory] = [
        .extraSmall, .large, .extraExtraExtraLarge, .accessibilityExtraExtraExtraLarge,
    ]

    @Test(
        "The pill, the words and the composer's plus begin on one line; the two buttons stand over the composer's",
        arguments: [UIContentSizeCategory.large, .extraExtraExtraLarge])
    func onTheComposersLines(_ size: UIContentSizeCategory) async throws {
        for kind in [QueueOnScreen.Kind.short, .several] {
            let page = try await QueueOnScreen(kind, size: size)
            defer { page.close() }
            let plus = try #require(page.frames(L10n.t("composer.addAttachmentA11y")).first)
            let middle = CGRect(x: plus.minX + 8, y: plus.midY - 4, width: 30, height: 8)
            let line = try #require(await page.inkBegins(in: middle), "the plus is drawn")
            let pill = try #require(page.spinner, "the pill is there")
            #expect(abs(pill.minX - line) <= 0.7, "\(kind): the pill begins \(pill.minX - line)pt off")
            let rows = page.frames("Align it")
            #expect(rows.count == 1)
            for row in rows {
                let band = CGRect(x: row.minX + 8, y: row.minY + 10, width: 60, height: row.height - 20)
                let words = try #require(await page.inkBegins(in: band), "the words are drawn")
                // A letter has some room before it.
                #expect(words - line > -0.7 && words - line < 1.7, "\(kind): the words begin \(words - line)pt off")
            }
            for (over, under) in [
                ("common.more", "dictation.title"), ("queue.steerNowA11y", "composer.stopA11y"),
            ] {
                let below = try #require(page.frames(L10n.t(under)).first)
                let above = page.frames(L10n.t(over))
                #expect(above.count == (kind == .several ? 2 : 1))
                for button in above {
                    #expect(
                        abs(button.midX - below.midX) <= 0.5, "\(kind): \(over) is \(button.midX - below.midX)pt off")
                }
            }
        }
    }

    @Test(
        "One message takes the same height whatever it is, so the page stays as a longer one comes or it is sent",
        arguments: [UIContentSizeCategory.large, .extraExtraExtraLarge])
    func oneHeight(_ size: UIContentSizeCategory) async throws {
        var heights: [CGFloat] = []
        for kind in QueueOnScreen.Kind.single {
            let page = try await QueueOnScreen(kind, size: size)
            heights.append(page.height)
            page.close()
        }
        let (low, high) = (try #require(heights.min()), try #require(heights.max()))
        #expect(high - low <= 1, "\(zip(QueueOnScreen.Kind.single, heights).map { "\($0) \($1)" })")
        if size == .large { #expect(high <= 64, "it takes \(high)pt of the page") }
    }

    @Test("What the card takes of the page with files, and with several messages, which scroll past a height")
    func heights() async throws {
        for (kind, most) in [
            (QueueOnScreen.Kind.files, 108.0), (.picturesOnly, 93), (.several, 204), (.many, 246),
        ] {
            let page = try await QueueOnScreen(kind)
            defer { page.close() }
            #expect(page.height <= most && page.height > most - 8, "\(kind): \(page.height)pt")
        }
    }

    @Test("Every button is 44 by 44 to a finger, and none reaches into another", arguments: sizes)
    func targets(_ size: UIContentSizeCategory) async throws {
        for kind in QueueOnScreen.Kind.allCases where kind != .many {
            let page = try await QueueOnScreen(kind, size: size)
            defer { page.close() }
            let buttons = page.buttons
            let own =
                switch kind {
                case .fromAssistant, .onItsWay, .afterMemory: 0
                case .several, .secondOnlyPictures: 2
                default: 1
                }
            let pictures = [.files, .picturesOnly, .secondOnlyPictures].contains(kind) ? 2 : 0
            // The pill and the composer's three; of each of one's own messages its words and two more; Clear.
            #expect(
                buttons.count == 4 + 3 * own + pictures + (own == 2 ? 1 : 0),
                "\(kind): \(buttons.map(\.words))")
            for (index, button) in buttons.enumerated() {
                #expect(
                    button.frame.width >= 43.9 && button.frame.height >= 43.9,
                    "\(kind): “\(button.words)” is \(button.frame.size)")
                for other in buttons[(index + 1)...] {
                    let shared = button.frame.intersection(other.frame)
                    #expect(
                        shared.isNull || shared.width < 0.5 || shared.height < 0.5,
                        "\(kind): “\(button.words)” and “\(other.words)” share \(shared)")
                }
            }
        }
    }

    @Test("VoiceOver says a message's place among several, which the eye sees, and its words without Markdown")
    func voiceOver() async throws {
        let several = try await QueueOnScreen(.several)
        defer { several.close() }
        let said = several.elements { element in
            (1...3).contains { element.accessibilityLabel?.contains(L10n.t("queue.rankA11y", $0)) == true }
        }.map(\.words)
        #expect(said.count == 3)
        for (index, words) in ["export.sh too", "All merged", "Align it"].enumerated() where index < said.count {
            #expect(said[index].contains(L10n.t("queue.rankA11y", index + 1)) && said[index].contains(words))
            #expect(!said[index].contains("`"))
        }
        #expect(said.dropFirst().first?.contains("Nova") == true)

        for (kind, second) in [
            (QueueOnScreen.Kind.secondOnlyPictures, "queue.followUpPending"), (.secondOnItsWay, "queue.sending"),
        ] {
            let two = try await QueueOnScreen(kind)
            defer { two.close() }
            let rank = L10n.t("queue.rankA11y", 2)
            let row = two.elements { $0.accessibilityLabel?.contains(rank) == true }
            #expect(row.count == 1 && row[0].words.contains(L10n.t(second)), "\(kind): \(row)")
        }

        let one = try await QueueOnScreen(.short)
        defer { one.close() }
        #expect(one.reader.says(L10n.t("queue.followUpPending")))
        #expect(!one.reader.says(L10n.t("queue.rankA11y", 1)))
    }
}

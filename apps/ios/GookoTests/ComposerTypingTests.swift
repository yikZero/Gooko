import SwiftUI
import Testing
import UIKit
@testable import Gooko

/// The pages people type a draft in, with a real keyboard's calls.
@MainActor
@Suite("Typing a draft", .serialized)
struct ComposerTypingTests {
    enum Place: CaseIterable {
        case chat, newTask

        @MainActor var draft: String { self == .chat ? "s-1" : ComposerDraftStore.newSessionMessageKey }
    }

    @Test(
        "Words typed faster than the screen is drawn are all there when the page is opened again",
        arguments: Place.allCases)
    func leftAndOpenedAgain(_ place: Place) async throws {
        let (app, close) = try makeApp()
        defer { close() }
        let page = try show(place, app)
        let input = try await field(in: page)
        for key in "abcdefgh" {
            input.insertText(String(key))
            RunLoop.main.pass()
        }
        #expect(input.text == "abcdefgh")
        page.isHidden = true
        page.rootViewController = nil

        let again = try show(place, app)
        defer { again.isHidden = true }
        #expect(try await field(in: again).text == "abcdefgh")
    }

    @Test("What an input method composes is in the draft, and it goes on where it is", arguments: Place.allCases)
    func composing(_ place: Place) async throws {
        let (app, close) = try makeApp()
        defer { close() }
        let page = try show(place, app)
        defer { page.isHidden = true }
        let input = try await field(in: page)
        input.insertText("ab")
        input.selectedRange = NSRange(location: 1, length: 0)
        for typed in ["z", "zh", "zho", "zhon", "zhong"] {
            input.setMarkedText(typed, selectedRange: NSRange(location: typed.count, length: 0))
            RunLoop.main.pass()
            page.layoutIfNeeded()
            #expect(app.draftStore.text(for: place.draft) == "a\(typed)b")
            #expect(input.markedTextRange.flatMap(input.text(in:)) == typed)
            #expect(input.selectedRange == NSRange(location: 1 + typed.count, length: 0))
        }

        // Sent, and the page goes away: the field lets go of what it was composing.
        app.draftStore.clear(for: place.draft)
        page.endEditing(true)
        RunLoop.main.pass()
        #expect(!app.draftStore.hasDraft(for: place.draft))
    }

    @Test("A message that is sent leaves the draft, though the keyboard changes its last word as it goes away")
    func sentWhileComposing() async throws {
        let (app, close) = try makeApp()
        defer { close() }
        await app.handleTransportEvent(.statusChanged(.connected))
        let chat = app.viewModel(for: "s-1")
        let page = try show(.chat, app)
        defer { page.isHidden = true }
        let input = try await field(in: page)
        input.setMarkedText("zhong", selectedRange: NSRange(location: 5, length: 0))
        let keyboard = NotificationCenter.default.addObserver(
            forName: UITextView.textDidEndEditingNotification, object: input, queue: nil
        ) { _ in
            MainActor.assumeIsolated {
                // Another test's window can take the keyboard: this one's may go before or after the message then.
                guard chat.outgoing.isEmpty, chat.sends.error == nil else { return }
                input.text = "中"
                input.delegate?.textViewDidChange?(input)
            }
        }
        defer { NotificationCenter.default.removeObserver(keyboard) }
        func send() -> NSObject? { page.found { $0.accessibilityLabel == L10n.t("composer.sendA11y") } }
        await waitUntil { send() != nil }
        page.makeKey()
        _ = send()?.accessibilityActivate()
        // It does not get through. Put back, it would stand beside what the draft had kept of it.
        await waitUntil { chat.sends.error != nil }
        #expect(["zhong", "中"].contains(app.draftStore.text(for: "s-1")))
        await waitUntil { input.text == app.draftStore.text(for: "s-1") }
    }

    private func makeApp() throws -> (AppState, close: () -> Void) {
        let suite = "gooko.tests.typing.\(UUID().uuidString)"
        let defaults = try #require(UserDefaults(suiteName: suite))
        let app = AppState(
            storage: InMemoryPairingStorage(pairing: nil), historyCache: HistoryCacheStore(databaseURL: nil),
            draftStore: ComposerDraftStore(defaults: defaults, cloudDebounceMs: 0))
        return (app, { defaults.removePersistentDomain(forName: suite) })
    }

    private func show(_ place: Place, _ app: AppState) throws -> UIWindow {
        let scene = try #require(UIApplication.shared.connectedScenes.first as? UIWindowScene)
        let window = UIWindow(windowScene: scene)
        window.rootViewController =
            switch place {
            case .chat:
                UIHostingController(
                    rootView: NavigationStack {
                        ChatView(appState: app, conversationId: place.draft, place: .assistants, onFinished: {})
                    })
            case .newTask: UIHostingController(rootView: NewTaskSheet(appState: app, onStarted: { _, _ in }))
            }
        window.makeKeyAndVisible()
        return window
    }

    private func field(in window: UIWindow) async throws -> UITextView {
        func find() -> UITextView? { window.found { ($0 as? UITextView)?.isEditable == true } as? UITextView }
        await waitUntil { find() != nil }
        let field = try #require(find())
        await waitUntil { field.isFirstResponder || field.becomeFirstResponder() }
        return field
    }
}

extension NSObject {
    /// The first of what VoiceOver would find in it.
    @MainActor fileprivate func found(_ matches: (NSObject) -> Bool) -> NSObject? {
        if matches(self) { return self }
        let children =
            ((self as? UIView)?.subviews ?? []) + (accessibilityElements ?? []).compactMap { $0 as? NSObject }
        for child in children { if let it = child.found(matches) { return it } }
        return nil
    }
}

extension RunLoop {
    /// One pass: SwiftUI takes note of what changed, and need not have drawn it.
    fileprivate func pass() { run(mode: .default, before: .now) }
}

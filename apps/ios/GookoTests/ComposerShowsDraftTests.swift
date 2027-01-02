import SwiftUI
import Testing
import UIKit

@testable import Gooko

/// A chat's composer, while its draft changes more often than the screen is drawn.
@MainActor
@Suite("The composer shows its draft", .serialized)
struct ComposerShowsDraftTests {
    @Test("Pictures whose uploads end together can be sent")
    func uploadsEndTogether() async throws {
        try await inChat { app, page in
            let store = app.draftStore
            let items = (1...2).map { StagedAttachment(name: "\($0).jpg", previewImage: UIImage(), byteSize: 10) }
            store.setAttachments(items, for: "s-1")
            await waitUntil { page.says(L10n.t("composer.uploadingA11y")) }
            for step in 1...6 {
                for item in items {
                    store.updateAttachment(id: item.id) { $0.uploadProgress = Double(step) / 6 }
                    RunLoop.main.pass()
                }
            }
            for (item, file) in zip(items, [file("a"), file("b")]) {
                store.finishUpload(item.id, as: file)
                RunLoop.main.pass()
            }
            await waitUntil { page.button(L10n.t("composer.sendA11y")) != nil }
        }
    }

    @Test("What another device writes is there to its last word")
    func writtenElsewhere() async throws {
        try await inChat { app, page in
            let words = "abcdefgh"
            let now = app.draftStore.nowMs()
            for count in 1...words.count {
                app.draftStore.applyRemoteDraft(
                    conversation: "s-1", text: String(words.prefix(count)), updatedAt: now + Double(count))
                RunLoop.main.pass()
            }
            #expect(app.draftStore.text(for: "s-1") == words)
            await waitUntil { (page.first { $0 is UITextView } as? UITextView)?.text == words }
        }
    }

    @Test("Words put back one after the other are all there")
    func putBack() async throws {
        try await inChat { app, page in
            for id in 1...8 {
                app.takeBack([QueuedMessage(id: "\(id)", mode: "follow_up", text: "\(id)")], conversation: "s-1")
                RunLoop.main.pass()
            }
            let all = (1...8).map(String.init).joined(separator: "\n\n")
            #expect(app.draftStore.text(for: "s-1") == all)
            await waitUntil { (page.first { $0 is UITextView } as? UITextView)?.text == all }
        }
    }

    @Test("Each picture another device adds is loaded")
    func picturesAddedElsewhere() async throws {
        try await inChat { app, _ in
            let now = app.draftStore.nowMs()
            let files = "abcdefgh".map { file(String($0)) }
            for count in 1...files.count {
                app.draftStore.applyRemoteDraft(
                    conversation: "s-1", text: "", updatedAt: now + Double(count), files: Array(files.prefix(count)))
                RunLoop.main.pass()
            }
            // There is no computer to load them from, which each of them says.
            await waitUntil { app.draftStore.attachments(for: "s-1").allSatisfy(\.previewFailed) }
        }
    }

    private func file(_ letter: String) -> FileObject {
        FileObject(
            id: String(repeating: letter, count: 64), name: "\(letter).jpg", mediaType: "image/jpeg", size: 10)
    }

    private func inChat(_ look: (AppState, ScreenReader) async throws -> Void) async throws {
        let suite = "gooko.tests.composer.\(UUID().uuidString)"
        let defaults = try #require(UserDefaults(suiteName: suite))
        defer { defaults.removePersistentDomain(forName: suite) }
        let app = AppState(
            storage: InMemoryPairingStorage(pairing: nil), historyCache: HistoryCacheStore(databaseURL: nil),
            draftStore: ComposerDraftStore(defaults: defaults, cloudDebounceMs: 0))
        await app.handleTransportEvent(.statusChanged(.connected))
        let window = UIWindow(
            windowScene: try #require(UIApplication.shared.connectedScenes.first as? UIWindowScene))
        window.rootViewController = UIHostingController(
            rootView: NavigationStack {
                ChatView(appState: app, conversationId: "s-1", place: .assistants, onFinished: {})
            })
        window.makeKeyAndVisible()
        defer { window.isHidden = true }
        let page = try ScreenReader(window)
        await waitUntil { page.first { $0 is UITextView } != nil }
        try await look(app, page)
    }
}

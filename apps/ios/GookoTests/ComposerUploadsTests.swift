import SwiftUI
import Testing
import UIKit

@testable import Gooko

/// Attachments that wait in the composer while the app is closed, or without the computer.
@MainActor
@Suite("Attachments that wait in the composer")
struct ComposerUploadsTests {
    private let folder = FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString)

    /// The drafts as an app that was just opened finds them.
    private func launch(nowMs: Double = 1_800_000_000_000) -> ComposerDraftStore {
        ComposerDraftStore(
            defaults: UserDefaults(suiteName: "gooko.tests.uploads")!,
            storageURL: folder.appendingPathComponent("composer-drafts-v2.json"), cloudDebounceMs: 0, nowMs: { nowMs })
    }

    private var picture: Data {
        UIGraphicsImageRenderer(size: CGSize(width: 40, height: 30)).jpegData(withCompressionQuality: 0.8) { context in
            UIColor.systemTeal.setFill()
            context.fill(CGRect(x: 0, y: 0, width: 40, height: 30))
        }
    }

    private func hostFile() -> FileObject {
        let id = (UUID().uuidString + UUID().uuidString).replacingOccurrences(of: "-", with: "").lowercased()
        return FileObject(id: id, name: "photo.jpg", mediaType: "image/jpeg", size: 10)
    }

    private func stage(in store: ComposerDraftStore) async throws -> StagedAttachment {
        let item = StagedAttachment(name: "photo.jpg", byteSize: 10, isPicture: true)
        store.appendAttachment(item, for: "s-1")
        store.setUpload(try await PickedFile.write(picture), mimeType: "image/jpeg", for: item.id)
        return item
    }

    @Test("A picture still on its way when the app is closed is there when it opens again, says so and can be sent")
    func survivesARelaunch() async throws {
        defer { try? FileManager.default.removeItem(at: folder) }
        let item = try await stage(in: launch())

        let store = launch()
        let back = try #require(store.attachments(for: "s-1").first)
        #expect(back.id == item.id && back.name == "photo.jpg" && back.isPicture)
        #expect(back.error == L10n.t("composer.uploadInterrupted"))
        #expect(back.canRetry && back.resumes)
        #expect(try Data(contentsOf: #require(back.retryFile)).count == picture.count)

        // Without the computer its picture comes from this phone, and trying says why it does not go.
        let app = AppState(historyCache: HistoryCacheStore(databaseURL: nil), draftStore: store)
        await ComposerUploads.loadPreviews(store.attachments(for: "s-1"), appState: app)
        #expect(store.attachment(item.id)?.previewImage != nil)
        ComposerUploads.send(item.id, from: "s-1", appState: app)
        await waitUntil { store.attachment(item.id)?.error == TransportError.disconnected.localizedDescription }
        #expect(store.attachment(item.id)?.resumes == true)
    }

    @Test("Once it is up, taken out or too old, no copy of it is left on this phone and none comes back")
    func leavesNothingBehind() async throws {
        defer { try? FileManager.default.removeItem(at: folder) }
        func copies() -> [String] {
            (try? FileManager.default.contentsOfDirectory(
                atPath: folder.appendingPathComponent("composer-uploads").path)) ?? []
        }
        let store = launch()
        let up = try await stage(in: store)
        let removed = try await stage(in: store)
        #expect(copies().count == 2)
        let file = hostFile()
        store.finishUpload(up.id, as: file)
        store.removeAttachment(id: removed.id, for: "s-1")
        #expect(copies().isEmpty)
        #expect(launch().attachments(for: "s-1").map(\.uploadedFile?.id) == [file.id])

        _ = try await stage(in: store)
        let later = launch(nowMs: 1_800_000_000_000 + ComposerDraftStore.draftTTLMs + 1000)
        #expect(later.attachments(for: "s-1").isEmpty)
        #expect(copies().isEmpty)
    }

    @Test("While the draft cannot be written, a file that is up keeps its copy, and lets it go once it can")
    func keepsTheCopyUntilTheDraftIsWritten() async throws {
        let fm = FileManager.default
        defer { try? fm.removeItem(at: folder) }
        let store = launch()
        let item = try await stage(in: store)
        let copy = try #require(store.attachment(item.id)?.retryFile)
        // A folder where the drafts' file goes: writing it fails, as on a full disk.
        let drafts = folder.appendingPathComponent("composer-drafts-v2.json")
        try? fm.removeItem(at: drafts)
        try fm.createDirectory(at: drafts.appendingPathComponent("x"), withIntermediateDirectories: true)
        store.finishUpload(item.id, as: hostFile())
        #expect(fm.fileExists(atPath: copy.path))

        try fm.removeItem(at: drafts)
        store.flush()
        #expect(!fm.fileExists(atPath: copy.path))
        #expect(launch().attachments(for: "s-1").count == 1)
    }

    @Test("Paired with another computer, what waited for the old one is gone; paired anew with the same one, it stays")
    func staysWithItsComputer() async throws {
        defer { try? FileManager.default.removeItem(at: folder) }
        let store = launch()
        let app = AppState(
            storage: InMemoryPairingStorage(pairing: nil), historyCache: HistoryCacheStore(databaseURL: nil),
            draftStore: store)
        func pair(_ computer: String, as device: String) async {
            await app.pair { _ in
                StoredPairing(urls: ["https://127.0.0.1:9"], fp: computer, token: "token", deviceId: device)
            }
        }
        await pair(String(repeating: "a", count: 64), as: "d-1")
        let item = try await stage(in: store)
        await pair(String(repeating: "a", count: 64), as: "d-2")
        #expect(store.attachment(item.id) != nil)
        await pair(String(repeating: "b", count: 64), as: "d-3")
        #expect(store.attachment(item.id) == nil)
        #expect(launch().attachments(for: "s-1").isEmpty)
        await app.connection.stop(finalStatus: .unpaired)
    }

    private struct Composer: View {
        let app: AppState

        var body: some View {
            let _ = app.draftStore.revision
            Color.clear.modifier(
                ComposerUploadUpkeep(
                    appState: app, conversationId: "s-1", staged: app.draftStore.attachments(for: "s-1")))
        }
    }

    @Test("A chat opened before the computer is there shows its pictures, and sends what broke off, once it is")
    func waitsForTheComputer() async throws {
        defer { try? FileManager.default.removeItem(at: folder) }
        let file = hostFile()
        let first = launch()
        let up = try await stage(in: first)
        first.finishUpload(up.id, as: file)
        let cut = try await stage(in: first)

        let store = launch()
        let app = AppState(historyCache: HistoryCacheStore(databaseURL: nil), draftStore: store)
        let id = try #require(store.attachments(for: "s-1").first { $0.uploadedFile != nil }).id
        let scene = try #require(UIApplication.shared.connectedScenes.first as? UIWindowScene)
        let window = UIWindow(windowScene: scene)
        window.rootViewController = UIHostingController(rootView: Composer(app: app))
        window.makeKeyAndVisible()
        defer { window.isHidden = true }

        // Not turning for ever: it says that there is no picture.
        await waitUntil { store.attachment(id)?.previewFailed == true }
        #expect(store.attachment(cut.id)?.error == L10n.t("composer.uploadInterrupted"))

        // The other's own picture has loaded, and with it the last try there is without the computer.
        await waitUntil { store.attachment(cut.id)?.previewImage != nil }
        try await Task.sleep(for: .milliseconds(500))

        let thumb = app.fileCache.thumbDiskURL(for: file.id)
        try picture.write(to: thumb)
        defer { try? FileManager.default.removeItem(at: thumb) }
        await app.handleTransportEvent(.statusChanged(.connected))
        await waitUntil { store.attachment(id)?.previewImage != nil }
        #expect(store.attachment(id)?.previewFailed == false)
        // Nobody answers here, so it fails anew; what matters is that it was tried without a tap.
        await waitUntil { store.attachment(cut.id)?.error == TransportError.disconnected.localizedDescription }
    }
}

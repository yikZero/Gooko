import SwiftUI
import UIKit

/// Takes what is staged in a composer to the host and shows its pictures, whoever staged it: this page, another device,
/// or this app before it was closed.
@MainActor
enum ComposerUploads {
    /// Sends the file an attachment holds (`ComposerDraftStore.setUpload`).
    static func send(_ id: UUID, from conversation: String, appState: AppState) {
        let store = appState.draftStore
        guard let item = store.attachment(id), item.uploadedFile == nil, let file = item.retryFile,
            let mimeType = item.retryMimeType
        else { return }
        store.updateAttachment(id: id) {
            $0.error = nil
            $0.resumes = false
            $0.uploadProgress = 0
        }
        let task = Task {
            defer { store.finishUploadTask(id: id) }
            do {
                let uploaded = try await appState.uploadFile(
                    conversation: conversation, file: file, name: item.name, mimeType: mimeType
                ) { progress in
                    store.updateAttachment(id: id) { $0.uploadProgress = progress }
                }
                guard !Task.isCancelled else { return }
                store.finishUpload(id, as: uploaded)
                // Kept on this phone, for a launch without the computer.
                _ = await hostPicture(of: uploaded, appState: appState)
            } catch {
                guard !Task.isCancelled else { return }
                store.updateAttachment(id: id) {
                    $0.error = error.localizedDescription
                    $0.resumes = !isRefusal(error)
                }
            }
        }
        store.registerUploadTask(id: id, task: task)
    }

    /// The host said no: asked again by itself it would say the same.
    private static func isRefusal(_ error: Error) -> Bool {
        if case .requestFailed = error as? TransportError { true } else { false }
    }

    /// Goes on with what broke off when the connection or the app was gone.
    static func resume(in conversation: String, appState: AppState) {
        for item in appState.draftStore.attachments(for: conversation) where item.resumes {
            send(item.id, from: conversation, appState: appState)
        }
    }

    static func loadPreviews(_ items: [StagedAttachment], appState: AppState) async {
        for item in items where item.lacksPreview {
            let image = await picture(of: item, appState: appState)
            guard !Task.isCancelled else { return }
            appState.draftStore.updateAttachment(id: item.id) {
                $0.previewImage = image
                $0.previewFailed = image == nil
            }
        }
    }

    /// From the copy on this phone while there is one, else from the host.
    private static func picture(of item: StagedAttachment, appState: AppState) async -> UIImage? {
        if let file = item.uploadedFile { return await hostPicture(of: file, appState: appState) }
        guard let copy = item.retryFile else { return nil }
        if item.isVideo { return await VideoAttachment.poster(copy) }
        return await Task.detached(priority: .userInitiated) {
            FileCache.decode(at: copy, maxPixelSize: 256, topOnly: true)?.image
        }.value
    }

    private static func hostPicture(of file: FileObject, appState: AppState) async -> UIImage? {
        guard file.isRenderableInlineImage || file.isVideo else { return nil }
        return try? await appState.fileCache.image(for: "file:\(file.id)#thumb", maxPixelSize: 256, topOnly: true) {
            _ in
            guard await appState.connectionStatus == .connected else { throw TransportError.disconnected }
            return try await appState.readFileData(fileId: file.id, thumb: true)
        }
    }
}

/// While a composer is on screen: its pictures load and what broke off goes on, again each time the computer is back. A
/// chat opens before the connection is there, so the first try alone often comes too early.
struct ComposerUploadUpkeep: ViewModifier {
    let appState: AppState
    let conversationId: String
    let staged: [StagedAttachment]

    private struct Missing: Hashable {
        let pictures: [String]
        let isConnected: Bool
    }

    func body(content: Content) -> some View {
        let isConnected = appState.connectionStatus == .connected
        let missing = staged.filter(\.lacksPreview).map { "\($0.id) \($0.uploadedFile?.id ?? "")" }
        content
            .task(id: Missing(pictures: missing, isConnected: isConnected)) {
                await ComposerUploads.loadPreviews(staged, appState: appState)
            }
            .onChange(of: isConnected, initial: true) { _, isConnected in
                if isConnected { ComposerUploads.resume(in: conversationId, appState: appState) }
            }
    }
}

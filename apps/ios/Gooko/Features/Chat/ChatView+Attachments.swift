import PhotosUI
import SwiftUI
import UIKit
import UniformTypeIdentifiers

/// What the person adds to the composer: each is in the tray at once (a placeholder while a picture is read), then
/// uploaded; one that cannot be read stays as a failed chip, and what goes past the limit is said, not dropped quietly.
extension ChatView {
    /// What the attach sheet hands over: its photos first, then what closed it.
    func handleAttached(_ attached: Attached) {
        handlePickedPhotos(attached.photos)
        if !attached.files.isEmpty { Task { await handlePickedFiles(attached.files) } }
        if let shot = attached.shot { Task { await handleCapturedPhoto(shot) } }
    }

    private func handlePickedPhotos(_ selection: PhotoSelection) {
        let store = appState.draftStore
        for id in selection.removedIds { store.removeAttachment(id: id, for: conversationId) }
        let current = store.attachments(for: conversationId)
        var items: [StagedAttachment] = []
        var additions: [(id: UUID, source: PhotoSelection.Source)] = []
        var room = roomFor(selection.entries.count { $0.stagedId == nil })
        for entry in selection.entries {
            if let id = entry.stagedId {
                if let item = current.first(where: { $0.id == id }) { items.append(item) }
                continue
            }
            let isVideo = entry.isVideo
            guard room > 0 else { continue }
            room -= 1
            let placeholder = StagedAttachment(
                name: L10n.t(isVideo ? "attach.video" : "attach.photo"), previewImage: entry.preview,
                isVideo: isVideo, isPicture: true, assetId: entry.assetId)
            items.append(placeholder)
            additions.append((placeholder.id, entry.source))
        }
        // Keep attachments received from another device while the sheet was open.
        let retained = Set(items.map(\.id))
        items += current.filter { !retained.contains($0.id) }
        if items != current { store.setAttachments(items, for: conversationId) }
        refreshStaged()
        guard !additions.isEmpty else { return }
        Task {
            for (index, item) in additions.enumerated() where isStaged(item.id) {
                await load(item.source, into: item.id, index: index)
            }
        }
    }

    private func load(_ source: PhotoSelection.Source, into id: UUID, index: Int) async {
        let maxBytes = appState.uploadLimits.maxFileBytes
        let data: Data?
        switch source {
        case .staged: return
        case .recent(let asset):
            if asset.mediaType == .video {
                return finishVideo(id, await VideoAttachment.prepare(asset, maxBytes: maxBytes))
            }
            data = await PhotoLibrary.imageData(asset)
        case .picker(let item):
            if VideoAttachment.isVideo(item) {
                return finishVideo(id, await VideoAttachment.prepare(item, maxBytes: maxBytes))
            }
            data = try? await item.loadTransferable(type: Data.self)
        }
        guard let data else { return fail(id, L10n.t("error.photo.unreadable")) }
        await finishImage(id, rawData: data, index: index)
    }

    func handlePastedImages(_ images: [Data]) async {
        let readable = images.filter { !$0.isEmpty }
        let accepted = readable.prefix(roomFor(readable.count))
        let ids = accepted.map { _ in stagePlaceholder(StagedAttachment(name: L10n.t("attach.photo"), isPicture: true))
        }
        for (idx, (rawData, id)) in zip(accepted, ids).enumerated() {
            await finishImage(id, rawData: rawData, index: idx)
        }
    }

    private func handleCapturedPhoto(_ image: UIImage) async {
        guard roomFor(1) > 0 else { return }
        let id = stagePlaceholder(StagedAttachment(name: L10n.t("attach.photo"), isPicture: true))
        guard let prepared = await FileCache.preparePhotoForUpload(image: image, index: 0) else {
            return fail(id, L10n.t("error.photo.unreadable"))
        }
        await upload(id, prepared)
    }

    func handlePickedFiles(_ urls: [URL]) async {
        let maxBytes = appState.uploadLimits.maxFileBytes
        let incoming = await PickedFile.look(urls, maxBytes: maxBytes)
        // The whole batch takes its places at once, before reading a file yields to another picker or paste.
        let room = roomFor(incoming.count { $0.refusal == nil })
        var files: [(url: URL, item: StagedAttachment, mimeType: String)] = []
        for (idx, picked) in PickedFile.joining(incoming, room: room).enumerated() {
            let url = picked.url
            let fileName = url.lastPathComponent.isEmpty ? "file-\(idx + 1)" : url.lastPathComponent
            let ext = url.pathExtension
            let utType = ext.isEmpty ? nil : UTType(filenameExtension: ext)
            let mimeType = utType?.preferredMIMEType ?? "application/octet-stream"
            let isPicture = mimeType.hasPrefix("image/") && mimeType != "image/svg+xml"
            let item = StagedAttachment(name: fileName, isVideo: VideoAttachment.isVideo(url), isPicture: isPicture)
            _ = stagePlaceholder(item)
            if let refusal = picked.refusal {
                fail(item.id, refusal.localizedDescription)
            } else {
                files.append((url, item, mimeType))
            }
        }
        for (idx, file) in files.enumerated() {
            let (url, item, mimeType) = file
            let id = item.id
            guard isStaged(id) else { continue }
            if item.isVideo {
                finishVideo(id, await VideoAttachment.prepare(url, maxBytes: maxBytes))
                continue
            }
            switch await PickedFile.copy(url, maxBytes: maxBytes) {
            case .failure(let error):
                fail(id, error.localizedDescription)
            case .success(let copy):
                // Mapped, not read in: a picture can be as large as any file.
                if item.isPicture, let rawData = try? Data(contentsOf: copy.file, options: .mappedIfSafe),
                    let prepared = await FileCache.preparePhotoForUpload(rawData: rawData, index: idx)
                {
                    try? FileManager.default.removeItem(at: copy.file)
                    await upload(id, prepared)
                    continue
                }
                guard isStaged(id) else {
                    try? FileManager.default.removeItem(at: copy.file)
                    continue
                }
                // A picture it cannot read (a PSD, an icon) goes as the file it is, shown as one.
                appState.draftStore.updateAttachment(id: id) {
                    if $0.isPicture { $0 = StagedAttachment(id: id, name: item.name) }
                    $0.byteSize = copy.size
                }
                refreshStaged()
                startUpload(id, file: copy.file, mimeType: mimeType)
            }
        }
    }

    /// How many more fit; when fewer than `wanted`, the person is told the rest were left out.
    private func roomFor(_ wanted: Int) -> Int {
        let limits = appState.uploadLimits
        let room = limits.room(beside: appState.draftStore.attachments(for: conversationId))
        if wanted > room {
            attachNotice = L10n.t("composer.attachLimit", limits.maxFiles)
            errorHapticTick += 1
        }
        return min(wanted, room)
    }

    private func stagePlaceholder(_ staged: StagedAttachment) -> UUID {
        appState.draftStore.appendAttachment(staged, for: conversationId)
        refreshStaged()
        return staged.id
    }

    private func refreshStaged() {
        stagedAttachments = appState.draftStore.attachments(for: conversationId)
    }

    /// Still in a draft: one taken out while it was read is not uploaded.
    private func isStaged(_ id: UUID) -> Bool {
        appState.draftStore.holdsAttachment(id)
    }

    private func fail(_ id: UUID, _ message: String) {
        guard isStaged(id) else { return }
        appState.draftStore.updateAttachment(id: id) { $0.error = message }
        refreshStaged()
        errorHapticTick += 1
    }

    private func finishImage(_ id: UUID, rawData: Data, index: Int) async {
        guard let prepared = await FileCache.preparePhotoForUpload(rawData: rawData, index: index) else {
            return fail(id, L10n.t("error.photo.unreadable"))
        }
        await upload(id, prepared)
    }

    private func upload(_ id: UUID, _ prepared: PreparedPhotoUpload) async {
        guard isStaged(id) else { return }
        appState.draftStore.updateAttachment(id: id) {
            $0.name = prepared.fileName
            $0.previewImage = prepared.previewImage ?? $0.previewImage
            $0.byteSize = prepared.data.count
        }
        refreshStaged()
        do {
            startUpload(id, file: try await PickedFile.write(prepared.data), mimeType: prepared.mimeType)
        } catch {
            fail(id, error.localizedDescription)
        }
    }

    private func finishVideo(_ id: UUID, _ result: Result<VideoAttachment.Prepared, Error>) {
        switch result {
        case .success(let video):
            guard isStaged(id) else {
                try? FileManager.default.removeItem(at: video.file)
                return
            }
            appState.draftStore.updateAttachment(id: id) {
                $0.name = video.name
                $0.previewImage = video.poster ?? $0.previewImage
                $0.byteSize = video.size
            }
            refreshStaged()
            startUpload(id, file: video.file, mimeType: video.mimeType)
        case .failure(let error):
            fail(id, error.localizedDescription)
        }
    }

    /// A tap on a chip that failed: what did not go up is sent again, a picture that could not be read is read again.
    func retryStagedAttachment(id: UUID) {
        guard let item = appState.draftStore.attachment(id) else { return }
        UIImpactFeedbackGenerator(style: .light).impactOccurred()
        if item.canRetry {
            ComposerUploads.send(id, from: conversationId, appState: appState)
            refreshStaged()
        } else if item.previewFailed {
            appState.draftStore.updateAttachment(id: id) { $0.previewFailed = false }
            refreshStaged()
            Task { await ComposerUploads.loadPreviews([item], appState: appState) }
        }
    }

    /// Sends `file`, a temporary copy of ours.
    private func startUpload(_ id: UUID, file: URL, mimeType: String) {
        appState.draftStore.setUpload(file, mimeType: mimeType, for: id)
        ComposerUploads.send(id, from: conversationId, appState: appState)
    }
}

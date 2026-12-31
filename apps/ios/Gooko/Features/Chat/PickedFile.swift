import Foundation

/// A file picked in Files, copied out of its security scope off the main actor with its size checked. The upload reads
/// the copy from disk, so a large file never sits in memory whole.
enum PickedFile {
    struct Copy: Sendable {
        /// Ours to remove once uploaded.
        let file: URL
        let size: Int
    }

    static func tooLarge(_ maxBytes: Int) -> TransportError {
        TransportError.requestFailed(L10n.t("error.file.tooLarge", FileSize.text(maxBytes)))
    }

    /// Why a file cannot go up, as far as it can be told without reading it.
    static func refusal(_ url: URL, maxBytes: Int) -> TransportError? {
        let values = try? url.resourceValues(forKeys: [.isDirectoryKey, .fileSizeKey])
        if values?.isDirectory == true { return .requestFailed(L10n.t("error.file.folderUnsupported")) }
        if let size = values?.fileSize, size > maxBytes { return tooLarge(maxBytes) }
        return nil
    }

    struct Incoming: Sendable {
        let url: URL
        let refusal: TransportError?
    }

    static func look(_ urls: [URL], maxBytes: Int) async -> [Incoming] {
        await Task.detached(priority: .userInitiated) {
            urls.map { url in
                let accessed = url.startAccessingSecurityScopedResource()
                defer { if accessed { url.stopAccessingSecurityScopedResource() } }
                return Incoming(url: url, refusal: refusal(url, maxBytes: maxBytes))
            }
        }.value
    }

    /// The files that join the tray when it has `room`: a refused one is shown with its reason and takes no place from
    /// the others, as on the desktop (`sortIncoming`). `test/fixtures/incoming-files.json` holds the cases both run.
    static func joining(_ files: [Incoming], room: Int) -> [Incoming] {
        var left = room
        return files.filter { file in
            if file.refusal != nil { return true }
            left -= 1
            return left >= 0
        }
    }

    /// A picture made ready to go up, in a temporary file of ours.
    static func write(_ data: Data) async throws -> URL {
        try await Task.detached(priority: .userInitiated) {
            let file = FileManager.default.temporaryDirectory.appendingPathComponent("gooko-\(UUID().uuidString).jpg")
            try data.write(to: file)
            return file
        }.value
    }

    static func copy(_ url: URL, maxBytes: Int) async -> Result<Copy, Error> {
        await Task.detached(priority: .userInitiated) {
            let accessed = url.startAccessingSecurityScopedResource()
            defer { if accessed { url.stopAccessingSecurityScopedResource() } }
            let file = FileManager.default.temporaryDirectory.appendingPathComponent("gooko-\(UUID().uuidString)")
            do {
                if let refusal = refusal(url, maxBytes: maxBytes) { throw refusal }
                try FileManager.default.copyItem(at: url, to: file)
                // The copy's own size: a file still coming down from iCloud can say another one before.
                let size = try file.resourceValues(forKeys: [.fileSizeKey]).fileSize ?? 0
                if size > maxBytes { throw Self.tooLarge(maxBytes) }
                if size == 0 { throw TransportError.requestFailed(L10n.t("error.file.empty")) }
                return .success(Copy(file: file, size: size))
            } catch {
                try? FileManager.default.removeItem(at: file)
                return .failure(error)
            }
        }.value
    }
}

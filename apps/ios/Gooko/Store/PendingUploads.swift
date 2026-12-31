import Foundation

/// What is attached to a draft and not on the host yet, on disk until it is there: the app can be closed at any moment,
/// and then finds it again and sends it. Each has a folder of its own with the file and a note of what it is.
struct PendingUploads {
    private struct Note: Codable {
        let draft: String
        let name: String
        let mimeType: String
        let byteSize: Int?
        let isVideo: Bool
        let isPicture: Bool
        let stagedAt: Date
    }

    private static let noteName = "note.json"
    let folder: URL

    /// Takes `file`, a temporary copy of ours, in. Returns where it is now, or nil when it could not be moved.
    func keep(_ file: URL, of item: StagedAttachment, mimeType: String, in draft: String, now: Date) -> URL? {
        let fm = FileManager.default
        let home = folder.appendingPathComponent(item.id.uuidString, isDirectory: true)
        let kept = home.appendingPathComponent(file.lastPathComponent)
        do {
            try fm.createDirectory(at: home, withIntermediateDirectories: true)
            var root = folder
            var values = URLResourceValues()
            // On its way to the computer, and as large as any file: not for iCloud.
            values.isExcludedFromBackup = true
            try? root.setResourceValues(values)
            let note = Note(
                draft: draft, name: item.name, mimeType: mimeType, byteSize: item.byteSize, isVideo: item.isVideo,
                isPicture: item.isPicture, stagedAt: now)
            try JSONEncoder().encode(note).write(to: home.appendingPathComponent(Self.noteName), options: .atomic)
            try fm.moveItem(at: file, to: kept)
            return kept
        } catch {
            try? fm.removeItem(at: home)
            return nil
        }
    }

    func remove(_ id: UUID) {
        try? FileManager.default.removeItem(at: folder.appendingPathComponent(id.uuidString, isDirectory: true))
    }

    func removeAll() {
        try? FileManager.default.removeItem(at: folder)
    }

    /// Those an earlier run of the app left, by their draft and in the order they were attached; none older than `oldest`.
    func restore(notBefore oldest: Date) -> [String: [StagedAttachment]] {
        let fm = FileManager.default
        guard let homes = try? fm.contentsOfDirectory(at: folder, includingPropertiesForKeys: nil) else { return [:] }
        var found: [(note: Note, item: StagedAttachment)] = []
        for home in homes {
            let files = (try? fm.contentsOfDirectory(at: home, includingPropertiesForKeys: nil)) ?? []
            guard let id = UUID(uuidString: home.lastPathComponent),
                let data = try? Data(contentsOf: home.appendingPathComponent(Self.noteName)),
                let note = try? JSONDecoder().decode(Note.self, from: data), note.stagedAt >= oldest,
                let file = files.first(where: { $0.lastPathComponent != Self.noteName })
            else {
                try? fm.removeItem(at: home)
                continue
            }
            var item = StagedAttachment(
                id: id, name: note.name, byteSize: note.byteSize, isVideo: note.isVideo, isPicture: note.isPicture)
            item.retryFile = file
            item.retryMimeType = note.mimeType
            item.error = L10n.t("composer.uploadInterrupted")
            item.resumes = true
            found.append((note, item))
        }
        found.sort { $0.note.stagedAt < $1.note.stagedAt }
        return Dictionary(grouping: found, by: \.note.draft).mapValues { $0.map(\.item) }
    }
}

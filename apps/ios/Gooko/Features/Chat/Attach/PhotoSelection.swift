import Photos
import PhotosUI
import SwiftUI

/// A local edit of the tray. Only explicit confirmation passes it to the composer.
struct PhotoSelection {
    enum Source {
        case staged(UUID)
        case recent(PHAsset)
        case picker(PhotosPickerItem)
    }

    struct Entry {
        let assetId: String?
        let source: Source
        /// As the grid showed it: the composer has it at once, while the photo itself is still read.
        var preview: UIImage? = nil
        /// Not one that failed for good (`StagedAttachment.takesPlace`): the message has room beside it.
        var takesPlace = true

        var isVideo: Bool {
            switch source {
            case .staged: false
            case .recent(let asset): asset.mediaType == .video
            case .picker(let item): VideoAttachment.isVideo(item)
            }
        }

        /// From the photo library, by either way.
        var isFromPhotos: Bool {
            if case .picker = source { return true }
            return assetId != nil
        }

        /// Whether the picker's `item` is this one. It has no identifier for some, such as those of a shared album.
        func isSame(as item: PhotosPickerItem) -> Bool {
            if let id = item.itemIdentifier { return id == assetId }
            if case .picker(let own) = source { return own == item }
            return false
        }

        var stagedId: UUID? {
            if case .staged(let id) = source { return id }
            return nil
        }
    }

    private let original: [Entry]
    private(set) var entries: [Entry]
    let limit: Int

    init(staged: [StagedAttachment], limit: Int) {
        original = staged.map { Entry(assetId: $0.assetId, source: .staged($0.id), takesPlace: $0.takesPlace) }
        entries = original
        self.limit = limit
    }

    var removedIds: Set<UUID> {
        Set(original.compactMap(\.stagedId)).subtracting(entries.compactMap(\.stagedId))
    }

    var confirmationTitle: String? {
        guard entries.map(\.stagedId) != original.map(\.stagedId) else { return nil }
        let additions = entries.filter { $0.stagedId == nil }
        if additions.isEmpty || !removedIds.isEmpty { return L10n.t("common.done") }
        let videos = additions.count { $0.isVideo }
        if videos == 0 { return L10n.plural("attach.addPhotos", count: additions.count) }
        if videos == additions.count { return L10n.plural("attach.addVideos", count: videos) }
        return L10n.t("attach.addItems", additions.count)
    }

    var full: Bool { entries.count { $0.takesPlace } >= limit }

    /// The picker counts what it shows as selected, also a photo that failed for good.
    var pickerLimit: Int {
        let elsewhere = entries.count { !$0.isFromPhotos && $0.takesPlace }
        return max(0, limit - elsewhere + entries.count { $0.isFromPhotos && !$0.takesPlace })
    }

    /// Nothing can be chosen in the picker. With room for a single photo it does not show the one that is in the tray, and
    /// another would take its place unseen.
    var pickerIsShut: Bool {
        pickerLimit == 0 || (pickerLimit == 1 && entries.contains { $0.stagedId != nil && $0.isFromPhotos })
    }

    func number(for assetId: String) -> Int? {
        entries.firstIndex { $0.assetId == assetId }.map { $0 + 1 }
    }

    mutating func toggle(_ asset: PHAsset, preview: UIImage?) {
        if let index = entries.firstIndex(where: { $0.assetId == asset.localIdentifier }) {
            entries.remove(at: index)
        } else if !full {
            // The composer shows a tall picture from its top, the grid its middle: that one would jump.
            let isTall = FilePreviewRules.isTall(aspect: Double(asset.pixelWidth) / Double(max(1, asset.pixelHeight)))
            entries.append(entry(for: asset.localIdentifier, source: .recent(asset), preview: isTall ? nil : preview))
        }
    }

    // A single-selection picker doesn't support preselection.
    var preselected: [PhotosPickerItem] {
        guard pickerLimit > 1 else { return [] }
        return entries.compactMap(\.assetId).map { PhotosPickerItem(itemIdentifier: $0) }
    }

    mutating func applyPicker(_ items: [PhotosPickerItem]) {
        entries.removeAll { entry in entry.isFromPhotos && !items.contains(where: entry.isSame) }
        for item in items where !full && !entries.contains(where: { $0.isSame(as: item) }) {
            entries.append(entry(for: item.itemIdentifier, source: .picker(item)))
        }
    }

    private func entry(for assetId: String?, source: Source, preview: UIImage? = nil) -> Entry {
        // Re-selecting an existing upload within the same sheet should not upload it twice.
        if let assetId, let existing = original.first(where: { $0.assetId == assetId }) { return existing }
        return Entry(assetId: assetId, source: source, preview: preview)
    }
}

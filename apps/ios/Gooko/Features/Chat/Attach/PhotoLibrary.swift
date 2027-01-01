import Photos

/// Reads the photo library, once the person lets the app see all of it.
enum PhotoLibrary {
    /// Every photo and video, what came in last first: a screenshot of a moment ago is at the top. Only as much of it is
    /// read as is shown.
    static func all() async -> PHFetchResult<PHAsset> {
        await Task.detached(priority: .userInitiated) {
            let options = PHFetchOptions()
            options.sortDescriptors = [NSSortDescriptor(key: "addedDate", ascending: false)]
            options.predicate = NSPredicate(
                format: "mediaType == %d OR mediaType == %d",
                PHAssetMediaType.image.rawValue, PHAssetMediaType.video.rawValue)
            return PHAsset.fetchAssets(with: options)
        }.value
    }

    static func imageData(_ asset: PHAsset) async -> Data? {
        await withCheckedContinuation { continuation in
            let options = PHImageRequestOptions()
            options.isNetworkAccessAllowed = true
            PHImageManager.default().requestImageDataAndOrientation(for: asset, options: options) { data, _, _, _ in
                continuation.resume(returning: data)
            }
        }
    }
}

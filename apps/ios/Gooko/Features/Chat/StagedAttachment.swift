import Foundation
import UIKit

extension UploadLimits {
    /// How many more go with a message whose tray holds these.
    func room(beside tray: [StagedAttachment]) -> Int {
        max(0, maxFiles - tray.count { $0.takesPlace })
    }
}

/// One staged attachment (photo or file) being uploaded or edited in the chat composer.
public struct StagedAttachment: Identifiable, Equatable, Sendable {
    public let id: UUID
    /// Name, picture and size are known only once a picture is read (it is in the tray from the moment it is picked).
    public var name: String
    public var previewImage: UIImage?
    public var byteSize: Int?
    /// A video: `previewImage` is its poster frame.
    public let isVideo: Bool
    /// A photo or video: shown as a picture, with a placeholder until its preview is read.
    public let isPicture: Bool
    /// The Photos item it came from in the attach sheet, which keeps it selected there.
    public let assetId: String?
    public var uploadedFile: FileObject?
    public var uploadProgress: Double
    public var error: String?
    /// What is sent, a copy of ours: until it is up, so that it can be sent again after it failed or the app was closed.
    public var retryFile: URL?
    public var retryMimeType: String?
    /// It broke off because the connection or the app was gone: it goes on by itself once the computer is there.
    var resumes = false
    /// Its picture could not be read, for now: the tray has a mark in its place, and a tap tries again.
    var previewFailed = false

    public var canRetry: Bool { error != nil && retryFile != nil && retryMimeType != nil }

    /// Its picture is somewhere, on the host or in our copy, and not read yet.
    var lacksPreview: Bool {
        guard previewImage == nil else { return false }
        if let uploadedFile { return uploadedFile.isRenderableInlineImage || uploadedFile.isVideo }
        return isPicture && retryFile != nil
    }

    /// Not tried yet, or to be tried again.
    var awaitsPreview: Bool { lacksPreview && !previewFailed }

    /// How its upload stands, for the chip of a file and for VoiceOver: why it failed, or that it is under way. Nil once it
    /// is up.
    var uploadState: String? {
        error ?? (uploadedFile == nil ? L10n.t("composer.uploading") : nil)
    }

    /// Whether it counts towards the message's limit: one that can never go up (too large, a folder, unreadable) only says
    /// why until it is removed.
    var takesPlace: Bool { error == nil || canRetry }

    public static func == (lhs: StagedAttachment, rhs: StagedAttachment) -> Bool {
        lhs.id == rhs.id
            // A picture loaded later (a draft's attachment from another device) must reach the composer's tray.
            && lhs.previewImage === rhs.previewImage
            && lhs.name == rhs.name
            && lhs.byteSize == rhs.byteSize
            && lhs.uploadedFile?.id == rhs.uploadedFile?.id
            && lhs.uploadProgress == rhs.uploadProgress
            && lhs.error == rhs.error
            && lhs.canRetry == rhs.canRetry
            && lhs.previewFailed == rhs.previewFailed
    }

    public init(
        id: UUID = UUID(),
        name: String,
        previewImage: UIImage? = nil,
        byteSize: Int? = nil,
        isVideo: Bool = false,
        isPicture: Bool = false,
        assetId: String? = nil
    ) {
        self.id = id
        self.name = name
        self.previewImage = previewImage
        self.byteSize = byteSize
        self.isVideo = isVideo
        self.isPicture = isPicture || isVideo || previewImage != nil
        self.assetId = assetId
        self.uploadedFile = nil
        self.uploadProgress = 0
        self.error = nil
    }
}

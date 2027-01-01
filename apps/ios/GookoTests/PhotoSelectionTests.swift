import Foundation
import Photos
import PhotosUI
import SwiftUI
import Testing
@testable import Gooko

@Suite("Attachment sheet")
struct PhotoSelectionTests {
    @Test("Choosing and then clearing photos keeps the original file and leaves the draft untouched")
    func cancelBeforeDismissal() {
        let file = StagedAttachment(name: "notes.txt")
        var selection = PhotoSelection(staged: [file], limit: 12)
        selection.applyPicker([PhotosPickerItem(itemIdentifier: "a"), PhotosPickerItem(itemIdentifier: "b")])
        #expect(selection.number(for: "a") == 2)
        #expect(selection.number(for: "b") == 3)
        selection.applyPicker([])
        #expect(selection.entries.compactMap(\.stagedId) == [file.id])
        #expect(selection.entries.count == 1)
        #expect(selection.removedIds.isEmpty)
    }

    @Test("An existing photo can be deselected, reselected and preselected without uploading again")
    func reselect() {
        let original = StagedAttachment(name: "photo.jpg", assetId: "a")
        var selection = PhotoSelection(staged: [original], limit: 12)
        let b = PhotosPickerItem(itemIdentifier: "b")
        let preselected = selection.preselected
        #expect(preselected.map(\.itemIdentifier) == ["a"])
        selection.applyPicker([b])
        #expect(selection.removedIds == [original.id])
        selection.applyPicker([b] + preselected)
        #expect(selection.number(for: "a") == 2)
        #expect(selection.entries.last?.stagedId == original.id)
        #expect(selection.removedIds.isEmpty)
    }

    @Test("Files and photos share twelve slots, including when one slot remains")
    func mixedLimit() {
        let files = (0..<11).map { StagedAttachment(name: "file-\($0)") }
        var selection = PhotoSelection(staged: files, limit: 12)
        #expect(selection.pickerLimit == 1)
        selection.applyPicker([PhotosPickerItem(itemIdentifier: "a"), PhotosPickerItem(itemIdentifier: "b")])
        #expect(selection.full)
        #expect(selection.number(for: "a") == 12)
        #expect(selection.number(for: "b") == nil)
        #expect(selection.preselected.isEmpty)
    }

    @Test("With room for one photo the picker never trades the one in the tray for another")
    func lastPlace() {
        let files = (0..<11).map { StagedAttachment(name: "file-\($0)") }
        let taken = PhotoSelection(staged: files + [StagedAttachment(name: "a.jpg", assetId: "a")], limit: 12)
        #expect(taken.pickerIsShut)
        var free = PhotoSelection(staged: files, limit: 12)
        #expect(!free.pickerIsShut)
        free.applyPicker([PhotosPickerItem(itemIdentifier: "a")])
        #expect(!free.pickerIsShut)
        free.applyPicker([])
        #expect(!free.full)
        #expect(PhotoSelection(staged: files + [files[0]], limit: 12).pickerIsShut)
    }

    @Test("Opening the full picker again keeps pending sources and skips duplicate asset identifiers")
    func preservesSource() throws {
        var selection = PhotoSelection(staged: [], limit: 12)
        let a = PhotosPickerItem(itemIdentifier: "a")
        let b = PhotosPickerItem(itemIdentifier: "b")
        selection.applyPicker([a, b, a])
        #expect(selection.entries.count == 2)
        selection.applyPicker(selection.preselected)
        #expect(selection.entries.count == 2)
        guard case .picker(let first) = try #require(selection.entries.first).source else {
            Issue.record("Missing picker source")
            return
        }
        #expect(first == a)
    }

    @Test("The confirmation counts only new photos and disappears when the sheet matches the tray")
    func confirmation() {
        L10n.withLanguage(.zhHans) {
            let previous = StagedAttachment(name: "old.jpg", assetId: "old")
            var selection = PhotoSelection(staged: [previous], limit: 12)
            let original = selection.preselected
            #expect(selection.confirmationTitle == nil)
            let first = PhotosPickerItem(itemIdentifier: "first")
            let second = PhotosPickerItem(itemIdentifier: "second")
            selection.applyPicker(original + [first])
            #expect(selection.confirmationTitle == "添加 1 张照片")
            selection.applyPicker(original + [first, second])
            #expect(selection.confirmationTitle == "添加 2 张照片")
            selection.applyPicker(original)
            #expect(selection.confirmationTitle == nil)
            selection.applyPicker([])
            #expect(selection.confirmationTitle == "完成")
        }
    }

    @MainActor
    private final class Message {
        private(set) var got: [Attached] = []
        func add(_ attached: Attached) { got.append(attached) }
    }

    @MainActor
    private func sheet(staged: [StagedAttachment] = [], limit: Int = 12) -> (AttachModel, Message) {
        let message = Message()
        return (AttachModel(staged: staged, limit: limit, onAdd: message.add), message)
    }

    @MainActor
    @Test("Leaving Files or the camera with nothing keeps the sheet open and the chosen photos chosen")
    func leavingASourceKeepsTheSelection() {
        let (model, message) = sheet()
        model.selection.applyPicker([PhotosPickerItem(itemIdentifier: "a"), PhotosPickerItem(itemIdentifier: "b")])
        model.source = .files
        model.add(files: .success([]))
        model.add(files: .failure(CocoaError(.userCancelled)))
        model.source = .camera
        model.source = nil
        #expect(model.selection.entries.map(\.assetId) == ["a", "b"])
        #expect(!model.isDone)
        #expect(model.notice == nil)
        #expect(message.got.isEmpty)
    }

    @MainActor
    @Test("Files and a shot go into the message together with the photos chosen before them")
    func sourcesBringThePhotosAlong() throws {
        let file = URL(fileURLWithPath: "/tmp/notes.txt")
        let (files, first) = sheet()
        files.selection.applyPicker([PhotosPickerItem(itemIdentifier: "a")])
        files.add(files: .success([file]))
        #expect(files.isDone)
        let withFiles = try #require(first.got.first)
        #expect(withFiles.photos.entries.map(\.assetId) == ["a"])
        #expect(withFiles.files == [file])

        let (camera, second) = sheet()
        camera.selection.applyPicker([PhotosPickerItem(itemIdentifier: "a")])
        camera.add(shot: UIImage())
        let withShot = try #require(second.got.first)
        #expect(withShot.photos.entries.map(\.assetId) == ["a"])
        #expect(withShot.shot != nil)
    }

    @MainActor
    @Test("A second tap while the sheet slides away adds nothing twice")
    func addsOnce() {
        let (model, message) = sheet()
        model.selection.applyPicker([PhotosPickerItem(itemIdentifier: "a")])
        model.addPhotos()
        model.addPhotos()
        model.add(shot: UIImage())
        #expect(message.got.count == 1)
    }

    @MainActor
    @Test("The sheet says that nothing more fits, and no longer once one is taken out")
    func saysWhenFull() {
        let staged = [StagedAttachment(name: "a.jpg", assetId: "a"), StagedAttachment(name: "notes.txt")]
        let (model, _) = sheet(staged: staged, limit: 2)
        #expect(model.notice == L10n.t("composer.attachLimit", 2))
        model.selection.applyPicker([])
        #expect(model.notice == nil)
    }

    @Test(
        "Only who lets the app see every photo gets its own grid; for the others the system shows the whole library",
        arguments: [
            (PHAuthorizationStatus.authorized, PhotoSource.app), (.limited, .system), (.denied, .system),
            (.restricted, .system), (.notDetermined, .asking),
        ])
    func photoSource(access: PHAuthorizationStatus, source: PhotoSource) {
        #expect(PhotoSource(access) == source)
    }

    @MainActor
    @Test("A tile of the grid is a square of its picture, however wide that is, and says whether it is chosen")
    func tile() {
        let wide = UIGraphicsImageRenderer(size: CGSize(width: 400, height: 100)).image { _ in }
        let cell = PhotoCell(frame: CGRect(x: 0, y: 0, width: 100, height: 100))
        cell.picture = wide
        cell.layoutIfNeeded()
        for view in cell.contentView.subviews { #expect(cell.bounds.contains(view.frame)) }

        cell.show(number: nil, of: 0, canChoose: true)
        #expect(cell.accessibilityTraits == .button)
        #expect(cell.accessibilityValue == nil)
        cell.show(number: 2, of: 3, canChoose: false)
        #expect(cell.accessibilityTraits.contains(.selected))
        #expect(cell.accessibilityValue == L10n.t("attach.selected", 2, 3))
        cell.show(number: nil, of: 3, canChoose: false)
        #expect(cell.accessibilityTraits.contains(.notEnabled))
    }

    @MainActor
    @Test("Only a tile of the first row reaches above itself, under the bar, and no longer once it stands lower")
    func firstRow() {
        let cell = PhotoCell(frame: CGRect(x: 0, y: 0, width: 100, height: 100))
        func top(at y: CGFloat) -> CGFloat? {
            let place = UICollectionViewLayoutAttributes(forCellWith: IndexPath(item: 0, section: 0))
            place.frame = CGRect(x: 0, y: y, width: 100, height: 100)
            cell.apply(place)
            cell.layoutIfNeeded()
            return cell.contentView.subviews.filter { !$0.isHidden }.map(\.frame.minY).min()
        }
        #expect(top(at: 0) == -100)
        #expect(top(at: 102) == 0)
        #expect(top(at: 0) == -100)

        // Nothing more fits: a picture that pales below the bar and not behind it would show a seam.
        cell.show(number: nil, of: 12, canChoose: false)
        let pictures = cell.contentView.subviews.compactMap { $0 as? UIImageView }
        #expect(pictures.count == 2)
        #expect(Set(pictures.map(\.alpha)).count == 1)
    }

    @MainActor
    @Test("Three pictures in a row on every upright iPhone, and no larger ones on its side")
    func columns() {
        for width in [320, 375, 386, 402, 440] { #expect(PhotoGridLayout.columns(in: CGFloat(width)) == 3) }
        #expect(PhotoGridLayout.columns(in: 667) == 4)
        #expect(PhotoGridLayout.columns(in: 832) == 5)
    }
}

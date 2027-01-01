import PhotosUI
import SwiftUI

/// The system's own picker in the attach sheet, for a person who does not let the app see all photos: it runs outside the
/// app, shows the whole library and hands over only what is chosen. It takes a moment to load, which `PhotoGrid` does not.
struct SystemPhotoGrid: View {
    @Binding var selection: PhotoSelection
    @State private var items: [PhotosPickerItem]

    init(selection: Binding<PhotoSelection>) {
        _selection = selection
        _items = State(initialValue: selection.wrappedValue.preselected)
    }

    var body: some View {
        PhotosPicker(
            selection: $items,
            maxSelectionCount: max(1, selection.pickerLimit),
            selectionBehavior: .continuousAndOrdered,
            matching: .any(of: [.images, .videos]),
            photoLibrary: .shared()
        ) {
            EmptyView()
        }
        .photosPickerStyle(.inline)
        .photosPickerDisabledCapabilities([.search, .collectionNavigation, .selectionActions])
        // Its bars give way to the sheet's own.
        .photosPickerAccessoryVisibility(.hidden, edges: .all)
        .removePickerLocation()
        .disabled(selection.pickerIsShut)
        .onChange(of: items) { selection.applyPicker(items) }
    }
}

extension View {
    @ViewBuilder
    func removePickerLocation() -> some View {
        if #available(iOS 27, *) {
            photosPickerMetadataOptions(.removeLocation)
        } else {
            self
        }
    }
}

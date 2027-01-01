import Photos
import SwiftUI

/// What goes into the message when the attach sheet closes: the photos chosen in it, and the files or the shot that
/// closed it.
struct Attached {
    var photos: PhotoSelection
    var files: [URL] = []
    var shot: UIImage? = nil
}

/// What is chosen while the attach sheet is open. Camera and Files open over the sheet: left without anything, they
/// leave the chosen photos as they were; what they bring goes into the message together with the photos.
@MainActor
@Observable
final class AttachModel {
    enum Source { case camera, files }

    var selection: PhotoSelection
    /// Open over the sheet.
    var source: Source? { didSet { if source != nil { problem = nil } } }
    /// Files could not be read.
    private(set) var problem: String?
    /// It has handed over what it had and slides away: a second tap adds nothing twice.
    private(set) var isDone = false
    private let onAdd: (Attached) -> Void

    init(staged: [StagedAttachment], limit: Int, onAdd: @escaping (Attached) -> Void) {
        selection = PhotoSelection(staged: staged, limit: limit)
        self.onAdd = onAdd
    }

    /// The line over the photos: why nothing more can be chosen, or what went wrong.
    var notice: String? {
        problem ?? (selection.full ? L10n.t("composer.attachLimit", selection.limit) : nil)
    }

    func addPhotos() {
        finish(Attached(photos: selection))
    }

    func add(shot: UIImage) {
        finish(Attached(photos: selection, shot: shot))
    }

    func add(files: Result<[URL], Error>) {
        switch files {
        case .success(let urls):
            if !urls.isEmpty { finish(Attached(photos: selection, files: urls)) }
        case .failure(let error): problem = error.textUnlessCancelled
        }
    }

    private func finish(_ attached: Attached) {
        guard !isDone else { return }
        isDone = true
        onAdd(attached)
    }
}

/// Puts things into the message: the photo library, from half a screen up to a whole one, with the camera and the files
/// in its bar and one button over it once something is chosen. Nothing in it moves for a choice. Who opened it closes it
/// with `onAdd`, and with it what is open over it.
struct AttachSheet: View {
    @State private var model: AttachModel
    @State private var access = PHPhotoLibrary.authorizationStatus(for: .readWrite)
    @State private var confirmationHeight: CGFloat = 0
    @Environment(\.dismiss) private var dismiss

    init(staged: [StagedAttachment], limit: Int, onAdd: @escaping (Attached) -> Void) {
        _model = State(initialValue: AttachModel(staged: staged, limit: limit, onAdd: onAdd))
    }

    var body: some View {
        NavigationStack {
            photos
                .ignoresSafeArea()
                .overlay { AttachHead() }
                .overlay(alignment: .bottom) { confirmation.onHeight { confirmationHeight = $0 } }
                .sheetGround()
                .navigationBarTitleDisplayMode(.inline)
                .sheetClose { dismiss() }
                .toolbar {
                    ToolbarItem(placement: .topBarTrailing) {
                        sourceButton(.camera, L10n.t("composer.camera"), icon: .camera1)
                            .disabled(!CameraPicker.isAvailable || model.selection.full)
                    }
                    ToolbarSpacer(.fixed, placement: .topBarTrailing)
                    ToolbarItem(placement: .topBarTrailing) {
                        sourceButton(.files, L10n.t("common.files"), icon: .folder1)
                            .disabled(model.selection.full)
                    }
                }
        }
        .presentationDetents([.medium, .large])
        .presentationDragIndicator(.visible)
        .task {
            if access == .notDetermined { access = await PHPhotoLibrary.requestAuthorization(for: .readWrite) }
        }
        .sensoryFeedback(.selection, trigger: model.selection.entries.count)
        .fullScreenCover(isPresented: isOpen(.camera)) {
            CameraPicker { model.add(shot: $0) }.ignoresSafeArea()
        }
        .fileImporter(isPresented: isOpen(.files), allowedContentTypes: [.item], allowsMultipleSelection: true) {
            model.add(files: $0)
        }
    }

    @ViewBuilder
    private var photos: some View {
        switch PhotoSource(access) {
        case .asking: Color.clear
        case .app: PhotoGrid(selection: $model.selection, bottomRoom: confirmationHeight)
        case .system: SystemPhotoGrid(selection: $model.selection)
        }
    }

    private var confirmation: some View {
        VStack(spacing: 8) {
            if let notice = model.notice {
                Text(notice)
                    .font(GookoFont.secondary)
                    .multilineTextAlignment(.center)
                    .padding(.horizontal, 16)
                    .padding(.vertical, 8)
                    .glassEffect(.regular, in: RoundedRectangle(cornerRadius: Radius.large, style: .continuous))
                    .motionTransition(.opacity)
            }
            if let title = model.selection.confirmationTitle {
                WideButton(title: title) { model.addPhotos() }
                    .motionTransition(.opacity.combined(with: .offset(y: 12)))
            }
        }
        .padding(.horizontal, PageMetrics.sheetBlockMargin)
        .padding(.bottom, 8)
        .animation(.snappy(duration: 0.2), value: model.notice)
        .animation(.snappy(duration: 0.2), value: model.selection.confirmationTitle == nil)
    }

    private func sourceButton(_ source: AttachModel.Source, _ title: String, icon: AppIcon) -> some View {
        Button {
            model.source = source
        } label: {
            Label(title, icon: icon)
        }
    }

    private func isOpen(_ source: AttachModel.Source) -> Binding<Bool> {
        Binding(get: { model.source == source }, set: { if !$0, model.source == source { model.source = nil } })
    }
}

/// Behind the sheet's bar: plain ground as the sheet opens, and what is scrolled there goes out of focus and pales towards
/// the top, as a chat does under its own bar. The system's effect is not there until something is scrolled: the photos
/// would start at a hard edge, and be in a haze a moment later.
private struct AttachHead: View {
    /// How far it reaches over the first row, which then starts in a soft edge of some 4 points, as in Photos.
    private static let softEdge: CGFloat = 8

    @Environment(\.accessibilityReduceTransparency) private var isSolid

    var body: some View {
        GeometryReader { page in
            let bar = page.safeAreaInsets.top
            Group {
                if isSolid { Color(uiColor: PageMetrics.sheetGround) } else { EdgeBlur() }
            }
            .frame(height: isSolid ? bar : bar + Self.softEdge)
            .offset(y: -bar)
        }
        .allowsHitTesting(false)
    }

    private struct EdgeBlur: UIViewRepresentable {
        func makeUIView(context _: Context) -> ChatEdgeBlurView {
            let view = ChatEdgeBlurView(edge: .top)
            view.fadeLength = 28
            return view
        }

        func updateUIView(_: ChatEdgeBlurView, context _: Context) {}
    }
}

/// Where the photos in the sheet come from.
enum PhotoSource {
    /// The person is being asked: the answer says which of the others it is.
    case asking
    /// `PhotoGrid`, there with the sheet. Only with the whole library: with some photos of it, or none, the one wanted is
    /// mostly missing.
    case app
    /// `SystemPhotoGrid`: everything is in it and the app is given none of it.
    case system

    init(_ access: PHAuthorizationStatus) {
        switch access {
        case .notDetermined: self = .asking
        case .authorized: self = .app
        default: self = .system
        }
    }
}

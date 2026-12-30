import SwiftUI
import UIKit

/// The share sheet's page: every assistant, one tap each.
struct ShareView: View {
    let model: ShareModel
    let place: SharePlace
    let onCancel: () -> Void

    var body: some View {
        if place.coversScreen {
            ShareCard(title: title, isReady: place.isReady, onLeaving: { model.isLeaving = $0 }, onClosed: close) {
                content
            }
        } else {
            VStack(spacing: 0) {
                ShareHeader(title: title, onClose: close)
                ScrollView { content.frame(maxWidth: .infinity) }
                    .scrollBounceBehavior(.basedOnSize)
            }
            .background(Color(uiColor: .systemBackground))
        }
    }

    private var isChoosing: Bool { model.phase == .choosing && !model.assistants.isEmpty }

    private var title: String? { isChoosing ? L10n.t("share.title") : nil }

    private func close() {
        model.abandon()
        if case .saved = model.phase { model.finish() } else { onCancel() }
    }

    @ViewBuilder
    private var content: some View {
        switch model.phase {
        case .saved(let name):
            message(.checkCircle2, L10n.t("share.saved", name), hint: L10n.t("share.savedHint"))
        case .failed:
            message(.exclamationCircle, L10n.t("share.failed"))
        case .choosing where model.assistants.isEmpty:
            message(
                .bubbles, L10n.t("share.noAssistants"), hint: L10n.t("share.noAssistantsHint"))
        case .choosing:
            VStack(spacing: 20) {
                if model.unreadable > 0 {
                    Text(L10n.plural("share.unreadable", count: model.unreadable))
                        .font(GookoFont.meta)
                        .multilineTextAlignment(.center)
                        .padding(.horizontal, 20)
                }
                AssistantGrid(assistants: model.assistants, chosen: model.chosen, onChoose: model.choose)
                    .padding(.horizontal, 8)
            }
        }
    }

    /// Not `ContentUnavailableView`, which takes all the height there is: the card is as high as its contents.
    private func message(_ icon: AppIcon, _ text: String, hint: String? = nil) -> some View {
        VStack(spacing: 6) {
            Image(icon: icon)
                .font(GookoFont.hero)
                .foregroundStyle(.secondary)
                .padding(.bottom, 6)
            Text(text)
                .font(GookoFont.bodySemibold)
            if let hint {
                Text(hint)
                    .font(GookoFont.secondary)
                    .foregroundStyle(.secondary)
            }
        }
        .multilineTextAlignment(.center)
        .padding(.horizontal, 32)
        .padding(.bottom, 16)
    }
}

/// The assistants side by side, a picture over a name: four fill a row, fewer stand together in its middle.
private struct AssistantGrid: View {
    let assistants: [SharedAssistant]
    let chosen: String?
    let onChoose: (SharedAssistant) -> Void
    @Environment(\.dynamicTypeSize) private var typeSize

    private var columns: Int { typeSize.isAccessibilitySize ? 2 : 4 }

    var body: some View {
        Grid(alignment: .top, horizontalSpacing: 0, verticalSpacing: 20) {
            ForEach(Array(stride(from: 0, to: assistants.count, by: columns)), id: \.self) { first in
                GridRow {
                    ForEach(assistants[first..<min(first + columns, assistants.count)]) { assistant in
                        Button {
                            onChoose(assistant)
                        } label: {
                            cell(assistant)
                        }
                        .buttonStyle(.borderless)
                        .opacity(chosen == nil || chosen == assistant.id ? 1 : 0.4)
                    }
                }
            }
        }
        .allowsHitTesting(chosen == nil)
        .animation(.easeOut(duration: 0.15), value: chosen)
    }

    private func cell(_ assistant: SharedAssistant) -> some View {
        VStack(spacing: 8) {
            avatar(assistant)
            Text(assistant.name)
                .font(GookoFont.meta)
                .foregroundStyle(Color(uiColor: .label))
                .multilineTextAlignment(.center)
                .lineLimit(2)
                .padding(.horizontal, 4)
        }
        // A share of the row, and on a wide screen no more than on a large phone.
        .frame(maxWidth: 440 / CGFloat(columns))
        .contentShape(Rectangle())
    }

    private func avatar(_ assistant: SharedAssistant) -> some View {
        Color.clear
            .frame(width: 64, height: 64)
            .overlay {
                if let image = UIImage(data: assistant.avatar) {
                    Image(uiImage: image).resizable().scaledToFill().allowsHitTesting(false)
                }
            }
            .overlay {
                if chosen == assistant.id {
                    Color.black.opacity(0.4)
                    ProgressView().tint(.white)
                }
            }
            .clipShape(Circle())
            .accessibilityHidden(true)
    }
}

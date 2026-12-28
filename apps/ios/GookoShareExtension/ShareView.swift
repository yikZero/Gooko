import SwiftUI
import UIKit

/// The share sheet's page: every assistant, one tap each.
struct ShareView: View {
    let model: ShareModel
    let place: SharePlace
    let onCancel: () -> Void

    var body: some View {
        if place.coversScreen {
            ShareCard(title: title, isReady: place.isReady, onClosed: close) { content }
        } else {
            VStack(spacing: 0) {
                ShareHeader(title: title, onClose: close)
                ScrollView { content }
                    .scrollBounceBehavior(.basedOnSize)
            }
            .background(Color(uiColor: .systemBackground))
        }
    }

    private var isChoosing: Bool { model.phase == .choosing && !model.assistants.isEmpty }

    private var title: String? { isChoosing ? L10n.t("share.title") : nil }

    private func close() {
        if case .saved = model.phase { model.finish() } else { onCancel() }
    }

    @ViewBuilder
    private var content: some View {
        switch model.phase {
        case .saved(let name):
            message("checkmark.circle", L10n.t("share.saved", name), hint: L10n.t("share.savedHint"))
        case .failed:
            message("exclamationmark.circle", L10n.t("share.failed"))
        case .choosing where model.assistants.isEmpty:
            message(
                "bubble.left.and.bubble.right", L10n.t("share.noAssistants"), hint: L10n.t("share.noAssistantsHint"))
        case .choosing:
            VStack(spacing: 20) {
                if model.unreadable > 0 {
                    Text(L10n.plural("share.unreadable", count: model.unreadable))
                        .font(GookoFont.meta)
                        .multilineTextAlignment(.center)
                        .padding(.horizontal, 12)
                }
                AssistantGrid(assistants: model.assistants, chosen: model.chosen, onChoose: model.choose)
            }
            .padding(.top, 8)
            .padding(.horizontal, 12)
        }
    }

    /// Not `ContentUnavailableView`, which takes all the height there is: the card is as high as its contents.
    private func message(_ systemImage: String, _ text: String, hint: String? = nil) -> some View {
        VStack(spacing: 6) {
            Image(systemName: systemImage)
                .font(GookoFont.hero)
                .foregroundStyle(.secondary)
                .padding(.bottom, 6)
                .accessibilityHidden(true)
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

/// The assistants side by side, a picture over a name. Up to four share the row's width evenly.
private struct AssistantGrid: View {
    let assistants: [SharedAssistant]
    let chosen: String?
    let onChoose: (SharedAssistant) -> Void
    @Environment(\.dynamicTypeSize) private var typeSize

    private var columns: Int { min(typeSize.isAccessibilitySize ? 2 : 4, assistants.count) }

    var body: some View {
        Grid(horizontalSpacing: 0, verticalSpacing: 20) {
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
                .lineLimit(1)
                .padding(.horizontal, 4)
        }
        .frame(maxWidth: .infinity)
        .contentShape(Rectangle())
    }

    private func avatar(_ assistant: SharedAssistant) -> some View {
        Color.clear
            .frame(width: 60, height: 60)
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

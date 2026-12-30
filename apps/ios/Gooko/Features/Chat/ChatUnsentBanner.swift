import SwiftUI

/// Over the composer: messages the turn ended without, to take back or to let go.
struct ChatUnsentBanner: View {
    let messages: [QueuedMessage]
    /// Puts them back in the composer; nil where nothing can be sent.
    let onRestore: (() -> Void)?
    let onDismiss: () -> Void

    var body: some View {
        VStack(alignment: .leading, spacing: 6) {
            // Longer words, or larger ones: the buttons go under them.
            ViewThatFits(in: .horizontal) {
                HStack {
                    title.lineLimit(1)
                    Spacer(minLength: 12)
                    actions
                }
                VStack(alignment: .leading, spacing: 8) {
                    title
                    actions
                }
            }
            .font(GookoFont.secondaryMedium)
            ForEach(messages) { message in
                Text(message.text.isEmpty ? (message.files ?? []).map(\.name).joined(separator: ", ") : message.text)
                    .font(GookoFont.meta)
                    .foregroundStyle(.secondary)
                    .lineLimit(3)
            }
        }
        .padding(12)
        .background(
            AlertTone.waiting.color.opacity(0.08), in: RoundedRectangle(cornerRadius: Radius.card, style: .continuous))
    }

    private var title: some View {
        Label(L10n.t("chat.undeliveredSteer"), icon: .exclamationCircle)
            .foregroundStyle(AlertTone.waiting.ink)
    }

    private var actions: some View {
        HStack(spacing: 16) {
            if let onRestore {
                Button(L10n.t("chat.unsentRestore"), action: onRestore)
            }
            Button(L10n.t("common.dismiss"), action: onDismiss)
        }
        .lineLimit(1)
    }
}

import SwiftUI

/// The icon at the start of a settings row, as wide for each, so the words after it stand in one column.
struct RowIcon: View {
    let systemImage: String

    var body: some View {
        Image(systemName: systemImage)
            .font(GookoFont.body)
            .foregroundStyle(.secondary)
            .symbolVariant(.none)
            .frame(width: 22, alignment: .center)
            .accessibilityHidden(true)
    }
}

struct SettingsRowLabel: View {
    let title: String
    let systemImage: String

    var body: some View {
        HStack(spacing: 12) {
            RowIcon(systemImage: systemImage)
            Text(title)
                .font(GookoFont.body)
                .foregroundStyle(.primary)
        }
        // Snap PingFang SC's 23.8pt line height to an integer pt so iOS 26 insetGrouped cells never leave a 1px dark seam.
        .frame(minHeight: 24)
    }
}

/// What a switch turns on, and under it what the name leaves out.
struct RowText: View {
    let title: String
    var hint: String? = nil

    var body: some View {
        VStack(alignment: .leading, spacing: 3) {
            Text(title)
                .font(GookoFont.body)
                .foregroundStyle(.primary)
            if let hint {
                Text(hint)
                    .font(GookoFont.meta)
                    .foregroundStyle(.secondary)
                    .fixedSize(horizontal: false, vertical: true)
            }
        }
        .frame(minHeight: 24)
    }
}

/// What a row of a plain list is called, over one line of what there is to say of it; two each at the sizes for
/// accessibility.
struct ListRowText: View {
    let title: String
    var line = ""
    /// What is over: the name is as gray as the line.
    var isDone = false
    @Environment(\.dynamicTypeSize) private var dynamicTypeSize

    var body: some View {
        VStack(alignment: .leading, spacing: 3) {
            Text(title)
                .font(GookoFont.bodyMedium)
                .foregroundStyle(isDone ? .secondary : .primary)
            if !line.isEmpty {
                Text(line)
                    .font(GookoFont.secondary)
                    .foregroundStyle(.secondary)
            }
        }
        .lineLimit(dynamicTypeSize.isAccessibilitySize ? 2 : 1)
    }
}

/// A name, and what it is now at the end of the row.
struct ValueRow: View {
    let title: String
    let value: String
    var color: Color? = nil

    var body: some View {
        LabeledContent {
            Text(value)
                .font(GookoFont.secondaryDigits)
                .foregroundStyle(color ?? .secondary)
                .lineLimit(1)
                .truncationMode(.middle)
        } label: {
            RowText(title: title)
        }
    }
}

/// A small round dot of a state's color, beside the words that say it.
struct StatusDot: View {
    let color: Color
    var size: CGFloat = 6

    var body: some View {
        Circle()
            .fill(color)
            .frame(width: size, height: size)
            .accessibilityHidden(true)
    }
}

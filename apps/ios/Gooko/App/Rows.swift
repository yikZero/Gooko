import SwiftUI

/// The icon at the start of a settings row, as wide for each, so the words after it stand in one column.
struct RowIcon: View {
    let icon: AppIcon

    var body: some View {
        Image(icon: icon)
            .font(GookoFont.body)
            .foregroundStyle(.muted)
            .frame(width: 22, alignment: .center)
    }
}

struct SettingsRowLabel: View {
    let title: String
    let icon: AppIcon

    var body: some View {
        HStack(spacing: 12) {
            RowIcon(icon: icon)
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
                    .font(GookoFont.secondary)
                    .foregroundStyle(.muted)
                    .fixedSize(horizontal: false, vertical: true)
            }
        }
        .frame(minHeight: 24)
    }
}

/// The icon of a row in the column of marks (`GookoList.markWidth`).
struct ListRowIcon: View {
    let icon: AppIcon

    var body: some View {
        Image(icon: icon)
            .font(GookoFont.body)
            .foregroundStyle(.muted)
            // The column stays as wide as it is.
            .dynamicTypeSize(...DynamicTypeSize.xxxLarge)
            .frame(width: GookoList.markWidth)
            .accessibilityHidden(true)
    }
}

/// A task's mark in that column, in the middle of its title's line; a faint dot when it has none.
struct ListRowMark: View {
    let mark: RowMark?

    var body: some View {
        Text(verbatim: " ")
            .font(GookoFont.body)
            .frame(width: GookoList.markWidth)
            .overlay {
                if let mark {
                    RowMarkView(mark: mark)
                } else {
                    StatusDot(color: Color(uiColor: .quaternaryLabel), size: AlertDot.size)
                }
            }
            .accessibilityHidden(true)
    }
}

/// What a row of a plain list is called, over one line of what there is to say of it; two each at the sizes for
/// accessibility.
struct ListRowText: View {
    let title: String
    var line = ""
    /// At the end of that line, whole ("Until 18:00"); under it where large text leaves no room for both.
    var end = ""
    /// What is over: the name is as gray as the line.
    var isDone = false
    /// The pull request it became: its icon, in its state's color, before the line.
    var pr: PrTone?
    @Environment(\.dynamicTypeSize) private var dynamicTypeSize

    private var isEndBelow: Bool { dynamicTypeSize >= .xxLarge }

    var body: some View {
        VStack(alignment: .leading, spacing: 4) {
            Text(title)
                .font(GookoFont.body)
                .foregroundStyle(isDone ? Color.muted : .primary)
            if !line.isEmpty || pr != nil {
                HStack(alignment: .firstTextBaseline, spacing: 5) {
                    if let pr {
                        Image(icon: pr == .merged ? .merged : .pullRequest)
                            .foregroundStyle(pr.color)
                            .accessibilityHidden(true)
                    }
                    Text(line.isEmpty ? pr?.label ?? "" : line)
                    if !end.isEmpty && !isEndBelow {
                        Spacer(minLength: 7)
                        Text(end).font(GookoFont.secondaryDigits).fixedSize()
                    }
                }
                .font(GookoFont.secondary)
                .foregroundStyle(.muted)
                if !end.isEmpty && isEndBelow {
                    Text(end).font(GookoFont.secondaryDigits).foregroundStyle(.muted)
                }
            }
        }
        .lineLimit(dynamicTypeSize.isAccessibilitySize ? 2 : 1)
    }
}

/// A name, and what there is to say of it at the end of the row. It stands under the name at the sizes for accessibility,
/// and at the larger ones before them where a line has no room for both. Up to the usual size it keeps to one line.
struct NamedRow<Value: View>: View {
    let title: String
    /// What the name takes at least, as in `RowText`; 0 among rows that are words alone.
    var minHeight: CGFloat = 24
    @ViewBuilder let value: Value
    @Environment(\.dynamicTypeSize) private var dynamicTypeSize

    var body: some View {
        if dynamicTypeSize.isAccessibilitySize {
            row
        } else if dynamicTypeSize > .large {
            ViewThatFits(in: .horizontal) {
                row.lineLimit(1)
                VStack(alignment: .leading, spacing: 4) {
                    name
                    value
                }
            }
        } else {
            LabeledContent {
                value.lineLimit(1)
            } label: {
                name
            }
        }
    }

    private var name: some View {
        Text(title)
            .font(GookoFont.body)
            .foregroundStyle(.primary)
            .frame(minHeight: minHeight)
    }

    private var row: some View {
        LabeledContent {
            value
        } label: {
            name
        }
    }
}

/// A name, and what it is now.
struct ValueRow: View {
    let title: String
    let value: String
    var color: Color? = nil

    var body: some View {
        NamedRow(title: title) {
            Text(value)
                .font(GookoFont.bodyDigits)
                .foregroundStyle(color ?? .muted)
                .truncationMode(.middle)
        }
    }
}

/// An address of the computer, over the kind of way it is.
struct AddressText: View {
    let url: String

    var body: some View {
        VStack(alignment: .leading, spacing: 3) {
            Text(url)
                .font(GookoFont.bodyMono)
                .foregroundStyle(.primary)
                .lineLimit(1)
                .truncationMode(.middle)
            Text(PairingLinkParser.routeKind(for: url).displayName)
                .font(GookoFont.secondary)
                .foregroundStyle(.muted)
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

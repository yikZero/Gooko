import SwiftUI

/// How a small capsule in a row or a card looks: gray, filled with ink for the one that goes ahead, or in red words for
/// the one that destroys something.
enum PillLook {
    case quiet, ink, danger

    var fill: Color { self == .ink ? Color(uiColor: ChatPalette.composerActionFill) : Color(.tertiarySystemFill) }
    var label: Color {
        switch self {
        case .quiet: .primary
        case .ink: Color(uiColor: ChatPalette.composerActionIcon)
        case .danger: Color(uiColor: Palette.danger)
        }
    }
}

extension View {
    /// Drawn as a small capsule, on something that is a button already.
    func pill(_ look: PillLook) -> some View {
        font(GookoFont.secondaryMedium)
            .foregroundStyle(look.label)
            .tint(look.label)
            .padding(.horizontal, 12)
            .frame(minHeight: GookoButton.pillMinHeight)
            .background(look.fill, in: Capsule())
    }
}

/// A small capsule to tap: 30 pt tall in its row, 44 for the finger.
struct PillButtonStyle: ButtonStyle {
    var look = PillLook.quiet
    @Environment(\.isEnabled) private var isEnabled

    func makeBody(configuration: Configuration) -> some View {
        configuration.label
            .pill(look)
            .opacity(!isEnabled ? 0.45 : configuration.isPressed ? 0.6 : 1)
            .animation(.easeOut(duration: 0.12), value: configuration.isPressed)
            .frame(minHeight: 44)
            .contentShape(Rectangle())
            .padding(.vertical, (GookoButton.pillMinHeight - 44) / 2)
    }
}

/// The usual small capsule: a word or two, with an icon that gives way to a spinner while `busy`.
struct PillButton: View {
    let title: String
    var icon: AppIcon? = nil
    var look = PillLook.quiet
    /// What it asked for is under way: a tap does nothing, and it does not fade.
    var busy = false
    let action: () -> Void

    var body: some View {
        Button {
            if !busy { action() }
        } label: {
            HStack(spacing: 5) {
                if busy {
                    ProgressView().controlSize(.mini)
                } else if let icon {
                    Image(icon: icon)
                }
                Text(title)
            }
        }
        .buttonStyle(PillButtonStyle(look: look))
    }
}

/// The button across the bottom of a sheet or a page, filled with ink: the one thing the page is for.
struct WideButton: View {
    let title: String
    var icon: AppIcon? = nil
    /// On a page of its own, not in a sheet.
    var hero = false
    var busy = false
    let action: () -> Void
    @Environment(\.isEnabled) private var isEnabled

    var body: some View {
        let label = Color(uiColor: ChatPalette.composerActionIcon)
        Button(action: action) {
            Group {
                if busy {
                    ProgressView().tint(label)
                } else if let icon {
                    Label(title, icon: icon)
                } else {
                    Text(title)
                }
            }
            .font(GookoFont.bodySemibold)
            .foregroundStyle(label.opacity(isEnabled ? 1 : 0.45))
            .multilineTextAlignment(.center)
            .fixedSize(horizontal: false, vertical: true)
            .padding(.vertical, 4)
            .frame(maxWidth: .infinity, minHeight: hero ? GookoButton.heroMinHeight : GookoButton.sheetMinHeight)
            .contentShape(Capsule())
        }
        .buttonStyle(.glassProminent)
        .tint(Color(uiColor: ChatPalette.composerActionFill))
        .disabled(busy)
        .accessibilityLabel(title)
    }
}

/// The words of a glass button beside a `WideButton`, or of a menu that looks like one.
struct SheetButtonLabel: View {
    let title: String
    /// What it asked for is under way: it turns, as wide as its title.
    var busy = false

    var body: some View {
        Text(title)
            .font(GookoFont.bodySemibold)
            .opacity(busy ? 0 : 1)
            .overlay { if busy { ProgressView().controlSize(.small) } }
            .padding(.horizontal, 14)
            .frame(minHeight: GookoButton.sheetMinHeight)
            .contentShape(Capsule())
    }
}

/// A quiet icon to tap, 44 pt for the finger. Where that makes a row too tall, pad it back.
struct IconButton: View {
    let icon: AppIcon
    /// Read by VoiceOver.
    let label: String
    var font = GookoFont.badgeMedium
    var onGlass = false
    let action: () -> Void
    @Environment(\.isEnabled) private var isEnabled

    var body: some View {
        Button(action: action) {
            Image(icon: icon)
                .font(font)
                .foregroundStyle(onGlass ? AnyShapeStyle(.secondary) : AnyShapeStyle(.muted))
                .opacity(isEnabled ? 1 : 0.45)
                .frame(width: 44, height: 44)
                .contentShape(Rectangle())
        }
        .buttonStyle(.pressable)
        .accessibilityLabel(label)
    }
}

/// A swipe that removes its row once a question is answered; the row holds the question (`confirmationDialog`). It looks
/// like a `.destructive` button and is none: at the tap of one the list slides the row away, and the question with it.
struct AskFirstSwipeButton: View {
    let title: String
    let action: () -> Void

    var body: some View {
        Button(title, action: action)
            // The system's own red for such a swipe, which its white words need in dark mode.
            .tint(Color(uiColor: .systemRed))
    }
}

/// A word or two about what it stands beside, on gray: "Saved", "Recommended". Not to tap.
struct TagLabel: View {
    let text: String
    /// What it stands on is gray itself.
    var onGray = false

    var body: some View {
        Text(text)
            .font(GookoFont.badgeMedium)
            .foregroundStyle(.muted)
            .padding(.horizontal, 6)
            .padding(.vertical, 2)
            .background(onGray ? Color(.secondarySystemBackground) : Color(.tertiarySystemFill), in: Capsule())
            .fixedSize()
    }
}

/// A secret being typed: hidden, until the eye is tapped.
struct SecretValueField: View {
    let placeholder: String
    @Binding var text: String
    var onGlass = false
    var focus: FocusState<Bool>.Binding? = nil
    /// Said in it while it is empty (`View.missing`).
    var missing: String? = nil
    @FocusState private var ownFocus: Bool
    @State private var revealed = false

    var body: some View {
        HStack(spacing: 8) {
            Group {
                if revealed {
                    TextField(placeholder, text: $text)
                } else {
                    SecureField(placeholder, text: $text)
                }
            }
            .font(GookoFont.bodyMono)
            .textInputAutocapitalization(.never)
            .autocorrectionDisabled()
            .focused(focus ?? $ownFocus)
            .missing(missing, focus: focus ?? $ownFocus)

            IconButton(
                icon: revealed ? .eyeSlash : .eyeOpen,
                label: L10n.t(revealed ? "secrets.card.hideA11y" : "secrets.card.showA11y"),
                font: GookoFont.secondaryMedium,
                onGlass: onGlass
            ) { revealed.toggle() }
            // Its frame stays as large as it is.
            .dynamicTypeSize(...DynamicTypeSize.xxxLarge)
            .padding(-8)
        }
    }
}

extension View {
    /// Says inside an empty field, at its end, that something has to be written there: nothing around it moves, and the
    /// words go with the first letter; a tap on them is one on the field. At the accessibility sizes they stay as large
    /// as leaves the field its own.
    func missing(_ text: String?, focus: FocusState<Bool>.Binding) -> some View {
        HStack(spacing: 8) {
            self
            if let text {
                Text(text)
                    .font(GookoFont.meta)
                    .foregroundStyle(Color.primary)
                    .dynamicTypeSize(...DynamicTypeSize.xxxLarge)
                    .fixedSize()
                    .onTapGesture { focus.wrappedValue = true }
            }
        }
    }
}

/// A line over the composer that waits on the person: why, what to do about it, and a cross where it can be put away.
struct ComposerNotice<Actions: View>: View {
    let icon: AppIcon
    /// Of the image: orange for what went wrong or waits on the person.
    var tint = AlertTone.waiting.color
    let text: String
    var closeLabel = L10n.t("common.close")
    var isClosing = false
    var onClose: (() -> Void)? = nil
    @ViewBuilder let actions: Actions

    var body: some View {
        HStack(spacing: 8) {
            Image(icon: icon)
                .font(GookoFont.secondary)
                .foregroundStyle(tint)
            Text(text)
                .font(GookoFont.secondary)
                .foregroundStyle(.primary)
                .padding(.vertical, 10)
            Spacer(minLength: 0)
            actions
            if let onClose {
                if isClosing {
                    ProgressView().controlSize(.mini).frame(width: 44, height: 44)
                } else {
                    IconButton(icon: .crossLarge, label: closeLabel, onGlass: true, action: onClose)
                }
            }
        }
        .frame(minHeight: 44)
        .padding(.leading, 14)
        .padding(.trailing, onClose == nil ? 8 : 0)
        .glassEffect(.regular, in: RoundedRectangle(cornerRadius: Radius.card, style: .continuous))
        .padding(.horizontal, PageMetrics.margin)
    }
}

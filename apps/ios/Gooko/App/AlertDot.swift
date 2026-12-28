import SwiftUI

extension AlertTone {
    /// For what is drawn: dots, icons, tinted backgrounds.
    var color: Color {
        switch self {
        case .new: Color(uiColor: Palette.dotNew)
        case .waiting: Color(uiColor: Palette.dotWait)
        case .unpaired: Color(uiColor: Palette.danger)
        }
    }

    /// For words, which need more contrast than a dot.
    var ink: Color {
        switch self {
        case .waiting: Color(uiColor: Palette.warn)
        case .new, .unpaired: color
        }
    }
}

/// The dot of a row's mark, or beside a title. Drawn only: the words beside it say the same.
struct AlertDot: View {
    nonisolated static let size: CGFloat = 7
    /// On a button.
    nonisolated static let cornerSize: CGFloat = 9

    let tone: AlertTone
    var size = AlertDot.size

    var body: some View {
        Circle()
            .fill(tone.color)
            .frame(width: size, height: size)
            .accessibilityHidden(true)
    }
}

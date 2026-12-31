import SwiftUI
import UIKit

/// The assistants, on a long press on their icon in the bar: a quick way from one to another, also from a task. In the
/// order of their list. It is only that: a tap leads to the list itself.
///
/// Every row is one line, so they are all as high: what asks for the person is a dot on the picture, as on the bar's icon.
/// A line under the name would make its row higher, and the system draws no picture larger than 30 pt that could even it out.
@MainActor
enum AssistantMenu {
    /// None with one assistant, as there is no other to go to. `open`: the conversation on screen.
    static func make(
        assistants: [ConversationInfo], avatars: @escaping (String) -> AvatarSpec?, open: String?,
        colorScheme: ColorScheme, onPick: @escaping (String) -> Void
    ) -> (() -> UIMenu)? {
        guard assistants.count > 1 else { return nil }
        return {
            UIMenu(
                children: assistants.map { conversation in
                    let isOpen = conversation.id == open
                    let mark = isOpen ? nil : conversation.shownMark
                    let picture = AssistantAvatar(conversation: conversation, spec: avatars(conversation.id))
                        .frame(width: 32, height: 32)
                        .modifier(PictureDot(tone: mark?.alert))
                        .environment(\.colorScheme, colorScheme)
                    let action = UIAction(
                        title: conversation.title, image: drawn(picture), state: isOpen ? .on : .off
                    ) { _ in
                        if !isOpen { onPick(conversation.id) }
                    }
                    if let mark { action.accessibilityLabel = "\(conversation.title), \(mark.word)" }
                    return action
                })
        }
    }

    private static func drawn(_ picture: some View) -> UIImage? {
        let renderer = ImageRenderer(content: picture)
        renderer.scale = 3
        return renderer.uiImage?.withRenderingMode(.alwaysOriginal)
    }
}

/// A dot on the edge of a round picture of 32, which is cut around it: the menu behind shows through.
private struct PictureDot: ViewModifier {
    let tone: AlertTone?

    func body(content: Content) -> some View {
        if let tone {
            content
                .overlay(alignment: .topTrailing) {
                    Circle().frame(width: 12, height: 12).offset(x: 2, y: -2).blendMode(.destinationOut)
                }
                .compositingGroup()
                .overlay(alignment: .topTrailing) { AlertDot(tone: tone).frame(width: 8, height: 8) }
        } else {
            content
        }
    }
}

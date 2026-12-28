import SwiftUI
import UIKit

/// The app's icons: Central Icons, as on the desktop. Each is a custom symbol, so it takes the size, weight and color of the
/// text it stands beside, as an SF Symbol does.
///
/// A new one: add its case, named as the desktop's `Icon…` or as its drawing in `apps/ios/icons.svg`, and run `pnpm icons:gen`.
/// Outlines; `…Fill` for the open tab, a state, and the round buttons of the composer. What the system draws itself (App
/// Shortcuts, a notification's buttons) takes only SF Symbols.
enum AppIcon: String, CaseIterable, Sendable {
    case addImage
    case arrowDown
    case arrowInbox
    case arrowRotateClockwise
    case arrowRotateRightLeft
    case arrowUndoUp
    case arrowUp
    case arrowUpRight
    case bell
    case bellActive
    case bellOff
    case branch
    case bubble2
    case bubbleAlert
    case bubbleCheck
    case bubbleQuestion
    case bubbles
    case bubbleText
    case calendar1
    case camera1
    case chainLink1
    case checkCircle2
    case checkCircle2Fill
    case checklist
    case checkmark1
    case chevronDownMedium
    case chevronRightMedium
    case chevronTopMedium
    case circleDashed
    case circleDot
    case circleInfo
    case circleMinus
    case circleX
    case circleXFill
    case clock
    case compassRound
    case console
    case crossLarge
    case devices
    case dotGrid1x3Horizontal
    case exclamationCircle
    case exclamationCircleFill
    case exclamationTriangle
    case exclamationTriangleFill
    case eyeOpen
    case eyeSlash
    case fileBend
    case fileText
    case folder1
    case folder1Fill
    case folderAddRight
    case formCircle
    case formSquare
    case globe2
    case homeRoundDoor
    case homeRoundDoorFill
    case imac
    case imageAlert
    case images
    case inbox
    case inboxFill
    case key1
    case keyFill
    case layersTwo
    case liveFull
    case lockFill
    case macbook
    case magnifyingGlass
    case merged
    case microphone
    case microphoneFill
    case microphoneOff
    case moon
    case noteCheck
    case pencil
    case phone
    case play
    case playFill
    case plusLarge
    case pullRequest
    case qrCode
    case questionmarkCircle
    case settingsGear2
    case shareOs
    case shieldCheckFill
    case sleep
    case sparkles
    case squareBehindSquare1
    case squareCheckFill
    case stopFill
    case studioDisplay
    case sun
    case textIndicator
    case textQuote
    case torch
    case torchFill
    case trashCan
    case video
    case voiceHigh
    case wifiOff
}

// VoiceOver would read an image of the app's own by its file name, so none has one: the words beside it say what it is, or
// the `accessibilityLabel` of the button it is alone in.
extension Image {
    init(icon: AppIcon) { self.init(decorative: icon.rawValue) }
}

extension Label where Title == Text, Icon == Image {
    init(_ title: String, icon: AppIcon) {
        self.init {
            Text(title)
        } icon: {
            Image(icon: icon)
        }
    }
}

extension ContentUnavailableView where Label == SwiftUI.Label<Text, Image>, Description == Text?, Actions == EmptyView {
    init(_ title: String, icon: AppIcon, description: Text? = nil) {
        self.init {
            Label(title, icon: icon)
        } description: {
            description
        }
    }
}

extension UIImage {
    convenience init?(icon: AppIcon, with configuration: UIImage.Configuration? = nil) {
        self.init(named: icon.rawValue, in: nil, with: configuration)
    }
}

import Foundation

/// What asks for the person, wherever it shows (a dot, a mark, a notice): each has one color, the same as on the desktop
/// (`DotTone`, docs/design-system.md §3). What runs or is done asks for nothing and has none.
enum AlertTone {
    /// A reply not read yet, in gray.
    case new
    /// It has stopped and goes on only once they act. The one in color, so it is kept for the tasks that are counted.
    case waiting
    /// The server no longer knows this device: nothing works until they pair it again.
    case unpaired
}

extension ConnectionStatus {
    /// Only what the person has to put right (pair again): the rest reconnects by itself.
    var alert: AlertTone? { isTerminalError ? .unpaired : nil }
}

extension RowMark {
    /// Its dot's; what runs has a spinner, which asks for nothing.
    var alert: AlertTone? {
        switch self {
        case .needs: .waiting
        case .new: .new
        case .running, .unknown: nil
        }
    }
}

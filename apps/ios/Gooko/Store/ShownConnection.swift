import Foundation
import Observation

/// What the app says of its connection, which is less than the connection knows. An opened app dials again and often fails
/// once or twice before the network or the VPN is up (`GookoConnection.backoffDelays`), so for a while it says nothing,
/// then that it is connecting, and that it is offline only once trying has taken long enough to mean it. That is counted
/// from when the app came on screen: what broke off while it was away is no news. Being connected again, and what only
/// the person can mend, show at once.
@MainActor
@Observable
final class ShownConnection {
    private(set) var status: ConnectionStatus = .unpaired {
        didSet { if status != oldValue { onChange?() } }
    }
    @ObservationIgnored var onChange: (() -> Void)?

    @ObservationIgnored private var actual: ConnectionStatus = .unpaired
    @ObservationIgnored private var isAway = false
    /// Runs from the loss of the connection until "offline" may be said.
    @ObservationIgnored private var patience: Task<Void, Never>?
    private let quiet: Duration
    private let connecting: Duration

    /// Silent for `quiet`, then "connecting" for `connecting`.
    init(quiet: Duration = .seconds(3), connecting: Duration = .seconds(3)) {
        self.quiet = quiet
        self.connecting = connecting
    }

    /// Launched with a computer to connect to: as if connected, what was kept from last time is on screen.
    func launched() {
        status = .connected
    }

    func follow(_ status: ConnectionStatus) {
        actual = status
        update()
    }

    /// The app left the screen: nothing it goes through there is shown on the way back.
    func left() {
        isAway = true
        stopWaiting()
        if status.isReconnecting { status = .connected }
    }

    func returned() {
        isAway = false
        update()
    }

    private func update() {
        guard actual.isReconnecting else {
            stopWaiting()
            status = actual
            return
        }
        // While it waits, a change between connecting and offline neither shows nor starts the wait again.
        guard !isAway, patience == nil else { return }
        if status.isReconnecting {
            status = actual
        } else {
            wait()
        }
    }

    private func wait() {
        // Only a connection there was is missed quietly: one just paired is connecting from the start.
        let isQuiet = status == .connected
        if !isQuiet { status = .connecting }
        patience = Task { [weak self, quiet, connecting] in
            if isQuiet {
                try? await Task.sleep(for: quiet)
                guard !Task.isCancelled else { return }
                self?.status = .connecting
            }
            try? await Task.sleep(for: connecting)
            guard !Task.isCancelled, let self else { return }
            patience = nil
            status = actual
        }
    }

    private func stopWaiting() {
        patience?.cancel()
        patience = nil
    }
}

extension ConnectionStatus {
    /// Not connected, and trying by itself.
    fileprivate var isReconnecting: Bool { self == .connecting || self == .offline }
}

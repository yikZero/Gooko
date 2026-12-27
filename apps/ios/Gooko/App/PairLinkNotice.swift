import SwiftUI
import UIKit

extension AppState {
    /// A pairing link opened while this device has its computer: it pairs nothing. Nor is it kept, or it would come up
    /// on its own once the device is unpaired. Whether there was one. With a computer that does not take this device any
    /// more the link is what it needs: kept, it comes up after "Pair again".
    func refusePairLink() -> Bool {
        guard hasRefusedPairLink else { return false }
        pendingPairLink = nil
        return true
    }

    fileprivate var hasRefusedPairLink: Bool {
        pairing != nil && pendingPairLink != nil && !connectionStatus.isTerminalError
    }
}

extension View {
    /// Says so when a pairing link was opened on a device that is paired already.
    func saysAlreadyPaired(_ appState: AppState) -> some View {
        // A task, not `onChange`: a link that launched the app waits for the window.
        task(id: appState.hasRefusedPairLink) {
            guard appState.refusePairLink() else { return }
            // Not a SwiftUI alert: that does not come up over a sheet that is open.
            let alert = UIAlertController(
                title: L10n.t("pairing.already"), message: L10n.t("pairing.alreadyHint"), preferredStyle: .alert)
            alert.addAction(UIAlertAction(title: L10n.t("common.close"), style: .cancel))
            UIViewController.topMost?.present(alert, animated: true)
        }
    }
}

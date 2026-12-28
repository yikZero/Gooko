import UIKit

extension UIViewController {
    /// What lies over everything else in the app, for a view that has no controller of its own to present from.
    static var topMost: UIViewController? {
        let scenes = UIApplication.shared.connectedScenes.compactMap { $0 as? UIWindowScene }
        return (scenes.first { $0.activationState == .foregroundActive } ?? scenes.first)?.keyWindow?.topPresenter
    }

    /// Says something with nothing to choose. Not a SwiftUI alert: that does not come up over a sheet that is open.
    static func notice(_ title: String, message: String? = nil) {
        let alert = UIAlertController(title: title, message: message, preferredStyle: .alert)
        alert.addAction(UIAlertAction(title: L10n.t("common.close"), style: .cancel))
        topMost?.present(alert, animated: true)
    }
}

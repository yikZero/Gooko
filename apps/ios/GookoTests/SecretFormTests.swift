import SwiftUI
import Testing
import UIKit

@testable import Gooko

@MainActor
@Suite("Adding a secret")
struct SecretFormTests {
    /// What VoiceOver would find under `root`.
    private func elements(_ root: NSObject) -> [NSObject] {
        var children: [NSObject] = (root as? UIView)?.subviews ?? []
        if let own = root.accessibilityElements { children += own.compactMap { $0 as? NSObject } }
        return [root] + children.flatMap(elements)
    }

    @Test("Save can be pressed with empty fields: each says so, the first has the focus, and filled in it is quiet")
    func saveSaysWhatIsMissing() async throws {
        let app = AppState(historyCache: HistoryCacheStore(databaseURL: nil))
        let scene = try #require(UIApplication.shared.connectedScenes.first as? UIWindowScene)
        let window = UIWindow(windowScene: scene)
        window.rootViewController = UIHostingController(
            rootView: ChatSecretInjectSheet(appState: app, conversationId: nil))
        window.makeKeyAndVisible()
        defer { window.isHidden = true }
        func find(_ label: String) -> NSObject? { elements(window).first { $0.accessibilityLabel == label } }
        func field(_ placeholder: String) -> UITextField? {
            elements(window).lazy.compactMap { $0 as? UITextField }
                .first { ($0.placeholder ?? $0.attributedPlaceholder?.string) == L10n.t(placeholder) }
        }
        func nameField() -> UITextField? { field("secrets.inject.namePlaceholder") }
        func valueField() -> UITextField? { field("secrets.inject.valuePlaceholder") }
        let (name, value) = (L10n.t("secrets.nameRequired"), L10n.t("secrets.valueRequired"))

        await waitUntil { find(L10n.t("common.save")) != nil && valueField() != nil }
        #expect(find(name) == nil && find(value) == nil)
        let places = [nameField(), valueField()].map { $0?.convert($0?.bounds.origin ?? .zero, to: nil).y }
        _ = find(L10n.t("common.save"))?.accessibilityActivate()
        await waitUntil { find(name) != nil && find(value) != nil }
        await waitUntil { nameField()?.isFirstResponder == true }
        #expect([nameField(), valueField()].map { $0?.convert($0?.bounds.origin ?? .zero, to: nil).y } == places)

        nameField()?.insertText("API_KEY")
        await waitUntil { find(name) == nil }
        #expect(find(value) != nil)
        _ = find(L10n.t("common.save"))?.accessibilityActivate()
        await waitUntil { valueField()?.isFirstResponder == true }
        valueField()?.insertText("secret")
        await waitUntil { find(value) == nil }
    }
}

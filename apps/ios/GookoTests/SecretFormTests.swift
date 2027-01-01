import SwiftUI
import Testing
import UIKit

@testable import Gooko

@MainActor
@Suite("Adding a secret", .keyboard)
struct SecretFormTests {
    @Test("Save can be pressed with empty fields: each says so, the first has the focus, and filled in it is quiet")
    func saveSaysWhatIsMissing() async throws {
        let app = AppState(historyCache: HistoryCacheStore(databaseURL: nil))
        let scene = try #require(UIApplication.shared.connectedScenes.first as? UIWindowScene)
        let window = UIWindow(windowScene: scene)
        window.rootViewController = UIHostingController(
            rootView: ChatSecretInjectSheet(appState: app, conversationId: nil))
        window.makeKeyAndVisible()
        defer { window.isHidden = true }
        let reader = try ScreenReader(window)
        func field(_ placeholder: String) -> UITextField? {
            reader.first {
                guard let field = $0 as? UITextField else { return false }
                return (field.placeholder ?? field.attributedPlaceholder?.string) == L10n.t(placeholder)
            } as? UITextField
        }
        func nameField() -> UITextField? { field("secrets.inject.namePlaceholder") }
        func valueField() -> UITextField? { field("secrets.inject.valuePlaceholder") }
        let (name, value) = (L10n.t("secrets.nameRequired"), L10n.t("secrets.valueRequired"))

        await waitUntil { reader.button(L10n.t("common.save")) != nil && valueField() != nil }
        #expect(!reader.says(name) && !reader.says(value))
        let places = [nameField(), valueField()].map { $0?.convert($0?.bounds.origin ?? .zero, to: nil).y }
        try await reader.press(L10n.t("common.save"))
        await waitUntil { reader.says(name) && reader.says(value) }
        await waitUntil { nameField()?.isFirstResponder == true }
        #expect([nameField(), valueField()].map { $0?.convert($0?.bounds.origin ?? .zero, to: nil).y } == places)

        nameField()?.insertText("API_KEY")
        await waitUntil { !reader.says(name) }
        #expect(reader.says(value))
        try await reader.press(L10n.t("common.save"))
        await waitUntil { valueField()?.isFirstResponder == true }
        valueField()?.insertText("secret")
        await waitUntil { !reader.says(value) }
    }
}

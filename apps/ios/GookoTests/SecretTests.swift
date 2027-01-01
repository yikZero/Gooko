import Foundation
import Testing
@testable import Gooko

@Suite("Secret Requests")
struct SecretTests {
    @Test("A docked secret request stays as the turn ends, and goes with the dock that has it no more")
    @MainActor
    func dockedSecret() throws {
        let store = ConversationViewModel(id: "main")
        store.tell(.at())
        let event: JSONValue = .object([
            "queue": .array([]),
            "handoff": .array([]),
            "notes": .array([]),
            "attention": .array([
                .object([
                    "id": .string("req-1"),
                    "kind": .string("secret"),
                    "createdAt": .number(1_700_000_000_000),
                    "payload": .object([
                        "id": .string("req-1"),
                        "callId": .string("call-1"),
                        "conversationId": .string("main"),
                        "name": .string("STRIPE_API_KEY"),
                        "label": .string("Stripe 测试密钥"),
                        "reason": .string("用于验证支付接口"),
                        "suggestedScope": .string("hour"),
                        "existsInKeychain": .bool(true),
                        "createdAt": .number(1_700_000_000_000),
                    ]),
                ])
            ]),
            "notices": .array([]),
        ])

        try store.applyDock(frame: event.decoded(as: Dock.self))
        #expect(store.pendingSecretRequest?.id == "req-1")
        #expect(store.pendingSecretRequest?.name == "STRIPE_API_KEY")
        #expect(store.pendingSecretRequest?.suggestedScope == .hour)
        #expect(store.pendingSecretRequest?.existsInKeychain == true)

        store.tell(nil)
        #expect(store.pendingSecretRequest?.id == "req-1")

        let clearEvent: JSONValue = .object([
            "queue": .array([]), "handoff": .array([]), "notes": .array([]),
            "attention": .array([]), "notices": .array([]),
        ])
        try store.applyDock(frame: clearEvent.decoded(as: Dock.self))
        #expect(store.pendingSecretRequest == nil)
    }

    @Test("A secret request carries the routine the owner may allow, and routine notices survive the idle state")
    @MainActor
    func routineSecrets() throws {
        let store = ConversationViewModel(id: "main")
        store.tell(.at())
        let request: JSONValue = .object([
            "queue": .array([]),
            "handoff": .array([]),
            "notes": .array([]),
            "attention": .array([
                .object([
                    "id": .string("req-2"),
                    "kind": .string("secret"),
                    "createdAt": .number(1_700_000_000_000),
                    "payload": .object([
                        "id": .string("req-2"),
                        "conversationId": .string("main"),
                        "name": .string("EXAMPLE_TOKEN"),
                        "suggestedScope": .string("permanent"),
                        "existsInKeychain": .bool(false),
                        "routine": .object(["id": .string("nightly-check"), "name": .string("夜间巡检")]),
                        "createdAt": .number(1_700_000_000_000),
                    ]),
                ])
            ]),
            "notices": .array([
                .object([
                    "kind": .string("routine_secret"),
                    "routine": .string("nightly-check"),
                    "name": .string("夜间巡检"),
                    "secrets": .array([.string("EXAMPLE_TOKEN")]),
                ])
            ]),
        ])
        try store.applyDock(frame: request.decoded(as: Dock.self))
        #expect(
            store.pendingSecretRequest?.routine == SecretRequestRoutine(id: "nightly-check", name: "夜间巡检"))
        #expect(
            store.routineSecretNotices == [
                RoutineSecretNotice(routine: "nightly-check", name: "夜间巡检", secrets: ["EXAMPLE_TOKEN"])
            ])
        store.tell(nil)
        #expect(store.routineSecretNotices.count == 1)

        let cleared: JSONValue = .object([
            "queue": .array([]), "handoff": .array([]), "notes": .array([]),
            "attention": .array([]), "notices": .array([]),
        ])
        try store.applyDock(frame: cleared.decoded(as: Dock.self))
        #expect(store.routineSecretNotices.isEmpty)
    }

    @Test("SecretsSnapshot decodes permanent, temporary, and authorizedForConversation fields")
    func decodesSecretsSnapshot() throws {
        let json = """
            {
              "permanent": [
                {
                  "name": "GITHUB_TOKEN",
                  "label": "GitHub CLI",
                  "createdAt": 1700000000000,
                  "updatedAt": 1700000005000,
                  "lastUsedAt": 1700000010000
                }
              ],
              "temporary": [
                {
                  "name": "TEMP_TOKEN",
                  "scope": "hour",
                  "conversationId": "main",
                  "conversationTitle": "Gooko",
                  "createdAt": 1700000000000,
                  "expiresAt": 1700003600000
                }
              ],
              "authorizedForConversation": ["GITHUB_TOKEN", "TEMP_TOKEN"]
            }
            """
        let decoded = try JSONDecoder().decode(SecretsSnapshot.self, from: Data(json.utf8))
        #expect(decoded.permanent.count == 1)
        #expect(decoded.permanent.first?.name == "GITHUB_TOKEN")
        #expect(decoded.temporary.count == 1)
        #expect(decoded.temporary.first?.scope == .hour)
        #expect(decoded.authorizedForConversation == ["GITHUB_TOKEN", "TEMP_TOKEN"])
    }
}

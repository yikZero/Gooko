import Foundation

/// What to ask next in a ready, idle session: the step the server puts forward (`next` of `sessions.get`,
/// src/sessions/next-steps.ts), whose message is sent as the person's own. Only a step that is a message: merging and
/// marking as done have their own controls here.
struct SessionNextAction: Equatable {
    let title: String
    let prompt: String

    static func resolve(conversation: ConversationInfo, info: JSONValue?) -> SessionNextAction? {
        guard conversation.kind == "session",
            conversation.setup == "ready",
            !conversation.running,
            let next = info?["next"]?.stringValue,
            let step = info?["steps"]?.arrayValue?.first(where: { $0["kind"]?.stringValue == next }),
            let prompt = step["prompt"]?.stringValue,
            let title = title(next)
        else { return nil }
        return SessionNextAction(title: title, prompt: prompt)
    }

    /// None for a step this version does not know.
    private static func title(_ kind: String) -> String? {
        switch kind {
        case "resolve_conflicts": L10n.t("session.next.resolveConflicts")
        case "fix_ci": L10n.t("session.next.fixCi")
        case "address_reviews": L10n.t("session.next.addressReviews")
        case "open_pr": L10n.t("session.next.commitAndPr")
        default: nil
        }
    }
}

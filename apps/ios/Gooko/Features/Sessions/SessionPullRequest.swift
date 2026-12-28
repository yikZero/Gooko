import Foundation

/// The pull request in a task's details (`git.pr` of `sessions.get`), and the one line that says where it stands.
struct SessionPullRequest: Equatable {
    let number: Int
    let title: String?
    let url: String?
    let isOpen: Bool
    let tone: PrTone
    let hasConflict: Bool
    let isMergeable: Bool
    let passed: Int
    let failed: Int
    let pending: Int

    init?(_ info: JSONValue?) {
        guard let pr = info?["git"]?["pr"], let number = pr["number"]?.intValue else { return nil }
        self.number = number
        title = pr["title"]?.stringValue.flatMap { $0.isEmpty ? nil : $0 }
        url = pr["url"]?.stringValue
        isOpen = pr["state"]?.stringValue == "OPEN"
        tone = pr["tone"]?.stringValue.flatMap(PrTone.init) ?? .open
        hasConflict = pr["mergeable"]?.stringValue == "CONFLICTING"
        isMergeable = pr["mergeable"]?.stringValue == "MERGEABLE"
        passed = pr["checks"]?["passed"]?.intValue ?? 0
        failed = pr["checks"]?["failed"]?.intValue ?? 0
        pending = pr["checks"]?["pending"]?.intValue ?? 0
    }

    /// It does not go on by itself: a conflict, or a check that failed.
    var isStuck: Bool { isOpen && (hasConflict || failed > 0) }

    /// What keeps it from being merged, the most pressing first, with the checks; "can be merged" only when nothing does.
    var status: String {
        let checks =
            failed > 0
            ? L10n.plural("session.detail.checksFailed", count: failed)
            : pending > 0
                ? L10n.plural("session.detail.checksPending", count: pending)
                : passed > 0 ? L10n.plural("session.detail.checksPassed", count: passed) : nil
        let word: String? =
            !isOpen || tone == .draft
            ? tone.label
            : hasConflict
                ? L10n.t("pr.mergeable.conflicting")
                : failed > 0 || pending > 0 ? nil : isMergeable ? L10n.t("pr.mergeable.ready") : tone.label
        let says = [word, isOpen ? checks : nil].compactMap { $0 }
        return L10n.t(
            "session.detail.prStatus", String(number),
            says.joined(separator: L10n.t("session.detail.prStatusSeparator")))
    }
}

import Foundation

/// A pull request in a task's details (one of `prs` of `sessions.get`), and the one line that says where it stands.
struct SessionPullRequest: Equatable, Identifiable {
    /// Its address: two repositories of a task may both have a #12.
    var id: String { url ?? String(number) }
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
    let isFollowed: Bool
    /// What can be done about it (`steps` and `next`, as `SessionNextAction` reads them).
    let work: JSONValue?

    /// The task's, the open ones first. A server from before it listed them has the one of the branch it is on.
    static func all(_ info: JSONValue?) -> [SessionPullRequest] {
        guard let prs = info?["prs"]?.arrayValue else { return [SessionPullRequest(info)].compactMap { $0 } }
        return prs.compactMap { SessionPullRequest(pr: $0, work: $0, isFollowed: $0["followed"]?.boolValue) }
    }

    /// Of several, how many wait to be merged and what became of the others.
    static func summary(_ prs: [SessionPullRequest]) -> String {
        let open = prs.count { $0.isOpen }
        let merged = prs.count { $0.tone == .merged }
        let closed = prs.count - open - merged
        // The first says what is counted.
        let says = [
            open > 0 ? L10n.plural("session.detail.prs.open", count: open) : nil,
            merged > 0
                ? open > 0
                    ? L10n.plural("session.detail.others.merged", count: merged)
                    : L10n.plural("session.detail.prs.merged", count: merged) : nil,
            closed > 0
                ? open + merged > 0
                    ? L10n.plural("session.detail.others.closed", count: closed)
                    : L10n.plural("session.detail.prs.closed", count: closed) : nil,
        ]
        return says.compactMap { $0 }.joined(separator: L10n.t("session.detail.prStatusSeparator"))
    }

    init?(_ info: JSONValue?) {
        self.init(pr: info?["git"]?["pr"], work: info, isFollowed: info?["prFollow"]?.boolValue)
    }

    private init?(pr: JSONValue?, work: JSONValue?, isFollowed: Bool?) {
        guard let pr, let number = pr["number"]?.intValue else { return nil }
        self.work = work
        self.isFollowed = isFollowed ?? false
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

    /// Merging is offered as the server has it among the steps: not for a draft, nor with a conflict.
    var canMerge: Bool {
        work?["steps"]?.arrayValue?.contains { $0["kind"]?.stringValue == "merge" } ?? false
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

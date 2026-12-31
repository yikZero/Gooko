import Foundation
import Testing

@testable import Gooko

struct SessionPullRequestTests {
    private func pr(
        state: String = "OPEN", tone: String = "open", mergeable: String = "MERGEABLE", passed: Int = 0,
        failed: Int = 0, pending: Int = 0
    ) -> SessionPullRequest? {
        SessionPullRequest(
            .object([
                "git": .object([
                    "pr": .object([
                        "number": .number(128), "title": .string(""), "state": .string(state),
                        "tone": .string(tone), "mergeable": .string(mergeable),
                        "checks": .object([
                            "passed": .number(Double(passed)), "failed": .number(Double(failed)),
                            "pending": .number(Double(pending)),
                        ]),
                    ])
                ])
            ]))
    }

    @Test("A pull request says it can be merged only when neither a check nor a conflict is in the way")
    func status() {
        L10n.withLanguage(.zhHans) {
            #expect(pr(passed: 12)?.status == "PR #128 可合并，12 项检查已通过")
            #expect(pr(passed: 9, failed: 2, pending: 1)?.status == "PR #128 2 项检查未通过")
            #expect(pr(passed: 9, pending: 3)?.status == "PR #128 3 项检查运行中")
            #expect(pr(mergeable: "CONFLICTING", passed: 12)?.status == "PR #128 有冲突，12 项检查已通过")
            #expect(pr(tone: "draft", failed: 1)?.status == "PR #128 草稿，1 项检查未通过")
            #expect(pr(state: "MERGED", tone: "merged", failed: 1)?.status == "PR #128 已合并")
        }
    }

    @Test("Only a conflict or a failed check of an open pull request is marked as stuck")
    func stuck() {
        #expect(pr(failed: 1)?.isStuck == true)
        #expect(pr(mergeable: "CONFLICTING")?.isStuck == true)
        #expect(pr(pending: 1)?.isStuck == false)
        #expect(pr(state: "CLOSED", tone: "closed", failed: 1)?.isStuck == false)
    }

    @Test("Without a pull request there is none, and an empty title leaves the task's")
    func missing() {
        #expect(SessionPullRequest(nil) == nil)
        #expect(SessionPullRequest(.object(["git": .object([:])])) == nil)
        #expect(pr()?.title == nil)
    }

    @Test("A task's pull requests are told apart by address, and counted by what became of them")
    func several() {
        func one(_ repo: String, _ state: String, _ tone: String) -> JSONValue {
            .object([
                "number": .number(12), "url": .string("https://github.com/acme/\(repo)/pull/12"),
                "state": .string(state), "tone": .string(tone), "followed": .bool(repo == "web"),
            ])
        }
        let prs = SessionPullRequest.all(
            .object([
                "prs": .array([
                    one("app", "OPEN", "open"), one("web", "OPEN", "failed"), one("site", "MERGED", "merged"),
                ])
            ]))
        #expect(Set(prs.map(\.id)).count == 3)
        #expect(prs.map(\.isFollowed) == [false, true, false])
        L10n.withLanguage(.zhHans) {
            #expect(SessionPullRequest.summary(prs) == "2 个 PR 待合并，1 个已合并")
            #expect(SessionPullRequest.summary(Array(prs.suffix(1))) == "1 个 PR 已合并")
        }
    }

    @Test("A server that lists none has the one of its branch")
    func olderServer() {
        let info: JSONValue = .object([
            "git": .object(["pr": .object(["number": .number(7), "state": .string("OPEN")])]), "prFollow": .bool(true),
        ])
        #expect(SessionPullRequest.all(info).map(\.number) == [7])
        #expect(SessionPullRequest.all(info).first?.isFollowed == true)
        #expect(SessionPullRequest.all(nil).isEmpty)
    }
}

import Foundation
import Testing
import UIKit

@testable import Gooko

@Suite("Several finished steps as one line, by kind")
struct ChatStepWordsTests {
    private func edit(_ path: String, failed: Bool = false) -> ProcessStep {
        .tool(
            id: path, name: "edit", summary: path, isError: failed, output: "ok", isRunning: false,
            detail: ToolStepDetail(
                label: ToolStepLabel(verb: .edit, target: path, activity: .edit), input: path,
                counts: StepCount(.edit, file: path)))
    }

    private func read(_ path: String) -> ProcessStep {
        .tool(
            id: "r-\(path)", name: "read", summary: path, isError: false, output: "ok", isRunning: false,
            detail: ToolStepDetail(
                label: ToolStepLabel(verb: .read, target: path, activity: .read), input: path,
                counts: StepCount(.read, file: path)))
    }

    private func call(
        _ id: String, _ verb: ToolStepLabel.Verb, _ target: String? = nil, risks: [ToolStepLabel.Risk] = []
    )
        -> ProcessStep
    {
        .tool(
            id: id, name: "tool", summary: "", isError: false, output: "ok", isRunning: false,
            detail: ToolStepDetail(label: ToolStepLabel(verb: verb, target: target, risks: risks), input: ""))
    }

    private typealias Words = (frame: CGRect, text: String)

    /// What stands under the head.
    private func drawn(
        _ steps: [ProcessStep], width: CGFloat = 393, size: UIContentSizeCategory = .large, live: LiveTurn? = nil
    ) -> (words: [Words], layout: ChatRowLayout) {
        let layout = ChatRow.turn([.process(id: "p", steps: steps)], live: live).drawn(
            open: true, width: width, size: size)
        let words = layout.nodes.compactMap { node -> Words? in
            if case .text(let frame, let text) = node { (frame, text.attributed.string) } else { nil }
        }
        return (Array(words.dropFirst()), layout)
    }

    private func line(_ steps: [ProcessStep], width: CGFloat = 1_000) -> String {
        drawn(steps, width: width).words.map(\.text).joined(separator: " ")
    }

    /// Every width a phone has, and wider ones here and there: a fact is lost where the widths before it round up, which
    /// is at one of them and another with the next version of the font.
    private static let widths =
        Array(stride(from: CGFloat(320), through: 440, by: 1)) + stride(from: 460, through: 1_000, by: 20)
    private static let sizes: [UIContentSizeCategory] = [
        .large, .extraExtraExtraLarge, .accessibilityExtraExtraExtraLarge,
    ]

    /// The words of a line stand beside each other, each with something to read, and inside the message.
    private func stand(_ words: [Words], width: CGFloat) -> Bool {
        zip(words, words.dropFirst()).allSatisfy { $0.frame.maxX <= $1.frame.minX || $0.frame.maxY <= $1.frame.minY }
            && words.allSatisfy { $0.frame.width > 10 && $0.frame.maxX <= width - ChatMetrics.sideInset - 12 }
    }

    private struct Shared: Decodable {
        struct Case: Decodable {
            struct Call: Decodable { let step: ToolStepLabel; let kind: String?; let file: String?; let failed: Bool? }
            struct Said: Decodable { let zh: String; let en: String }
            let about: String
            let calls: [Call]
            let zh: String
            let en: String?
            let risks: Said?
        }
        let cases: [Case]
    }

    /// The desktop app counts the same steps (test/steps-tally.test.ts): one number there and another here would make
    /// both doubtful.
    @Test("Counts as the desktop app does, and says the same of what deletes, pushes or publishes")
    func sharedCases() throws {
        let file = URL(fileURLWithPath: #filePath).deletingLastPathComponent().appendingPathComponent(
            "../../../test/fixtures/steps-line.json")
        let cases = try JSONDecoder().decode(Shared.self, from: Data(contentsOf: file)).cases
        #expect(cases.count > 20)
        for shared in cases {
            let steps = shared.calls.enumerated().map { index, call in
                ProcessStep.tool(
                    id: "c\(index)", name: "tool", summary: "", isError: call.failed ?? false, output: "ok",
                    isRunning: false,
                    detail: ToolStepDetail(
                        label: call.step, input: "",
                        counts: call.kind.flatMap(StepCount.Kind.init).map { StepCount($0, file: call.file) }))
            }
            for (language, words, risks) in [
                (ResolvedLanguage.zhHans, shared.zh, shared.risks?.zh), (.en, shared.en, shared.risks?.en),
            ] {
                guard let words else { continue }
                L10n.withLanguage(language) {
                    let said = ChatStepWords(names: StepNames()).of(steps)
                    let all = [said?.words, said?.count, said?.risks].compactMap(\.self).filter { !$0.isEmpty }
                    #expect(
                        all.joined(separator: " ") == [words, risks].compactMap(\.self).joined(separator: " "),
                        "\(shared.about)")
                }
            }
        }
    }

    @Test("A step alone keeps its own words, and that one was broken off is only in its details")
    func alone() {
        L10n.withLanguage(.zhHans) {
            #expect(line([.command("a", "推分支", risks: [.push])]) == "推分支 含推送代码")
            // That a process was ended is in the details of its step.
            #expect(line([.command("a", "重跑", risks: [.kill, .push])]) == "重跑 含推送代码")
            #expect(line([.command("a", "看日志"), .command("b", "推分支", interrupted: true)]) == "运行 2 条命令")
            #expect(line([.command("a", "看日志", interrupted: true)]) == "看日志")
        }
    }

    @Test("What a step deletes, pushes or publishes is never cut, at any width and size, also where its words would be")
    func risksStay() {
        let one = ProcessStep.command("a", "清理旧的瓦片再推一次，然后看一遍结果", risks: [.delete, .github, .push])
        let named = [call("a", .deleteSkill, "旧的"), call("b", .listTasks), call("c", .deleteRoutine, "早报")]
        let counted: [ProcessStep] = [
            .command("a", "跑测试"), .command("b", "推分支", risks: [.push]), edit("x.ts"), edit("y.ts"), read("x.ts"),
        ]
        for language in [ResolvedLanguage.zhHans, .en] {
            L10n.withLanguage(language) {
                let push = ToolStepLabel.Risk.push.words
                let routine = L10n.t("tool.risk.deleteRoutine")
                for size in Self.sizes {
                    for width in Self.widths {
                        for (steps, says) in [([one], push), (named, routine), (counted, push)] {
                            let words = drawn(steps, width: width, size: size).words
                            let all = words.map(\.text).joined(separator: " ")
                            #expect(stand(words, width: width), "\(width) \(size.rawValue) \(all)")
                            #expect(all.localizedCaseInsensitiveContains(says), "\(width) \(size.rawValue) \(all)")
                        }
                    }
                }
            }
        }
    }

    @Test("Two kinds at most, and where there is no room for the second, one: no number is ever cut")
    func narrow() {
        let steps: [ProcessStep] = [
            .command("a", "跑测试"), .command("b", "推分支", risks: [.push]), edit("x.ts"), edit("y.ts"), read("x.ts"),
        ]
        for (language, one, two) in [
            (ResolvedLanguage.zhHans, "改了 2 个文件", "改了 2 个文件，运行 2 条命令"),
            (.en, "Edited 2 files", "Edited 2 files, ran 2 commands"),
        ] {
            L10n.withLanguage(language) {
                for size in Self.sizes {
                    for width in Self.widths {
                        let first = drawn(steps, width: width, size: size).words.first?.text
                        #expect(first == one || first == two, "\(width) \(size.rawValue) \(first ?? "")")
                    }
                }
                #expect(drawn(steps, width: 1_000).words.first?.text == two)
            }
        }
    }

    @Test("A step that waits for room, or runs beside others, says so after its words")
    func facts() {
        L10n.withLanguage(.zhHans) {
            let both = [ProcessStep.command("a", running: true), .command("b", running: true)]
            #expect(
                drawn(both, width: 1_000, live: .working("a", "b")).words.map(\.text)
                    == ["b", L10n.plural("process.othersRunning", count: 1)])
        }
    }

    @Test("When the last step ends the line says what was done, as high as before")
    func endsInPlace() {
        L10n.withLanguage(.zhHans) {
            for size in Self.sizes {
                let working = drawn(
                    [edit("x.ts"), .command("a", "跑测试", running: true)], size: size, live: .working("a"))
                let next = drawn([edit("x.ts"), .command("a", "跑测试")], size: size, live: .saying("好了"))
                #expect(working.words.map(\.text) == ["跑测试"])
                #expect(next.words.map(\.text) == ["改了 1 个文件，运行 1 条命令", "好了"])
                // The same line for the letters, whatever fonts they come from, and the same row.
                func baseline(_ layout: ChatRowLayout) -> CGFloat? {
                    layout.nodes.compactMap {
                        if case .text(let frame, let text) = $0 { frame.minY + text.firstBaseline } else { nil }
                    }
                    .dropFirst().first
                }
                #expect(baseline(working.layout) == baseline(next.layout))
            }
        }
    }

    @Test("What the server counts a stored call as reaches the line")
    func fromStoredMessage() throws {
        let entry = try JSONDecoder().decode(
            ProjectedEntry.self,
            from: Data(
                #"""
                {"kind":"assistant","seq":1,"id":"m","turn":"u","parts":[
                {"type":"tool_call","callId":"c0","name":"edit","args":{},"step":{"verb":"edit","target":"x.ts","activity":"edit"},"kind":"edit","file":"a/x.ts"},
                {"type":"tool_call","callId":"c1","name":"edit","args":{},"step":{"verb":"edit","target":"x.ts","activity":"edit"},"kind":"edit","file":"b/x.ts"}]}
                """#.utf8))
        let results = ["c0", "c1"].enumerated().map { index, id in
            ProjectedEntry.toolResult(ProjectedToolResultEntry(seq: 2 + index, id: "r-\(id)", callId: id, output: "ok"))
        }
        let rows = ChatRow.rows(items: MessageParser.buildDisplayItems(from: [entry] + results))
        L10n.withLanguage(.zhHans) { #expect(rows.flatMap { $0.lines(open: true) }.contains("改了 2 个文件")) }
    }
}

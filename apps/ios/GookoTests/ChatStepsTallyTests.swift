import Foundation
import Testing
import UIKit
@testable import Gooko

@Suite("Several finished steps as one line, by kind")
struct ChatStepsTallyTests {
    /// A call as the server sends it: a label, and the arguments it was given.
    private struct Call {
        var verb: ToolStepLabel.Verb
        var target: String?
        var args: [String: JSONValue] = [:]
        var risks: [ToolStepLabel.Risk] = []
        var activity: ToolStepLabel.Activity = .generic
        var failed = false
        var interrupted = false
        var running = false

        static func edit(_ path: String, failed: Bool = false, interrupted: Bool = false) -> Call {
            Call(
                verb: .edit, target: path, args: ["path": .string(path)], failed: failed, interrupted: interrupted)
        }
        static func read(_ path: String, machine: String? = nil) -> Call {
            var args: [String: JSONValue] = ["path": .string(path)]
            if let machine { args["machine"] = .string(machine) }
            return Call(verb: .read, target: path, args: args)
        }
        static func command(
            _ said: String, risks: [ToolStepLabel.Risk] = [], interrupted: Bool = false, running: Bool = false
        ) -> Call {
            Call(
                verb: .say, target: said, args: ["command": .string("./x.sh"), "description": .string(said)],
                risks: risks,
                activity: .command, interrupted: interrupted, running: running)
        }
        static func call(_ verb: ToolStepLabel.Verb, _ target: String? = nil) -> Call {
            Call(verb: verb, target: target)
        }
    }

    private func steps(_ calls: [Call]) -> [ProcessStep] {
        calls.enumerated().map { index, call in
            let args = JSONValue.object(call.args)
            return .tool(
                id: "c\(index)", name: "tool", summary: "", isError: call.failed, output: "ok",
                isRunning: call.running,
                detail: ToolStepDetail(
                    label: ToolStepLabel(
                        verb: call.verb, target: call.target, risks: call.risks, activity: call.activity),
                    input: ToolStepLabel.rawInput(args), given: ToolStepLabel.given(args),
                    interrupted: call.interrupted))
        }
    }

    private func drawn(
        _ calls: [Call], width: CGFloat = 393, size: UIContentSizeCategory = .large, open: Bool = true,
        streaming: Bool = false
    ) -> ChatRowLayout {
        var row = ChatRow(
            id: "turn",
            kind: .assistant(
                segments: [.process(id: "p", steps: steps(calls))], toolImages: [], stop: nil, files: [:],
                streaming: streaming), gapAbove: 0)
        row.isLatestTurn = true
        return ChatRowLayoutEngine.layout(
            row,
            context: ChatLayoutContext(
                width: width, palette: .resolve(UITraitCollection(preferredContentSizeCategory: size)),
                expanded: open ? ["proc:p"] : []))
    }

    private func texts(_ layout: ChatRowLayout) -> [(frame: CGRect, text: String)] {
        layout.nodes.compactMap { if case .text(let frame, let text) = $0 { (frame, shown(text)) } else { nil } }
    }

    /// Where the words under the head stand.
    private func baselines(_ layout: ChatRowLayout) -> [CGFloat] {
        layout.nodes.compactMap {
            if case .text(let frame, let text) = $0 { frame.minY + text.firstBaseline } else { nil }
        }
        .dropFirst().map { $0 }
    }

    private func shown(_ text: ChatTextLayout) -> String { text.attributed.string }

    /// Every width a phone has, and wider ones here and there: a fact is lost where the widths before it round up, which
    /// is at one of them and another with the next version of the font.
    private static let widths =
        Array(stride(from: CGFloat(320), through: 440, by: 1)) + stride(from: 460, through: 1_000, by: 20)

    /// The line under the head, with room for all of it unless a width is given.
    private func line(_ calls: [Call], width: CGFloat = 1_000, size: UIContentSizeCategory = .large) -> String {
        texts(drawn(calls, width: width, size: size)).dropFirst().map(\.text).joined(separator: " ")
    }

    @Test("Each kind has its words, and a described command is a command")
    func kinds() {
        let search = Call(verb: .mcp, activity: .search)
        let cases: [(calls: [Call], zh: String, en: String)] = [
            ([.edit("/a/x.ts"), .call(.write), .edit("/a/y.ts")], "改了 2 个文件，其他 1 步", "Edited 2 files, 1 other step"),
            ([.command("跑测试"), .command("看日志")], "运行 2 条命令", "Ran 2 commands"),
            ([.read("/a/x.ts"), .read("/a/y.ts")], "读取 2 个文件", "Read 2 files"),
            ([.call(.search, "x"), .call(.list, "src"), search], "查找 3 次", "3 searches"),
            ([.call(.browser, "open"), .call(.browser, "click")], "操作浏览器 2 次", "2 browser actions"),
            (
                [.call(.computer, "click"), .call(.mcp)], "操作电脑 1 次，调用集成 1 次",
                "1 computer action, 1 integration call"
            ),
            // Worded as the file it reads or changes, a command is still one: it may do more than that.
            (
                [
                    Call(verb: .read, target: "a.ts", args: ["command": .string("cat a.ts")]),
                    Call(verb: .edit, target: "a.ts", args: ["command": .string("sed -i s/a/b/ a.ts && pnpm test")]),
                ], "运行 2 条命令", "Ran 2 commands"
            ),
        ]
        for (calls, zh, en) in cases {
            L10n.withLanguage(.zhHans) { #expect(line(calls) == zh) }
            L10n.withLanguage(.en) { #expect(line(calls) == en) }
        }
    }

    @Test("A command that was only written down or copied files are not commands that ran")
    func notCommands() {
        let saved = Call(verb: .saveMcp, target: "maps", args: ["command": .string("npx maps")])
        let copied = Call(verb: .say, target: "a.ts → Studio: a.ts", args: ["source": .string("/a.ts")])
        let job = Call(verb: .startJob, target: "跑全部测试", args: ["command": .string("pnpm test")])
        let queried = Call(verb: .mcp, args: ["command": .string("SELECT 1")])
        L10n.withLanguage(.zhHans) {
            #expect(line([.command("看日志"), saved, copied]) == "运行 1 条命令，其他 2 步")
            #expect(line([job, .call(.startJob, "查资料")]) == "运行 1 条命令，其他 1 步")
            #expect(line([queried, queried]) == "调用集成 2 次")
        }
    }

    @Test("Mixed kinds stand in one order whatever came first, and those past the third are other steps")
    func mixed() {
        L10n.withLanguage(.zhHans) {
            #expect(
                line([.read("/a/x.ts"), .command("跑测试"), .edit("/a/x.ts"), .command("再跑"), .edit("/a/y.ts")])
                    == "改了 2 个文件，运行 2 条命令，读取 1 个文件")
            #expect(
                line([
                    .call(.search, "x"), .call(.recall), .read("/a/x.ts"), .call(.browser, "open"), .command("跑测试"),
                    .edit("/a/x.ts"),
                ]) == "改了 1 个文件，运行 1 条命令，操作浏览器 1 次，其他 3 步")
        }
    }

    @Test("A file changed again is one file, two of one name are two, and what may be one file is not counted as two")
    func files() {
        L10n.withLanguage(.zhHans) {
            #expect(line([.edit("/a/x.ts"), .edit("/a/x.ts"), .edit("/a/./b/../x.ts")]) == "改了 1 个文件")
            // The label has only the last two names of each.
            #expect(line([.edit("/a/src/x.ts"), .edit("/b/src/x.ts")]) == "改了 2 个文件")
            #expect(line([.edit("/a/src/x.ts"), .edit("src/x.ts")]) == "改了 2 次文件")
            #expect(line([.read("~/x.ts"), .read("/Users/me/x.ts"), .read("/a/y.ts")]) == "读取文件 3 次")
            #expect(line([.read("/a/x.ts"), .read("/a/x.ts", machine: "Studio")]) == "读取 2 个文件")
        }
    }

    @Test("A file whose change failed is not said to be changed, unless it was in the end")
    func failedEdit() {
        L10n.withLanguage(.zhHans) {
            #expect(line([.edit("/a/x.ts", failed: true), .edit("/a/x.ts")]) == "改了 1 个文件")
            #expect(line([.edit("/a/x.ts", failed: true), .edit("/a/y.ts")]) == "改了 1 个文件，其他 1 步")
            #expect(line([.edit("a/x.ts", failed: true), .edit("a/x.ts", failed: true)]) == "修改 a/x.ts 等 2 步")
        }
    }

    @Test("What deletes, pushes or publishes is said once each wherever it was")
    func risks() {
        let calls: [Call] = [
            .edit("/a/x.ts"), .command("跑测试"), .command("推分支", risks: [.push]),
            .command("再推一次", risks: [.push, .publish]),
        ]
        L10n.withLanguage(.zhHans) {
            #expect(line(calls) == "改了 1 个文件，运行 3 条命令 含推送代码、发布 npm 包")
            #expect(line([.command("看日志"), .call(.deleteRoutine, "早报")]) == "运行 1 条命令，其他 1 步 含删除定时任务")
            // That a process was ended is in the details of its step.
            #expect(line([.command("看日志"), .command("重跑", risks: [.kill])]) == "运行 2 条命令")
            #expect(line([.command("重跑", risks: [.kill, .push])]) == "重跑 含推送代码")
        }
        L10n.withLanguage(.en) {
            #expect(line(calls) == "Edited 1 file, ran 3 commands Pushes code, publishes npm packages")
        }
    }

    @Test("Steps without a kind are the first by its words, and a deletion among them is said once")
    func noKind() {
        L10n.withLanguage(.zhHans) {
            #expect(line([.call(.listTasks), .call(.closeTask)]) == "查看任务 等 2 步")
            #expect(line([.call(.listTasks), .call(.deleteSkill, "旧的")]) == "查看任务 等 2 步 含删除技能")
            #expect(line([.call(.deleteSkill, "旧的"), .call(.deleteSkill, "更旧的")]) == "删除技能 旧的 等 2 步")
        }
    }

    @Test("Steps without a kind stay in their room too, with what they delete")
    func noKindNarrow() {
        let calls: [Call] = [
            .call(.deleteSkill, "旧的"), .call(.listTasks),
            Call(verb: .deleteRoutine, target: "早报", interrupted: true),
        ]
        for language in [ResolvedLanguage.zhHans, .en] {
            L10n.withLanguage(language) {
                // The first by its own words, or with the others where there is no room for those.
                let skill = [ToolStepLabel.text(verb: .deleteSkill, target: ""), L10n.t("tool.risk.deleteSkill")]
                let routine = L10n.t("tool.risk.deleteRoutine")
                for size in [UIContentSizeCategory.large, .accessibilityExtraExtraExtraLarge] {
                    for width in Self.widths {
                        let words = texts(drawn(calls, width: width, size: size)).dropFirst()
                        #expect(words.allSatisfy { $0.frame.width > 10 })
                        for pair in zip(words, words.dropFirst()) { #expect(pair.0.frame.maxX <= pair.1.frame.minX) }
                        #expect((words.last?.frame.maxX ?? .infinity) <= width - ChatMetrics.sideInset - 12)
                        let all = words.map(\.text).joined(separator: " ")
                        #expect(skill.contains { all.localizedCaseInsensitiveContains($0) }, "\(all)")
                        #expect(all.localizedCaseInsensitiveContains(routine), "\(all)")
                    }
                }
            }
        }
    }

    @Test("That a step was broken off is said, and one step alone keeps its own words")
    func brokenOffAndAlone() {
        L10n.withLanguage(.zhHans) {
            #expect(
                line([.command("看日志"), .command("推分支", risks: [.push], interrupted: true)])
                    == "运行 2 条命令 含推送代码 已中断")
            #expect(line([.edit("/a/x.ts"), .edit("/a/y.ts", interrupted: true)]) == "改了 1 个文件，其他 1 步 已中断")
            #expect(line([.command("推分支", risks: [.push])]) == "推分支 含推送代码")
        }
    }

    @Test("That a step was broken off is said beside words that are cut, without a risk among them too")
    func brokenOffNarrow() {
        let lines: [[Call]] = [
            [.command("清理旧的瓦片再推一次", interrupted: true)],
            [.call(.listTasks), Call(verb: .listTasks, interrupted: true)],
            Array(repeating: .call(.listTasks), count: 11) + [Call(verb: .listTasks, interrupted: true)],
        ]
        for language in [ResolvedLanguage.zhHans, .en] {
            L10n.withLanguage(language) {
                for (calls, isLive) in lines.flatMap({ [($0, false), ($0, true)] }) {
                    let whole = texts(
                        drawn(calls, width: 2_000, size: .accessibilityExtraExtraExtraLarge, streaming: isLive)
                    ).last?.frame.width
                    for width in Self.widths {
                        let words = texts(
                            drawn(calls, width: width, size: .accessibilityExtraExtraExtraLarge, streaming: isLive)
                        ).dropFirst()
                        #expect(words.last?.text == L10n.t("process.stepInterrupted"), "\(width) \(words.map(\.text))")
                        #expect(words.last?.frame.width == whole, "\(width) \(words.map(\.text))")
                        #expect((words.last?.frame.maxX ?? .infinity) <= width - ChatMetrics.sideInset - 12)
                    }
                }
            }
        }
    }

    @Test("One step keeps in its room with all it risks, and those stand alone where its words would be cut to nothing")
    func oneRiskyStep() {
        let risks: [ToolStepLabel.Risk] = [.delete, .github, .push]
        for language in [ResolvedLanguage.zhHans, .en] {
            L10n.withLanguage(language) {
                for size in [UIContentSizeCategory.large, .accessibilityExtraExtraExtraLarge] {
                    for width in Self.widths {
                        for isRunning in [false, true] {
                            let step = Call.command("清理旧的瓦片再推一次", risks: risks, running: isRunning)
                            let words = texts(drawn([step], width: width, size: size)).dropFirst()
                            #expect(
                                words.contains { $0.text.hasPrefix(ToolStepLabel.said([risks[0].words])) },
                                "\(width) \(size.rawValue)")
                            #expect(words.allSatisfy { $0.frame.width > 10 })
                            for pair in zip(words, words.dropFirst()) {
                                #expect(pair.0.frame.maxX <= pair.1.frame.minX)
                            }
                            #expect((words.last?.frame.maxX ?? .infinity) <= width - ChatMetrics.sideInset - 12)
                        }
                    }
                }
                // Of several, those of the first by its words too.
                let listed = Call(verb: .listTasks, risks: [.push])
                #expect(line([listed, listed]).contains(ToolStepLabel.said([ToolStepLabel.Risk.push.words])))
            }
        }
    }

    @Test("In a narrow room kinds join the other steps, what is risky and a stop stay, and no number is cut")
    func narrow() {
        let calls: [Call] = [
            .command("跑测试"), .command("推分支", risks: [.push]), .edit("/a/x.ts"), .edit("/a/y.ts"), .read("/a/x.ts"),
            .command("看日志", interrupted: true),
        ]
        let sizes: [UIContentSizeCategory] = [.large, .extraExtraExtraLarge, .accessibilityExtraExtraExtraLarge]
        for language in [ResolvedLanguage.zhHans, .en] {
            L10n.withLanguage(language) {
                for size in sizes {
                    for width in Self.widths {
                        let layout = drawn(calls, width: width, size: size)
                        let words = texts(layout).dropFirst()
                        let all = words.map(\.text).joined(separator: " ")
                        #expect(
                            all.contains(ToolStepLabel.said([ToolStepLabel.Risk.push.words])),
                            "\(width) \(size.rawValue)")
                        #expect(all.contains(L10n.t("process.stepInterrupted")), "\(width) \(size.rawValue) \(all)")
                        // Six steps, however many of them have words of their own.
                        let numbers = all.split { !$0.isNumber }.compactMap { Int($0) }
                        let whole = all.contains(L10n.plural("process.steps", count: 6))
                        #expect(numbers.isEmpty || whole || numbers.reduce(0, +) == 6, "\(all)")
                        for pair in zip(words, words.dropFirst()) { #expect(pair.0.frame.maxX <= pair.1.frame.minX) }
                        #expect((words.last?.frame.maxX ?? .infinity) <= width - ChatMetrics.sideInset - 12)
                    }
                }
                let wide = line(calls)
                #expect(
                    wide.hasPrefix(
                        language == .en ? "Edited 2 files, ran 3 commands, read 1 file" : "改了 2 个文件，运行 3 条命令，读取 1 个文件"))
            }
        }
        L10n.withLanguage(.zhHans) {
            #expect(line(calls, width: 393) == "改了 2 个文件，其他 4 步 含推送代码 已中断")
        }
    }

    @Test("When the last step ends the line says what was done, as high as before")
    func endsInPlace() {
        L10n.withLanguage(.zhHans) {
            let before: [Call] = [.edit("/a/x.ts"), .command("跑测试", running: true)]
            let after: [Call] = [.edit("/a/x.ts"), .command("跑测试")]
            for size in [UIContentSizeCategory.large, .accessibilityExtraExtraExtraLarge] {
                let working = drawn(before, size: size, streaming: true)
                let between = drawn(after, size: size, streaming: true)
                let done = drawn(after, size: size)
                #expect(texts(working).dropFirst().map(\.text) == ["跑测试"])
                #expect(texts(between).dropFirst().map(\.text) == ["跑测试"])
                #expect(texts(done).dropFirst().map(\.text) == ["改了 1 个文件，运行 1 条命令"])
                #expect(working.height == done.height && between.height == done.height)
                // The words stand on one line, beside each other and from one state to the next.
                #expect(Set([working, between, done].flatMap(baselines)).count == 1)
            }
        }
    }

    @Test("What a stored call was given reaches the line")
    func fromStoredMessage() {
        let entry = ProjectedEntry.assistant(
            ProjectedAssistantEntry(
                seq: 1, id: "m",
                parts: ["/a/src/x.ts", "/b/src/x.ts"].enumerated().map { index, path in
                    .toolCall(
                        callId: "c\(index)", name: "edit", args: .object(["path": .string(path)]),
                        step: ToolStepLabel(verb: .edit, target: "src/x.ts", activity: .edit), questions: nil)
                }, stop: nil))
        let results = ["c0", "c1"].enumerated().map { index, id in
            ProjectedEntry.toolResult(
                ProjectedToolResultEntry(seq: 2 + index, id: "r-\(id)", callId: id, output: "ok"))
        }
        let rows = ChatRow.rows(
            items: MessageParser.buildDisplayItems(from: [entry] + results), draft: [], isGenerating: false)
        L10n.withLanguage(.zhHans) {
            let lines = rows.flatMap { row -> [String] in
                guard case .assistant(let segments, _, _, _, _, _, _, _) = row.kind,
                    case .process(let id, _)? = segments.first
                else { return [] }
                return texts(
                    ChatRowLayoutEngine.layout(
                        row,
                        context: ChatLayoutContext(
                            width: 393, palette: .resolve(UITraitCollection()), expanded: ["proc:\(id)"]))
                ).map(\.text)
            }
            #expect(lines.contains("改了 2 个文件"))
        }
    }
}

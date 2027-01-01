import Foundation
import Testing
@testable import Gooko

@Suite("Tool step labels")
struct ToolStepLabelTests {
    private struct Case: Decodable {
        let name: String
        let args: JSONValue
        let verb: String
        let target: String?
        let `where`: String?
        let ref: String?
        let quote: Bool?
        let subject: String?
        let group: String?
        let minor: Bool?
        let risks: [String]?
    }

    /// The labels the server makes (test/tool-summary.test.ts runs the same file through `describeToolStep`): each
    /// row of the file is a label as it goes on the wire, and this app reads every field of every one.
    @Test("Reads every label the server sends")
    func sharedCases() throws {
        let file = URL(fileURLWithPath: #filePath).deletingLastPathComponent().appendingPathComponent(
            "../../../test/fixtures/tool-steps.json")
        let data = try Data(contentsOf: file)
        let cases = try JSONDecoder().decode([Case].self, from: data)
        let labels = try JSONDecoder().decode([ToolStepLabel].self, from: data)
        #expect(cases.count > 10)
        for (item, label) in zip(cases, labels) {
            #expect(label.verb.rawValue == item.verb, "\(item.name) \(item.args)")
            #expect(label.target == item.target, "\(item.name) \(item.args)")
            #expect(label.place == item.where, "\(item.name) \(item.args)")
            #expect(label.ref?.rawValue == item.ref, "\(item.name) \(item.args)")
            #expect(label.quote == (item.quote ?? false), "\(item.name) \(item.args)")
            #expect(label.subject == item.subject, "\(item.name) \(item.args)")
            #expect(label.group?.rawValue == item.group, "\(item.name) \(item.args)")
            #expect(label.minor == (item.minor ?? false), "\(item.name) \(item.args)")
            #expect(label.risks.map(\.rawValue) == (item.risks ?? []), "\(item.name) \(item.args)")
        }
    }

    @Test("Words a step in Chinese and English and keeps the raw command behind it")
    func wording() {
        L10n.withLanguage(.zhHans) {
            // The labels the server sends for: bash `cd ~/x && pnpm test`, a codemode script, a described bash command
            // that kills a process, a described background command that pushes.
            let args = JSONValue.object(["command": .string("cd ~/x && pnpm test")])
            #expect(ToolStepLabel(verb: .run, target: "pnpm test", activity: .test).text == "运行 pnpm test")
            #expect(ToolStepLabel.rawInput(args) == "cd ~/x && pnpm test")
            #expect(ToolStepLabel(verb: .script).text == "运行脚本")
            let cleanUp = ToolStepLabel(verb: .say, target: "清理并重新出图", risks: [.kill], activity: .command)
            #expect([cleanUp.text, cleanUp.riskWords] == ["清理并重新出图", "含结束进程"])
        }
        L10n.withLanguage(.en) {
            let run = ToolStepLabel(verb: .run, target: "pnpm test", activity: .test)
            #expect(run.text == "Run pnpm test")
            #expect(run.text(running: true) == "Running pnpm test")
            #expect(ToolStepLabel(verb: .script).text == "Run script")
            let ship = ToolStepLabel(verb: .startJob, target: "Build and ship", risks: [.delete, .push])
            #expect(
                [ship.text, ship.riskWords] == [
                    "Start background job: Build and ship", "Deletes files or branches, pushes code",
                ])
        }
    }

    private static func fixture(_ name: String) throws -> Data {
        try Data(
            contentsOf: URL(fileURLWithPath: #filePath).deletingLastPathComponent().appendingPathComponent(
                "../../../test/fixtures/\(name)"))
    }

    private struct Words: Decodable { let running: String; let done: String }

    /// The words of test/fixtures/step-words.json, which the desktop app's zh-CN locale is checked against too.
    @Test("Words every verb, running and done, like the desktop app does in Chinese")
    func sharedWords() throws {
        try L10n.withLanguage(.zhHans) {
            let words = try JSONDecoder().decode([String: Words].self, from: Self.fixture("step-words.json"))
            #expect(Set(words.keys) == Set(ToolStepLabel.Verb.allCases.filter { $0 != .say }.map(\.rawValue)))
            for (name, forms) in words {
                let verb = try #require(ToolStepLabel.Verb(rawValue: name))
                // Localizable.strings says the target as %@; the shared fixture as {target}.
                #expect(
                    ToolStepLabel.words(verb, running: true).replacingOccurrences(of: "%@", with: "{target}")
                        == forms.running, "\(name)")
                #expect(
                    ToolStepLabel.words(verb, running: false).replacingOccurrences(of: "%@", with: "{target}")
                        == forms.done, "\(name)")
            }
        }
    }

    private struct Rows: Decodable {
        struct Row: Decodable {
            let name: String; let args: JSONValue; let step: ToolStepLabel; let zh: [String]; let risks: Risks?
            /// What of them stands on the step's own line.
            let beside: Risks?
        }
        struct Risks: Decodable { let zh: String }
        let names: [String: [String: String]]
        let cases: [Row]
    }

    /// The rows the desktop app makes too (test/step-words.test.ts), from the label the server sends for each call
    /// (`step`, which that test holds to `toolStepOf`): Gooko's tools, Pi's and MCP ones, ids as names.
    @Test("Makes the same rows as the desktop app, running and done")
    func sharedRows() throws {
        try L10n.withLanguage(.zhHans) {
            let rows = try JSONDecoder().decode(Rows.self, from: Self.fixture("tool-words.json"))
            let names = StepNames(
                session: rows.names["session"] ?? [:], assistant: rows.names["assistant"] ?? [:],
                project: rows.names["project"] ?? [:], routine: rows.names["routine"] ?? [:])
            #expect(rows.cases.count > 60)
            for row in rows.cases {
                let label = row.step
                #expect(
                    [label.text(running: true, names: names), label.text(running: false, names: names)] == row.zh,
                    "\(row.name) \(row.args)")
                #expect(label.riskWords == row.risks?.zh ?? "", "\(row.name) \(row.args)")
                #expect(
                    ToolStepLabel.said(label.lineRisks.map(\.words)) == row.beside?.zh ?? "", "\(row.name) \(row.args)")
            }
        }
    }

    @Test("Says a name for an id the app knows, the id otherwise, and words the row again when the name arrives")
    func idsAsNames() {
        L10n.withLanguage(.zhHans) {
            let label = ToolStepLabel(
                verb: .messageSession, target: "s_1", ref: .session, quote: true, activity: .session)
            #expect(label.text(running: true) == "正在发消息给任务「s_1」")
            let names = StepNames(session: ["s_1": "Fix login flow", "main": "Gooko"])
            #expect(label.text(running: false, names: names) == "发消息给任务「Fix login flow」")
            #expect(
                ToolStepLabel(
                    verb: .createSession, target: String(repeating: "x", count: 80), quote: true, activity: .session
                ).shownTarget() == "「\(String(repeating: "x", count: 59))…」")
            let step = ProcessStep.tool(
                id: "1", name: "send_to_task", summary: label.text, isError: false, output: nil, isRunning: false,
                detail: ToolStepDetail(label: label, input: ""))
            func words(_ names: StepNames) -> [String] {
                ChatProcessRow.rows([step], names: names).flatMap { row -> [String] in
                    if case .tools(let tools) = row { tools.map(\.words) } else { [] }
                }
            }
            // Cut where it is shown, to the room there is.
            let long = String(repeating: "x", count: 80)
            #expect(words(StepNames(session: ["s_1": long])) == ["发消息给任务「\(long)」"])
            #expect(words(StepNames()) == ["发消息给任务「s_1」"])
            #expect(words(names) == ["发消息给任务「Fix login flow」"])
            // Only a row that names an id gets a new layout key when names arrive.
            let row = ChatRow(
                id: "a",
                kind: .assistant(
                    segments: [.process(id: "p", steps: [step])], toolImages: [], stop: nil,
                    files: [:], streaming: false), gapAbove: 0)
            #expect(row.refNames(StepNames()) == ["「s_1」"])
            #expect(row.refNames(names) == ["「Fix login flow」"])
        }
    }

    /// Whether every tool Gooko registers has a label of its own is the server's to check (test/step-words.test.ts).
    /// Here: a label is read whatever the server says in it, so a row is never lost to a word this app does not know.
    @Test("Reads a label with words a newer server knows, and says a call without a label by its name")
    func labelsFromTheWire() throws {
        func decode(_ json: String) throws -> ToolStepLabel {
            try JSONDecoder().decode(ToolStepLabel.self, from: Data(json.utf8))
        }
        let full = try decode(
            #"{"verb":"say","target":"Clear the build output","risks":["delete","discard"],"activity":"command"}"#)
        #expect(
            full
                == ToolStepLabel(
                    verb: .say, target: "Clear the build output", risks: [.delete, .discard], activity: .command))
        let known = try decode(
            #"{"verb":"write","target":"acme-app","ref":"project","quote":true,"minor":true,"activity":"config"}"#)
        #expect(
            known
                == ToolStepLabel(
                    verb: .write, target: "acme-app", ref: .project, quote: true, minor: true, activity: .config))
        // What goes out is what came in: the history cache stores entries as this app encodes them.
        for label in [full, known, ToolStepLabel(verb: .mcp, target: "login", quote: true, subject: "Acme · search")] {
            #expect(try JSONDecoder().decode(ToolStepLabel.self, from: JSONEncoder().encode(label)) == label)
        }
        let newer = try decode(
            #"{"verb":"teleport","target":"x","ref":"galaxy","group":"jump","risks":["delete","melt"],"activity":"warp"}"#
        )
        #expect(newer == ToolStepLabel(verb: .tool, target: "x", risks: [.delete], activity: .generic))
        #expect(throws: DecodingError.self) { try decode(#"{"target":"no verb"}"#) }

        // A call that came without a label, or with one that cannot be read, is still a row.
        let parts = try JSONDecoder().decode(
            [AssistantPart].self,
            from: Data(
                #"""
                [{"type":"tool_call","callId":"c1","name":"bash","args":{"command":"ls"}},
                 {"type":"tool_call","callId":"c2","name":"read","args":{},"step":"read"},
                 {"type":"tool_call","callId":"c3","name":"read","args":{},"step":{"verb":"read","activity":"read"}}]
                """#.utf8))
        let steps = parts.map { part -> ToolStepLabel? in
            if case .toolCall(_, _, _, let step, _) = part { step } else { nil }
        }
        #expect(
            steps == [.unlabeled("bash"), .unlabeled("read"), ToolStepLabel(verb: .read, activity: .read)])
        L10n.withLanguage(.en) {
            #expect(ToolStepLabel.unlabeled(" bash ").text == "Use tool bash")
        }
        let tool = try JSONDecoder().decode(DraftTool.self, from: Data(#"{"name":"bash","startedAt":1}"#.utf8))
        #expect(tool.step == .unlabeled("bash"))
    }

    @Test("Calls with nothing said between them share a row, and no thought gets lost for not having one")
    func rows() {
        // Each call with the label the server sends for it.
        func tool(_ id: String, _ name: String, _ label: ToolStepLabel, error: Bool = false, running: Bool = false)
            -> ProcessStep
        {
            return .tool(
                id: id, name: name, summary: label.text, isError: error, output: nil, isRunning: running,
                detail: ToolStepDetail(label: label, input: ""))
        }
        func shown(_ steps: [ProcessStep], streaming: Bool = false) -> [String] {
            ChatProcessRow.rows(steps, streaming: streaming).map { row in
                switch row {
                case .narration(_, let text): "\"\(text)\""
                case .organized(let id, _): id
                case .doing(let words): words
                case .thinking(_, let text): "(\(text))"
                case .tools(let tools):
                    tools.map { tool in
                        let before = tool.thought.isEmpty ? "" : "(\(tool.thought))"
                        return before + tool.id + (tool.after.isEmpty ? "" : "(\(tool.after))")
                    }.joined(separator: " ")
                }
            }
        }
        func thought(_ text: String) -> ProcessStep { .thinking(id: text, text: text) }
        func said(_ text: String) -> ProcessStep { .narration(id: text, text: text) }
        let read = tool("1", "read", ToolStepLabel(verb: .read, target: "a.ts", group: .read, activity: .read))
        let failed = tool(
            "2", "read", ToolStepLabel(verb: .read, target: "c.ts", group: .read, activity: .read), error: true)
        let run = tool("3", "bash", ToolStepLabel(verb: .run, target: "pnpm test", activity: .test))
        let lookup = tool(
            "4", "tool_search", ToolStepLabel(verb: .findTool, target: "jira", minor: true, activity: .search))
        let running = tool(
            "5", "read", ToolStepLabel(verb: .read, target: "d.ts", group: .read, activity: .read), running: true)
        #expect(shown([read, failed, run, lookup, running]) == ["1 2 3 5"])
        #expect(shown([read, said("Fine."), run]) == ["1", "\"Fine.\"", "3"])
        // Before the call it led to; before words, with the call it came after; before any call, with the first.
        #expect(shown([thought("a"), read, thought("b"), run]) == ["(a)1 (b)3"])
        #expect(shown([read, thought("a"), said("Fine."), run]) == ["1(a)", "\"Fine.\"", "3"])
        #expect(shown([thought("a"), said("Fine."), thought("b"), read]) == ["\"Fine.\"", "(a\n\nb)1"])
        #expect(shown([read, thought("a")]) == ["1(a)"])
        #expect(shown([read, thought("a")], streaming: true) == ["1"])
        // No call at all: it stands where it was.
        #expect(shown([thought("a"), said("Fine.")]) == ["(a)", "\"Fine.\""])
    }
}

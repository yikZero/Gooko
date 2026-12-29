import Foundation
import Testing
import UIKit

@testable import Gooko

@Suite("Links to tasks in a reply")
struct ChatTaskLinkTests {
    private let palette = ChatPalette.resolve(UITraitCollection(userInterfaceStyle: .light))
    private let tasks = [
        "s-open": TaskRef(title: "[ios] Fix a|b", done: false),
        "s-done": TaskRef(title: "Ship it", done: true),
    ]

    /// What a reply shows: its words, and each link with its mark.
    private func shown(_ markdown: String, checked: Bool = true) -> (words: String, marks: [ChatLinkIcon], links: Int) {
        var style = ChatMarkdown.Style(
            textColor: palette.label, secondaryColor: palette.secondaryLabel, linkColor: palette.link, palette: palette)
        style.tasks = tasks
        style.linksChecked = checked
        var words = ""
        var marks: [ChatLinkIcon] = []
        var links: Set<String> = []
        for case .text(let text) in ChatMarkdown.blocks(markdown, style: style) {
            words += text.string.filter { !"\u{FFFC}\u{2060}".contains($0) }
            text.enumerateAttributes(in: NSRange(location: 0, length: text.length)) { attributes, _, _ in
                if let mark = attributes[.gookoLinkIcon] as? ChatLinkIcon { marks.append(mark) }
                if let link = attributes[.link] as? URL { links.insert(link.absoluteString) }
            }
        }
        return (words, marks, links.count)
    }

    @Test("A task shows its title as it is now, and whether it is finished")
    func liveTitle() {
        let reply = shown("Started [an **old** name](gooko://tasks/s-open), closed [that](gooko://tasks/s-done).")
        #expect(reply.words == "Started [ios] Fix a|b, closed Ship it.")
        #expect(reply.marks == [.task, .taskDone])
        #expect(reply.links == 2)
    }

    @Test("A task the app does not have is a finished one, but only in a text the server has checked")
    func unknownTask() {
        let checked = shown("See [Old work](gooko://tasks/s-old).")
        #expect(checked.words == "See Old work.")
        #expect(checked.marks == [.taskDone])
        let live = shown("See [Old work](gooko://tasks/s-old).", checked: false)
        #expect(live.words == "See Old work.")
        #expect(live.marks.isEmpty && live.links == 0)
    }

    @Test("A row knows the tasks it names, so that it is laid out again when one is renamed or finished")
    func rowNamesItsTasks() {
        let row = ChatRow(
            id: "a",
            kind: .assistant(
                segments: [
                    .process(id: "p", steps: [.narration(id: "n", text: "On [x](gooko://tasks/s-done)")]),
                    .text(id: "t", markdown: "Now [y](gooko://tasks/s-open), not `[z](gooko://tasks/s-old)`"),
                ], toolImages: [], stop: nil, files: [:], streaming: false), gapAbove: 0)
        let layout = ChatRowLayoutEngine.layout(
            row, context: ChatLayoutContext(width: 390, palette: palette, expanded: [], tasks: tasks))
        #expect(layout.taskIds == ["s-done", "s-open"])
        let renamed = tasks.merging(["s-open": TaskRef(title: "New name", done: false)]) { $1 }
        #expect(layout.tasks(tasks) != layout.tasks(renamed))
        let own = ChatRow(
            id: "u", kind: .user(text: "And [y](gooko://tasks/s-open)?", files: [], answers: []), gapAbove: 0)
        #expect(own.linkedTaskIds == ["s-open"])
    }
}

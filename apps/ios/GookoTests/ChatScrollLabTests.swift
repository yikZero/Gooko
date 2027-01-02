import Foundation
import Testing
import UIKit
@testable import Gooko

// Scroll lab: the real `ChatHistoryController` in a window, a made-up conversation, turns replayed the way the host
// streams them (deltas, stored messages, tools starting and ending), and what the reader sees checked on every frame:
// following the bottom, the row they read not moving, no on-screen text going blank, no rows overlapping. The desktop
// counterpart is `pnpm test:scroll` (apps/desktop/src/scrollLab).
//
// Time is the lab's: the list's animations run on a clock the lab steps a frame at a time, and each step of a reply
// waits until the list has committed it (`settled()`), so a scenario plays the same way on a busy machine. The screen
// is checked after every commit and every frame.
//
// `TEST_RUNNER_GOOKO_LAB_SHOTS=/tmp/dir` saves a screenshot at the moments a scenario names (`lab.shot(...)`).

// MARK: - Made-up conversation

/// A deterministic conversation: turns of a question, thinking and tools over two rounds, then a Markdown answer.
enum LabFixture {
    static let start: Double = 1_767_603_600_000  // 2026-01-05 09:00 UTC

    struct Turn {
        let user: ProjectedUserEntry
        /// Thinking, a line of text and two tool calls; then thinking and one more tool call.
        let rounds: [(assistant: ProjectedAssistantEntry, results: [ProjectedToolResultEntry])]
        let answer: ProjectedAssistantEntry
        /// As on its entries, and the row it is drawn in.
        var id: String { answer.turn ?? "" }
        var row: String { MessageParser.turnRowId(id) }
        var entries: [ProjectedEntry] {
            [.user(user)] + rounds.flatMap { [.assistant($0.assistant)] + $0.results.map { .toolResult($0) } }
                + [.assistant(answer)]
        }
    }

    static func imagePath(_ n: Int) -> String { "/Users/me/charts/chart-\(n).png" }

    /// The last entry of turn `n`: its answer.
    static func answers(_ n: Int, seq: Int, id: String, at timestamp: Double?, _ text: String)
        -> ProjectedAssistantEntry
    {
        ProjectedAssistantEntry(
            seq: seq, id: id, timestamp: timestamp, parts: [.text(text: text, id: "answer-\(n)")], turnMs: 24_000,
            turn: "lab-turn-\(n)", reply: TurnReply(from: "answer-\(n)", done: true))
    }

    static func answer(_ n: Int, long: Bool) -> String {
        var text = "## 结论 \(n)\n\n这一轮看完了。问题出在滚动位置的计算上：内容在读者上方变高时，偏移量没有跟着补。\n\n"
        text += "- 第一点：流式输出时，折叠的步骤会收起，高度变小。\n- 第二点：消息存下来后替换草稿，行的 id 变了。\n"
        text += "- 第三点：键盘升起时底部留白变大。\n\n"
        // Every fourth turn shows a picture from the host, whose size is known only once it loads.
        if n % 4 == 1 { text += "![图表 \(n)](gooko://fs?kind=file&path=\(imagePath(n)))\n\n" }
        text +=
            "```swift\nfunc keep(_ row: CGRect, in view: UIScrollView) {\n    view.contentOffset.y += row.minY - top\n}\n```\n\n"
        if long {
            text += "| 场景 | 之前 | 之后 |\n| --- | --- | --- |\n| 往上读 | 跳 | 稳 |\n| 折叠 | 闪 | 稳 |\n\n"
            text += (1...6).map { "补充说明 \($0)：这一段只是为了让回答足够长，长到需要滚动才能读完，好看清楚跟随和停住的区别。" }
                .joined(separator: "\n\n")
        }
        return text
    }

    /// Turn `n` with entries from `seq` on; returns the turn and the next free seq.
    static func turn(_ n: Int, seq: Int, long: Bool = true) -> (Turn, Int) {
        var s = seq
        func next() -> (Int, String, Double) {
            defer { s += 1 }
            return (s, "lab-\(s)", start + Double(s) * 4000)
        }
        let (us, uid, ut) = next()
        let user = ProjectedUserEntry(
            seq: us, id: uid, key: "k-\(uid)", timestamp: ut, text: "第 \(n) 个问题：帮我看看这个页面为什么会跳一下？")
        let (a1s, a1id, a1t) = next()
        let c1 = "call-\(n)-1"
        let c2 = "call-\(n)-2"
        let a1 = ProjectedAssistantEntry(
            seq: a1s, id: a1id, timestamp: a1t,
            parts: [
                .thinking(text: "先找到滚动相关的代码，看看提交时怎么保持位置。", id: "thought-\(n)-1"),
                .text(text: "我先看看相关代码。", id: "said-\(n)-1"),
                .toolCall(
                    callId: c1, name: "bash", args: .object(["command": .string("rg -n contentOffset apps/ios")]),
                    step: ToolStepLabel(
                        verb: .search, target: "contentOffset", place: "apps/ios", group: .search, activity: .search)),
                .toolCall(
                    callId: c2, name: "read", args: .object(["path": .string("ChatHistoryController.swift")]),
                    step: ToolStepLabel(
                        verb: .read, target: "ChatHistoryController.swift", group: .read, activity: .read)),
            ], turn: "lab-turn-\(n)")
        let (r1s, r1id, r1t) = next()
        let r1 = ProjectedToolResultEntry(
            seq: r1s, id: r1id, timestamp: r1t, callId: c1, toolName: "bash", output: "12 matches")
        let (r2s, r2id, r2t) = next()
        let r2 = ProjectedToolResultEntry(
            seq: r2s, id: r2id, timestamp: r2t, callId: c2, toolName: "read", output: "1369 lines")
        let (a2s, a2id, a2t) = next()
        let c3 = "call-\(n)-3"
        let a2 = ProjectedAssistantEntry(
            seq: a2s, id: a2id, timestamp: a2t,
            parts: [
                .thinking(text: "找到了，改一下锚点的计算。", id: "thought-\(n)-2"),
                .toolCall(
                    callId: c3, name: "edit", args: .object(["path": .string("ChatHistoryController.swift")]),
                    step: ToolStepLabel(verb: .edit, target: "ChatHistoryController.swift", activity: .edit)),
            ], turn: "lab-turn-\(n)")
        let (r3s, r3id, r3t) = next()
        let r3 = ProjectedToolResultEntry(
            seq: r3s, id: r3id, timestamp: r3t, callId: c3, toolName: "edit", output: "ok")
        let (fs, fid, ft) = next()
        let final = answers(n, seq: fs, id: fid, at: ft, answer(n, long: long))
        return (Turn(user: user, rounds: [(a1, [r1, r2]), (a2, [r3])], answer: final), s)
    }

    /// `turns` finished turns, then two more to replay (`next`, `after`).
    static func conversation(turns: Int = 14) -> (history: [ProjectedEntry], next: Turn, after: Turn) {
        var seq = 1
        var history: [ProjectedEntry] = []
        for n in 1...turns {
            let (t, s) = turn(n, seq: seq, long: n % 3 != 0)
            history += t.entries
            seq = s
        }
        let (next, s2) = turn(turns + 1, seq: seq)
        let (after, _) = turn(turns + 2, seq: s2)
        return (history, next, after)
    }
}

// MARK: - Lab

/// A clock the lab steps by hand: `advance()` is one 60 Hz frame for every animation running on it.
@MainActor
final class LabClock: ChatFrameClock {
    private(set) var now: CFTimeInterval = 1_000
    private var ticks: [Int: (CFTimeInterval) -> Void] = [:]
    private var nextId = 0

    func frames(_ tick: @escaping (CFTimeInterval) -> Void) -> () -> Void {
        let id = nextId
        nextId += 1
        ticks[id] = tick
        return { [weak self] in self?.ticks[id] = nil }
    }

    /// UIKit's own curves run on the display's time: here one of the same kind, on the lab's.
    func remaining(duration: TimeInterval, options _: UIView.AnimationOptions, in _: UIView) -> () -> CGFloat {
        let end = now + duration
        return { [weak self] in
            guard let self, now < end else { return 0 }
            return CGFloat(pow((end - now) / duration, 3))
        }
    }

    static let frame: CFTimeInterval = 1.0 / 60

    func advance() {
        now += Self.frame
        for (_, tick) in ticks.sorted(by: { $0.key < $1.key }) { tick(now) }
    }
}

/// One frame as the reader saw it.
struct LabFrame {
    /// Where the list is on screen: on its way, while UIKit animates it.
    let offset: CGFloat
    /// Distance from the bottom (0: at the bottom).
    let dist: CGFloat
    let gliding: Bool
    /// Animations of UIKit's that move the list on screen beside the glide.
    let otherMovers: [String]
    /// Rows with text on screen that showed none (a blank flash).
    let blank: [String]
    /// Rows drawn over one another.
    let overlaps: [String]
    /// Rows between the bars and the composer that have no cell, or a hidden one: nothing shows where they are.
    let missing: [String]
    /// The pictures on screen by row and place in it, and whether each shows its picture (else its gray box).
    let pictures: [String: Bool]
    /// How much rows on screen are faded in, and how much they are once at rest (one that waits is paler).
    let opacity: [String: (shown: CGFloat, rest: CGFloat)]
    /// Where tracked rows' tops were on screen.
    let tops: [String: CGFloat]
    /// Where the ground under the composer begins on screen, which covers the messages.
    let ground: CGFloat
}

/// Laid out with the first frame that leaves for the screen once a change to the list begins. One leaves as soon as the
/// outermost transaction is over, which is not always at the end of the run loop's turn.
private final class LabFrameProbe: CALayer {
    nonisolated(unsafe) var onFrame: (() -> Void)?

    override func layoutSublayers() {
        super.layoutSublayers()
        onFrame?()
    }
}

@MainActor
final class ChatLab {
    let appState = AppState()
    let vm: ConversationViewModel
    let window: UIWindow
    let controller: ChatHistoryController
    let cv: UICollectionView
    let layout: ChatListLayout
    let clock = LabClock()
    private(set) var frames: [LabFrame] = []
    /// Sees each of them as it is recorded.
    var onSample: ((LabFrame) -> Void)?
    /// Frames that left in the middle of a change to the list: some of what belongs to the change was missing in them.
    private(set) var halfway = 0
    /// By message: whether it was fading in, in the first frame that left for the screen with it.
    private(set) var beganFading: [String: Bool] = [:]
    private let probe = LabFrameProbe()
    private var isCommitting = false
    private var recording = false
    /// Rows whose on-screen top every frame records.
    var tracked: [String] = []
    private let name: String
    /// Of what is under the list: the composer with one line in it, and the keyboard.
    private var bottomInset: CGFloat = 90
    /// What stands over the composer (a command that runs, the queue).
    private var bar: CGFloat = 0
    /// The lines written beyond the first.
    private var written: CGFloat = 0
    /// UIKit's animations go by the lab's clock too (`holdUIKitTime`).
    private var holdsUIKitTime = false
    /// Steps of turns replayed part way, by the turn's user message id: the next `replay` goes on from there.
    private var remaining: [String: [Step]] = [:]

    /// `load: false` leaves the conversation unloaded (a scenario loads it from the cache, then the host).
    init(_ name: String, history: [ProjectedEntry], total: Int? = nil, load: Bool = true) throws {
        self.name = name
        vm = ConversationViewModel(id: "lab-\(name)")
        if load { vm.applySnapshot(Self.snapshot(name, history, total: total)) }
        let scene = try #require(UIApplication.shared.connectedScenes.compactMap { $0 as? UIWindowScene }.first)
        window = UIWindow(windowScene: scene)
        window.frame = CGRect(x: 0, y: 0, width: 393, height: 852)
        window.backgroundColor = .systemBackground
        controller = ChatHistoryController(appState: appState, viewModel: vm, clock: clock)
        window.rootViewController = controller
        window.makeKeyAndVisible()
        controller.view.frame = window.bounds
        controller.view.layoutIfNeeded()
        controller.setInsets(top: 100, bottom: bottomInset)
        cv = try #require(controller.view.subviews.compactMap { $0 as? UICollectionView }.first)
        layout = try #require(cv.collectionViewLayout as? ChatListLayout)
        controller.onCommit = { [weak self] in self?.sampleIfRecording() }
        window.layer.addSublayer(probe)
        probe.onFrame = { [weak self] in MainActor.assumeIsolated { self?.frameLeaves() } }
        controller.onCommitting = { [weak self] isCommitting in
            guard let self else { return }
            self.isCommitting = isCommitting
            guard isCommitting else { return }
            // In a transaction of its own: with none around the commit, that is a frame already.
            CATransaction.begin()
            probe.setNeedsLayout()
            CATransaction.commit()
        }
    }

    private func frameLeaves() {
        guard recording else { return }
        if isCommitting { halfway += 1 }
        for case let cell as ChatRowCell in cv.visibleCells where !cell.isHidden {
            let id = Self.message(cell.rowView.currentRowId)
            guard beganFading[id] == nil else { continue }
            beganFading[id] = cell.rowView.layer.animation(forKey: "opacity") != nil
        }
    }

    static func snapshot(_ name: String, _ entries: [ProjectedEntry], total: Int? = nil, epoch: Int = 1)
        -> SnapshotPayload
    {
        SnapshotPayload(
            conversation: "lab-\(name)", epoch: epoch, seq: entries.last?.seq ?? 0, entries: entries,
            total: total ?? entries.count, state: .idle, turn: nil, unsent: [])
    }

    /// The device turned: the window takes `size` and the bars their new heights.
    func resize(_ size: CGSize, top: CGFloat) {
        window.frame = CGRect(origin: .zero, size: size)
        controller.view.frame = window.bounds
        controller.view.layoutIfNeeded()
        setInsets(top: top)
    }

    func close() {
        controller.onCommit = nil
        controller.onCommitting = nil
        probe.onFrame = nil
        window.isHidden = true
        window.rootViewController = nil
    }

    // MARK: Reading the screen

    var maxY: CGFloat {
        max(-cv.contentInset.top, layout.collectionViewContentSize.height + cv.contentInset.bottom - cv.bounds.height)
    }
    var dist: CGFloat { maxY - cv.contentOffset.y }

    func top(of id: String) -> CGFloat? {
        guard let index = controller.rows.firstIndex(where: { $0.id == id }), let frame = layout.frame(at: index) else {
            return nil
        }
        return frame.minY - cv.contentOffset.y
    }

    /// The first row showing below the top bar (the first owner's message with `userOnly`), and where its top is.
    func firstVisible(userOnly: Bool = false) throws -> (id: String, top: CGFloat) {
        let barBottom = cv.contentOffset.y + cv.contentInset.top
        for (index, row) in controller.rows.enumerated() {
            if userOnly, case .user = row.kind {} else if userOnly { continue }
            guard let frame = layout.frame(at: index), frame.maxY > barBottom + 1 else { continue }
            return (row.id, frame.minY - cv.contentOffset.y)
        }
        throw LabError.nothingOnScreen
    }

    /// One physical pixel: the most anything kept still or at the bottom may be off by.
    static let pixel: CGFloat = 1 / 3 + 0.001

    enum LabError: Error { case nothingOnScreen, noSuchStep(String) }

    /// Bitmap bytes held by every text view in the list (cells kept for reuse included).
    var heldBitmapBytes: Int {
        func walk(_ view: UIView) -> Int {
            view.subviews.reduce((view as? ChatBitmapView)?.heldBytes ?? 0) { $0 + walk($1) }
        }
        return walk(cv)
    }

    /// As the cache does when memory is short, but of this list only: the other tests, at work beside it, share the cache.
    func letGoOfBitmaps() {
        let all = -CGFloat.greatestFiniteMagnitude...CGFloat.greatestFiniteMagnitude
        for layout in controller.displayed.values {
            for bitmap in ChatHistoryController.bitmaps(
                in: layout, scale: window.traitCollection.displayScale, region: all)
            {
                ChatTextRenderer.shared.evict(bitmap)
            }
        }
    }

    /// A message on its way and the one stored in its place are the same to who sees it.
    static func message(_ rowId: String) -> String {
        rowId.hasPrefix("sending-k-") ? String(rowId.dropFirst("sending-k-".count)) : rowId
    }

    func rowFrame(_ id: String) -> CGRect? {
        controller.rows.firstIndex(where: { $0.id == id }).flatMap { layout.frame(at: $0) }
    }

    private func sample() -> LabFrame {
        let viewport = cv.bounds
        let movers = cv.layer.animationKeys() ?? []
        let shown = (movers.isEmpty ? nil : cv.layer.presentation()?.bounds.origin.y) ?? cv.contentOffset.y
        var blank: [String] = []
        var cells: [(id: String, frame: CGRect)] = []
        var pictures: [String: Bool] = [:]
        var opacity: [String: (shown: CGFloat, rest: CGFloat)] = [:]
        for case let cell as ChatRowCell in cv.visibleCells where !cell.isHidden {
            let row = cell.rowView
            cells.append((row.currentRowId, cell.frame))
            guard cell.frame.intersects(viewport) else { continue }
            let faded = [cell.layer, row.layer].reduce(1) { $0 * CGFloat(($1.presentation() ?? $1).opacity) }
            opacity[Self.message(row.currentRowId)] = (faded, cell.alpha * row.alpha)
            for index in 0... {
                guard let picture = row.imageNode(atOrderIndex: index) else { break }
                guard picture.convert(picture.bounds, to: cv).intersects(viewport) else { continue }
                pictures["\(row.currentRowId)#\(index)"] = picture.currentImage != nil
            }
            for text in cell.rowView.visibleTextViews where text.bounds.height > 1 && text.bounds.width > 1 {
                let rect = text.convert(text.bounds, to: cv)
                if rect.intersects(viewport), !text.isFilled(in: text.convert(viewport, from: cv)) {
                    blank.append(cell.rowView.currentRowId)
                    break
                }
            }
        }
        cells.sort { $0.frame.minY < $1.frame.minY }
        var overlaps: [String] = []
        for i in cells.indices.dropFirst() where cells[i].frame.minY < cells[i - 1].frame.maxY - 0.5 {
            overlaps.append("\(cells[i - 1].id)/\(cells[i].id)")
        }
        var tops: [String: CGFloat] = [:]
        for id in tracked { tops[id] = top(of: id).map { $0 + cv.contentOffset.y - shown } }
        let mounted = Set(cells.map(\.id))
        let open = CGRect(
            x: 0, y: shown + cv.contentInset.top, width: viewport.width,
            height: viewport.height - cv.contentInset.top - cv.contentInset.bottom)
        let missing = (layout.layoutAttributesForElements(in: open) ?? []).compactMap { attributes -> String? in
            guard attributes.frame.intersection(open).height > 1 else { return nil }
            let id = controller.rows[attributes.indexPath.item].id
            return mounted.contains(id) ? nil : id
        }
        let ground = controller.view.subviews.last { $0 is ChatEdgeBlurView }?.layer
        return LabFrame(
            offset: shown, dist: dist, gliding: controller.scroll.isGliding, otherMovers: movers,
            blank: blank, overlaps: overlaps, missing: missing, pictures: pictures, opacity: opacity, tops: tops,
            ground: (ground?.presentation() ?? ground)?.frame.minY ?? 0)
    }

    /// Records the screen after every commit and frame from now on (`frames` is reset).
    func record() {
        frames = []
        halfway = 0
        beganFading = [:]
        recording = true
    }

    func stopRecording() {
        recording = false
    }

    func resumeRecording() {
        recording = true
    }

    /// As the end of a turn of the run loop does: what is on screen (the presentation layer) is what was set.
    private func showOnScreen() {
        cv.layoutIfNeeded()
        CATransaction.flush()
    }

    func sampleIfRecording() {
        guard recording else { return }
        showOnScreen()
        let frame = sample()
        frames.append(frame)
        onSample?(frame)
    }

    /// Waits until the list has committed every change made so far (a streamed draft included), and every bitmap asked
    /// for meanwhile is drawn and shown. Off the lab's clock, drawing takes real time, a busy machine's much more: had
    /// the lab's frames gone on without them, a text drawn ahead of the screen in time would show blank there. A text
    /// asked for only once on screen still shows blank until the next settle: the lab's frames do not wait for it.
    func settle() async {
        vm.flushWords()
        // The app's updates come in a turn of their own, mostly with nothing waiting to go to the screen: a transaction left
        // open by what the scenario just did would hold back what the update sends too early.
        CATransaction.flush()
        let renderer = ChatTextRenderer.shared
        let deadline = ContinuousClock.now + .seconds(10)
        while true {
            await controller.settled()
            // As a frame on a phone does: without it the cells are the ones from before the last scroll, until the run
            // loop happens to turn.
            cv.layoutIfNeeded()
            // Done when no render is under way and their completions have run (they may ask for more, or commit).
            guard renderer.isRendering || controller.picturesAhead.isLoading else { break }
            guard ContinuousClock.now < deadline else {
                Issue.record(
                    "settle: bitmaps or pictures still on their way after 10 s; blank frames from here on may be the wait's"
                )
                break
            }
            try? await Task.sleep(for: .milliseconds(2))
        }
    }

    /// Lets `ms` of the lab's time pass: settles, then steps the list's animations a frame at a time.
    func pass(_ ms: Int) async {
        await settle()
        for _ in 0..<max(1, ms * 60 / 1000) { nextFrame() }
        await settle()
    }

    /// The very next frame: whatever was not drawn by now is blank in it.
    func nextFrame() {
        clock.advance()
        if holdsUIKitTime {
            // What was set until now begins with this frame, whether or not it is recorded.
            CATransaction.flush()
            controller.view.layer.timeOffset += LabClock.frame
        }
        sampleIfRecording()
    }

    /// From now on what UIKit animates in the list (it slides along with a bar, a message sent rises) goes by the lab's
    /// clock too: a frame of it is a frame of the lab, however busy the machine.
    func holdUIKitTime() {
        let layer = controller.view.layer
        CATransaction.flush()
        layer.timeOffset = layer.convertTime(CACurrentMediaTime(), from: nil)
        layer.speed = 0
        holdsUIKitTime = true
    }

    /// Real time, for what runs on its own clock: UIKit's animated scrolls and the view model's own delays.
    func waitReal(_ ms: Int) async {
        try? await Task.sleep(for: .milliseconds(ms))
        await settle()
    }

    // MARK: Acting as the reader

    /// Scrolls by `dy` (negative: up) the way a drag does: it starts (stopping a glide), moves, and ends without a fling.
    func scroll(by dy: CGFloat) async {
        await scroll(toTop: cv.contentOffset.y + dy)
    }

    func scroll(toTop topY: CGFloat) async {
        controller.scrollViewWillBeginDragging(cv)
        cv.contentOffset.y = min(max(topY, -cv.contentInset.top), maxY)
        controller.scrollViewDidEndDragging(cv, willDecelerate: false)
        showOnScreen()
        sampleIfRecording()
        await pass(60)
    }

    private func setInsets(top: CGFloat? = nil) {
        // The list slides the way the last keyboard said, and hears of every one in the app, also of one that another
        // test brings up just now. In the lab it is the lab that says how.
        let slide: [AnyHashable: Any] = [
            UIResponder.keyboardAnimationDurationUserInfoKey: 0.25,
            UIResponder.keyboardAnimationCurveUserInfoKey: UInt(UIView.AnimationCurve.easeOut.rawValue),
        ]
        controller.perform(
            NSSelectorFromString("keyboardWillChangeFrame:"),
            with: Notification(name: UIResponder.keyboardWillChangeFrameNotification, userInfo: slide))
        controller.setInsets(
            top: top ?? cv.contentInset.top - 16, bottom: bottomInset + bar + written, bars: bar, written: written)
        sampleIfRecording()
    }

    /// The composer with the keyboard under it grows or shrinks to `bottom`.
    func setBottomInset(_ bottom: CGFloat) {
        bottomInset = bottom
        setInsets()
    }

    /// A bar of this height stands over the composer from now on (0: none), as the composer comes to stand at `bottom`.
    func setBar(_ height: CGFloat, bottom: CGFloat? = nil) {
        bar = height
        if let bottom { bottomInset = bottom }
        setInsets()
    }

    /// The text being written takes this much more than its first line.
    func setWritten(_ height: CGFloat) {
        written = height
        setInsets()
    }

    /// Sends a message the way the composer does when idle: drawn at once, keyboard down, glide to the bottom.
    func send(_ turn: LabFixture.Turn, keyboardWasUp: Bool = false) {
        vm.addSending(key: "k-\(turn.user.id)", text: turn.user.text, files: [])
        if keyboardWasUp { setBottomInset(90) }
        controller.scrollToBottom()
    }

    // MARK: Replaying a turn

    struct Step {
        let tags: [String]
        let run: @MainActor (ChatLab) -> Void
    }

    private static func chunks(_ text: String, _ count: Int) -> [String] {
        let chars = Array(text)
        let size = max(1, Int((Double(chars.count) / Double(count)).rounded(.up)))
        return stride(from: 0, to: chars.count, by: size).map { String(chars[$0..<min(chars.count, $0 + size)]) }
    }

    /// The turn as its server tells of it, a frame for each step. Tags name the moments scenarios act at.
    func steps(_ turn: LabFixture.Turn) -> [Step] {
        var steps: [Step] = []
        func tell(
            _ tags: String..., now: LiveTurn.Now?, writes: [LiveTurn.Part] = [], runs: [String] = [],
            waits: [String] = [], stores: ProjectedEntry? = nil
        ) {
            let live = now.map {
                LiveTurn.at($0, id: turn.id, writes: writes, runs: runs, waits: waits, after: turn.user.seq - 1)
            }
            steps.append(Step(tags: tags) { $0.vm.tell(live, stores.map { [$0] } ?? []) })
        }
        /// A part comes in pieces: the first with what the turn is now at, the others as words alone.
        func write(_ part: LiveTurn.Part, after written: [LiveTurn.Part], pieces: Int, tag: (Int) -> [String]) {
            for (i, piece) in Self.chunks(part.text, pieces).enumerated() {
                guard i == 0 else {
                    steps.append(Step(tags: tag(i)) { $0.vm.write(piece) })
                    continue
                }
                let begun = LiveTurn.Part(id: part.id, isThinking: part.isThinking, text: piece)
                let live = LiveTurn.at(
                    part.isThinking ? .thinking(part: part.id) : .saying(part: part.id), id: turn.id,
                    writes: written + [begun], after: turn.user.seq - 1)
                steps.append(Step(tags: tag(i)) { $0.vm.tell(live) })
            }
        }
        tell("user", now: .starting(queued: false), stores: .user(turn.user))
        var resultCount = 0
        let totalResults = turn.rounds.reduce(0) { $0 + $1.results.count }
        for (roundIndex, round) in turn.rounds.enumerated() {
            tell("round\(roundIndex + 1)", now: .thinking(part: nil))
            var written: [LiveTurn.Part] = []
            for part in round.assistant.parts {
                switch part {
                case .thinking(let text, let id):
                    let part = LiveTurn.Part.thought(text, id ?? "")
                    write(part, after: written, pieces: 3) { ["thinking\($0)"] }
                    written.append(part)
                case .text(let text, let id):
                    let part = LiveTurn.Part.said(text, id ?? "")
                    write(part, after: written, pieces: 1) { _ in ["text"] }
                    written.append(part)
                case .toolCall: break
                }
            }
            var calls = round.results.map(\.callId)
            tell("stored", now: .working(calls: calls), waits: calls, stores: .assistant(round.assistant))
            tell("toolStart", now: .working(calls: calls), runs: calls)
            for result in round.results {
                calls.removeFirst()
                resultCount += 1
                tell(
                    "result\(resultCount)", resultCount == totalResults ? "lastResult" : "",
                    now: calls.isEmpty ? .thinking(part: nil) : .working(calls: calls), runs: calls,
                    stores: .toolResult(result))
            }
        }
        tell("answerStart", now: .thinking(part: nil))
        if case .text(let text, let id) = turn.answer.parts.first {
            write(.said(text, id ?? ""), after: [], pieces: 6) { ["answer\($0)"] + ($0 == 5 ? ["answerEnd"] : []) }
        }
        tell("answerStored", now: .closing(answered: true), stores: .assistant(turn.answer))
        tell("settle", now: nil)
        return steps
    }

    /// Replays `turn` (stopping after the step tagged `until`), running `at[tag]` after the step with that tag. Each step
    /// is committed before `stepMs` of animation passes; `hurried` sends the steps without waiting for the list, the way
    /// tokens arrive faster than it lays them out.
    func replay(
        _ turn: LabFixture.Turn, until: String? = nil, stepMs: Int = 90, hurried: Bool = false,
        at: [String: @MainActor (ChatLab) async -> Void] = [:]
    ) async throws {
        var left = remaining.removeValue(forKey: turn.user.id) ?? steps(turn)
        for tag in at.keys where !left.contains(where: { $0.tags.contains(tag) }) { throw LabError.noSuchStep(tag) }
        while !left.isEmpty {
            let step = left.removeFirst()
            step.run(self)
            if hurried {
                vm.flushWords()
                await Task.yield()
                nextFrame()
            } else {
                await pass(stepMs)
            }
            for tag in step.tags { await at[tag]?(self) }
            if let until, step.tags.contains(until) {
                remaining[turn.user.id] = left
                return
            }
        }
        await pass(300)
    }

    // MARK: Screenshots

    func shot(_ moment: String) {
        guard let dir = ProcessInfo.processInfo.environment["GOOKO_LAB_SHOTS"], !dir.isEmpty else { return }
        try? FileManager.default.createDirectory(atPath: dir, withIntermediateDirectories: true)
        let renderer = UIGraphicsImageRenderer(bounds: window.bounds)
        let image = renderer.image { _ in window.drawHierarchy(in: window.bounds, afterScreenUpdates: false) }
        try? image.pngData()?.write(to: URL(fileURLWithPath: "\(dir)/\(name)-\(moment).png"))
    }
}

// MARK: - Checks

extension ChatLab {
    /// No blank text and no overlapping rows on any recorded frame, and nothing beside a glide moves the list.
    func expectCleanFrames(_ what: String, sourceLocation: SourceLocation = #_sourceLocation) {
        let blanks = frames.enumerated().filter { !$0.element.blank.isEmpty }
        #expect(
            blanks.isEmpty,
            "\(what): text blank on \(blanks.count)/\(frames.count) frames, first at frame \(blanks.first?.offset ?? -1): \(blanks.first?.element.blank ?? [])",
            sourceLocation: sourceLocation)
        let overlaps = frames.enumerated().filter { !$0.element.overlaps.isEmpty }
        #expect(
            overlaps.isEmpty,
            "\(what): rows overlapping on \(overlaps.count) frames: \(overlaps.first?.element.overlaps ?? [])",
            sourceLocation: sourceLocation)
        let missing = frames.enumerated().filter { !$0.element.missing.isEmpty }
        #expect(
            missing.isEmpty,
            "\(what): nothing where a row is on \(missing.count)/\(frames.count) frames, first at frame \(missing.first?.offset ?? -1): \(missing.first?.element.missing ?? [])",
            sourceLocation: sourceLocation)
        #expect(
            halfway == 0, "\(what): \(halfway) frames left in the middle of a change to the list",
            sourceLocation: sourceLocation)
        let changes = zip(frames, frames.dropFirst()).enumerated()
        let emptied = changes.compactMap { index, pair -> String? in
            pair.1.pictures.first { !$0.value && pair.0.pictures[$0.key] == true }.map {
                "\($0.key) at frame \(index + 1)"
            }
        }
        #expect(
            emptied.isEmpty, "\(what): a picture that showed is empty again: \(emptied)", sourceLocation: sourceLocation
        )
        // One sent fades in, one that waits becomes paler: neither goes below what it comes to rest at and back.
        let flickers = changes.compactMap { index, pair -> String? in
            pair.1.opacity.first { id, now in
                guard let before = pair.0.opacity[id] else { return false }
                return now.shown < min(before.shown, now.rest) - 0.02
            }.map { "\($0.key) at frame \(index + 1), \($0.value.shown)" }
        }
        #expect(flickers.isEmpty, "\(what): a message fades out and in: \(flickers)", sourceLocation: sourceLocation)
        let fought = frames.filter { $0.gliding && !$0.otherMovers.isEmpty }
        #expect(
            fought.isEmpty,
            "\(what): UIKit animates the list beside the glide on \(fought.count) frames: \(fought.first?.otherMovers ?? [])",
            sourceLocation: sourceLocation)
    }

    /// On its way to the bottom it goes one way, and no frame moves it by more than a quarter of the screen. `far`: from
    /// further than a screen away, where one frame takes it there.
    func expectOneWayDown(_ what: String, far: Bool = false, sourceLocation: SourceLocation = #_sourceLocation) {
        let steps = zip(frames, frames.dropFirst()).map { $1.offset - $0.offset }
        // Going down with the keyboard the list moves the other way, toward the same bottom.
        let way: CGFloat = steps.reduce(0, +) < 0 ? -1 : 1
        let back = steps.map { -$0 * way }.max() ?? 0
        #expect(back <= Self.pixel, "\(what): goes back by \(back)pt", sourceLocation: sourceLocation)
        let leap = steps.map(abs).sorted().dropLast(far ? 1 : 0).last ?? 0
        #expect(leap <= cv.bounds.height / 4, "\(what): leaps by \(leap)pt in a frame", sourceLocation: sourceLocation)
    }

    /// Never blank below the last row, also when steps fold on the way down.
    func expectNeverPastEnd(_ what: String, sourceLocation: SourceLocation = #_sourceLocation) {
        let past = -(frames.map(\.dist).min() ?? 0)
        #expect(past <= Self.pixel, "\(what): shows \(past)pt past the end", sourceLocation: sourceLocation)
    }

    /// At the bottom on every recorded frame that is not part of a glide.
    func expectFollowed(
        _ what: String, limit: CGFloat = ChatLab.pixel, sourceLocation: SourceLocation = #_sourceLocation
    ) {
        let off = frames.enumerated().filter { !$0.element.gliding && abs($0.element.dist) > limit }
        let worst = off.map(\.element.dist).max() ?? 0
        #expect(
            off.isEmpty,
            "\(what): off the bottom on \(off.count)/\(frames.count) frames (worst \(worst)pt, first at frame \(off.first?.offset ?? -1))",
            sourceLocation: sourceLocation)
    }

    /// `id`'s top stayed within `limit` of `top` on every recorded frame.
    func expectHeld(
        _ id: String, at top: CGFloat, _ what: String, limit: CGFloat = ChatLab.pixel,
        sourceLocation: SourceLocation = #_sourceLocation
    ) {
        let moved = frames.enumerated().compactMap { index, frame -> (Int, CGFloat)? in
            guard let now = frame.tops[id] else { return (index, .infinity) }
            return abs(now - top) > limit ? (index, now - top) : nil
        }
        #expect(
            moved.isEmpty,
            "\(what): \(id) moved on \(moved.count)/\(frames.count) frames (first at frame \(moved.first?.0 ?? -1) by \(moved.first?.1 ?? 0)pt, worst \(moved.map { abs($0.1) }.max() ?? 0)pt)",
            sourceLocation: sourceLocation)
    }
}

// MARK: - Scenarios

@Suite("Chat scroll lab", .serialized)
@MainActor
struct ChatScrollLabTests {
    let fixture = LabFixture.conversation()

    @Test("Opening a conversation lands at the bottom without a blank or a jump")
    func opensAtBottom() async throws {
        let lab = try ChatLab("open", history: fixture.history)
        defer { lab.close() }
        lab.record()
        await lab.pass(900)
        lab.stopRecording()
        lab.shot("opened")
        #expect(abs(lab.dist) <= ChatLab.pixel, "opens at the bottom (dist \(lab.dist))")
        // The first frames may show nothing yet; once rows are there, they are at the bottom and drawn.
        let shown = lab.frames.drop { $0.offset == lab.frames.first?.offset && $0.dist > 2 }
        let off = shown.filter { $0.dist > 2 }
        #expect(
            off.isEmpty, "once shown, never off the bottom: \(off.count) frames, worst \(off.map(\.dist).max() ?? 0)")
        lab.expectCleanFrames("open")
    }

    @Test("Sent and left alone: it follows the reply to its end")
    func sentAndFollowed() async throws {
        let lab = try ChatLab("follow", history: fixture.history)
        defer { lab.close() }
        await lab.pass(800)
        lab.record()
        lab.send(fixture.next)
        try await lab.replay(
            fixture.next, at: ["lastResult": { $0.shot("steps") }, "answer3": { $0.shot("answering") }])
        lab.stopRecording()
        lab.shot("settled")
        lab.expectFollowed("follow")
        lab.expectNeverPastEnd("follow")
        lab.expectCleanFrames("follow")
        #expect(abs(lab.dist) <= ChatLab.pixel)
    }

    @Test("Sent with the keyboard up: the keyboard going down and the glide land together at the bottom")
    func sentWithKeyboardUp() async throws {
        let lab = try ChatLab("keyboard-send", history: fixture.history)
        defer { lab.close() }
        await lab.pass(800)
        lab.setBottomInset(390)
        await lab.pass(400)
        #expect(abs(lab.dist) <= ChatLab.pixel, "the keyboard coming up keeps the bottom (dist \(lab.dist))")
        lab.record()
        lab.send(fixture.next, keyboardWasUp: true)
        try await lab.replay(fixture.next, until: "round1")
        await lab.pass(400)
        lab.stopRecording()
        lab.expectFollowed("keyboard down while sending")
        lab.expectCleanFrames("keyboard down while sending")
    }

    @Test("Sent from a little above the bottom with the keyboard up: one movement down, no step back")
    func sentAboveBottomWithKeyboardUp() async throws {
        let lab = try ChatLab("keyboard-send-up", history: fixture.history)
        defer { lab.close() }
        await lab.pass(800)
        lab.setBottomInset(390)
        await lab.pass(400)
        await lab.scroll(by: -500)
        lab.record()
        lab.send(fixture.next, keyboardWasUp: true)
        await lab.pass(1000)
        lab.stopRecording()
        #expect(abs(lab.dist) <= ChatLab.pixel)
        lab.expectOneWayDown("sent above the bottom")
        lab.expectCleanFrames("sent above the bottom")
    }

    @Test("Sent as the keyboard is almost down: it does not go the whole way in the frames the keyboard has left")
    func sentAsKeyboardLands() async throws {
        let lab = try ChatLab("keyboard-lands", history: fixture.history)
        defer { lab.close() }
        await lab.pass(800)
        lab.setBottomInset(390)
        await lab.pass(400)
        await lab.scroll(by: -900)
        lab.setBottomInset(90)
        await lab.waitReal(400)  // the slide of the reader's passage is UIKit's
        await lab.pass(200)
        lab.record()
        lab.send(fixture.next)
        await lab.pass(1000)
        lab.stopRecording()
        #expect(abs(lab.dist) <= ChatLab.pixel)
        lab.expectOneWayDown("sent as the keyboard lands")
    }

    @Test("Sent from an older part of the conversation: it stays as it is until the latest messages take its place")
    func sentFromOlderPart() async throws {
        let lab = try ChatLab("older-part", history: fixture.history)
        defer { lab.close() }
        await lab.vm.applyAnchorWindowOffMain(
            HistoryAroundResponse(
                conversation: "lab-older-part", epoch: 1, entries: Array(fixture.history.prefix(60)),
                total: fixture.history.count, hasOlder: false, hasNewer: true, info: nil))
        await lab.pass(800)
        await lab.scroll(by: -600)
        let was = lab.cv.contentOffset.y
        let rows = lab.controller.rows.map(\.id)
        lab.record()
        lab.vm.clearAnchorMode()
        lab.send(fixture.next)
        await lab.pass(200)
        #expect(lab.controller.rows.map(\.id) == rows, "nothing is added to the older part")
        #expect(lab.frames.allSatisfy { $0.offset == was }, "the older part stays where it is")
        _ = await lab.vm.applySnapshotOffMain(ChatLab.snapshot("older-part", fixture.history))
        await lab.settle()
        lab.stopRecording()
        #expect(abs(lab.dist) <= ChatLab.pixel, "the latest messages are at their end at once (dist \(lab.dist))")
        #expect(lab.controller.rows.count > rows.count)
        lab.expectCleanFrames("sent from an older part")
    }

    @Test("Reading earlier messages while the reply streams and folds: the row read never moves")
    func readingEarlierHolds() async throws {
        let lab = try ChatLab("read-earlier", history: fixture.history)
        defer { lab.close() }
        await lab.pass(800)
        lab.send(fixture.next)
        try await lab.replay(fixture.next, until: "thinking1")
        await lab.scroll(by: -1500)
        let was = try lab.firstVisible()
        lab.tracked = [was.id]
        lab.record()
        try await lab.replay(fixture.next, at: [:])
        lab.stopRecording()
        lab.expectHeld(was.id, at: was.top, "reading earlier")
        lab.expectCleanFrames("reading earlier")
        #expect(lab.dist > 400, "still away from the bottom")
    }

    @Test("A little above the bottom, watching the steps, as the answer starts: nothing above moves as they close")
    func watchingStepsClose() async throws {
        let lab = try ChatLab("steps-close", history: fixture.history)
        defer { lab.close() }
        await lab.pass(800)
        lab.send(fixture.next)
        var was: (id: String, top: CGFloat)?
        try await lab.replay(fixture.next, until: "lastResult")
        await lab.scroll(by: -120)
        let rows = lab.controller.rows
        // The row above the live turn (the owner's message) is what the reader keeps their eye on.
        if let userIndex = rows.lastIndex(where: { if case .user = $0.kind { true } else { false } }) {
            let id = rows[userIndex].id
            was = (id, lab.top(of: id) ?? 0)
        }
        let watched = try #require(was)
        lab.tracked = [watched.id]
        lab.shot("watching")
        lab.record()
        try await lab.replay(fixture.next, at: ["answer1": { $0.shot("answer-started") }])
        lab.stopRecording()
        lab.shot("folded")
        lab.expectHeld(watched.id, at: watched.top, "steps closing")
        lab.expectCleanFrames("steps closing")
    }

    @Test("Opening and closing a past turn's steps while reading: the tapped row keeps its top")
    func toggleWhileReading() async throws {
        let lab = try ChatLab("toggle", history: fixture.history)
        defer { lab.close() }
        await lab.pass(800)
        await lab.scroll(by: -1800)
        let candidates = lab.controller.rows.compactMap { row -> (id: String, key: String, off: CGFloat)? in
            guard let key = row.expansionKeys.first(where: { $0.hasPrefix("turn:") }), let top = lab.top(of: row.id)
            else { return nil }
            return (row.id, key, top - 400)
        }
        let (rowId, key, off) = try #require(
            candidates.min { abs($0.off) < abs($1.off) }, "a past turn with steps on screen")
        await lab.scroll(by: off)
        let before = try #require(lab.top(of: rowId))
        lab.tracked = [rowId]
        lab.record()
        lab.controller.perform(.toggle(key), rowId: rowId)
        await lab.pass(500)
        lab.shot("opened")
        lab.controller.perform(.toggle(key), rowId: rowId)
        await lab.pass(500)
        lab.stopRecording()
        lab.expectHeld(rowId, at: before, "toggling steps")
        lab.expectCleanFrames("toggling steps")
    }

    /// A conversation whose turn 99 asks with `paragraphs` of text, too long to show unopened, and its row.
    private func withLongMessage(_ name: String, paragraphs: Int, last: Bool) throws -> (lab: ChatLab, id: String) {
        let (base, seq) = LabFixture.turn(99, seq: 10_000)
        let text = (1...paragraphs).map { "\($0). 第 \($0) 点：打开和收起的时候，原来的几行字不动，新露出来的文字要和气泡一起出现，不能先空一下。" }
            .joined(separator: "\n")
        let asked = ProjectedUserEntry(
            seq: base.user.seq, id: base.user.id, key: base.user.key, timestamp: base.user.timestamp, text: text)
        let turn = LabFixture.Turn(
            user: asked, rounds: [],
            answer: ProjectedAssistantEntry(seq: seq, id: "lab-short", parts: [.text(text: "好的。")]))
        let after = last ? [] : (100..<112).flatMap { LabFixture.turn($0, seq: 10_000 + ($0 - 98) * 20).0.entries }
        return (try ChatLab(name, history: fixture.history + turn.entries + after), asked.id)
    }

    // 12 paragraphs are one bitmap, 90 are many strips. At the bottom the list follows its end, but not when a message
    // there is opened: drawn for its end and shown from its top, it was blank for a few frames.
    @Test(
        "A long message opened and folded: its lines stay, what comes with them is there at once",
        arguments: [12, 90], [true, false])
    func longMessageOpensAndFolds(paragraphs: Int, last: Bool) async throws {
        let (lab, id) = try withLongMessage("long-message", paragraphs: paragraphs, last: last)
        defer { lab.close() }
        await lab.pass(800)
        if !last { await lab.scroll(toTop: try #require(lab.rowFrame(id)).minY - 300) }
        let folded = try #require(lab.rowFrame(id)).height
        let before = try #require(lab.top(of: id))
        lab.tracked = [id]
        lab.record()
        lab.controller.perform(.toggle("user:\(id)"), rowId: id)
        await lab.pass(300)
        #expect(try #require(lab.rowFrame(id)).height > folded * 2, "it opened")
        lab.shot("opened")
        lab.controller.perform(.toggle("user:\(id)"), rowId: id)
        await lab.pass(300)
        lab.expectHeld(id, at: before, "opening and folding")
        // Folded from its end, where the button is: the screen goes back up to its top, past all of it.
        lab.controller.perform(.toggle("user:\(id)"), rowId: id)
        await lab.pass(300)
        let end = try #require(lab.rowFrame(id)).maxY - 500
        for y in stride(from: lab.cv.contentOffset.y, through: end, by: 500) + [end] { await lab.scroll(toTop: y) }
        lab.controller.perform(.toggle("user:\(id)"), rowId: id)
        await lab.pass(600)
        lab.stopRecording()
        lab.shot("folded")
        #expect(try #require(lab.rowFrame(id)).height == folded)
        let top = try #require(lab.top(of: id))
        #expect(top >= lab.cv.contentInset.top && top < lab.cv.bounds.height, "its top is on screen (at \(top))")
        lab.expectCleanFrames("opening and folding")
    }

    @Test("A long message opened and folded fast while a reply comes in: never blank, and it ends as last tapped")
    func longMessageToggledWhileStreaming() async throws {
        let (lab, id) = try withLongMessage("long-message-live", paragraphs: 90, last: true)
        defer { lab.close() }
        await lab.pass(800)
        let folded = try #require(lab.rowFrame(id)).height
        lab.record()
        lab.send(fixture.next)
        let toggle: @MainActor (ChatLab) async -> Void = { lab in
            for _ in 0..<3 {
                lab.controller.perform(.toggle("user:\(id)"), rowId: id)
                lab.nextFrame()
            }
        }
        try await lab.replay(fixture.next, at: ["thinking1": toggle, "answer2": toggle, "answer3": toggle])
        lab.stopRecording()
        let open = lab.controller.expanded.contains("user:\(id)")
        #expect((try #require(lab.rowFrame(id)).height > folded * 2) == open, "as last tapped (open: \(open))")
        lab.expectCleanFrames("toggling while a reply comes in")
    }

    @Test("Gliding down after the text drawn ahead was let go: what comes in from below is not blank")
    func glideAfterBitmapsWereLetGo() async throws {
        // Short rows at the end: a little further up, the last ones are off the screen and hold no bitmap.
        let short = (100..<120).flatMap { n -> [ProjectedEntry] in
            let (base, seq) = LabFixture.turn(n, seq: 10_000 + (n - 100) * 20)
            let text = "第 \(n) 句：这一句刚好长到要折成两行，滑下来的时候从屏幕下边进来，一露出来就要有字。"
            let answer = ProjectedAssistantEntry(seq: seq, id: "lab-s\(n)", parts: [.text(text: text)])
            return [.user(base.user), .assistant(answer)]
        }
        let lab = try ChatLab("glide-memory", history: fixture.history + short)
        defer { lab.close() }
        await lab.pass(800)
        // From several places: how fast it still goes as a row comes in is what decides.
        for up in stride(from: CGFloat(120), through: 480, by: 20) {
            await lab.scroll(by: -up)
            lab.letGoOfBitmaps()
            for _ in 0..<4 { ChatTextRenderer.shared.render(SlowText(), scale: 3) }
            lab.record()
            lab.controller.scrollToBottom()
            // Frame after frame: nothing drawn in the background gets to be shown in between.
            for _ in 0..<60 { lab.nextFrame() }
            lab.stopRecording()
            #expect(lab.frames.contains { $0.gliding }, "it glides")
            #expect(abs(lab.dist) <= ChatLab.pixel)
            lab.expectCleanFrames("gliding down \(up)")
            await lab.settle()
        }
    }

    /// Keeps one of the renderer's two workers busy for a moment.
    private final class SlowText: ChatDrawable, @unchecked Sendable {
        let size = CGSize(width: 10, height: 10)
        let overflow: CGFloat = 0
        func draw(in _: CGContext, clip _: CGRect?) { Thread.sleep(forTimeInterval: 0.05) }
    }

    @Test("Going far at once, to a very long answer and back to the bottom: nothing there is blank")
    func farAndBackIsNeverBlank() async throws {
        let (base, seq) = LabFixture.turn(99, seq: 10_000)
        // One paragraph, so one text of many strips.
        let long = (1...140).map { "第 \($0) 句：很长的一段会分成多条位图来画，一下子跳过去的时候也要先画好。" }.joined()
        let turn = LabFixture.Turn(
            user: base.user, rounds: base.rounds,
            answer: ProjectedAssistantEntry(seq: seq, id: "lab-long", parts: [.text(text: long)]))
        let after = (100..<112).flatMap { LabFixture.turn($0, seq: 10_100 + ($0 - 98) * 20).0.entries }
        let lab = try ChatLab("far", history: fixture.history + turn.entries + after)
        defer { lab.close() }
        await lab.pass(800)
        lab.record()
        let answer = try #require(
            lab.controller.rows.map(\.id).max { lab.rowFrame($0)?.height ?? 0 < lab.rowFrame($1)?.height ?? 0 })
        // As while much is drawn ahead: what the screen needs cannot count on the workers.
        for _ in 0..<4 { ChatTextRenderer.shared.render(SlowText(), scale: 3) }
        lab.controller.jumpToRow(id: answer)
        lab.nextFrame()
        #expect(try #require(lab.top(of: answer)) < 200, "the answer is on screen")
        await lab.pass(300)
        lab.shot("answer")
        lab.controller.scrollToBottom()
        lab.nextFrame()
        await lab.pass(300)
        lab.controller.jumpToRow(id: "lab-1")
        lab.nextFrame()
        await lab.pass(300)
        lab.stopRecording()
        lab.expectCleanFrames("going far")
    }

    @Test("Reading the latest reply when another turn begins: it stays, and so does the line of its steps")
    func newTurnWhileReading() async throws {
        let lab = try ChatLab("line-stays", history: fixture.history)
        defer { lab.close() }
        await lab.pass(800)
        await lab.scroll(by: -150)
        let latest = lab.controller.rows.last(where: \.isLatestTurn)
        let reply = try #require(latest)
        let before = try #require(lab.top(of: reply.id))
        let height = lab.controller.displayed[reply.id]?.height
        lab.tracked = [reply.id]
        lab.record()
        try await lab.replay(fixture.next, at: [:])
        lab.stopRecording()
        lab.expectHeld(reply.id, at: before, "a newer turn")
        #expect(lab.controller.displayed[reply.id]?.height == height)
    }

    @Test("Reading earlier messages, then sending: it glides down and follows the reply")
    func sendWhileReading() async throws {
        let lab = try ChatLab("send-reading", history: fixture.history)
        defer { lab.close() }
        await lab.pass(800)
        await lab.scroll(by: -2200)
        #expect(lab.dist > 1500)
        lab.record()
        lab.send(fixture.next)
        await lab.pass(1000)
        #expect(abs(lab.dist) <= ChatLab.pixel, "glided to the bottom (dist \(lab.dist))")
        lab.expectOneWayDown("send while reading")
        try await lab.replay(fixture.next)
        lab.stopRecording()
        lab.expectFollowed("send while reading")
        lab.expectCleanFrames("send while reading")
    }

    @Test(
        "The scroll-to-bottom button glides from less up than what shows of the list, and is there at once from further",
        arguments: [
            (up: CGFloat(300), covered: CGFloat(90), glides: true), (600, 90, true),
            // The same way with the keyboard up: nothing on screen would still be there after it.
            (600, 390, false), (4000, 90, false),
        ])
    func bottomButton(up: CGFloat, covered: CGFloat, glides: Bool) async throws {
        let lab = try ChatLab("bottom-button-\(up)-\(covered)", history: fixture.history)
        defer { lab.close() }
        lab.setBottomInset(covered)
        await lab.pass(800)
        await lab.scroll(by: -up)
        lab.record()
        lab.controller.scrollToBottom()
        await lab.pass(1000)
        lab.stopRecording()
        let onTheWay = lab.frames.filter { $0.dist > ChatLab.pixel && $0.dist < up - ChatLab.pixel }
        #expect(onTheWay.isEmpty != glides, "\(onTheWay.count) frames on the way")
        #expect(abs(lab.dist) <= ChatLab.pixel)
        lab.expectCleanFrames("bottom button")
        lab.expectOneWayDown("bottom button", far: !glides)
    }

    @Test("Scrolled up during the reply, then the scroll-to-bottom button: back down, following again")
    func upThenBottomButton() async throws {
        let lab = try ChatLab("button", history: fixture.history)
        defer { lab.close() }
        await lab.pass(800)
        lab.send(fixture.next)
        try await lab.replay(fixture.next, until: "result1")
        await lab.scroll(by: -900)
        let was = try lab.firstVisible()
        lab.tracked = [was.id]
        lab.record()
        try await lab.replay(fixture.next, until: "result3")
        lab.stopRecording()
        lab.expectHeld(was.id, at: was.top, "up during the reply")
        lab.tracked = []
        lab.controller.scrollToBottom()
        await lab.pass(1000)
        #expect(abs(lab.dist) <= ChatLab.pixel, "the button brings it down (dist \(lab.dist))")
        lab.record()
        try await lab.replay(fixture.next)
        lab.stopRecording()
        lab.expectFollowed("after the button")
        lab.expectCleanFrames("after the button")
    }

    @Test("A message queued during the reply: the dock grows, the bottom stays in view")
    func queuedDuringReply() async throws {
        let lab = try ChatLab("queued", history: fixture.history)
        defer { lab.close() }
        await lab.pass(800)
        lab.send(fixture.next)
        lab.record()
        try await lab.replay(
            fixture.next,
            at: [
                "result2": { lab in
                    lab.vm.applyDock(
                        frame: try! .read(
                            #"""
                            {"queue":[{"id":"q1","mode":"follow_up","text":"顺便看看设置页","createdAt":1767603600000}],
                             "handoff":[],"notes":[],"attention":[],"notices":[]}
                            """#))
                    // The queue dock above the composer.
                    lab.setBar(60)
                },
                "answerStored": { $0.shot("queued") },
            ])
        lab.stopRecording()
        lab.expectFollowed("queued during the reply")
        lab.expectCleanFrames("queued during the reply")
    }

    @Test("Stopped mid-reply: at the bottom it stays there; reading above, nothing moves")
    func stoppedMidway() async throws {
        for reading in [false, true] {
            let lab = try ChatLab("stopped-\(reading)", history: fixture.history)
            defer { lab.close() }
            await lab.pass(800)
            lab.send(fixture.next)
            try await lab.replay(fixture.next, until: "result2")
            var was: (id: String, top: CGFloat)?
            if reading {
                await lab.scroll(by: -700)
                was = try lab.firstVisible()
                lab.tracked = [was!.id]
            }
            lab.record()
            lab.vm.tell(.at(.stopping, id: fixture.next.id))
            await lab.pass(200)
            let end = fixture.next.rounds[1].assistant
            lab.vm.tell(
                nil,
                [
                    .assistant(
                        ProjectedAssistantEntry(
                            seq: end.seq, id: end.id, parts: [], stop: .aborted(leakedToolCall: nil), turn: end.turn))
                ])
            await lab.pass(600)
            lab.stopRecording()
            lab.shot("stopped")
            if let was {
                lab.expectHeld(was.id, at: was.top, "stopped while reading")
            } else {
                lab.expectFollowed("stopped at the bottom")
            }
            lab.expectCleanFrames("stopped (reading: \(reading))")
        }
    }

    @Test("Two messages in a row at the bottom")
    func twoInARow() async throws {
        let lab = try ChatLab("two", history: fixture.history)
        defer { lab.close() }
        await lab.pass(800)
        lab.record()
        lab.send(fixture.next)
        try await lab.replay(fixture.next)
        lab.send(fixture.after)
        try await lab.replay(fixture.after)
        lab.stopRecording()
        lab.expectFollowed("two in a row")
        lab.expectCleanFrames("two in a row")
    }

    @Test("The keyboard coming up and going down while reading keeps the passage read on screen")
    func keyboardWhileReading() async throws {
        let lab = try ChatLab("keyboard-read", history: fixture.history)
        defer { lab.close() }
        await lab.pass(800)
        await lab.scroll(by: -1500)
        let was = try lab.firstVisible()
        lab.tracked = [was.id]
        lab.record()
        lab.setBottomInset(390)
        await lab.pass(500)
        lab.setBottomInset(90)
        await lab.pass(500)
        lab.stopRecording()
        let end = try #require(lab.top(of: was.id))
        #expect(
            abs(end - was.top) <= ChatLab.pixel, "back where it was once the keyboard is down (\(was.top) → \(end))")
        lab.expectCleanFrames("keyboard while reading")
    }

    @Test("The keyboard going down near the end takes the messages along just as far", arguments: [30, 150, 290])
    func keyboardDownNearTheEnd(above: CGFloat) async throws {
        let lab = try ChatLab("keyboard-down-\(Int(above))", history: fixture.history)
        defer { lab.close() }
        await lab.pass(800)
        lab.setBottomInset(390)
        await lab.pass(500)
        await lab.scroll(by: -above)
        let was = try lab.firstVisible()
        lab.setBottomInset(90)
        await lab.pass(500)
        let end = try #require(lab.top(of: was.id))
        #expect(abs(end - was.top - 300) <= ChatLab.pixel, "down with the keyboard (\(was.top) → \(end))")
        #expect(abs(lab.dist - above) <= ChatLab.pixel, "as far above the end as before (\(lab.dist))")
    }

    // The keyboard goes as the finger lets go, and the bar of a command is back at that moment.
    @Test("Pulled past the first message, the page is not cut off on its way back by a bar that comes or goes")
    func barWhilePulledPastTheTop() async throws {
        let lab = try ChatLab("bar-past-top", history: fixture.history)
        defer { lab.close() }
        await lab.pass(800)
        await lab.scroll(by: -lab.cv.contentSize.height)
        let pulled = -lab.cv.contentInset.top - 40
        for bars in [42.0, 0] {
            lab.cv.contentOffset.y = pulled
            let room = lab.cv.contentInset.bottom
            lab.setBar(bars)
            #expect(lab.cv.contentInset.bottom != room, "the bar takes its room")
            #expect(abs(lab.cv.contentOffset.y - pulled) <= ChatLab.pixel, "bar \(bars): at \(lab.cv.contentOffset.y)")
        }
    }

    @Test(
        "A message's menu opened with the keyboard up: the page stays as the keyboard goes away for it and comes back")
    func menuWithKeyboardUp() async throws {
        let lab = try ChatLab("menu-keyboard", history: fixture.history)
        defer { lab.close() }
        await lab.pass(800)
        lab.holdUIKitTime()
        lab.setBottomInset(390)
        await lab.pass(300)
        let was = try lab.firstVisible()
        lab.tracked = [was.id]
        let menu = UIContextMenuConfiguration()
        lab.record()
        lab.controller.collectionView(lab.cv, willDisplayContextMenu: menu, animator: nil)
        lab.setBottomInset(90)
        await lab.pass(300)
        lab.setBottomInset(390)
        lab.controller.collectionView(lab.cv, willEndContextMenuInteraction: menu, animator: nil)
        await lab.pass(300)
        lab.stopRecording()
        lab.expectHeld(was.id, at: was.top, "a menu with the keyboard up")
        #expect(abs(lab.dist) <= ChatLab.pixel, "still at the bottom (dist \(lab.dist))")
    }

    @Test("An older page arriving while reading near the top, and at the very top: the row read stays")
    func olderPageArrives() async throws {
        for atTop in [false, true] {
            let all = fixture.history
            let lab = try ChatLab("older-\(atTop)", history: Array(all.suffix(all.count - 40)), total: all.count)
            defer { lab.close() }
            await lab.pass(900)
            await lab.scroll(toTop: -lab.cv.contentInset.top + (atTop ? 0 : 400))
            // The page ends mid-turn: its row gets a head and steps above what was there of it.
            let was = try lab.firstVisible(userOnly: true)
            lab.tracked = [was.id]
            lab.record()
            await lab.vm.prependHistoryOffMain(Array(all.prefix(40)))
            await lab.pass(500)
            lab.stopRecording()
            lab.expectHeld(was.id, at: was.top, atTop ? "older page at the top" : "older page near the top")
            lab.expectCleanFrames("older page (at top: \(atTop))")
        }
    }

    @Test("Jumping to an older message (a search result) lands on it, drawn")
    func jumpToMessage() async throws {
        let lab = try ChatLab("jump", history: fixture.history)
        defer { lab.close() }
        await lab.pass(800)
        let target = try #require(
            fixture.history.compactMap { if case .user(let u) = $0 { u.id } else { nil } }.dropFirst(3).first)
        lab.record()
        lab.controller.jumpToRow(id: target)
        await lab.pass(1000)
        lab.stopRecording()
        lab.shot("landed")
        let top = try #require(lab.top(of: target))
        let visible = lab.cv.bounds.height - lab.cv.contentInset.top - lab.cv.contentInset.bottom
        #expect(top > lab.cv.contentInset.top && top < lab.cv.contentInset.top + visible, "on screen (top \(top))")
        lab.expectCleanFrames("jump to message")
        // From far away: it is there at once instead of racing past everything in between.
        lab.expectOneWayDown("jump to message", far: true)
    }

    @Test(
        "An older page arrives and a picture above learns its size on the way to a message: it lands there all the same"
    )
    func jumpWhileMessagesArrive() async throws {
        let all = fixture.history
        let lab = try ChatLab("jump-older", history: Array(all.suffix(all.count - 40)), total: all.count)
        defer { lab.close() }
        await lab.pass(800)
        let target = try #require(lab.controller.rows.last { if case .user = $0.kind { true } else { false } }?.id)
        let frame = try #require(lab.rowFrame(target))
        await lab.scroll(toTop: frame.minY - 800)
        lab.record()
        lab.controller.jumpToRow(id: target)
        lab.clock.advance()
        for _ in 0..<5 { lab.clock.advance() }
        #expect(lab.controller.scroll.isGliding)
        await lab.vm.prependHistoryOffMain(Array(all.prefix(40)))
        await lab.settle()
        lab.controller.imageLoaded(CGSize(width: 800, height: 1200), for: .fs(path: LabFixture.imagePath(13)))
        await lab.pass(1000)
        lab.stopRecording()
        let landed = try #require(lab.top(of: target))
        let room = lab.cv.bounds.height - lab.cv.contentInset.top - lab.cv.contentInset.bottom
        let height = try #require(lab.rowFrame(target)).height
        let place = lab.cv.contentInset.top + room * 0.45 - height / 2
        #expect(abs(landed - place) <= 1, "at \(landed), not \(place)")
        lab.expectCleanFrames("jump while messages arrive")
    }

    /// Goes to a message that is not loaded, as a search result does: a part of the conversation takes the place of what is
    /// loaded, and the list is told to go there before it shows it.
    private func jump(_ lab: ChatLab, to id: String, in part: ArraySlice<ProjectedEntry>, of total: Int) async {
        await lab.vm.applyAnchorWindowOffMain(
            HistoryAroundResponse(
                conversation: lab.vm.id, epoch: 1, entries: Array(part), total: total, hasOlder: true, hasNewer: true,
                info: nil))
        lab.controller.jumpToRow(id: id)
    }

    /// A message of the person's in `part`: 0 is its first, 1 its last.
    private func message(at place: Double, of part: ArraySlice<ProjectedEntry>) -> String {
        let ids = part.compactMap { if case .user(let user) = $0 { user.id } else { nil } }
        return ids[Int(Double(ids.count - 1) * place)]
    }

    private func expectOnScreen(_ id: String, _ lab: ChatLab, sourceLocation: SourceLocation = #_sourceLocation) throws
    {
        let top = try #require(lab.top(of: id), sourceLocation: sourceLocation)
        let end = top + (try #require(lab.rowFrame(id), sourceLocation: sourceLocation).height)
        let room = lab.cv.contentInset.top...(lab.cv.bounds.height - lab.cv.contentInset.bottom)
        #expect(room.contains(top) && room.contains(end), "at \(top)...\(end)", sourceLocation: sourceLocation)
    }

    @Test(
        "Jumping to a message in a part of the conversation shorter than what was loaded: it lands there, not at the end",
        arguments: [0, 0.5, 1])
    func jumpIntoOlderPart(place: Double) async throws {
        let all = LabFixture.conversation(turns: 40).history
        let lab = try ChatLab("jump-part", history: Array(all.suffix(140)), total: all.count)
        defer { lab.close() }
        await lab.pass(800)
        let part = all[35..<91]
        let target = message(at: place, of: part)
        await jump(lab, to: target, in: part, of: all.count)
        await lab.pass(1000)
        try expectOnScreen(target, lab)
    }

    @Test("Jumping to a message in a conversation that fits on the screen: the reply that comes is still followed")
    func jumpInShortConversation() async throws {
        let short = Array(fixture.history.prefix(1))
        let lab = try ChatLab("jump-short", history: short)
        defer { lab.close() }
        await lab.pass(800)
        lab.controller.jumpToRow(id: message(at: 0, of: short[...]))
        await lab.pass(500)
        try await lab.replay(fixture.next)
        #expect(lab.maxY > 200, "it no longer fits")
        #expect(abs(lab.dist) <= ChatLab.pixel, "at the bottom (dist \(lab.dist))")
    }

    @Test("What is above the end gets shorter, so the reader is at it: the next reply does not take them along")
    func contentShrinksWhileReading() async throws {
        let lab = try ChatLab("shrink", history: fixture.history)
        defer { lab.close() }
        await lab.pass(800)
        await lab.scroll(by: -300)
        // The last answer is another one now, a line long.
        guard case .assistant(let last) = fixture.history.last else { return #expect(Bool(false)) }
        let short = LabFixture.answers(14, seq: last.seq, id: last.id, at: last.timestamp, "看完了，没有问题。")
        lab.vm.applyEntryUpdate(.assistant(short), mediaRev: 0)
        await lab.pass(500)
        #expect(lab.dist < 24, "the end is on screen now (dist \(lab.dist))")
        let was = try lab.firstVisible()
        lab.tracked = [was.id]
        lab.record()
        try await lab.replay(fixture.next)
        lab.stopRecording()
        lab.expectHeld(was.id, at: was.top, "a reply after the content got shorter")
    }

    @Test("Flung back to the bottom, and new rows come before the fling is over: they go in, and it follows on")
    func rowsArriveAsFlingEnds() async throws {
        let lab = try ChatLab("fling-end", history: fixture.history)
        defer { lab.close() }
        await lab.pass(800)
        lab.vm.tell(.user(fixture.next.user))
        await lab.scroll(by: -4000)
        #expect(lab.controller.reader.mode == .reading)
        // Goes in with the call that asks for it, whatever the machine's speed: the fling is on UIKit's time.
        func add(_ key: String) {
            lab.vm.addSending(key: key, text: "还有一件事", files: [])
            lab.controller.scheduleUpdate()
        }

        let fling = LabFling(lab.cv)
        await fling.drag(by: 60, speed: 10_000)
        fling.letGo()
        // Below what they read: put off until the fling ends.
        add("k-first")
        #expect(lab.controller.reader.waiting)
        while lab.controller.reader.mode != .following, lab.cv.isDecelerating {
            try await Task.sleep(for: .milliseconds(1))
        }
        #expect(lab.controller.reader.waiting && lab.cv.isDecelerating, "at the bottom, the fling not over yet")
        let rows = lab.controller.rows.count
        add("k-second")
        #expect(!lab.cv.isDecelerating, "going to the new rows ended the fling")
        #expect(lab.controller.rows.count == rows + 2)
        #expect(lab.cv.numberOfItems(inSection: 0) == lab.controller.rows.count)
        await lab.pass(1000)
        #expect(abs(lab.dist) <= ChatLab.pixel, "at the bottom (dist \(lab.dist))")
    }

    @Test("Pulled down while it is still empty: the messages that arrive show once the finger lets go")
    func pulledWhileEmpty() async throws {
        let lab = try ChatLab("pull-empty", history: fixture.history, load: false)
        defer { lab.close() }
        let finger = LabFling(lab.cv)
        await finger.drag(by: -200)
        #expect(lab.controller.reader.mode == .reading && lab.cv.isDragging)
        lab.vm.applySnapshot(ChatLab.snapshot("pull-empty", fixture.history))
        await lab.settle()
        finger.letGo()
        while lab.cv.isDragging || lab.cv.isDecelerating { try await Task.sleep(for: .milliseconds(5)) }
        await lab.pass(800)
        #expect(lab.controller.rows.count > 12)
        #expect(abs(lab.dist) <= ChatLab.pixel, "at the bottom (dist \(lab.dist))")
    }

    @Test(
        "What is called back in the middle of a commit asks for an update: it goes in after that commit, not inside it")
    func updateAskedForInsideCommit() async throws {
        let lab = try ChatLab("inside-commit", history: fixture.history)
        defer { lab.close() }
        await lab.pass(800)
        let controller = lab.controller
        var asked = false
        var changedInside = false
        controller.onCommit = {
            guard !asked else { return }
            asked = true
            let rows = controller.rows.map(\.id)
            // Laid out in the same call, so nothing but the commit under way keeps it out.
            lab.vm.addSending(key: "k-inside", text: "还有一件事", files: [])
            controller.scheduleUpdate()
            changedInside = controller.rows.map(\.id) != rows
        }
        lab.vm.tell(.user(fixture.next.user))
        await lab.settle()
        #expect(asked && !changedInside)
        #expect(controller.rows.last?.id == "sending-k-inside", "\(controller.rows.suffix(2).map(\.id))")
        #expect(lab.cv.numberOfItems(inSection: 0) == controller.rows.count)
    }

    // Each put all the rows in again, and drew those on screen: ten times a second, for as long as the command ran.
    @Test("What a command prints, and words written below an older part, put nothing into the list")
    func nothingToShow() async throws {
        let lab = try ChatLab("nothing-to-show", history: fixture.history)
        defer { lab.close() }
        await lab.pass(800)
        var commits = 0
        lab.controller.onCommit = { commits += 1 }
        lab.vm.tell(.at(.working(calls: ["c1"]), id: "u", runs: ["c1"], tail: "one"))
        await lab.settle()
        #expect(commits > 0, "the step is there")
        commits = 0
        for lines in 2...5 {
            lab.vm.tell(
                .at(
                    .working(calls: ["c1"]), id: "u", runs: ["c1"],
                    tail: (1...lines).map(String.init).joined(separator: "\n")))
            await lab.settle()
        }
        #expect(commits == 0, "what it prints")
        lab.vm.tell(.saying("One", id: "u"))
        await lab.settle()
        #expect(commits > 0, "the words are there")
        lab.vm.applyAnchorWindow(
            HistoryAroundResponse(
                conversation: "lab-nothing-to-show", epoch: 1, entries: Array(fixture.history.prefix(20)),
                total: fixture.history.count, hasOlder: false, hasNewer: true, info: nil))
        await lab.settle()
        commits = 0
        for _ in 0..<4 {
            lab.vm.write(" more")
            lab.vm.flushWords()
            await lab.settle()
        }
        #expect(commits == 0, "words below the older part")
    }

    @Test("The reply starts and streams while the message sent still glides in: one way, to the bottom")
    func replyWhileGliding() async throws {
        let lab = try ChatLab("reply-gliding", history: fixture.history)
        defer { lab.close() }
        await lab.pass(800)
        await lab.scroll(by: -500)
        lab.record()
        lab.send(fixture.next)
        try await lab.replay(fixture.next, until: "round1", stepMs: 40)
        await lab.pass(1000)
        lab.stopRecording()
        #expect(abs(lab.dist) <= ChatLab.pixel, "at the bottom (dist \(lab.dist))")
        lab.expectOneWayDown("reply while gliding")
        lab.expectNeverPastEnd("reply while gliding")
        lab.expectCleanFrames("reply while gliding")
    }

    @Test("The reader's finger stops it on the way down: it stays there while the reply comes in")
    func takesOverWhileGliding() async throws {
        let lab = try ChatLab("takes-over", history: fixture.history)
        defer { lab.close() }
        await lab.pass(800)
        await lab.scroll(by: -700)
        lab.send(fixture.next)
        await lab.pass(80)
        #expect(lab.controller.scroll.isGliding)
        let shown = lab.cv.contentOffset.y
        await lab.scroll(by: -10)
        #expect(abs(lab.cv.contentOffset.y - (shown - 10)) <= 1, "it stops where it shows")
        let was = try lab.firstVisible()
        lab.tracked = [was.id]
        lab.record()
        try await lab.replay(fixture.next)
        lab.stopRecording()
        lab.expectHeld(was.id, at: was.top, "taken over while gliding")
        lab.expectCleanFrames("taken over while gliding")
    }

    @Test("Steps opened on the way down: the tapped row stays, and it goes no further")
    func toggleWhileGliding() async throws {
        let lab = try ChatLab("toggle-gliding", history: fixture.history)
        defer { lab.close() }
        await lab.pass(800)
        await lab.scroll(by: -500)
        lab.controller.scrollToBottom()
        await lab.pass(60)
        #expect(lab.controller.scroll.isGliding)
        let tapped = lab.controller.rows.compactMap { row -> (String, String, CGFloat)? in
            guard let key = row.expansionKeys.first(where: { $0.hasPrefix("turn:") }), let top = lab.top(of: row.id),
                top > -200, top < 700
            else { return nil }
            return (row.id, key, top)
        }.first
        let (rowId, key, top) = try #require(tapped, "a past turn with steps on screen")
        lab.tracked = [rowId]
        lab.record()
        lab.controller.perform(.toggle(key), rowId: rowId)
        await lab.pass(800)
        lab.stopRecording()
        lab.expectHeld(rowId, at: top, "opened while gliding")
        lab.expectCleanFrames("opened while gliding")
    }

    @Test(
        "Opened from the cache, then the host's snapshot with what came meanwhile: still at the bottom, nothing blank")
    func cacheThenSnapshot() async throws {
        let all = fixture.history + fixture.next.entries
        let lab = try ChatLab("cache", history: [], load: false)
        defer { lab.close() }
        lab.record()
        await lab.vm.applyCachedSnapshot(
            CachedHistorySlice(epoch: 1, total: fixture.history.count, entries: fixture.history))
        await lab.pass(600)
        lab.shot("cached")
        #expect(abs(lab.dist) <= ChatLab.pixel, "the cached history opens at the bottom (dist \(lab.dist))")
        let cachedFrames = lab.frames.count
        _ = await lab.vm.applySnapshotOffMain(ChatLab.snapshot("cache", all))
        await lab.pass(700)
        lab.stopRecording()
        lab.shot("snapshot")
        #expect(abs(lab.dist) <= ChatLab.pixel, "the snapshot keeps the bottom (dist \(lab.dist))")
        let after = lab.frames.dropFirst(cachedFrames).filter { !$0.gliding && $0.dist > 2 }
        #expect(
            after.isEmpty,
            "off the bottom on \(after.count) frames as the snapshot lands, worst \(after.map(\.dist).max() ?? 0)")
        lab.expectCleanFrames("cache then snapshot")
    }

    @Test("The buttons under the last reply come after the messages: they glide in, the page does not jump")
    func repliesAfterMessages() async throws {
        let lab = try ChatLab("replies", history: fixture.history)
        defer { lab.close() }
        await lab.pass(900)
        lab.record()
        await lab.pass(50)
        lab.vm.applyDock(
            frame: try .read(
                #"""
                {"queue":[],"handoff":[],"notes":[],"attention":[],"notices":[],
                 "next":{"callId":"c","replies":["继续"]}}
                """#))
        await lab.pass(700)
        lab.stopRecording()
        #expect(lab.controller.rows.last?.quickReplies != nil, "the buttons are there")
        #expect(abs(lab.dist) <= ChatLab.pixel, "at the bottom again (dist \(lab.dist))")
        let steps = zip(lab.frames, lab.frames.dropFirst()).map { $1.offset - $0.offset }
        #expect((steps.max() ?? 0) < 20, "no jump (largest step \(steps.max() ?? 0))")
        lab.expectCleanFrames("replies after messages")
    }

    @Test("What covers a chat as it opens goes only once messages are on screen")
    func shown() async throws {
        let lab = try ChatLab("first rows", history: [], load: false)
        defer { lab.close() }
        var shownWith: [Int] = []
        lab.controller.onShown = { [unowned controller = lab.controller] in
            shownWith.append(controller.collectionView.visibleCells.count)
        }
        await lab.pass(100)
        #expect(shownWith.isEmpty, "nothing loaded yet")
        await lab.vm.applyCachedSnapshot(
            CachedHistorySlice(epoch: 1, total: fixture.history.count, entries: fixture.history))
        await lab.pass(300)
        _ = await lab.vm.applySnapshotOffMain(ChatLab.snapshot("first rows", fixture.history + fixture.next.entries))
        await lab.pass(300)
        #expect(shownWith.count == 1 && shownWith[0] > 0, "once, with cells: \(shownWith)")

        // Loaded with nothing to show: the cover goes too.
        let empty = try ChatLab("empty", history: [], load: false)
        defer { empty.close() }
        var shown = 0
        empty.controller.onShown = { shown += 1 }
        _ = await empty.vm.applySnapshotOffMain(ChatLab.snapshot("empty", []))
        await empty.pass(100)
        #expect(shown == 1)
    }

    @Test(
        "Back online while reading: the host's fresh snapshot (with what came meanwhile) leaves the row read in place")
    func resubscribeWhileReading() async throws {
        let lab = try ChatLab("resubscribe", history: fixture.history)
        defer { lab.close() }
        await lab.pass(800)
        await lab.scroll(by: -1500)
        let was = try lab.firstVisible()
        lab.tracked = [was.id]
        lab.record()
        _ = await lab.vm.applySnapshotOffMain(ChatLab.snapshot("resubscribe", fixture.history + fixture.next.entries))
        await lab.pass(700)
        lab.stopRecording()
        lab.expectHeld(was.id, at: was.top, "fresh snapshot while reading")
        lab.expectCleanFrames("fresh snapshot while reading")
    }

    @Test(
        "Turning the device while reading and at the bottom: the row read stays at the top, the bottom stays the bottom"
    )
    func rotate() async throws {
        let lab = try ChatLab("rotate", history: fixture.history)
        defer { lab.close() }
        await lab.pass(800)
        lab.record()
        lab.resize(CGSize(width: 852, height: 393), top: 60)
        await lab.pass(700)
        lab.stopRecording()
        lab.shot("landscape-bottom")
        #expect(abs(lab.dist) <= ChatLab.pixel, "landscape keeps the bottom (dist \(lab.dist))")
        lab.expectCleanFrames("turned at the bottom")
        lab.resize(CGSize(width: 393, height: 852), top: 100)
        await lab.pass(700)
        await lab.scroll(by: -1500)
        let was = try lab.firstVisible()
        lab.record()
        lab.resize(CGSize(width: 852, height: 393), top: 60)
        await lab.pass(700)
        lab.stopRecording()
        lab.shot("landscape-reading")
        let now = try lab.firstVisible()
        #expect(now.id == was.id, "the same row at the top after turning (\(was.id) → \(now.id))")
        lab.expectCleanFrames("turned while reading")
    }

    @Test(
        "The window gets shorter or taller with the same bars (split view, Stage Manager): bottom kept, row read kept")
    func heightOnly() async throws {
        let lab = try ChatLab("height", history: fixture.history)
        defer { lab.close() }
        await lab.pass(800)
        lab.record()
        lab.resize(CGSize(width: 393, height: 600), top: 100)
        await lab.pass(300)
        #expect(abs(lab.dist) <= ChatLab.pixel, "shorter keeps the bottom (dist \(lab.dist))")
        lab.resize(CGSize(width: 393, height: 852), top: 100)
        await lab.pass(300)
        #expect(abs(lab.dist) <= ChatLab.pixel, "taller keeps the bottom (dist \(lab.dist))")
        lab.stopRecording()
        lab.expectCleanFrames("resized at the bottom")
        await lab.scroll(by: -1500)
        let was = try lab.firstVisible()
        lab.tracked = [was.id]
        lab.record()
        lab.resize(CGSize(width: 393, height: 600), top: 100)
        await lab.pass(300)
        lab.stopRecording()
        let end = try #require(lab.top(of: was.id))
        #expect(abs(end - was.top) <= ChatLab.pixel, "the row read stays (\(was.top) → \(end))")
        lab.expectCleanFrames("resized while reading")
    }

    @Test(
        "Reading a very long stored answer top to bottom twice: never blank, and only what is near the screen is held")
    func longAnswerRead() async throws {
        let (base, seq) = LabFixture.turn(99, seq: 10_000)
        let long = (1...140).map { "第 \($0) 段：很长的回答会分成多条位图来画，往上往下读的时候，离开屏幕的要放掉，回来的要接得上，不能闪白。" }
            .joined(separator: "\n\n")
        let turn = LabFixture.Turn(
            user: base.user, rounds: base.rounds,
            answer: ProjectedAssistantEntry(seq: seq, id: "lab-long", parts: [.text(text: long)]))
        let lab = try ChatLab("long-read", history: fixture.history + turn.entries)
        defer { lab.close() }
        await lab.pass(800)
        await lab.waitReal(150)
        let start = lab.heldBitmapBytes
        let answer = try #require(lab.controller.rows.last?.id)
        let top = try #require(lab.rowFrame(answer)).minY - lab.cv.contentInset.top
        var peak = start
        lab.record()
        for _ in 0..<2 {
            for target in stride(from: lab.cv.contentOffset.y, through: top, by: -500) + [top] {
                await lab.scroll(toTop: target)
                await lab.waitReal(25)
                peak = max(peak, lab.heldBitmapBytes)
            }
            for target in stride(from: top, through: lab.maxY, by: 500) + [lab.maxY] {
                await lab.scroll(toTop: target)
                await lab.waitReal(25)
                peak = max(peak, lab.heldBitmapBytes)
            }
        }
        lab.stopRecording()
        await lab.waitReal(150)
        let end = lab.heldBitmapBytes
        let mb = { (bytes: Int) in String(format: "%.1f MB", Double(bytes) / 1_048_576) }
        print("long-read held: start \(mb(start)), peak \(mb(peak)), end \(mb(end))")
        #expect(peak < 40 * 1_048_576, "held at most \(mb(peak)) while reading")
        #expect(end < start + 4 * 1_048_576, "back near the start once at the bottom again (\(mb(start)) → \(mb(end)))")
        lab.expectCleanFrames("reading a long answer")
    }

    // 140 paragraphs: one row's bitmaps outgrow the text cache, so some on screen are let go before they are shown.
    @Test("A very long answer streaming at the bottom: followed, never blank")
    func longAnswerStreams() async throws {
        let (base, seq) = LabFixture.turn(99, seq: 10_000)
        let long = (1...140).map { "第 \($0) 段：很长的回答会分成多条位图来画，流式输出时每一条都要接得上，不能闪白。" }.joined(separator: "\n\n")
        let turn = LabFixture.Turn(
            user: base.user, rounds: base.rounds,
            answer: ProjectedAssistantEntry(seq: seq, id: "lab-long", parts: [.text(text: long)]))
        let lab = try ChatLab("long", history: fixture.history)
        defer { lab.close() }
        await lab.pass(800)
        lab.record()
        lab.send(turn)
        try await lab.replay(turn, at: ["answer3": { $0.shot("streaming") }])
        lab.stopRecording()
        lab.shot("settled")
        lab.expectFollowed("long answer")
        lab.expectCleanFrames("long answer")
    }

    @Test("Tokens faster than layout: the answer keeps up at the bottom without a blank")
    func fastStream() async throws {
        let lab = try ChatLab("fast", history: fixture.history)
        defer { lab.close() }
        await lab.pass(800)
        lab.record()
        lab.send(fixture.next)
        try await lab.replay(fixture.next, hurried: true)
        await lab.pass(500)
        lab.stopRecording()
        lab.expectFollowed("fast stream")
        lab.expectCleanFrames("fast stream")
        #expect(abs(lab.dist) <= ChatLab.pixel)
    }

    /// The row holding turn `n`'s answer, and the row after it.
    private func answerRow(_ lab: ChatLab, turn n: Int) throws -> (id: String, next: String) {
        let path = LabFixture.imagePath(n)
        let index = try #require(
            lab.controller.rows.firstIndex { row in
                guard case .assistant(let segments, _, _, _, _, _, _, _) = row.kind else { return false }
                return "\(segments)".contains(path)
            }, "turn \(n)'s answer is a row")
        let rows = lab.controller.rows
        return (rows[index].id, rows[min(index + 1, rows.count - 1)].id)
    }

    @Test("A picture above the reader learns its size: the row read stays put")
    func imageSizeAboveReader() async throws {
        let lab = try ChatLab("image-above", history: fixture.history)
        defer { lab.close() }
        await lab.pass(800)
        let (_, next) = try answerRow(lab, turn: 9)
        let rowIndex = try #require(lab.controller.rows.firstIndex { $0.id == next })
        let frame = try #require(lab.layout.frame(at: rowIndex))
        await lab.scroll(toTop: frame.minY - lab.cv.contentInset.top - 40)
        let was = try #require(lab.top(of: next))
        lab.tracked = [next]
        lab.record()
        lab.controller.imageLoaded(
            CGSize(width: 800, height: 1200), for: .fs(path: LabFixture.imagePath(9)))
        await lab.pass(300)
        lab.stopRecording()
        lab.expectHeld(next, at: was, "picture sized above")
        lab.expectCleanFrames("picture sized above")
    }

    @Test("A picture in the latest answer learns its size at the bottom: still at the bottom")
    func imageSizeAtBottom() async throws {
        let lab = try ChatLab("image-bottom", history: fixture.history)
        defer { lab.close() }
        await lab.pass(800)
        _ = try answerRow(lab, turn: 13)
        lab.record()
        lab.controller.imageLoaded(
            CGSize(width: 800, height: 1200), for: .fs(path: LabFixture.imagePath(13)))
        await lab.pass(600)
        lab.stopRecording()
        lab.expectFollowed("picture sized at the bottom")
        lab.expectCleanFrames("picture sized at the bottom")
        #expect(abs(lab.dist) <= ChatLab.pixel, "at the bottom (dist \(lab.dist))")
    }

    @Test("Text size changes while reading: the same row stays at the top")
    func textSizeWhileReading() async throws {
        let lab = try ChatLab("text-size", history: fixture.history)
        defer { lab.close() }
        await lab.pass(800)
        await lab.scroll(by: -1500)
        // Bring an owner's message to just under the bar: with a long answer filling the screen, the first one below
        // the bar can sit off screen, and the list rightly holds what is shown instead.
        let below = try lab.firstVisible(userOnly: true)
        await lab.scroll(by: below.top - lab.cv.contentInset.top - 40)
        let was = try lab.firstVisible(userOnly: true)
        lab.tracked = [was.id]
        lab.record()
        lab.window.traitOverrides.preferredContentSizeCategory = .extraExtraLarge
        await lab.pass(600)
        lab.stopRecording()
        lab.shot("larger")
        lab.expectHeld(was.id, at: was.top, "text size while reading")
        lab.expectCleanFrames("text size while reading")
        lab.window.traitOverrides.remove(UITraitPreferredContentSizeCategory.self)
    }

    @Test("Text size changes at the bottom: still at the bottom")
    func textSizeAtBottom() async throws {
        let lab = try ChatLab("text-size-bottom", history: fixture.history)
        defer { lab.close() }
        await lab.pass(800)
        lab.record()
        lab.window.traitOverrides.preferredContentSizeCategory = .extraExtraLarge
        await lab.pass(600)
        lab.stopRecording()
        #expect(abs(lab.dist) <= ChatLab.pixel, "at the bottom (dist \(lab.dist))")
        lab.expectCleanFrames("text size at the bottom")
        lab.window.traitOverrides.remove(UITraitPreferredContentSizeCategory.self)
    }

    @Test("The context is compacted mid-reply: at the bottom it follows; reading above, nothing moves")
    func compaction() async throws {
        for reading in [false, true] {
            let lab = try ChatLab("compaction-\(reading)", history: fixture.history)
            defer { lab.close() }
            await lab.pass(800)
            lab.send(fixture.next)
            try await lab.replay(fixture.next, until: "result2")
            var was: (id: String, top: CGFloat)?
            if reading {
                await lab.scroll(by: -900)
                was = try lab.firstVisible()
                lab.tracked = [was!.id]
            }
            lab.record()
            lab.vm.tell(.at(.organizing(reason: "threshold"), id: fixture.next.id))
            await lab.pass(400)
            lab.shot("compacting")
            lab.vm.tell(.at(.thinking(part: nil), id: fixture.next.id))
            await lab.pass(400)
            try await lab.replay(fixture.next)
            lab.stopRecording()
            if let was {
                lab.expectHeld(was.id, at: was.top, "compaction while reading")
            } else {
                lab.expectFollowed("compaction at the bottom")
            }
            lab.expectCleanFrames("compaction (reading: \(reading))")
        }
    }
}

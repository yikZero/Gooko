import Foundation
import TearPBT
import TearPBTSwiftTesting
import Testing
import UIKit

@testable import Gooko

// A reader who does anything, in any order, while anything comes in: the scroll lab's chat list under random acts, and
// after every commit and every frame what docs/guardrails/scroll-and-chat-list.md says must always hold. A failure is made
// as short as it gets and prints a token to play it again.
//
// Each run plays the same cases, on the test's own time: what fails once fails every time. In the environment of
// `scripts/ios-test.sh "-only-testing:GookoTests/ChatScrollLabTests/anyReader()"`:
//   TEST_RUNNER_PBT_REPLAY=<token>                        one case, told frame by frame
//   TEST_RUNNER_PBT_SEED=7 TEST_RUNNER_PBT_MAX_RUNS=1500  other cases, and more (about 20 a second)
//   TEST_RUNNER_GOOKO_LAB_KNOWN=1                         also what is known to be wrong ("Known:" below)
//   TEST_RUNNER_GOOKO_LAB_DRAWING=1                       also texts not drawn yet, which differs from run to run

// MARK: - What can happen

/// One thing the person does, or that comes from the host.
enum ReaderAct: Sendable, Equatable {
    // The person's.
    case drag(Int)
    case fling(by: Int, speed: Int)
    /// The finger stays on the list.
    case press(Int)
    case lift
    case bottomButton
    case send
    /// To a message of the conversation (a search result): how far through it, in thousandths. One that is not loaded comes
    /// with the messages around it, in place of what is loaded.
    case goTo(Int)
    /// Something on screen that opens or closes, by its number from the top.
    case tap(Int)
    case keyboard
    case window(Int)
    // The host's.
    /// So many steps of a turn, a new one if none is going on.
    case stream(Int)
    /// A turn is over at once: the one going on, or a whole new one.
    case wholeTurn
    case olderPage
    case pictureLoads(Int)
}

extension ReaderAct {
    /// Not what the host sends.
    var isPersons: Bool {
        switch self {
        case .stream, .wholeTurn, .olderPage, .pictureLoads: false
        default: true
        }
    }
}

/// An act, and how many frames go by before the next. None: the next comes in the same moment, but for two of the
/// person's, who is never that fast.
struct ReaderStep: Sendable, CustomStringConvertible, CustomDebugStringConvertible {
    let act: ReaderAct
    let frames: Int
    var description: String { frames == 0 ? "\(act) +" : "\(act), \(frames) frames" }
    var debugDescription: String { description }

    static let gen: Gen<ReaderStep> = Gen.tuple(act, Gen.constantFrom([30, 0, 1, 6, 60])).map {
        ReaderStep(act: $0.0, frames: $0.1)
    }

    private static let distance = Gen.oneOf([Gen.int(in: -100...100), Gen.int(in: -4000...4000)])

    private static let act: Gen<ReaderAct> = Gen.frequency([
        (3, distance.map { .drag($0) }),
        (3, Gen.tuple(distance, Gen.int(in: -6000...6000)).map { .fling(by: $0.0 / 4, speed: $0.1) }),
        (1, distance.map { .press($0 / 4) }),
        (1, Gen.constant(.lift)),
        (2, Gen.constant(.bottomButton)),
        (2, Gen.constant(.send)),
        (2, Gen.int(in: 0...1000).map { .goTo($0) }),
        (3, Gen.int(in: 0...5).map { .tap($0) }),
        (2, Gen.constant(.keyboard)),
        (1, Gen.int(in: 0...3).map { .window($0) }),
        (4, Gen.int(in: 1...8).map { .stream($0) }),
        (2, Gen.constant(.wholeTurn)),
        (2, Gen.constant(.olderPage)),
        (2, Gen.int(in: 0...5).map { .pictureLoads($0) }),
    ])
}

/// A conversation of 40 turns with its last `turns` loaded, and what happens to it.
struct ReaderCase: Sendable, CustomStringConvertible, CustomDebugStringConvertible {
    let turns: Int
    let steps: [ReaderStep]
    var description: String { "last \(turns) turns loaded: " + steps.map(\.description).joined(separator: " | ") }
    var debugDescription: String { description }

    static let gen: Gen<ReaderCase> = Gen.tuple(
        Gen.int(in: 1...12), Gen.array(ReaderStep.gen, minLength: 1, maxLength: 12)
    ).map { ReaderCase(turns: $0.0, steps: $0.1) }
}

// MARK: - The host

/// The conversation as the host has it.
@MainActor
private final class LabHost {
    static let turns = 40
    private(set) var stored: [ProjectedEntry] = []
    /// Where turns begin in `stored`.
    private(set) var starts: [Int] = []
    private var made = 0
    private var seq = 1
    /// Pictures' sizes are remembered for as long as the app runs: each case has pictures of its own.
    private let pictures: String
    /// The turn going on: what of it is not stored yet, and the steps to come.
    private(set) var turn: LabFixture.Turn?
    private var toStore: [ProjectedEntry] = []
    private var steps: [ChatLab.Step] = []

    init(pictures: String) {
        self.pictures = pictures
        for _ in 0..<Self.turns { store(next()) }
    }

    func picture(_ n: Int) -> String { "/Users/me/charts/\(pictures)-\(n).png" }

    private func store(_ turn: LabFixture.Turn) {
        starts.append(stored.count)
        stored += turn.entries
    }

    private func next() -> LabFixture.Turn {
        made += 1
        let n = made
        let (base, end) = LabFixture.turn(n, seq: seq, long: n % 3 != 0)
        seq = end
        // Some messages are too long to show unopened.
        let asked =
            n % 5 != 3
            ? base.user.text
            : (1...30).map { "\($0). 第 \(n) 个问题的第 \($0) 点：这一条写得很长，收起来的时候只露出开头的几行。" }.joined(separator: "\n")
        return LabFixture.Turn(
            user: ProjectedUserEntry(
                seq: base.user.seq, id: base.user.id, key: base.user.key, timestamp: base.user.timestamp, text: asked),
            rounds: base.rounds,
            answer: ProjectedAssistantEntry(
                seq: base.answer.seq, id: base.answer.id, timestamp: base.answer.timestamp,
                parts: [
                    .text(
                        text: LabFixture.answer(n, long: n % 3 != 0)
                            .replacingOccurrences(of: LabFixture.imagePath(n), with: picture(n)))
                ]))
    }

    /// The next turn begins to be written; what the person sends is its message.
    func begin(_ lab: ChatLab) -> LabFixture.Turn {
        let turn = next()
        self.turn = turn
        starts.append(stored.count)
        toStore = turn.entries
        steps = lab.steps(turn)
        return turn
    }

    /// Plays so many steps of the turn, in one moment.
    func play(_ count: Int, _ lab: ChatLab) {
        if turn == nil { _ = begin(lab) }
        for _ in 0..<min(count, steps.count) {
            let step = steps.removeFirst()
            if step.tags.contains(where: { ["user", "stored", "answerStored"].contains($0) || $0.hasPrefix("result") })
            {
                stored.append(toStore.removeFirst())
            }
            step.run(lab)
        }
        lab.vm.flushPendingDraft()
        if steps.isEmpty { turn = nil }
    }

    func finish(_ lab: ChatLab) { play(.max, lab) }

    /// The entries before `seq`, a page that begins where a turn does.
    func page(before seq: Int) -> [ProjectedEntry] {
        let end = stored.firstIndex { $0.seq == seq } ?? 0
        let from = starts.last { $0 <= max(0, end - 20) } ?? 0
        return Array(stored[from..<end])
    }

    func latest(turns: Int) -> [ProjectedEntry] { Array(stored[starts[max(0, starts.count - turns)]...]) }
}

// MARK: - What must hold

/// The reader, and what they must see.
@MainActor
private final class LabReader {
    /// What the list does by itself, from what the person did last (I16: nothing else changes it).
    private enum Place: Equatable {
        /// At the bottom, but for the few points a drag may have ended short of it, until something comes in (`loose`).
        case following(loose: Bool)
        /// What they read stays where it is.
        case reading
        /// Where they stand is not said: what they read stays, or the bottom does.
        case either
        /// Under a finger or in a fling.
        case moving
        /// On the way to a row.
        /// (`toEnd`: that is the end of what there is, and they follow what comes)
        case going(String, toEnd: Bool)
        /// Nothing says where: the way to a row was changed by something else.
        case anywhere
    }

    struct Broken: Error {
        let rule: String
        let what: String
    }

    let lab: ChatLab
    private let host: LabHost
    private let hand: LabHand
    private var place = Place.following(loose: false)
    /// A row that stays, and where. Of one that is cut off above, its end may stay instead: what grew is above the screen.
    private struct Held {
        let id: String
        var top: CGFloat
        var end: CGFloat?
        var hasRowBehindBars = false
    }
    /// The one that counts first.
    private var held: [Held] = []
    /// Something was opened or closed: once that is in, they are where they see the list.
    private var opened = false
    /// Until that is in, the row it is in is the one that stays.
    private var chosen = false
    /// Laid out anew at another width, and these were read before: something of it is there after.
    private var turning: Set<String>?
    /// Under a finger or a fling a text may come a moment later (I17).
    private var drawn = true
    private var keyboardUp = false
    private var landscape = false
    /// On the way from an older part to the latest messages, which the host sends.
    private var awaitsLatest = false
    /// Frames since the keyboard or the window last changed: what UIKit slides then is not looked at row by row.
    private var sinceSlide = 1_000
    private(set) var broken: Broken?
    private(set) var trace: [String] = []
    private var commits = 0
    /// How far past the end the finger had the list as it was sent to the bottom: it comes back from there.
    private var pulledPast: CGFloat = 0
    private var before: LabFrame?
    /// How far past the end the list was that now goes back there.
    private var backFrom: CGFloat = 0
    /// Of all there is in the list, once it was last settled.
    private var height: CGFloat = 0

    private static let tells = ProcessInfo.processInfo.environment["PBT_REPLAY"] != nil
    private static let checksKnown = ProcessInfo.processInfo.environment["GOOKO_LAB_KNOWN"] != nil
    private static let checksDrawing = ProcessInfo.processInfo.environment["GOOKO_LAB_DRAWING"] != nil

    init(_ lab: ChatLab, _ host: LabHost) {
        self.lab = lab
        self.host = host
        hand = LabHand(lab.cv)
        height = lab.cv.contentSize.height
        hand.onFlingEnd = { [weak self] in self?.flingEnded() }
        lab.onSample = { [weak self] in self?.look($0) }
        lab.record()
    }

    // MARK: Looking

    private var list: UICollectionView { lab.cv }
    private var offset: CGFloat { list.contentOffset.y }
    private var minY: CGFloat { -list.contentInset.top }
    private func clamped(_ y: CGFloat) -> CGFloat { min(max(y, minY), lab.maxY) }
    /// Where messages show: between the bars and the composer.
    private var open: ClosedRange<CGFloat> {
        list.contentInset.top...max(list.contentInset.top, list.bounds.height - list.contentInset.bottom)
    }

    private func breaks(_ rule: String, _ what: @autoclosure () -> String) {
        guard broken == nil else { return }
        broken = Broken(rule: rule, what: what())
    }

    /// The rows on screen as they are read: those that begin below the bars first (I9).
    private func rowsRead() -> [Held] {
        var behind = false
        let rows = lab.controller.rows.compactMap { row -> Held? in
            guard let frame = lab.rowFrame(row.id) else { return nil }
            if frame.maxY > offset, frame.maxY - offset <= open.lowerBound + 1 { behind = true }
            let (top, end) = (frame.minY - offset, frame.maxY - offset)
            guard end > open.lowerBound + 1, top < open.upperBound - 1 else { return nil }
            return Held(id: row.id, top: top, end: top < open.lowerBound ? end : nil, hasRowBehindBars: behind)
        }
        return rows.filter { $0.end == nil } + rows.filter { $0.end != nil }
    }

    private func row(_ id: String) -> CGRect? {
        if let frame = lab.rowFrame(id) { return frame }
        // A message on its way becomes the stored one.
        guard id.hasPrefix("sending-k-") else { return nil }
        return lab.rowFrame(String(id.dropFirst("sending-k-".count)))
    }

    private var decelerates: Bool { list.isDecelerating }

    /// A commit or a frame.
    private func look(_ frame: LabFrame) {
        commits += 1
        if Self.tells {
            trace.append(
                "      \(Int(frame.offset)) dist \(Int(frame.dist))\(frame.gliding ? " gliding" : "") \(lab.controller.reader.mode) \(place)"
            )
        }
        if let said = LabRefusals.said { breaks("refused", said) }
        if commits > 2_000 { breaks("endless", "updates without end") }
        if !frame.overlaps.isEmpty { breaks("overlap", "rows over one another: \(frame.overlaps)") }
        if sinceSlide > 30 {
            let cells = list.visibleCells.compactMap { $0 as? ChatRowCell }.filter { !$0.isHidden }
            for id in frame.missing {
                let top = lab.rowFrame(id)?.minY ?? 0
                guard let there = cells.first(where: { abs($0.frame.minY - top) < 1 })?.rowView.currentRowId else {
                    breaks("missing", "nothing where \(id) is")
                    continue
                }
                // A message on its way looks the same as the stored one. Known: a cell just off the screen keeps the row
                // it had when another takes that place, and shows it.
                if there != "sending-k-\(id)", Self.checksKnown { breaks("stale", "\(there) shows where \(id) is") }
            }
        }
        let blank = frame.blank.filter { !$0.hasPrefix("sending-") }
        // Texts are drawn on other threads: when, and so what this finds, differs from run to run.
        if Self.checksDrawing, drawn, !blank.isEmpty { breaks("blank", "no text yet in \(blank)") }
        if place == .moving, !decelerates, !hand.isDown { place = .either }

        defer { before = frame }
        // On its way back from past the end it goes on from there, wherever the end is now.
        let comesBack = before.map { $0.dist < -0.01 && frame.offset <= $0.offset + ChatLab.pixel } ?? false
        // A glide takes it back all the way, also when a commit puts it at the end for a moment.
        if comesBack || frame.gliding, before.map({ $0.dist < -0.01 }) ?? false {
            backFrom = max(backFrom, -(before?.dist ?? 0))
        } else if !frame.gliding {
            backFrom = 0
        }
        let past = pulledPast
        pulledPast = max(0, hand.isDown || decelerates ? -frame.dist : min(pulledPast, -frame.dist))
        switch place {
        case .moving, .going, .anywhere: break
        case .following(let loose):
            if frame.gliding {
                if !comesBack, frame.dist < -max(past, backFrom) - ChatLab.pixel, sinceSlide > 60 {
                    breaks("past", "\(-frame.dist)pt past the end")
                }
            } else if abs(frame.dist) > (loose ? 24 : ChatLab.pixel) {
                breaks("bottom", "following, but \(frame.dist)pt from the bottom")
            }
        case .reading, .either:
            // Opened or closed near the end: the next commit follows it.
            if opened, abs(frame.dist) <= ChatLab.pixel { break }
            if !frame.gliding, !comesBack, sinceSlide > 30, frame.dist < -past - ChatLab.pixel {
                breaks("past", "nothing for \(-frame.dist)pt below the last message")
            }
            if place == .either, abs(frame.dist) <= ChatLab.pixel { break }
            // Pulled past the top it comes back first.
            if frame.offset < minY - 0.01 {
                held = []
                break
            }
            if !frame.gliding, turning == nil, frame.dist >= -ChatLab.pixel, let moved = movedBy() {
                breaks("held", moved)
            }
        }
    }

    /// What moved of what is read, if it did. Where the list ends it cannot stay: then they read on from there.
    private func movedBy() -> String? {
        while let first = held.first {
            guard let frame = row(first.id) else {
                held.removeFirst()
                continue
            }
            let places = [frame.minY - first.top] + (first.end.map { [frame.maxY - $0] } ?? [])
            guard let place = places.first(where: { abs(offset - clamped($0)) <= ChatLab.pixel }) else {
                // Known: what stays is lost when it is a message on its way that becomes the stored one.
                if lab.rowFrame(first.id) == nil, !Self.checksKnown {
                    held = rowsRead()
                    return nil
                }
                // Known: with no row that begins below the bars, a row wholly behind them is what stays.
                if first.end != nil, first.hasRowBehindBars, !Self.checksKnown {
                    held = rowsRead()
                    return nil
                }
                return "\(first.id) was at \(first.top), is at \(frame.minY - offset) (dist \(lab.dist))"
            }
            let cutSince = !chosen && first.end == nil && first.top < open.lowerBound
            if cutSince || abs(clamped(place) - place) > ChatLab.pixel { held = rowsRead() }
            return nil
        }
        held = rowsRead()
        return nil
    }

    // MARK: Acting

    /// The finger or the fling let go of the list here.
    private func standsHere() {
        place = lab.dist <= 24 ? .following(loose: true) : .reading
        held = rowsRead()
    }

    private func flingEnded() {
        if place == .moving, !hand.isDown { standsHere() }
    }

    /// The finger comes off the list.
    private func letGo() {
        guard hand.isDown else { return }
        // Past an edge the list goes back by itself first.
        if offset >= minY - 0.5, lab.dist >= -0.5 { standsHere() }
        hand.letGo()
        if decelerates { place = .moving }
    }

    /// A tap on a list that flings stops it.
    private func catchFling() {
        letGo()
        guard decelerates else { return }
        hand.drag(by: 0)
        letGo()
        runOut()
    }

    /// What is past an edge goes back.
    private func runOut() {
        for _ in 0..<600 where decelerates { hand.coast() }
        if decelerates { breaks("rest", "a fling without end") }
    }

    private func drag(by dy: Int, speed: Int = 0) {
        letGo()
        place = .moving
        opened = false
        drawn = false
        // Where a drag from before the new width takes them says nothing about what they read then.
        if turning != nil { turning = [] }
        hand.drag(by: CGFloat(dy), speed: CGFloat(speed))
        pulledPast = max(0, -lab.dist)
    }

    func perform(_ act: ReaderAct) {
        guard broken == nil else { return }
        // What shows is what there is once the moment is over (`pass`).
        lab.stopRecording()
        defer { lab.resumeRecording() }
        // Something else comes in before what was opened is there: where they stand after is not said.
        if opened { settleOpened(sure: false) }
        switch act {
        case .drag(let dy):
            drag(by: dy)
            letGo()
        case .fling(let dy, let speed):
            drag(by: dy, speed: speed)
            place = .moving
            hand.letGo()
            if !decelerates, place == .moving { standsHere() }
        case .press(let dy):
            drag(by: dy)
        case .lift:
            letGo()
        case .bottomButton:
            letGo()
            if lab.vm.anchorHasNewer {
                lab.vm.clearAnchorMode()
                awaitsLatest = true
            }
            goToBottom { lab.controller.scrollToBottom() }
        case .send:
            letGo()
            // Only a message sent while nothing runs: one sent into a turn waits elsewhere.
            if host.turn != nil { host.finish(lab) }
            if lab.vm.anchorHasNewer {
                lab.vm.clearAnchorMode()
                awaitsLatest = true
            }
            let turn = host.begin(lab)
            // As the composer does it (`ChatLab.send`): the message, the keyboard going down, the bottom.
            goToBottom {
                lab.vm.addSending(key: "k-\(turn.user.id)", text: turn.user.text, files: [])
                if keyboardUp {
                    slid()
                    keyboardUp = false
                    cover(before: list.contentInset) { lab.setBottomInset(90) }
                }
                lab.controller.scrollToBottom()
            }
        case .goTo(let place):
            letGo()
            goTo(host.stored[(host.stored.count - 1) * place / 1000].seq)
        case .tap(let n):
            catchFling()
            tap(n)
        case .keyboard:
            letGo()
            // Turned on its side, a phone has no room for messages over it.
            guard !landscape else { break }
            moveKeyboard()
        case .window(let n):
            letGo()
            resize(n)
        case .stream(let count):
            host.play(count, lab)
        case .wholeTurn:
            host.finish(lab)
        case .olderPage:
            guard let first = lab.vm.earliestSeq, first > 1 else { break }
            lab.vm.prependHistory(host.page(before: first))
        case .pictureLoads(let n):
            let shown = lab.controller.rows.flatMap { row in
                (lab.controller.displayed[row.id]?.nodes ?? []).compactMap { node -> ChatImageSource? in
                    if case .image(_, let image) = node { image.source } else { nil }
                }
            }
            guard !shown.isEmpty else { break }
            let sizes = [CGSize(width: 800, height: 1200), CGSize(width: 1600, height: 400)]
            lab.controller.imageLoaded(sizes[n % 2], for: shown[shown.count - 1 - n % shown.count])
        }
        trace.append(
            "\(act): \(place) at \(Int(offset)), \(Int(lab.dist)) from the bottom, \(lab.controller.rows.count) rows")
    }

    private func moveKeyboard() {
        keyboardUp.toggle()
        slid()
        cover(before: list.contentInset) { lab.setBottomInset(keyboardUp ? 390 : 90) }
    }

    private func slid() { sinceSlide = 0 }

    private func goToBottom(_ go: () -> Void) {
        opened = false
        pulledPast = max(0, -lab.dist)
        if awaitsLatest {
            // The older part stays as it is until the latest messages are here (I15).
            if place == .moving, !decelerates { standsHere() }
            switch place {
            case .going, .following, .either: place = .anywhere
            default: break
            }
            if place != .moving, place != .anywhere { place = .reading }
            if held.isEmpty { held = rowsRead() }
        } else {
            place = .following(loose: false)
        }
        go()
    }

    private func goTo(_ seq: Int) {
        let loaded = lab.vm.covers(seq)
        if !loaded {
            let index = host.stored.firstIndex { $0.seq == seq } ?? 0
            let part = host.stored[max(0, index - 35)..<min(host.stored.count, index + 36)]
            lab.vm.applyAnchorWindow(
                HistoryAroundResponse(
                    conversation: lab.vm.id, epoch: 1, entries: Array(part), total: host.stored.count,
                    hasOlder: part.startIndex > 0, hasNewer: part.endIndex < host.stored.count, info: nil))
        }
        guard let id = lab.vm.displayItemId(containingSeq: seq) else { return }
        // Known: told to go there before the list hears of the new part, it goes to what it has of the row now, and
        // stays at the end when that is the last one.
        if !loaded, !Self.checksKnown { lab.controller.scheduleUpdate() }
        awaitsLatest = false
        opened = false
        place = .going(id, toEnd: goesToEnd(id, loaded: loaded))
        lab.controller.jumpToRow(id: id)
    }

    /// Whether the way to a row leads to the end of the list.
    private func goesToEnd(_ id: String, loaded: Bool) -> Bool {
        guard loaded else { return !lab.vm.anchorHasNewer }
        guard let row = lab.controller.rows.first(where: { $0.id == id || $0.absorbedIds.contains(id) }),
            let frame = lab.rowFrame(row.id)
        else { return true }
        return frame.minY - open.lowerBound >= lab.maxY - 24
    }

    private func tap(_ n: Int) {
        let targets = lab.controller.rows.flatMap { row -> [(row: String, key: String, y: CGFloat)] in
            guard let frame = lab.rowFrame(row.id), let layout = lab.controller.displayed[row.id] else { return [] }
            return layout.nodes.compactMap { node in
                guard let (rect, key) = node.opens else { return nil }
                return (row.id, key, frame.minY - offset + rect.midY)
            }
        }.filter { open.contains($0.y) }
        guard !targets.isEmpty else { return }
        let target = targets[n % targets.count]
        let folds = target.key.hasPrefix("user:") && lab.controller.expanded.contains(target.key)
        let top = lab.top(of: target.row) ?? 0
        held = [Held(id: target.row, top: top)]
        chosen = true
        // Folded from its end, its top comes back on screen.
        place = folds && top < open.lowerBound ? .going(target.row, toEnd: false) : .reading
        opened = place == .reading
        lab.controller.perform(.toggle(target.key), rowId: target.row)
    }

    /// What was opened or closed is in: they are where they see the list.
    private func settleOpened(sure: Bool) {
        opened = false
        guard place == .reading else { return }
        if sure {
            place = lab.dist <= 24 ? .following(loose: true) : .reading
        } else {
            place = .either
        }
    }

    /// The bars, the composer or the keyboard change: what is read moves clear of them, as far as they moved.
    private func cover(before: UIEdgeInsets, _ change: () -> Void) {
        if held.isEmpty { held = rowsRead() }
        let was = offset
        change()
        if case .going = place { place = .anywhere }
        if case .following = place { place = .following(loose: false) }
        let by = list.contentInset.bottom - before.bottom - (list.contentInset.top - before.top)
        held = held.map {
            Held(id: $0.id, top: $0.top - by, end: $0.end.map { $0 - by }, hasRowBehindBars: $0.hasRowBehindBars)
        }
        // Known: read less than the keyboard's height above the end, the list jumps as it goes down.
        if by < 0, was > lab.maxY + ChatLab.pixel, !Self.checksKnown { held = rowsRead() }
    }

    private func resize(_ n: Int) {
        let sizes = [(393, 852), (852, 393), (393, 600), (320, 852)]
        let size = CGSize(width: sizes[n].0, height: sizes[n].1)
        guard size != lab.window.frame.size else { return }
        let turns = size.width != lab.window.frame.width
        if keyboardUp { moveKeyboard() }
        let read = Set(rowsRead().map(\.id))
        landscape = size.width > size.height
        slid()
        let before = list.contentInset
        cover(before: before) { lab.resize(size, top: landscape ? 60 : 100) }
        if turns { turning = place == .moving ? [] : read }
    }

    // MARK: Time

    /// Frames go by, the host's answer among them.
    func pass(_ frames: Int) async {
        lab.sampleIfRecording()
        await settle()
        trace.append(
            "    in: \(place) at \(Int(offset)), \(Int(lab.dist)) from the bottom, \(lab.controller.rows.count) rows")
        for _ in 0..<frames where broken == nil {
            sinceSlide += 1
            commits = 0
            hand.coast()
            lab.nextFrame()
            await settle()
        }
        guard awaitsLatest, broken == nil else { return }
        awaitsLatest = false
        host.finish(lab)
        // A fling from before goes on a little in what came.
        place = decelerates ? .anywhere : .following(loose: false)
        lab.vm.applySnapshot(ChatLab.snapshot(name, host.latest(turns: 8), total: host.stored.count))
        await settle()
    }

    private var name: String { String(lab.vm.id.dropFirst("lab-".count)) }

    /// What came so far is in the list.
    private func settle() async {
        await lab.settle()
        if !decelerates, !hand.isDown { drawn = true }
        // What came in was followed to the very bottom.
        if case .following(loose: true) = place, list.contentSize.height != height { place = .following(loose: false) }
        height = list.contentSize.height
        if opened { settleOpened(sure: true) }
        chosen = false
        // A fling goes on first, and what is put off until then.
        if let read = turning, !decelerates, !hand.isDown {
            turning = nil
            let now = rowsRead()
            if place == .reading, read.contains(where: { lab.rowFrame($0) != nil }),
                !now.contains(where: { read.contains($0.id) })
            {
                breaks("turned", "read \(read.sorted()), now \(now.map(\.id))")
            }
            held = now
        }
        guard case .going(let target, let toEnd) = place, !lab.controller.scroll.isGliding, !decelerates else { return }
        let id = lab.controller.rows.first { $0.id == target || $0.absorbedIds.contains(target) }?.id ?? target
        guard let frame = row(id) else {
            place = .anywhere
            return
        }
        let top = frame.minY - offset
        if top < open.lowerBound - 1 || top > open.upperBound - 20, !toEnd || lab.dist > 24 {
            breaks("landed", "went to \(id), which is at \(top), not in \(open) (dist \(lab.dist))")
        }
        place = lab.dist <= 24 ? .either : .reading
        held = [Held(id: id, top: top)]
    }

    /// Everything comes to rest.
    func rest() async {
        guard broken == nil else { return }
        letGo()
        await pass(1)
        for _ in 0..<400 where decelerates && broken == nil {
            hand.coast()
            lab.nextFrame()
            await settle()
        }
        await pass(75)
        guard broken == nil else { return }
        if lab.controller.scroll.isGliding { breaks("rest", "still on its way") }
        if offset < minY - ChatLab.pixel || lab.dist < -ChatLab.pixel { breaks("rest", "past an end: \(lab.dist)") }
        if list.numberOfItems(inSection: 0) != lab.controller.rows.count { breaks("rest", "rows UIKit does not have") }
    }
}

extension ChatNode {
    /// What a tap here opens or closes, and where.
    fileprivate var opens: (CGRect, String)? {
        if case .tap(let rect, .toggle(let key), _) = self { (rect, key) } else { nil }
    }
}

// MARK: - The test

extension ChatScrollLabTests {
    private static var played = 0

    private static func play(_ reader: ReaderCase) async throws -> (broken: (String, String)?, trace: [String]) {
        played += 1
        let host = LabHost(pictures: "\(played)")
        let history = host.latest(turns: reader.turns)
        let lab = try ChatLab("reader", history: history, total: host.stored.count)
        defer { lab.close() }
        lab.holdUIKitTime()
        await lab.pass(500)
        let person = LabReader(lab, host)
        LabRefusals.note(lab.cv)
        defer { LabRefusals.stop() }
        var sinceTheirs = 1
        for step in reader.steps where person.broken == nil {
            if step.act.isPersons {
                if sinceTheirs == 0 { await person.pass(1) }
                sinceTheirs = 0
            }
            person.perform(step.act)
            if step.frames > 0 { await person.pass(step.frames) }
            sinceTheirs += step.frames
        }
        await person.rest()
        return (person.broken.map { ($0.rule, $0.what) }, person.trace)
    }

    @Test(
        "Whatever the person does and whatever comes in: what is read stays, the bottom is followed, nothing is empty")
    func anyReader() async throws {
        let profile = Profile(
            name: "lab", maxRuns: 200, targetSteps: 0, maxShrinkTrials: 400, maxShrinkStalls: 120, slowCaseMs: nil)
        do {
            try await checkPropertyAsync(
                ReaderCase.gen, config: PropertyConfig(profile: profile, seed: 209, failureDir: "none")
            ) { cx, reader in
                let (broken, trace) = try await Self.play(reader)
                if let (rule, what) = broken {
                    try cx.fail("\(rule): \(what)\n  " + trace.joined(separator: "\n  "), property: rule)
                }
            }
        } catch let failure as PropertyFailureError {
            Issue.record(Comment(rawValue: "\n" + failure.report.formatted()))
        }
    }
}

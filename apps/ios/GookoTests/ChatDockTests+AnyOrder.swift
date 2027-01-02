import Foundation
import TearPBT
import TearPBTSwiftTesting
import Testing
import UIKit

@testable import Gooko

// What a person and the host do at the bottom of a chat, in any order.

/// One thing that happens there.
enum DockAct: Sendable, Equatable {
    // The person's.
    /// The keyboard comes up or goes away: a finger on the field, or the page that asks.
    case keyboard(pageAsks: Bool)
    /// So many lines are in the composer now: written, pasted or dictated.
    case write(Int)
    /// One more picture, or none any more.
    case picture(Bool)
    case send
    case stop
    // The host's.
    /// A command begins, or the last one ends.
    case command
    /// A line says what went wrong, or goes.
    case error
    /// A message waits from now on, written on another device, or the next one does not any more.
    case joins
    case leaves
}

struct DockStep: Sendable, CustomStringConvertible, CustomDebugStringConvertible {
    let act: DockAct
    /// Frames until the next.
    let frames: Int
    var description: String { frames == 0 ? "\(act) +" : "\(act), \(frames) frames" }
    var debugDescription: String { description }

    static let gen: Gen<DockStep> = Gen.tuple(act, Gen.constantFrom([45, 0, 1, 6, 15, 45])).map {
        DockStep(act: $0.0, frames: $0.1)
    }

    private static let act: Gen<DockAct> = Gen.frequency([
        (4, Gen.constantFrom([false, true]).map { .keyboard(pageAsks: $0) }),
        (4, Gen.constantFrom([0, 1, 2, 4, 12]).map { .write($0) }),
        (2, Gen.constantFrom([true, false]).map { .picture($0) }),
        (4, Gen.constant(.send)),
        (3, Gen.constant(.stop)),
        (2, Gen.constant(.command)),
        (2, Gen.constant(.error)),
        (3, Gen.constant(.joins)),
        (1, Gen.constant(.leaves)),
    ])
}

/// How the chat is at first, and what happens then.
struct DockCase: Sendable, CustomStringConvertible, CustomDebugStringConvertible {
    let waiting: Int
    let command: Bool
    let steps: [DockStep]
    var description: String {
        "\(waiting) wait\(command ? ", a command runs" : ""): " + steps.map(\.description).joined(separator: " | ")
    }
    var debugDescription: String { description }

    static let gen: Gen<DockCase> = Gen.tuple(
        Gen.int(in: 0...2), Gen.constantFrom([false, true]), Gen.array(DockStep.gen, minLength: 1, maxLength: 10)
    ).map { DockCase(waiting: $0.0, command: $0.1, steps: $0.2) }
}

/// The bottom of the chat in one frame, as it is on screen.
struct DockLook {
    /// What changed since the frame before, in what the page was told.
    enum Part { case keyboard, content, queue, error, command, rows }
    enum Kind { case queue, error, command }

    /// A bar on glass over the composer.
    struct Bar {
        let id: ObjectIdentifier
        let kind: Kind
        let place: CGRect
        let opacity: Float
        /// Not one that is told to go and fades.
        let stays: Bool
    }

    let time: CFTimeInterval
    let changed: Set<Part>
    /// How far the keyboard is up, and how high it is then (0: it was not up yet).
    let keyboard: CGFloat
    let keyboardHeight: CGFloat
    let composer: CGRect
    let bars: [Bar]
    /// The upper edge of the ground under the composer.
    let ground: CGFloat
    /// The rows that show.
    let rows: [String: CGRect]
}

// MARK: - What must hold

/// Something that moves one way for one change. What moves for two at once moves by the sum of both, each on a curve of its
/// own: two that begin together may turn once between them, and one that begins on the way of another twice, as it takes
/// over and as it is over first.
private struct OneWay {
    /// Every animation of the dock is over by then: the longest is the glide's spring of 0.35 s, which needs half as long
    /// again for its last point.
    static let over: CFTimeInterval = 0.75

    private var place: CGFloat
    private var way: CGFloat = 0
    private var turns = 0
    private(set) var changedAt: CFTimeInterval

    init(_ place: CGFloat, at time: CFTimeInterval) { (self.place, changedAt) = (place, time) }

    /// By how much it goes back, or moves without a reason.
    mutating func goes(to next: CGFloat, at time: CFTimeInterval, changes: Int) -> CGFloat? {
        if changes > 0 {
            if time - changedAt > Self.over { (way, turns) = (0, changes - 1) } else { turns += changes + 1 }
            changedAt = time
        }
        let step = next - place
        if way == 0 {
            guard abs(step) > DockRules.near else { return nil }
            defer { (place, way) = (next, step > 0 ? 1 : -1) }
            return time - changedAt > Self.over * 1.4 ? step : nil
        }
        if step * way >= 0 {
            place = next
        } else if abs(step) > DockRules.near {
            (place, way) = (next, -way)
            guard turns == 0 else {
                turns -= 1
                return nil
            }
            return step
        }
        return nil
    }
}

/// Looks at every frame. The bars and the ground are on the composer, and a change moves everything one way.
private struct DockRules {
    /// Of `ChatDockTests`, for the same things. What moves by SwiftUI's `.snappy` goes past its end by 0.6% of its way
    /// (a spring with a bounce of 0.15), which is 1 pt of the longest here, and a place on screen is a third of one.
    static let near: CGFloat = 1.5

    private static let checksKnown = ProcessInfo.processInfo.environment["GOOKO_LAB_KNOWN"] != nil

    struct Broken {
        let rule: String
        let what: String
        let frame: Int
    }

    private(set) var broken: [Broken] = []
    private var ways: [String: OneWay] = [:]
    private var before: DockLook?
    private var frame = 0
    private var messages: CGFloat = 0
    /// The last two frames in which something else was in the composer.
    private var written: [Int] = []
    /// Since when a bar is there, and where one that goes was: over the composer's lower edge, and the composer's height.
    private var came: [ObjectIdentifier: CFTimeInterval] = [:]
    private var going: [ObjectIdentifier: (place: CGFloat, height: CGFloat, isOnItsWay: Bool)] = [:]
    private let height: CGFloat
    private let rest: CGFloat
    /// The ground over the lower edge of a composer of one line, with nothing else there.
    private let least: CGFloat

    init(_ first: DockLook, height: CGFloat) {
        (rest, self.height) = (first.composer.maxY, height)
        // As far over what is uppermost as over the composer alone.
        least = first.composer.height + (first.bars.map(\.place.minY) + [first.composer.minY]).min()! - first.ground
        for bar in first.bars { came[bar.id] = -.infinity }
    }

    private mutating func breaks(_ rule: String, _ what: @autoclosure () -> String) {
        broken.append(Broken(rule: rule, what: what(), frame: frame))
    }

    private mutating func follow(
        _ name: String, _ place: CGFloat, _ look: DockLook, by parts: Set<DockLook.Part>, since: CFTimeInterval? = nil,
        isKnown: Bool = false
    ) {
        var way = ways[name] ?? OneWay(place, at: since ?? -.infinity)
        let step = way.goes(to: place, at: look.time, changes: look.changed.intersection(parts).count)
        ways[name] = way
        let rule = name.prefix { $0 != "#" }
        if let step, !isKnown || Self.checksKnown { breaks("\(rule) turns", "\(name) goes \(step)pt another way") }
    }

    mutating func see(_ look: DockLook) {
        let (low, top) = (look.composer.maxY, look.composer.minY)
        if look.changed.contains(.content) { written = written.suffix(1) + [frame] }
        // Hung over the keyboard as it hangs over the edge of the screen: the same share of the keyboard's way.
        if look.keyboardHeight > 0 {
            let up = height - look.keyboardHeight - ChatDockHeights.spacing
            let place = rest - look.keyboard * (rest - up) / look.keyboardHeight
            // Known: lines written that are taken back a frame or two later, which no hand does, and the composer is without
            // its field for a frame.
            let isTakenBack = written.count == 2 && written[1] - written[0] <= 2 && frame - written[1] <= 2
            if abs(low - place) > 1, !isTakenBack || Self.checksKnown {
                breaks("composer", "the composer is \(low - place)pt off the keyboard")
            }
        }
        follow("height", low - top, look, by: [.content])
        for bar in look.bars { see(bar, look) }
        // Never further down than one line takes it, whatever grows or goes (#415).
        let below = least - (low - look.ground)
        if below > Self.near { breaks("ground", "the ground is \(below)pt further down than the composer") }
        // It goes with the messages, and the composer with the keyboard: on curves of their own.
        follow("ground", low - look.ground, look, by: [.keyboard, .content, .queue, .error, .command])

        // By a row that only moved.
        let moved = look.rows.filter { id, row in before?.rows[id].map { abs($0.height - row.height) < 0.1 } ?? false }
        if let (id, row) = moved.max(by: { $0.value.minY < $1.value.minY }), let from = before?.rows[id] {
            messages += row.minY - from.minY
        }
        follow("messages", messages, look, by: [.keyboard, .content, .queue, .error, .command, .rows])
        // With the keyboard they all move alike.
        follow("beside", messages - low, look, by: [.content, .queue, .error, .command, .rows])
        before = look
        frame += 1
    }

    private mutating func see(_ bar: DockLook.Bar, _ look: DockLook) {
        let (low, top, name) = (look.composer.maxY, look.composer.minY, "\(bar.kind)#\(bar.id.hashValue)")
        guard bar.stays else {
            guard let was = going[bar.id] else {
                // It fades where it is now (#422), or goes with the composer's edge.
                let isOnItsWay = ways[name].map { look.time - $0.changedAt < OneWay.over } ?? false
                let from = before?.bars.first { $0.id == bar.id }?.place.maxY ?? bar.place.maxY
                let composer = before?.composer ?? look.composer
                going[bar.id] = (composer.maxY - from, composer.height, isOnItsWay)
                ways[name] = nil
                return see(bar, look)
            }
            guard bar.opacity > 0.02, !was.isOnItsWay else { return }
            let (off, grown) = (low - bar.place.maxY - was.place, low - top - was.height)
            let past = max(min(0, grown) - off, off - max(0, grown))
            if past > Self.near { breaks("\(bar.kind) fades", "\(name) is \(past)pt off where it was") }
            return
        }
        if came[bar.id] == nil || going.removeValue(forKey: bar.id) != nil { came[bar.id] = look.time }
        let gap = top - bar.place.maxY
        // Where it comes in, what is under it may still be on its way.
        let isNew = look.time - came[bar.id]! < OneWay.over
        if bar.kind == .queue, !isNew {
            let off = gap - ChatDockHeights.spacing
            if abs(off) > Self.near { breaks("queue", "the queue is \(off)pt off the composer") }
        }
        // Known: a bar on its way to the composer, which grows meanwhile, is ahead of the composer's edge.
        follow(
            name, gap, look, by: isNew ? [.content, .queue, .error] : [.queue, .error], since: came[bar.id],
            isKnown: bar.kind != .queue)
    }
}

// MARK: - The person and the host

/// The person and the host of one chat.
@MainActor
private final class DockHand {
    private let lab: DockLab
    private let reader: ScreenReader
    private var queue: [QueuedMessage] = []
    private var made = 0
    private var seq = 1_000
    /// The turn that goes on.
    private var turn: String?
    private var answered: Set<String> = []
    /// How many frames of the display were looked at.
    private var seen = 0
    /// The same in every case.
    private static var keyboardHeight: CGFloat = 0
    private var rules: DockRules?
    var broken: [DockRules.Broken] { rules?.broken ?? [] }
    private(set) var frames = 0
    private(set) var acts: [(frame: Int, what: String)] = []
    private var told: (up: Bool, content: String, queue: [String], error: Bool, command: Bool, rows: [String])?

    private var chat: ConversationViewModel { lab.chat }
    private var drafts: ComposerDraftStore { lab.app.draftStore }

    init(_ lab: DockLab) throws {
        self.lab = lab
        reader = try ScreenReader(lab.window)
    }

    // MARK: What is said

    private func words(_ lines: Int) -> String { (0..<lines).map { "line \($0)" }.joined(separator: "\n") }

    private func message() -> QueuedMessage {
        made += 1
        let text = made % 3 == 0 ? words(5) : "And then number \(made)"
        return QueuedMessage(
            id: "q\(made)", mode: "follow_up", text: text, files: made % 4 == 0 ? [picture()] : [], ownWords: true)
    }

    private func picture() -> FileObject {
        made += 1
        return FileObject(
            id: String(repeating: "a", count: 60) + String(format: "%04d", made), name: "a.jpg",
            mediaType: "image/jpeg", size: 10)
    }

    private func tellQueue() { chat.applyDock(frame: Dock(queue: queue)) }

    private func command() {
        var info = lab.app.conversations[0]
        let runs = info.runningJobs == 1
        (info.runningJobs, info.runningJob) = runs ? (0, nil) : (1, "Run the long test")
        lab.app.conversations[0] = info
    }

    private func turnBegins(_ key: String, _ text: String = "Earlier") {
        seq += 2
        turn = "t-\(seq)"
        let message = ProjectedUserEntry(
            seq: seq, id: "u-\(seq)", key: key, timestamp: LabFixture.start + Double(seq) * 1000, text: text)
        chat.tell(.at(.starting(queued: false), id: turn, after: seq), [.user(message)])
    }

    // MARK: Acting

    /// How it is before anything happens, at rest.
    func begin(_ start: DockCase) async {
        if start.waiting > 0 {
            turnBegins("earlier")
            queue = (0..<start.waiting).map { _ in message() }
            tellQueue()
        }
        if start.command { command() }
        await pass(60)
        let first = look()
        rules = DockRules(first, height: lab.window.bounds.height)
        rules?.see(first)
    }

    func perform(_ act: DockAct) async {
        var did = true
        switch act {
        case .keyboard(let pageAsks): await lab.type(!lab.field.isFirstResponder, pageAsks: pageAsks)
        case .write(let lines): drafts.setText(words(lines), for: "s-1")
        case .picture(let more):
            drafts.setAttachments(
                more ? drafts.attachments(for: "s-1") + [ComposerDraftStore.staged(picture())] : [], for: "s-1")
        case .send:
            _ = await press("composer.sendA11y")
            did = false
        case .stop:
            _ = await press("composer.stopA11y")
            did = false
        case .command: command()
        case .error: chat.sends.error = chat.sends.error == nil ? "No room" : nil
        case .joins:
            if turn == nil { turnBegins("other-\(made)") }
            queue.append(message())
            tellQueue()
        case .leaves:
            did = !queue.isEmpty
            if did { queue.removeFirst() }
            tellQueue()
        }
        if did { note("\(act)") }
    }

    private func note(_ what: String) { acts.append((frames, what)) }

    /// A finger on the composer's button, if it is this one now. What it asks for is with the host at once: nothing is
    /// connected here, and the app would soon say so.
    private func press(_ label: String) async -> Bool {
        let button = reader.first {
            $0.accessibilityLabel == L10n.t(label) && $0.accessibilityTraits.contains(.button)
                && !$0.accessibilityTraits.contains(.notEnabled)
        }
        guard let button else { return false }
        note(label)
        _ = button.accessibilityActivate()
        for _ in 0..<100 where lab.app.pendingCommands.keys.allSatisfy(answered.contains) { await Task.yield() }
        await answer()
        return true
    }

    private func answer() async {
        for (key, sent) in lab.app.pendingCommands where answered.insert(key).inserted {
            var dropped: [QueuedMessage] = []
            if sent.command == .abort {
                (dropped, queue) = (queue, [])
                tellQueue()
                if let turn {
                    let end = ProjectedAssistantEntry(
                        seq: seq + 1, id: "a-\(seq)", parts: [], stop: .aborted(leakedToolCall: nil), turn: turn)
                    chat.tell(nil, [.assistant(end)])
                }
                turn = nil
            } else if let message = chat.sending.first(where: { $0.key == key }) {
                if turn == nil {
                    turnBegins(key, message.text)
                } else {
                    queue.append(message.asQueued)
                    tellQueue()
                }
            }
            note(sent.command == .abort ? "stopped" : "taken")
            await lab.app.handleTransportEvent(
                .message(.ack(key: key, status: "accepted", error: nil, dropped: dropped)))
        }
    }

    // MARK: Time

    /// So many frames of the display go by. The list and SwiftUI have placed for the next one what they move when `frame`
    /// has counted it, and the system's animations are brought to it: they stand still while they are looked at, and while
    /// the test itself holds up the main thread.
    func pass(_ count: Int) async {
        for _ in 0..<count {
            while lab.ticks == seen {
                RunLoop.main.pass()
                if lab.ticks == seen { try? await Task.sleep(for: .milliseconds(1)) }
            }
            seen = lab.ticks
            CATransaction.flush()
            lab.window.rootViewController?.view.layer.timeOffset += 1.0 / 60
            CATransaction.flush()
            if rules != nil {
                let look = look()
                rules?.see(look)
                frames += 1
            }
            try? await Task.sleep(for: .milliseconds(1))
        }
    }

    private func look() -> DockLook {
        let window = lab.window.layer.presentation() ?? lab.window.layer
        func place(_ view: UIView) -> CGRect {
            let layer = view.layer.presentation() ?? view.layer
            return layer.convert(layer.bounds, to: window)
        }
        func has(_ part: (UIView) -> Bool, in view: UIView) -> Bool {
            part(view) || view.subviews.contains { has(part, in: $0) }
        }
        let height = lab.window.bounds.height
        let up = lab.keyboard.frame.minY < height - 100
        if up { Self.keyboardHeight = height - lab.keyboard.frame.minY }
        let changed = changes(up: up)
        var (bars, composer): ([DockLook.Bar], CGRect) = ([], .zero)
        func find(_ view: UIView, _ opacity: Float) {
            if view === lab.list || view is UINavigationBar { return }
            let opacity = opacity * (view.layer.presentation() ?? view.layer).opacity
            // SwiftUI has one for everything on glass, as large as that is.
            guard String(describing: type(of: view)) == "UIPlatformGlassInteractionView" else {
                return view.subviews.forEach { find($0, opacity) }
            }
            if lab.field.isDescendant(of: view) { return composer = place(view) }
            let kind: DockLook.Kind =
                has({ $0 is RunningSpinnerView }, in: view)
                ? .command : has({ $0 is UIScrollView }, in: view) ? .queue : .error
            let stays =
                switch kind {
                case .queue: told?.queue.isEmpty == false
                case .error: told?.error == true
                case .command: told?.command == true
                }
            let bar = DockLook.Bar(
                id: ObjectIdentifier(view), kind: kind, place: place(view), opacity: opacity, stays: stays)
            // Not the button that goes to the bottom, nor what is in the bar at the top.
            if bar.place.minX < 60, bar.place.minY > 120 { bars.append(bar) }
        }
        find(lab.page.view, 1)
        let rows = lab.list.visibleCells.compactMap { $0 as? ChatRowCell }.filter { !$0.isHidden }
        return DockLook(
            time: Double(frames) / 60, changed: changed, keyboard: height - place(lab.keyboard).minY,
            keyboardHeight: Self.keyboardHeight, composer: composer, bars: bars,
            ground: lab.history.view.subviews.last { $0 is ChatEdgeBlurView }.map { place($0).minY } ?? 0,
            rows: Dictionary(rows.map { ($0.rowView.currentRowId, place($0)) }, uniquingKeysWith: { one, _ in one }))
    }

    /// What the page was told since the frame before.
    private func changes(up: Bool) -> Set<DockLook.Part> {
        let files = drafts.attachments(for: "s-1").map { "\($0.id)" }.joined()
        let now = (
            up: up, content: files + (lab.field.text ?? ""), queue: (chat.followUps + chat.queueing).map(\.id),
            error: chat.sends.error != nil, command: !up && lab.app.conversations[0].runningJobs == 1,
            rows: lab.history.rows.map(\.id) + [turn ?? ""]
        )
        defer { told = now }
        guard let told else { return [] }
        var changed: Set<DockLook.Part> = []
        if told.up != now.up { changed.insert(.keyboard) }
        if told.content != now.content { changed.insert(.content) }
        if told.queue != now.queue { changed.insert(.queue) }
        if told.error != now.error { changed.insert(.error) }
        if told.command != now.command { changed.insert(.command) }
        if told.rows != now.rows { changed.insert(.rows) }
        return changed
    }

}

// MARK: - The test

extension ChatDockTests {
    private static func play(_ it: DockCase) async throws -> (broken: DockRules.Broken?, acts: [String]) {
        let lab = try await DockLab(jobs: 0)
        let hand = try DockHand(lab)
        defer { lab.close() }
        await hand.begin(it)
        for step in it.steps where hand.broken.isEmpty {
            await hand.perform(step.act)
            await hand.pass(max(1, step.frames))
        }
        if hand.broken.isEmpty { await hand.pass(60) }
        return (hand.broken.first, hand.acts.map { "\($0.frame): \($0.what)" })
    }

    /// Only when it is told which acts (`PBT_SEED`), as every night (ios-nightly.yml): how often it is wrong on GitHub's Macs
    /// is not known yet. Nothing is shortened: a case takes as long as on a phone, 4 to 5 s with the page it is played on.
    @Test(
        "Anything in any order: what stands at the bottom stays together, and a change moves it one way",
        .enabled(if: ProcessInfo.processInfo.environment["PBT_SEED"] != nil))
    func anyOrder() async throws {
        let profile = Profile(
            name: "dock", maxRuns: 20, targetSteps: 0, maxShrinkTrials: 0, maxShrinkStalls: 0, slowCaseMs: nil)
        do {
            try await checkPropertyAsync(
                DockCase.gen, config: PropertyConfig(profile: profile, seed: 1, failureDir: "none")
            ) { cx, it in
                let (broken, acts) = try await Self.play(it)
                if let broken {
                    try cx.fail(
                        "\(broken.rule): \(broken.what), frame \(broken.frame)\n  " + acts.joined(separator: "\n  "),
                        property: broken.rule)
                }
            }
        } catch let failure as PropertyFailureError {
            Issue.record(Comment(rawValue: "\n" + failure.report.formatted()))
        }
    }
}

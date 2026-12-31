import Testing

@testable import Gooko

/// Every transition of `ChatReader`, and the intent each mode gives an update.
struct ChatReaderTests {
    private func reader(_ mode: ChatReader.Mode) -> ChatReader {
        var reader = ChatReader()
        switch mode {
        case .following: break
        case .reading: reader.scrolled(nearBottom: false)
        case .jumping(let id): reader.jump(to: id)
        }
        #expect(reader.mode == mode)
        return reader
    }

    private static let modes: [ChatReader.Mode] = [.following, .reading, .jumping("e1")]

    @Test("Opens following the bottom")
    func startsFollowing() {
        let reader = ChatReader()
        #expect(reader.mode == .following)
        #expect(reader.sticksToBottom)
        #expect(!reader.waiting)
    }

    @Test("A finger takes over from any mode: following within 24 pt of the bottom, reading further up")
    func scrolledFromAnyMode() {
        for mode in Self.modes {
            var near = reader(mode)
            near.scrolled(nearBottom: true)
            #expect(near.mode == .following, "\(mode)")
            var far = reader(mode)
            far.scrolled(nearBottom: false)
            #expect(far.mode == .reading, "\(mode)")
        }
    }

    @Test("A fling still coasting from before a search jump leaves the jump pending; a finger cancels it")
    func flingKeepsJump() {
        var r = reader(.jumping("e9"))
        r.scrolled(nearBottom: false, byFinger: false)
        #expect(r.jumpTarget == "e9")
        r.scrolled(nearBottom: false, byFinger: true)
        #expect(r.mode == .reading)
        // Coasting moves following and reading as a finger does.
        var f = reader(.following)
        f.dragBegan()
        f.scrolled(nearBottom: false, byFinger: false)
        #expect(f.mode == .reading)
    }

    /// What moves the list without the person: `near` is where that leaves it.
    private enum Unasked: CaseIterable {
        case fling, flingCutOff, atRest, update

        func happen(to reader: inout ChatReader, near: Bool) {
            switch self {
            case .fling: reader.scrolled(nearBottom: near, byFinger: false)
            case .flingCutOff: _ = reader.scrollEnded(nearBottom: near)
            case .atRest: _ = reader.moveEnded()
            case .update:
                _ = reader.intent(topOnly: false, fingerDown: false, moving: false)
                reader.held(nearBottom: near)
                _ = reader.committed()
            }
        }
    }

    @Test("Whatever moves the list without the person, wherever it leaves it, they follow or read on as before")
    func onlyThePersonDecides() {
        // Each way the person comes to follow, to read or to wait for a jump, from a fling that was still going.
        let ways: [(String, (inout ChatReader) -> Void)] = [
            ("scrolled up", { _ = $0.scrollEnded(nearBottom: false) }),
            ("scrolled down", { _ = $0.scrollEnded(nearBottom: true) }),
            ("bottom button", { _ = $0.toBottom() }),
            ("status bar", { $0.toTop(atBottom: false) }),
            ("jump asked", { $0.jump(to: "e9") }),
            ("jump landed", { _ = $0.landed(atBottom: false) }),
            ("jump landed at the bottom", { _ = $0.landed(atBottom: true) }),
        ]
        let events = Unasked.allCases.flatMap { event in [(event, true), (event, false)] }
        for (way, act) in ways {
            for first in events {
                for second in events {
                    for third in events {
                        var r = ChatReader()
                        r.dragBegan()
                        act(&r)
                        let was = r.mode
                        for (event, near) in [first, second, third] { event.happen(to: &r, near: near) }
                        #expect(r.mode == was, "\(way), then \([first, second, third])")
                    }
                }
            }
        }
    }

    @Test("The bottom button and a send follow from any mode (a pending jump is dropped) and let a put-off update in")
    func toBottom() {
        for mode in Self.modes {
            var r = reader(mode)
            let flushed = r.toBottom()
            #expect(r.mode == .following, "\(mode)")
            #expect(r.sticksToBottom)
            #expect(!flushed)
        }
        var r = reader(.reading)
        _ = r.intent(topOnly: false, fingerDown: false, moving: true)
        let flushed = r.toBottom()
        #expect(flushed)
        #expect(!r.waiting)
    }

    @Test("The reader's own scroll ending settles following or reading, but leaves a jump asked meanwhile alone")
    func scrollEnded() {
        for mode in [ChatReader.Mode.following, .reading] {
            for nearBottom in [true, false] {
                var r = reader(mode)
                r.dragBegan()
                _ = r.scrollEnded(nearBottom: nearBottom)
                #expect(r.mode == (nearBottom ? .following : .reading), "\(mode)")
            }
        }
        var r = ChatReader()
        r.dragBegan()
        r.jump(to: "e9")
        _ = r.scrollEnded(nearBottom: true)
        #expect(r.jumpTarget == "e9")
    }

    @Test("A jump waits for its row, then reads there")
    func jump() {
        for mode in Self.modes {
            var r = reader(mode)
            r.jump(to: "e9")
            #expect(r.jumpTarget == "e9")
            #expect(!r.sticksToBottom)
            _ = r.landed(atBottom: false)
            #expect(r.mode == .reading)
            #expect(r.jumpTarget == nil)
            // The newest message: what comes after it is followed.
            _ = r.landed(atBottom: true)
            #expect(r.mode == .following)
        }
    }

    @Test("Following gives the bottom, unless a finger is down")
    func followingIntent() {
        var r = reader(.following)
        let got1 = r.intent(topOnly: false, fingerDown: false, moving: false)
        #expect(got1 == .followBottom)
        let got2 = r.intent(topOnly: true, fingerDown: false, moving: false)
        #expect(got2 == .followBottom)
        let got3 = r.intent(topOnly: false, fingerDown: true, moving: true)
        #expect(got3 == .hold(nil))
    }

    @Test("Reading holds the row read; mid-scroll, a change below waits and one above goes in")
    func readingIntent() {
        var r = reader(.reading)
        let got4 = r.intent(topOnly: false, fingerDown: false, moving: false)
        #expect(got4 == .hold(nil))
        let got5 = r.intent(topOnly: true, fingerDown: true, moving: true)
        #expect(got5 == .hold(nil))
        #expect(!r.waiting)
        let got6 = r.intent(topOnly: false, fingerDown: false, moving: true)
        #expect(got6 == .wait)
        #expect(r.waiting)
        let got7 = r.scrollEnded(nearBottom: false)
        #expect(got7, "the scroll ending lets it in")
        #expect(!r.waiting)
        let again = r.scrollEnded(nearBottom: false)
        #expect(!again, "once")
    }

    @Test("Jumping holds what is on screen (the jump moves it itself)")
    func jumpingIntent() {
        for moving in [false, true] {
            var r = reader(.jumping("e1"))
            let got8 = r.intent(topOnly: false, fingerDown: false, moving: moving)
            #expect(got8 == .hold(nil))
        }
    }

    @Test("A tapped disclosure holds its row through the next update, in every mode, then the reader's intent is back")
    func toggledRowHeldOnce() {
        for mode in Self.modes {
            var r = reader(mode)
            r.toggled(row: "e4", revealTop: false)
            let got12 = r.intent(topOnly: false, fingerDown: false, moving: true)
            #expect(got12 == .hold("e4"), "\(mode)")
            let got13 = r.intent(topOnly: false, fingerDown: false, moving: false)
            #expect(got13 != .hold("e4"), "\(mode)")
            let got14 = r.committed()
            #expect(got14 == nil)
        }
    }

    @Test("A long message collapsed from its end brings its top back once")
    func revealOnce() {
        var r = reader(.reading)
        r.toggled(row: "u3", revealTop: true)
        _ = r.intent(topOnly: false, fingerDown: false, moving: false)
        let got15 = r.committed()
        #expect(got15 == "u3")
        let got16 = r.committed()
        #expect(got16 == nil)
    }

    @Test("After opening or closing something the reader follows or reads by where that left them, but for a jump")
    func heldSettles() {
        for mode in Self.modes {
            for nearBottom in [true, false] {
                var r = reader(mode)
                r.toggled(row: "e4", revealTop: false)
                _ = r.intent(topOnly: false, fingerDown: false, moving: false)
                r.held(nearBottom: nearBottom)
                switch mode {
                case .following, .reading: #expect(r.mode == (nearBottom ? .following : .reading), "\(mode)")
                case .jumping: #expect(r.mode == mode, "\(mode)")
                }
            }
        }
    }

    @Test("A finger resting on the list as the reply grows past the bottom holds it there: they read on")
    func fingerHoldsBack() {
        var r = reader(.following)
        _ = r.intent(topOnly: false, fingerDown: true, moving: false)
        r.held(nearBottom: false)
        #expect(r.mode == .reading)
    }

    @Test("A glide stopped on its way: following no more, unless it was there already")
    func tookOver() {
        var far = reader(.following)
        far.tookOver(nearBottom: false)
        #expect(far.mode == .reading)
        var near = reader(.following)
        near.tookOver(nearBottom: true)
        #expect(near.mode == .following)
    }

    @Test("A commit clears a put-off update")
    func commitClearsWaiting() {
        var r = reader(.reading)
        _ = r.intent(topOnly: false, fingerDown: false, moving: true)
        _ = r.committed()
        #expect(!r.waiting)
    }

    @Test("A menu or a selection holds the page at the bottom too; a closed menu follows on, an ended selection stays")
    func holding() {
        var menu = reader(.following)
        menu.holdBegan()
        #expect(!menu.sticksToBottom)
        let held = menu.intent(topOnly: false, fingerDown: false, moving: false)
        #expect(held == .hold(nil))
        // The reply grew past the bottom meanwhile.
        menu.held(nearBottom: false)
        let catchesUp = menu.holdEnded(nearBottom: false, resume: true)
        #expect(catchesUp)
        let after = menu.intent(topOnly: false, fingerDown: false, moving: false)
        #expect(after == .followBottom)

        var selection = reader(.following)
        selection.holdBegan()
        let selectionGoes = selection.holdEnded(nearBottom: false, resume: false)
        #expect(!selectionGoes)
        #expect(selection.mode == .reading)

        var still = reader(.following)
        still.holdBegan()
        let stillGoes = still.holdEnded(nearBottom: true, resume: false)
        #expect(!stillGoes)
        #expect(still.mode == .following)

        // Reading further up: no reason to go anywhere.
        var up = reader(.reading)
        up.holdBegan()
        let upGoes = up.holdEnded(nearBottom: false, resume: true)
        #expect(!upGoes)
        #expect(up.mode == .reading)
        // The bottom button still goes there.
        var down = reader(.following)
        down.holdBegan()
        _ = down.toBottom()
        #expect(down.sticksToBottom)
    }
}

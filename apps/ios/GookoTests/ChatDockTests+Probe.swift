import Foundation
import QuartzCore
import Testing
import UIKit

@testable import Gooko

extension ChatDockTests {
    @Test(arguments: Waiting.allCases, [false, true]) func probe(_ waiting: Waiting, typing: Bool) async throws {
        let lab = try await DockLab(jobs: 1, isInRealTime: true)
        defer { lab.close() }
        for round in 0..<2 {
            lab.app.draftStore.setText("", for: "s-1")
            lab.app.draftStore.setAttachments([], for: "s-1")
            lab.wait(waiting.messages)
            await lab.rest(typing: typing)
            let start = CACurrentMediaTime()
            var lines = ["PROBE == \(waiting) typing \(typing) round \(round)"]
            await lab.probe(seconds: 8) {
                lab.wait(0)
                lab.app.takeBack(waiting.messages, conversation: "s-1")
                lines.append("PROBE change took \(Int((CACurrentMediaTime() - start) * 1000))ms")
            } each: { at, pass, sleep, frame in
                let line =
                    "queue \(frame.queue.map { "\(Int($0.minY))-\(Int($0.maxY))" } ?? "nil") composer \(Int(frame.card.minY))-\(Int(frame.card.maxY)) bar \(frame.bar.map { "\(Int($0.y))" } ?? "nil") end \(Int(frame.end)) kb \(Int(frame.keyboard))"
                if at - start < 1.5 || pass + sleep > 0.1 || lines.last?.hasSuffix(line) != true {
                    lines.append(
                        "PROBE \(Int((at - start) * 1000))ms pass \(Int(pass * 1000)) sleep \(Int(sleep * 1000)) \(line)"
                    )
                }
            }
            print(lines.joined(separator: "\n"))
        }
    }
}

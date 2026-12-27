import Foundation
import Testing
@testable import Gooko

@Suite("Load failures")
struct LoadFailureTests {
    @Test("A load that was cancelled shows no error; one that failed says why")
    func cancelledLoadIsSilent() async {
        let load = Task { try await Task.sleep(for: .seconds(60)) }
        load.cancel()
        guard case .failure(let cancelled) = await load.result else {
            Issue.record("The cancelled load finished")
            return
        }
        #expect(cancelled.textUnlessCancelled == nil)
        #expect(URLError(.cancelled).textUnlessCancelled == nil)

        let failure = TransportError.requestFailed("The folder is gone")
        #expect(failure.textUnlessCancelled == failure.localizedDescription)
    }

    @Test("Why a change was not made outlasts the load that follows a reconnect, and goes with the next thing done")
    func problemOfAChangeStays() {
        var problem = ScreenProblem()
        problem.loadFailed(TransportError.requestFailed("Offline"))
        problem.loaded()
        #expect(problem.text == nil)

        problem.changeFailed("Not merged")
        problem.loaded()
        #expect(problem.text == "Not merged")
        problem.startOver()
        #expect(problem.text == nil)
    }

    @Test("A full-size image (50 MiB, the server's limit) loads over a 1 Mbps link before its session gives up")
    func largeImageFitsTheTimeout() {
        let session = PinnedSessionPool.session(fingerprint: "AA:BB", profile: .media)
        let seconds = Double(50 * 1024 * 1024 * 8) / 1_000_000
        #expect(session.configuration.timeoutIntervalForResource > seconds)
    }
}

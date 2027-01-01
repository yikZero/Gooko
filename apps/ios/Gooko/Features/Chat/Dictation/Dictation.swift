import AVFoundation
import Observation
import Speech
import SwiftUI
import UIKit

/// Voice input of one composer: writes what is said into it while it is said, with the words and corrections the host
/// knows (`DictationHints`). Apple's recognizer on this device does the work: no sound leaves it. Nothing is ever sent.
@MainActor
@Observable
final class Dictation {
    enum Phase {
        case idle, starting
        /// The system fetches the language's model, once.
        case downloading
        case listening
        /// The microphone is off and the last words are being worked out.
        case finishing
    }

    /// Said over the composer.
    enum Notice: Equatable {
        case microphoneOff
        case problem(String)
        /// The person changed a name that was heard wrong.
        case offer(DictationCorrection)
    }

    private(set) var phase = Phase.idle
    var notice: Notice?

    var isOn: Bool { phase != .idle }

    /// What this wrote last, until it is sent or cleared; empty when there is nothing.
    @ObservationIgnored private var heard = ""
    @ObservationIgnored private var hints = DictationHints()
    /// Of the one under way.
    @ObservationIgnored private var microphone: Microphone?
    @ObservationIgnored private var task: Task<Void, Never>?
    @ObservationIgnored private var silence: Task<Void, Never>?

    typealias FetchHints = @MainActor @Sendable () async -> DictationHints

    /// Writes into `text`, which is empty.
    func start(writing text: Binding<String>, hints fetchHints: @escaping FetchHints) {
        guard !isOn else { return }
        (phase, notice, heard) = (.starting, nil, "")
        let microphone = Microphone()
        self.microphone = microphone
        task = Task {
            do {
                try await listen(to: microphone, writing: text, hints: fetchHints)
            } catch {
                // Once it is over, only when nothing came of it.
                if !Task.isCancelled && !error.isCancellation && (phase != .finishing || heard.isEmpty) {
                    notice = .problem(Self.reason(error))
                }
            }
            await microphone.stop()
            guard self.microphone === microphone else { return }
            UIApplication.shared.isIdleTimerDisabled = false
            end()
        }
    }

    /// Done talking: the last words still come. Before it listens, this calls it off.
    func stop() {
        guard phase == .listening else {
            if phase != .finishing { cancel() }
            return
        }
        phase = .finishing
        Task { [microphone, task] in
            await microphone?.stop()
            // Words that do not come are not waited for: those on screen stay.
            try? await Task.sleep(for: .seconds(4))
            task?.cancel()
        }
    }

    /// Ends at once, with what is written so far.
    func cancel() {
        task?.cancel()
        if phase == .downloading {
            // The download may not stop: it goes on for the next time, without this.
            end()
        } else if isOn {
            phase = .finishing
        }
    }

    /// Forgotten, it would keep the microphone and the screen on: it stops when nothing was said for a while.
    private func waitForWords() {
        silence?.cancel()
        silence = Task {
            try? await Task.sleep(for: .seconds(60))
            if !Task.isCancelled { stop() }
        }
    }

    private func end() {
        silence?.cancel()
        (phase, microphone, task) = (.idle, nil, nil)
    }

    /// Another sound, or another microphone, may have stopped this one.
    func audioChanged() async {
        if phase == .listening, let microphone, await !microphone.isRunning { stop() }
    }

    /// What the composer holds has changed: when not by this, the person writes and dictation gives way.
    func textChanged(to text: String) {
        if isOn && text != heard { cancel() }
        if text.isEmpty { heard = "" }
    }

    /// `text` is being sent: a name in it that was heard wrong is offered as a correction.
    func sent(_ text: String) {
        guard !heard.isEmpty else { return }
        // One it cannot tell is not offered: a common word, once corrected, could not be dictated any more.
        notice = hints.lesson(heard: heard, sent: text, isWord: { EverydayWord.isSaid($0) ?? true }).map(Notice.offer)
        heard = ""
    }

    private func listen(
        to microphone: Microphone, writing text: Binding<String>, hints fetchHints: @escaping FetchHints
    ) async throws {
        async let freshHints = fetchHints()
        guard await AVAudioApplication.requestRecordPermission() else {
            notice = .microphoneOff
            return
        }
        guard let locale = await Self.locale() else {
            notice = .problem(L10n.t("dictation.unavailable"))
            return
        }
        // Not `SpeechTranscriber`, which does not take words to expect.
        let transcriber = DictationTranscriber(locale: locale, preset: .progressiveLongDictation)
        if let download = try await AssetInventory.assetInstallationRequest(supporting: [transcriber]) {
            try Task.checkCancellation()
            phase = .downloading
            try await download.downloadAndInstall()
            try Task.checkCancellation()
            phase = .starting
        }
        // It listens before the words are there: what is said meanwhile waits in the stream.
        let sound = try await microphone.start(for: transcriber)
        try Task.checkCancellation()
        phase = .listening
        UIApplication.shared.isIdleTimerDisabled = true
        waitForWords()

        hints = await freshHints
        let analyzer = SpeechAnalyzer(modules: [transcriber])
        let context = AnalysisContext()
        context.contextualStrings = [.general: hints.words]
        try await analyzer.setContext(context)
        let analysis = Task {
            if let end = try await analyzer.analyzeSequence(sound) {
                try await analyzer.finalizeAndFinish(through: end)
            } else {
                await analyzer.cancelAndFinishNow()
            }
        }
        do {
            try await write(transcriber, into: text)
            try await analysis.value
        } catch {
            analysis.cancel()
            await analyzer.cancelAndFinishNow()
            throw error
        }
    }

    private func write(_ transcriber: DictationTranscriber, into text: Binding<String>) async throws {
        var settled = ""
        for try await result in transcriber.results {
            let said = String(result.text.characters)
            let next = hints.corrected(settled + said)
            if result.isFinal { settled += said }
            try Task.checkCancellation()
            // The person wrote something this moment.
            guard text.wrappedValue == heard else {
                cancel()
                throw CancellationError()
            }
            if phase == .listening { waitForWords() }
            heard = next
            text.wrappedValue = next
        }
        try Task.checkCancellation()
    }

    /// The language the app speaks, as the person writes it, or else the next of theirs that can be recognized.
    private static func locale() async -> Locale? {
        let app = L10n.currentLocale
        let preferred = Locale.preferredLanguages.map(Locale.init(identifier:))
        let same = preferred.filter { $0.language.languageCode == app.language.languageCode }
        for locale in same + [app] + preferred {
            if let supported = await DictationTranscriber.supportedLocale(equivalentTo: locale) { return supported }
        }
        return nil
    }

    private static func reason(_ error: any Error) -> String {
        error is Microphone.Failure
            ? L10n.t("dictation.noMicrophone") : L10n.t("dictation.failed", error.localizedDescription)
    }
}

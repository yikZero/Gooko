@preconcurrency import AVFoundation
import Speech

/// What the microphone hears, as the recognizer takes it. An actor of its own, because starting the audio hardware takes
/// long enough to stop the screen.
actor Microphone {
    enum Failure: Error { case noInput }

    private let engine = AVAudioEngine()
    private var input: AsyncStream<AnalyzerInput>.Continuation?
    private var isActive = false

    var isRunning: Bool { engine.isRunning }

    /// Ends when `stop` is called.
    func start(for transcriber: DictationTranscriber) async throws -> AsyncStream<AnalyzerInput> {
        let wanted = await SpeechAnalyzer.bestAvailableAudioFormat(compatibleWith: [transcriber])
        try Task.checkCancellation()
        let session = AVAudioSession.sharedInstance()
        try session.setCategory(.record, mode: .default)
        try? session.setAllowHapticsAndSystemSoundsDuringRecording(true)
        isActive = true
        // A call has it, and keeps it.
        do { try session.setActive(true) } catch { throw Failure.noInput }
        // Read after that: before, it is not what the hardware will give.
        let given = engine.inputNode.outputFormat(forBus: 0)
        // A format without a rate (no microphone to be had, as in a call) would crash the tap.
        guard let wanted, given.sampleRate > 0, let converter = BufferConverter(from: given, to: wanted) else {
            throw Failure.noInput
        }
        let (stream, continuation) = AsyncStream.makeStream(of: AnalyzerInput.self)
        input = continuation
        Self.tap(engine.inputNode, given, converter, continuation)
        engine.prepare()
        try engine.start()
        return stream
    }

    func stop() {
        if let input {
            engine.inputNode.removeTap(onBus: 0)
            engine.stop()
            input.finish()
        }
        input = nil
        let session = AVAudioSession.sharedInstance()
        // A video that has started meanwhile keeps its sound.
        if isActive && session.category == .record {
            try? session.setActive(false, options: .notifyOthersOnDeactivation)
        }
        isActive = false
    }

    /// Outside the actor: a closure made in it would trap when the audio thread calls it.
    private static func tap(
        _ node: AVAudioInputNode, _ format: AVAudioFormat, _ converter: BufferConverter,
        _ input: AsyncStream<AnalyzerInput>.Continuation
    ) {
        node.installTap(onBus: 0, bufferSize: 4096, format: format) { buffer, _ in
            if let converted = converter.convert(buffer) { input.yield(AnalyzerInput(buffer: converted)) }
        }
    }
}

/// Only ever used by the audio thread that calls the tap.
private final class BufferConverter: @unchecked Sendable {
    private let converter: AVAudioConverter

    init?(from given: AVAudioFormat, to wanted: AVAudioFormat) {
        guard let converter = AVAudioConverter(from: given, to: wanted) else { return nil }
        // Else the first samples of each buffer are filled in, and the sound drifts behind.
        converter.primeMethod = .none
        self.converter = converter
    }

    func convert(_ buffer: AVAudioPCMBuffer) -> AVAudioPCMBuffer? {
        let ratio = converter.outputFormat.sampleRate / converter.inputFormat.sampleRate
        let capacity = AVAudioFrameCount((Double(buffer.frameLength) * ratio).rounded(.up))
        guard capacity > 0, let output = AVAudioPCMBuffer(pcmFormat: converter.outputFormat, frameCapacity: capacity)
        else { return nil }
        nonisolated(unsafe) var next: AVAudioPCMBuffer? = buffer
        let status = converter.convert(to: output, error: nil) { _, status in
            defer { next = nil }
            status.pointee = next == nil ? .noDataNow : .haveData
            return next
        }
        return status == .error || output.frameLength == 0 ? nil : output
    }
}

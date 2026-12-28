import Foundation

/// What the host keeps for dictation (`src/dictation`): the words to expect and the person's corrections.
extension AppState {
    /// What dictation is told before it listens. It does not wait long for the host: offline, or when the answer is slow,
    /// the last one stands in.
    func dictationHints(for conversationId: String) async -> DictationHints {
        let url = homeCacheURL(for: pairing).map(Self.dictationCacheURL)
        do {
            let hints = try await fetch(
                DictationHints.self, method: .dictationGet, params: ["conversationId": .string(conversationId)],
                timeout: .seconds(1))
            if let url {
                enqueueHomeCacheIO {
                    guard let data = try? JSONEncoder().encode(hints) else { return }
                    try? data.write(to: url, options: [.atomic, .completeFileProtectionUntilFirstUserAuthentication])
                }
            }
            return hints
        } catch {
            guard let url, let data = try? Data(contentsOf: url) else { return DictationHints() }
            return (try? JSONDecoder().decode(DictationHints.self, from: data)) ?? DictationHints()
        }
    }

    /// Beside the home list of the same pairing.
    nonisolated static func dictationCacheURL(beside homeCache: URL) -> URL {
        homeCache.appendingPathExtension("dictation")
    }

    private struct Corrections: Decodable, Sendable {
        let corrections: [DictationCorrection]
    }

    func dictationCorrections() async throws -> [DictationCorrection] {
        try await fetch(Corrections.self, method: .dictationGet).corrections
    }

    @discardableResult
    func saveDictationCorrection(_ correction: DictationCorrection) async throws -> [DictationCorrection] {
        try await fetch(
            Corrections.self, method: .dictationCorrectionsSave,
            params: ["heard": .string(correction.heard), "meant": .string(correction.meant)]
        ).corrections
    }

    func deleteDictationCorrection(_ correction: DictationCorrection) async throws -> [DictationCorrection] {
        try await fetch(
            Corrections.self, method: .dictationCorrectionsDelete, params: ["heard": .string(correction.heard)]
        ).corrections
    }
}

import Foundation
import Observation

/// What one settings page shows of the host's settings.
protocol HostSettings: Sendable {
    associatedtype Change: HostSettingsChange
    init()
    /// Takes over what a `settings.get` or `settings.update` answered; what the answer does not name stays.
    mutating func read(_ answer: JSONValue)
}

/// One control of a settings page, sent alone.
protocol HostSettingsChange: Sendable {
    /// The change as `settings.update` takes it. The page reads it like an answer until the host has given its own.
    var params: [String: JSONValue] { get }
}

/// A page's settings as the host has them, with what was just picked on top. Changes are saved one at a time, in the order
/// they were made; one that fails is taken back alone.
@MainActor
@Observable
final class HostSettingsModel<Settings: HostSettings> {
    typealias Request = @MainActor (RpcMethod, [String: JSONValue]) async throws -> JSONValue?

    private var saved = Settings()
    private var picked: [(id: UUID, change: Settings.Change)] = []
    /// Counts the saves the host answered: what was asked for before one of them is older than its answer.
    @ObservationIgnored private var answered = 0
    @ObservationIgnored private var saving: Task<Error?, Never>?

    var shown: Settings {
        picked.reduce(into: saved) { $0.read(.object($1.change.params)) }
    }

    /// Everything the host answered to `settings.get`, for what else the page needs of it.
    func load(_ request: Request) async throws -> JSONValue? {
        let before = answered
        let answer = try await request(.settingsGet, [:])
        if let answer, answered == before { saved.read(answer) }
        return answer
    }

    /// Shows `change` at once and saves it after those before it. The task's value is why it could not be saved.
    @discardableResult
    func save(
        _ change: Settings.Change, animate: @escaping @MainActor (() -> Void) -> Void = { $0() },
        _ request: @escaping Request
    ) -> Task<Error?, Never> {
        let id = UUID()
        animate { picked.append((id, change)) }
        let previous = saving
        let task = Task { () -> Error? in
            _ = await previous?.value
            do {
                let answer = try await request(.settingsUpdate, change.params)
                answered += 1
                animate {
                    saved.read(answer ?? .object(change.params))
                    picked.removeAll { $0.id == id }
                }
                return nil
            } catch {
                animate { picked.removeAll { $0.id == id } }
                return error
            }
        }
        saving = task
        return task
    }
}

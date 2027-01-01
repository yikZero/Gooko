import Foundation

public struct ConversationCursor: Sendable, Equatable {
    public let epoch: Int
    public var seq: Int

    public init(epoch: Int, seq: Int) {
        self.epoch = epoch
        self.seq = seq
    }
}

public struct ConversationViewState: Sendable, Equatable {
    public var loaded: Bool
    public var epoch: Int?
    public var mediaRev: Int?
    public var entries: [ProjectedEntry]
    public var total: Int
    public var state: ConversationState
    /// The turn that goes on, as the server sent it (`LiveTurn` reads it), and what is docked over the composer.
    public var turn: JSONValue?
    public var dock: Dock?
    public var unsent: [QueuedMessage]
    public var loadingHistory: Bool

    public init(
        loaded: Bool,
        epoch: Int?,
        mediaRev: Int? = nil,
        entries: [ProjectedEntry],
        total: Int,
        state: ConversationState = .idle,
        turn: JSONValue? = nil,
        dock: Dock? = nil,
        unsent: [QueuedMessage] = [],
        loadingHistory: Bool = false
    ) {
        self.loaded = loaded
        self.epoch = epoch
        self.mediaRev = mediaRev
        self.entries = entries
        self.total = total
        self.state = state
        self.turn = turn
        self.dock = dock
        self.unsent = unsent
        self.loadingHistory = loadingHistory
    }

    public static let empty = ConversationViewState(loaded: false, epoch: nil, entries: [], total: 0)
}

/// Pure, deterministic reducer mirroring `apps/desktop/src/client.ts`.
public enum ConversationReducer {
    public static func applySnapshot(_ payload: SnapshotPayload) -> ConversationViewState {
        ConversationViewState(
            loaded: true,
            epoch: payload.epoch,
            mediaRev: payload.mediaRev,
            entries: payload.entries,
            total: payload.total,
            state: payload.state,
            turn: payload.turn,
            dock: payload.dock,
            unsent: payload.unsent ?? [],
            loadingHistory: false
        )
    }

    /// Applies a snapshot while keeping older history the client already paged in when epoch matches and ranges overlap.
    public static func applySnapshot(_ payload: SnapshotPayload, preserving previous: ConversationViewState)
        -> ConversationViewState
    {
        var next = applySnapshot(payload)
        guard previous.loaded,
            previous.epoch == nil || previous.epoch == payload.epoch,
            previous.mediaRev == nil || payload.mediaRev == nil || previous.mediaRev == payload.mediaRev,
            let firstSeq = payload.entries.first?.seq,
            previous.entries.contains(where: { $0.seq == firstSeq })
        else { return next }
        let older = previous.entries.prefix { $0.seq < firstSeq }
        if !older.isEmpty {
            next.entries = Array(older) + next.entries
        }
        return next
    }

    /// One frame of the turn: what was stored of it, and what changed in it. Both show in the same moment.
    /// `showsOlder`: an older part of the conversation is on screen, and what is stored now is not of it.
    public static func applyTurn(
        _ change: TurnChange, to view: ConversationViewState, showsOlder: Bool = false
    ) throws -> ConversationViewState {
        var next = view
        if let ops = change.ops {
            let turn = try JSONDelta.apply(ops, to: view.turn ?? .null)
            next.turn = turn == .null ? nil : turn
        }
        for entry in change.entries ?? [] {
            // A snapshot taken between storing and telling has it already.
            if let index = next.entries.lastIndex(where: { $0.seq == entry.seq }) {
                next.entries[index] = entry
            } else {
                next.total += 1
                if !showsOlder { next.entries.append(entry) }
            }
        }
        return next
    }

    /// Replaces an already-loaded entry in place (e.g. after background media ingestion emits `entry_updated`).
    /// Never appends and never increments `total`.
    public static func applyEntryUpdate(
        _ entry: ProjectedEntry, mediaRev: Int, to view: ConversationViewState
    ) -> ConversationViewState {
        var next = view
        next.mediaRev = mediaRev
        if let existingIndex = next.entries.firstIndex(where: { $0.seq == entry.seq }) {
            next.entries[existingIndex] = entry
        }
        return next
    }

    public static func prependHistory(_ historyEntries: [ProjectedEntry], to view: ConversationViewState)
        -> ConversationViewState
    {
        var next = view
        let known = Set(next.entries.map(\.seq))
        let fresh = historyEntries.filter { !known.contains($0.seq) }
        next.entries = fresh + next.entries
        next.loadingHistory = false
        return next
    }

    /// Entry seqs are contiguous per conversation, so a history page joins the window only if it ends right before it.
    public static func historyJoins(_ page: [ProjectedEntry], earliestSeq: Int?) -> Bool {
        guard let last = page.last?.seq, let earliestSeq else { return false }
        return last + 1 == earliestSeq
    }

    public static func requiresResubscribe(cursor: ConversationCursor?, epoch: Int, seq: Int) -> Bool {
        guard let cursor else { return true }
        return cursor.epoch != epoch || cursor.seq + 1 != seq
    }
}

/// A message that is with its person again: no device has it yet, and the chat shows it as unsent, or one took it back or
/// let go of it.
public enum GivenBack: String, Decodable, Sendable { case unsent, taken }

public enum CommandAckResult: Sendable, Equatable {
    case accepted
    case duplicate
    /// It had arrived before, and is with its person again since: a Stop or another device took it out.
    case givenBack(GivenBack)
    /// The host refused it (its key is spent: a retry needs a new one).
    case failed(String)
    /// It never left the phone (offline, the socket refused the write): retrying with the same key is safe.
    case notSent(String)
    /// It may or may not have run (no acknowledgement): retry with the same key so the host runs it at most once.
    case unknown(String)

    /// What to tell the person: why the host does not have it, or may not. Nil once it does.
    var failure: String? {
        switch self {
        case .accepted, .duplicate, .givenBack: nil
        case .failed(let reason), .notSent(let reason), .unknown(let reason): reason
        }
    }

    var givenBack: GivenBack? {
        if case .givenBack(let how) = self { how } else { nil }
    }
}

import Observation

/// Has the views that read a draft drawn again when that one changes. Each draft counts for itself: a key typed in one
/// chat, or a step of an upload, draws no other chat and no list.
@MainActor
final class DraftChanges {
    @Observable
    final class Count {
        fileprivate(set) var value = 0
    }

    private var counts: [String: Count] = [:]

    private func count(of key: String) -> Count {
        if let known = counts[key] { return known }
        let new = Count()
        counts[key] = new
        return new
    }

    /// Called where a draft is read: the view that is being drawn follows it from then on.
    func follow(_ key: String) { _ = count(of: key).value }

    func changed(_ key: String) { count(of: key).value &+= 1 }

    func changedAll() {
        for count in counts.values { count.value &+= 1 }
    }
}

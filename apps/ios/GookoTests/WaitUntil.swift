import Testing

/// Waits until `holds`: for what must happen, in place of a sleep that guesses how long it takes. The limit only
/// decides how long a broken test hangs before it says so here.
@MainActor
func waitUntil(sourceLocation: SourceLocation = #_sourceLocation, _ holds: @MainActor () async -> Bool) async {
    let end = ContinuousClock.now + .seconds(60)
    while await !holds() {
        if ContinuousClock.now > end {
            Issue.record("what the test waits for did not happen", sourceLocation: sourceLocation)
            return
        }
        try? await Task.sleep(for: .milliseconds(10))
    }
}

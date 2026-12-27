import Foundation

/// Which addresses of the host are kept with the pairing, as the desktop app does (`addressesToKeep` in
/// `apps/desktop/electron/transport.ts`): `test/fixtures/host-addresses.json` holds the cases both run.
extension StoredPairing {
    /// The list is saved, and a host that changes address must not grow it forever.
    private static let maxAddresses = 16

    /// An address a home or office network lends (RFC 1918, or an IPv6 one of a local network): the host gets another
    /// one on the next network.
    private static let lent = #"^wss://(?:\[f[cde]|(?:10|192\.168|172\.(?:1[6-9]|2\d|3[01]))(?:\.\d+)+(?::|$))"#

    /// With the addresses `host` announces, its LAN ones at `port`. Over the limit, what goes is what was learned
    /// first: lent addresses, then others; never the working or an announced one before those.
    func learning(from host: HostInfo, port: Int) -> StoredPairing {
        let announced = PairingLinkParser.deduplicatedValidURLs(
            host.publicUrls + host.lanAddresses.compactMap { PairingLinkParser.formatServerURL(host: $0, port: port) })
        guard !announced.isEmpty else { return self }
        let all = PairingLinkParser.deduplicatedValidURLs(orderedURLs + announced)
        let old = all.dropFirst().filter { !announced.contains($0) }
        let isLent = { (url: String) in url.range(of: Self.lent, options: .regularExpression) != nil }
        let goes = (old.filter(isLent) + old.filter { !isLent($0) }).prefix(max(0, all.count - Self.maxAddresses))
        var learned = self
        learned.urls = Array(all.filter { !goes.contains($0) }.prefix(Self.maxAddresses))
        return learned
    }
}

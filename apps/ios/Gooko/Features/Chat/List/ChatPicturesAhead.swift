import UIKit

/// Loads the pictures the reader comes to next, so that they are there when they come on screen. It goes by a picture's
/// source, not by its row: older messages that come in above change nothing. What is far away again is given up.
@MainActor
final class ChatPicturesAhead {
    /// At once: the next ones soon, without all processors at work under a fling.
    static let atOnce = 4
    /// No more than this many on screen and near it, the closest first: what a wide picture takes (3 MB) is far within the
    /// cache's limit then, and none pushes out another that is still to be shown.
    static let most = 12

    /// True when the picture is here now.
    private let load: @MainActor (ChatImageNode) async -> Bool
    private let isHere: @MainActor (ChatImageNode) -> Bool
    private(set) var wanted: [ChatImageNode] = []
    /// Of `wanted`, how many are on screen: their cells load them.
    private var shown = 0
    private var running: [String: (id: Int, task: Task<Void, Never>)] = [:]
    /// Not asked for again before they were far away, or the host is back.
    private var failed: Set<String> = []
    private var nextId = 0
    private var last: CGFloat?
    /// Which way the reader goes; from the latest messages, where a conversation opens, that is up.
    private var goingUp = true

    init(
        isHere: @escaping @MainActor (ChatImageNode) -> Bool, load: @escaping @MainActor (ChatImageNode) async -> Bool
    ) {
        self.isHere = isHere
        self.load = load
    }

    isolated deinit { want([]) }

    var isLoading: Bool { !running.isEmpty }

    /// The list is at `y` now. True when the reader goes up, also while they rest on the way. What comes in above them
    /// moves the list too, but not the reader: only where it `scrolled` says which way they go.
    func goesUp(at y: CGFloat, scrolled: Bool) -> Bool {
        if scrolled, let last, y != last { goingUp = y < last }
        last = y
        return goingUp
    }

    /// The pictures near the screen now, the closest first: those on screen (`shown`), then the others.
    func want(_ near: [ChatImageNode], shown: Int = 0) {
        wanted = Array(near.prefix(shown + max(Self.atOnce, Self.most - shown)))
        self.shown = shown
        let keys = Set(wanted.map(\.source.cacheKey))
        for (key, load) in running where !keys.contains(key) {
            load.task.cancel()
            running[key] = nil
        }
        failed.formIntersection(keys)
        fill()
    }

    /// The host is back: what could not be loaded is asked for again.
    func retry() {
        failed.removeAll()
        fill()
    }

    private func fill() {
        for node in wanted.dropFirst(shown) {
            guard running.count < Self.atOnce else { return }
            let key = node.source.cacheKey
            guard running[key] == nil, !failed.contains(key), !isHere(node) else { continue }
            nextId += 1
            let id = nextId
            running[key] = (
                id,
                Task { [weak self, load] in
                    let came = await load(node)
                    // Given up meanwhile, and perhaps asked for anew.
                    guard let self, self.running[key]?.id == id else { return }
                    self.running[key] = nil
                    if !came { self.failed.insert(key) }
                    self.fill()
                }
            )
        }
    }
}

extension ChatHistoryController {
    /// With the list at `y`, loads the pictures from a screen behind the reader to two screens ahead, the closest first. Less far than texts: a
    /// picture takes more memory.
    func loadPicturesAhead(_ y: CGFloat, scrolled: Bool = false) {
        // At the bottom there is nothing further down.
        let goingUp = picturesAhead.goesUp(at: y, scrolled: scrolled) || scroll.isNearBottom
        // Another page covers the chat: once it is back (`viewDidAppear`).
        guard view.window != nil else { return }
        let height = collectionView.bounds.height
        let near = (y - height * (goingUp ? 2 : 1))...(y + height * (goingUp ? 2 : 3))
        let rect = CGRect(
            x: 0, y: near.lowerBound, width: collectionView.bounds.width, height: near.upperBound - near.lowerBound)
        var found: [(away: CGFloat, node: ChatImageNode)] = []
        for attributes in collectionView.collectionViewLayout.layoutAttributesForElements(in: rect) ?? []
        where rows.indices.contains(attributes.indexPath.item) {
            for (frame, node) in displayed[rows[attributes.indexPath.item].id]?.pictures(across: rect.width) ?? [] {
                let (top, bottom) = (attributes.frame.minY + frame.minY, attributes.frame.minY + frame.maxY)
                guard bottom >= near.lowerBound, top <= near.upperBound else { continue }
                let (above, below) = (max(0, y - bottom), max(0, top - y - height))
                // One behind waits for all those the reader comes to.
                let behind = goingUp ? below : above
                found.append((above + below + (behind > 0 ? height * 2 : 0), node))
            }
        }
        found.sort { $0.away < $1.away }
        picturesAhead.want(found.map(\.node), shown: found.count { $0.away == 0 })
    }

    func makePicturesAhead() -> ChatPicturesAhead {
        ChatPicturesAhead(
            isHere: { [appState] node in
                appState.fileCache.cachedImage(for: node.source.thumbCacheKey, maxPixelSize: node.maxPixelSize) != nil
            },
            load: { [weak self, appState] node in
                guard let decoded = await node.load(appState), !Task.isCancelled else { return false }
                self?.imageLoaded(decoded.fullSize, for: node.source)
                return true
            })
    }
}

extension ChatRowLayout {
    /// Its pictures the host has, with their frames in the row; of a strip those that show before it is scrolled.
    fileprivate func pictures(across width: CGFloat) -> [(frame: CGRect, node: ChatImageNode)] {
        nodes.flatMap { node -> [(CGRect, ChatImageNode)] in
            switch node {
            case .image(let frame, let image): [(frame, image)]
            case .imageStrip(let frame, let items, let side):
                items.prefix(Int(width / (side + 8)) + 1).map { (frame, $0) }
            default: []
            }
        }.filter { !$0.1.source.isPending }
    }
}

extension ChatImageNode {
    /// From memory, the phone or the host; nil when it cannot be had now.
    @MainActor
    func load(_ appState: AppState) async -> DecodedImage? {
        let read: @Sendable () async throws -> Data
        var lasting = true
        switch source {
        case .pending: return nil
        case .file(let file): read = { try await appState.readFileData(fileId: file.id, thumb: true) }
        case .fs(let path):
            // The file on the computer may change: no copy of it is kept for good.
            lasting = false
            read = { try await appState.readFsData(path: path) }
        }
        return try? await appState.fileCache.decoded(
            for: source.thumbCacheKey, maxPixelSize: maxPixelSize, topOnly: true, persistOnDisk: lasting
        ) { _ in
            // Offline, it fails at once and is asked for again when the host is back (`observeConnection`).
            guard await MainActor.run(body: { appState.connectionStatus == .connected }) else {
                throw TransportError.disconnected
            }
            return try await read()
        }
    }
}

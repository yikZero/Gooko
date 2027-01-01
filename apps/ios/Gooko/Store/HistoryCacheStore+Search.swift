import Foundation
import SQLite3

extension HistoryCacheStore {
    /// Local offline search across cached entries when the host Mac is unreachable. What it finds and marks is the
    /// server's rule (`SearchMatch`), applied to the text as it was stored, so a change of it needs no new cache.
    public func searchLocal(
        query rawQuery: String,
        conversationId: String? = nil,
        conversationTitles: [String: (title: String, kind: String, project: String?, archived: Bool)] = [:],
        project: String? = nil,
        limit: Int = 25
    ) -> (messages: [SearchMessageHit], totalMessages: Int?) {
        let query = SearchMatch(rawQuery)
        guard !query.terms.isEmpty, limit > 0, let db = openIfNeeded() else { return ([], nil) }

        var predicates: [String] = []
        var bindings: [String] = []
        if let conversationId {
            predicates.append("conversation_id = ?")
            bindings.append(conversationId)
        }
        if let project {
            let ids = conversationTitles.compactMap { key, meta in meta.project == project ? key : nil }
            guard !ids.isEmpty, let encoded = try? encoder.encode(ids) else {
                return ([], conversationId == nil ? nil : 0)
            }
            predicates.append("conversation_id IN (SELECT value FROM json_each(?))")
            bindings.append(String(decoding: encoded, as: UTF8.self))
        }
        // One conversation after the other, each in the order it is kept in: sorting the texts of all of them would hold
        // the whole cache in memory, and a search ends at the newest it was asked for.
        var conversations: [(id: String, epoch: Int64)] = []
        var list: OpaquePointer?
        let filter = predicates.isEmpty ? "" : " WHERE \(predicates.joined(separator: " AND "))"
        let listSQL = "SELECT conversation_id, epoch FROM conversations\(filter) ORDER BY updated_at DESC"
        guard sqlite3_prepare_v2(db, listSQL, -1, &list, nil) == SQLITE_OK, let list else { return ([], nil) }
        defer { sqlite3_finalize(list) }
        for (index, value) in bindings.enumerated() { bindText(list, index: Int32(index + 1), value: value) }
        while sqlite3_step(list) == SQLITE_ROW {
            guard let id = sqlite3_column_text(list, 0) else { continue }
            conversations.append((String(cString: id), sqlite3_column_int64(list, 1)))
        }

        let sql = """
            SELECT seq, entry_id, search_role, search_text, search_ts, search_fold FROM entries
            WHERE conversation_id = ? AND epoch = ? AND search_role != '' AND search_text IS NOT NULL
                AND search_fold IS NOT NULL
            ORDER BY seq DESC
            """
        var stmt: OpaquePointer?
        guard sqlite3_prepare_v2(db, sql, -1, &stmt, nil) == SQLITE_OK, let stmt else { return ([], nil) }
        defer { sqlite3_finalize(stmt) }

        var hits: [SearchMessageHit] = []
        var total = 0
        search: for (id, epoch) in conversations {
            sqlite3_reset(stmt)
            bindText(stmt, index: 1, value: id)
            sqlite3_bind_int64(stmt, 2, epoch)
            while sqlite3_step(stmt) == SQLITE_ROW {
                if Task.isCancelled { return ([], nil) }
                guard let foldPtr = sqlite3_column_text(stmt, 5) else { continue }
                let fold = UnsafeRawBufferPointer(start: foldPtr, count: Int(sqlite3_column_bytes(stmt, 5)))
                guard query.mayMatch(fold: fold), let textPtr = sqlite3_column_text(stmt, 3) else { continue }
                let text = String(cString: textPtr)
                guard query.matches(text) else { continue }
                total += 1
                guard hits.count < limit, let rolePtr = sqlite3_column_text(stmt, 2) else { continue }
                let seq = Int(sqlite3_column_int64(stmt, 0))
                let (snippet, highlights) = Self.buildLocalSnippet(flat: text, terms: query.terms)
                let meta = conversationTitles[id]
                hits.append(
                    SearchMessageHit(
                        conversationId: id,
                        conversationTitle: meta?.title ?? id,
                        conversationKind: meta?.kind ?? ConversationIds.kind(of: id),
                        project: meta?.project,
                        archived: meta?.archived ?? false,
                        seq: seq,
                        entryId: sqlite3_column_text(stmt, 1).map { String(cString: $0) } ?? "\(seq)",
                        role: String(cString: rolePtr),
                        timestampMs: sqlite3_column_type(stmt, 4) == SQLITE_NULL
                            ? Date().timeIntervalSince1970 * 1000 : sqlite3_column_double(stmt, 4),
                        snippet: snippet,
                        highlights: highlights
                    ))
                // Only a conversation's own search says how many there are.
                if hits.count == limit, conversationId == nil { break search }
            }
        }
        return (hits, conversationId == nil ? nil : total)
    }

    static func extractSearchIndex(_ projected: ProjectedEntry) -> (
        role: String, text: String, tsMs: Double, entryId: String
    )? {
        let role: String
        let rawText: String
        switch projected {
        case .user(let e):
            role = "user"
            var parts: [String] = []
            if !e.text.isEmpty { parts.append(e.text) }
            parts.append(contentsOf: e.said ?? [])
            let fileNames = (e.files ?? []).map(\.name).filter { !$0.isEmpty }
            if !fileNames.isEmpty { parts.append(fileNames.joined(separator: " ")) }
            rawText = parts.joined(separator: "\n")
        case .assistant(let e):
            role = "assistant"
            var parts = e.parts.compactMap { part -> String? in
                if case .text(let text, _) = part { return text }
                return nil
            }
            let fileNames = Array(Set((e.files ?? [:]).values.map(\.name).filter { !$0.isEmpty })).sorted()
            if !fileNames.isEmpty { parts.append(fileNames.joined(separator: " ")) }
            rawText = parts.joined(separator: "\n")
        case .notice(let e):
            role = "notice"
            switch e.notice {
            case .notes(let n):
                var parts: [String] = []
                if !n.body.isEmpty { parts.append(n.body) }
                for card in n.cards ?? [] {
                    if !card.title.isEmpty { parts.append(card.title) }
                    if !card.reply.isEmpty { parts.append(card.reply) }
                    let cardNames = Array(Set((card.files ?? [:]).values.map(\.name).filter { !$0.isEmpty })).sorted()
                    if !cardNames.isEmpty { parts.append(cardNames.joined(separator: " ")) }
                }
                if let rest = n.rest, !rest.body.isEmpty { parts.append(rest.body) }
                rawText = parts.joined(separator: "\n")
            case .routineResult(_, _, let body), .extensionError(_, _, let body), .dream(let body, _):
                rawText = body
            }
        case .trigger(let e):
            role = "notice"
            // The same text as the desktop app's index (`triggerSearchText`, src/shared/system-trigger.ts).
            let outcomes = (e.details?.jobs ?? []).flatMap { [$0.description, $0.outcome, $0.tail ?? ""] }
            rawText = ([e.name] + e.line.names + [e.body] + outcomes).filter { !$0.isEmpty }.joined(separator: "\n")
        case .hidden, .toolResult, .compaction:
            return nil
        }
        let flat = MarkdownPlainText.strip(rawText)
        guard !flat.isEmpty else { return nil }
        let tsMs = projected.timestamp ?? (Date().timeIntervalSince1970 * 1000)
        return (role, flat, tsMs, projected.entryId)
    }

    private static func buildLocalSnippet(flat: String, terms: [String], maxChars: Int = 120) -> (String, [[Int]]) {
        let chars = Array(flat)
        // Terms are found in a width-folded copy (same length, same offsets): `api` in `ＡＰＩ`.
        let probe = SearchMatch.foldWidth(flat)
        var firstHitOffset: Int?
        for term in terms {
            if let range = probe.range(of: term, options: .caseInsensitive) {
                let offset = probe.distance(from: probe.startIndex, to: range.lowerBound)
                if firstHitOffset == nil || offset < firstHitOffset! {
                    firstHitOffset = offset
                }
            }
        }

        var start = 0
        var end = min(chars.count, maxChars)
        if let firstHitOffset, firstHitOffset > 36, chars.count > maxChars {
            start = max(0, firstHitOffset - 36)
            end = min(chars.count, start + maxChars)
            if end - start < maxChars { start = max(0, end - maxChars) }
        }

        let prefix = start > 0 ? "…" : ""
        let suffix = end < chars.count ? "…" : ""
        let snippet = prefix + String(chars[start..<end]) + suffix

        // Compute exact UTF-16 highlight offsets directly on `snippet` (never on `.lowercased()`, which can shift UTF-16 length e.g. `İ`).
        let nsSnippet = SearchMatch.foldWidth(snippet) as NSString
        var rawSpans: [(Int, Int)] = []
        for term in terms where !term.isEmpty {
            var searchStart = 0
            while searchStart < nsSnippet.length {
                let found = nsSnippet.range(
                    of: term,
                    options: [.caseInsensitive, .literal],
                    range: NSRange(location: searchStart, length: nsSnippet.length - searchStart)
                )
                guard found.location != NSNotFound else { break }
                rawSpans.append((found.location, found.location + found.length))
                searchStart = found.location + max(1, found.length)
            }
        }
        rawSpans.sort { $0.0 != $1.0 ? $0.0 < $1.0 : $0.1 > $1.1 }
        var merged: [[Int]] = []
        for span in rawSpans {
            if let last = merged.last, span.0 <= last[1] {
                if span.1 > last[1] { merged[merged.count - 1][1] = span.1 }
            } else {
                merged.append([span.0, span.1])
            }
        }
        return (snippet, merged)
    }
}

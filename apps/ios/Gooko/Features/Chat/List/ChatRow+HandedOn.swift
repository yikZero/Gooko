import Foundation

// The person's own words that an assistant handed on with its brief (`ProjectedUserEntry.said`): drawn above the brief as
// messages of theirs, as the desktop's `PersonWords` does.
extension ChatRow {
    struct HandedOn: Sendable, Equatable {
        /// The assistant they wrote to.
        let from: String
        /// The first of the messages says where they are from, and has the files: which message each came with is not known.
        let first: Bool
    }

    private static let saidMark = ":said:"

    /// Files sent without a word are a message too.
    static func handedOnRows(
        id: String, said: [String], files: [FileObject], from: String, gapAbove: CGFloat, timestampMs: Double?
    ) -> [ChatRow] {
        (said.isEmpty ? [""] : said).enumerated().map { index, words in
            ChatRow(
                id: "\(id)\(saidMark)\(index)",
                kind: .user(text: words, files: index == 0 ? files : [], answers: []),
                gapAbove: index == 0 ? gapAbove : 6, timestampMs: timestampMs,
                handedOn: HandedOn(from: from, first: index == 0))
        }
    }

    /// The item a row belongs to: the brief's, for a row of the words above it.
    static func entryId(ofRow id: String) -> String {
        id.range(of: saidMark, options: .backwards).map { String(id[..<$0.lowerBound]) } ?? id
    }
}

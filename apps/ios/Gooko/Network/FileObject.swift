import CoreGraphics
import Foundation

/// Unified content-addressed file metadata (`FileObject` in `src/protocol.ts`, Protocol v12).
public struct FileObject: Codable, Sendable, Equatable, Hashable, Identifiable {
    public let id: String
    public let name: String
    public let mediaType: String
    public let size: Int
    public let width: Int?
    public let height: Int?
    public let durationMs: Int?
    public let frames: [Int]?
    public let sourcePath: String?
    public let line: Int?

    public init(
        id: String,
        name: String,
        mediaType: String,
        size: Int,
        width: Int? = nil,
        height: Int? = nil,
        durationMs: Int? = nil,
        frames: [Int]? = nil,
        sourcePath: String? = nil,
        line: Int? = nil
    ) {
        self.id = id
        self.name = name
        self.mediaType = mediaType
        self.size = size
        self.width = width
        self.height = height
        self.durationMs = durationMs
        self.frames = frames
        self.sourcePath = sourcePath
        self.line = line
    }

    private var normalizedMime: String {
        mediaType.split(separator: ";").first?.trimmingCharacters(in: .whitespacesAndNewlines).lowercased() ?? ""
    }

    public var isVideo: Bool { normalizedMime.hasPrefix("video/") }
    public var isSvg: Bool { normalizedMime == "image/svg+xml" }
    public var isImage: Bool { normalizedMime.hasPrefix("image/") }
    /// Bitmap images safe for inline `ChatImageNode` rendering (user-uploaded SVG routes to a file chip).
    public var isRenderableInlineImage: Bool { isImage && !isSvg }

    public var aspectRatio: CGFloat? {
        guard let width, let height, width > 0, height > 0 else { return nil }
        return CGFloat(width) / CGFloat(height)
    }
}

/// Client-to-server file reference sent on `command`, `conversations.draft.save` and `sessions.create`.
public struct FileInputSpec: Codable, Sendable, Equatable, Hashable {
    public let id: String
    public let name: String?

    public init(id: String, name: String? = nil) {
        self.id = id
        self.name = name
    }
}

/// Tool-result image/file with provenance (`inline` vs `path`) for cross-entry dedup.
public struct ToolFileItem: Codable, Sendable, Equatable, Hashable {
    public let file: FileObject
    public let source: String

    public init(file: FileObject, source: String) {
        self.file = file
        self.source = source
    }
}

/// Parsed `gooko://` resource URI (`files`, `fs`, `pending`, or trapped `unknown`), read as the server and the desktop
/// app read it (`src/shared/gooko-uri.ts`): `test/fixtures/gooko-uris.json` holds the cases both run.
public enum GookoURI: Sendable, Equatable {
    case file(id: String, line: Int?, lineEnd: Int?)
    case fs(path: String, kind: String?, line: Int?, lineEnd: Int?)
    case task(id: String)
    /// Its conversation's id, as a task's is: a person's own Gooko or another assistant.
    case assistant(id: String)
    case new(NewTaskLink)
    case pending(kind: String, name: String)
    case unknown(raw: String)

    public static func isValidFileId(_ id: String) -> Bool {
        id.count == 64 && id.utf8.allSatisfy { ($0 >= 48 && $0 <= 57) || ($0 >= 97 && $0 <= 102) }
    }

    private static let lineFragmentRegex = try? NSRegularExpression(
        pattern: #"^L?(\d+)(?:-L?(\d+))?$"#, options: [.caseInsensitive])

    /// `L10`, `L10-L20`, `L10-20` or `10`.
    private static func parseLineFragment(_ fragment: String?) -> (Int?, Int?) {
        guard let fragment, !fragment.isEmpty, let regex = lineFragmentRegex else { return (nil, nil) }
        let ns = fragment as NSString
        guard let m = regex.firstMatch(in: fragment, range: NSRange(location: 0, length: ns.length)) else {
            return (nil, nil)
        }
        guard let start = Int(ns.substring(with: m.range(at: 1))), start > 0 else { return (nil, nil) }
        if m.range(at: 2).location != NSNotFound, let end = Int(ns.substring(with: m.range(at: 2))), end >= start {
            return (start, end)
        }
        return (start, nil)
    }

    private static func conversationId(in path: String) -> String? {
        let id = path.trimmingCharacters(in: CharacterSet(charactersIn: "/")).lowercased()
        return ConversationIds.isValid(id) ? id : nil
    }

    /// Parses any `gooko:` URI (case-insensitive); returns `nil` for non-`gooko:` URLs.
    public static func parse(_ raw: String) -> GookoURI? {
        let trimmed = raw.trimmingCharacters(in: .whitespacesAndNewlines)
        guard trimmed.lowercased().hasPrefix("gooko:") else { return nil }
        guard let comps = URLComponents(string: trimmed), let host = comps.host?.lowercased() else {
            return .unknown(raw: trimmed)
        }
        let (line, lineEnd) = parseLineFragment(comps.fragment)
        let query = comps.percentEncodedQuery ?? ""
        switch host {
        case "files":
            let id = comps.path.trimmingCharacters(in: CharacterSet(charactersIn: "/")).lowercased()
            guard isValidFileId(id) else { return .unknown(raw: trimmed) }
            return .file(id: id, line: line, lineEnd: lineEnd)
        case "fs":
            guard let targetPath = queryValue("path", in: query), !targetPath.isEmpty else {
                return .unknown(raw: trimmed)
            }
            let kind = queryValue("kind", in: query)
            let cleanKind = (kind == "dir" || kind == "file") ? kind : nil
            return .fs(path: targetPath, kind: cleanKind, line: line, lineEnd: lineEnd)
        case "tasks":
            guard let id = conversationId(in: comps.path) else { return .unknown(raw: trimmed) }
            return .task(id: id)
        case "assistants":
            guard let id = conversationId(in: comps.path), ConversationIds.isLongTerm(id) else {
                return .unknown(raw: trimmed)
            }
            return .assistant(id: id)
        case "new":
            return .new(NewTaskLink(prompt: queryValue("prompt", in: query), project: queryValue("project", in: query)))
        case "pending":
            let kind = queryValue("kind", in: query) == "img" ? "img" : "link"
            let name = queryValue("name", in: query) ?? ""
            return .pending(kind: kind, name: name)
        default:
            return .unknown(raw: trimmed)
        }
    }

    /// A code span (group 1: its backticks), a Markdown link to a task (2: its words, 3: the id) or any other link, as in
    /// `src/shared/gooko-uri.ts`. The span comes first, so a link inside one is not read as a link.
    private static let codeSpanOrURIRegex = try? NSRegularExpression(
        pattern: #"(?<!`)(`+)(?!`).*?(?<!`)\1(?!`)|"#
            + #"\[((?:\\.|[^\[\]\\])*)\]\(gooko://tasks/([a-z0-9_-]+)\)|"#
            + #"gooko://(?:files/[0-9a-f]{64}(?:#L?\d+(?:-L?\d+)?)?|fs/?\?[^\s)>\]"']+|tasks/[a-z0-9_-]+)"#,
        options: [.caseInsensitive]
    )

    /// Rewrites `gooko://files/<id>` and `gooko://fs?path=...` back to readable paths/names for clipboard copy, and a
    /// link to a task to its name:
    /// code (fenced blocks, code spans) stays as written, and a path with spaces or
    /// parentheses inside a Markdown link destination is wrapped in `<...>` so the link stays valid.
    public static func humanize(_ markdown: String, files: [String: FileObject]? = nil) -> String {
        guard markdown.range(of: "gooko://", options: .caseInsensitive) != nil else { return markdown }
        return replacingLinks(in: markdown) { match, line in
            if match.range(at: 2).location != NSNotFound { return unescaped(line.substring(with: match.range(at: 2))) }
            let uri = line.substring(with: match.range)
            guard let named = readableName(uri, files: files) else { return nil }
            let target = named + (uri.firstIndex(of: "#").map { String(uri[$0...]) } ?? "")
            return humanizedTarget(target, source: line, at: match.range.location)
        }
    }

    /// Markdown with each link to a task (outside code) as `replace` gives it for the task's id and the link's words,
    /// both as written; nil leaves it.
    static func replacingTaskLinks(
        in markdown: String, _ replace: (_ id: String, _ words: String) -> String?
    ) -> String {
        guard markdown.range(of: "gooko://tasks/", options: .caseInsensitive) != nil else { return markdown }
        return replacingLinks(in: markdown) { match, line in
            guard match.range(at: 3).location != NSNotFound else { return nil }
            return replace(
                line.substring(with: match.range(at: 3)).lowercased(), line.substring(with: match.range(at: 2)))
        }
    }

    /// The tasks a Markdown text links to, last one first in a line.
    static func taskIds(in markdown: String) -> [String] {
        guard markdown.contains("gooko://") else { return [] }
        var ids: [String] = []
        _ = replacingTaskLinks(in: markdown) { id, _ in
            ids.append(id)
            return nil
        }
        return ids
    }

    /// Markdown with each `gooko://` link outside code as `replace` gives it; nil leaves it.
    private static func replacingLinks(
        in markdown: String, _ replace: (_ match: NSTextCheckingResult, _ line: NSString) -> String?
    ) -> String {
        guard let regex = codeSpanOrURIRegex else { return markdown }
        var fences = MarkdownFences()
        return markdown.components(separatedBy: "\n").map { line in
            if fences.isCode(line) || line.range(of: "gooko://", options: .caseInsensitive) == nil { return line }
            let source = line as NSString
            let out = NSMutableString(string: line)
            for match in regex.matches(in: line, range: NSRange(location: 0, length: source.length)).reversed()
            where match.range(at: 1).location == NSNotFound {
                if let text = replace(match, source) { out.replaceCharacters(in: match.range, with: text) }
            }
            return out as String
        }.joined(separator: "\n")
    }

    /// The words of a Markdown link without the marks that keep a character from being read as Markdown.
    private static func unescaped(_ words: String) -> String {
        words.replacing(/\\([!-\/:-@\[-`{-~])/) { $0.output.1 }
    }

    /// The path or file name a link stands for; nil when it names nothing readable.
    private static func readableName(_ uri: String, files: [String: FileObject]?) -> String? {
        switch parse(uri) {
        case .fs(let path, _, _, _): return path
        case .file(let id, _, _):
            guard let file = files?[id] else { return nil }
            return file.sourcePath.flatMap { $0.isEmpty ? nil : $0 } ?? file.name
        default: return nil
        }
    }

    /// A query parameter decoded the way `URLSearchParams` decodes it (`+` is a space); nil when malformed.
    private static func queryValue(_ name: String, in query: String) -> String? {
        for pair in query.split(separator: "&", omittingEmptySubsequences: true) {
            let parts = pair.split(separator: "=", maxSplits: 1, omittingEmptySubsequences: false)
            guard parts.first.map(String.init) == name else { continue }
            let raw = parts.count > 1 ? String(parts[1]) : ""
            return raw.replacingOccurrences(of: "+", with: " ").removingPercentEncoding
        }
        return nil
    }

    private static func humanizedTarget(_ target: String, source: NSString, at location: Int) -> String {
        let inLinkDestination =
            location >= 2 && source.substring(with: NSRange(location: location - 2, length: 2)) == "]("
        let needsBrackets =
            target.rangeOfCharacter(from: CharacterSet.whitespacesAndNewlines.union(CharacterSet(charactersIn: "()")))
            != nil
        return inLinkDestination && needsBrackets ? "<\(target)>" : target
    }
}

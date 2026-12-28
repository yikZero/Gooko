import Foundation

/// What a new task starts with, when a link says so: `gooko://new?prompt=...&project=...`, as `src/shared/gooko-uri.ts`
/// reads it. Without either, an empty one.
public struct NewTaskLink: Sendable, Equatable {
    public var prompt = ""
    /// There was more: `prompt` ends at `promptMax`.
    public var cut = false
    /// A project's id or its name (`project(in:)`).
    public var project: String?

    /// The most a link puts in the message, in UTF-16 units.
    static let promptMax = 8000

    init() {}

    init(prompt raw: String?, project named: String?) {
        let text = Self.seen(raw ?? "")
        prompt = Self.clipped(text)
        cut = prompt != text
        let name = Self.seen(named ?? "")
        project = name.isEmpty ? nil : name
    }

    /// The project it names, by its id or by its name in any case.
    func project(in projects: [ProjectInfo]) -> ProjectInfo? {
        guard let project else { return nil }
        return projects.first { $0.id == project }
            ?? projects.first { $0.title.lowercased() == project.lowercased() }
    }

    enum NamedProject: Equatable {
        case found(String)
        case missing
    }

    /// Nil when it names none, or when it may still come: `projects` are the last connection's until the server's are here (`all`).
    func namedProject(in projects: [ProjectInfo], all: Bool) -> NamedProject? {
        if let found = project(in: projects) { return .found(found.id) }
        return project != nil && all ? .missing : nil
    }

    private static func clipped(_ text: String) -> String {
        guard text.utf16.count > promptMax else { return text }
        let units = text.utf16
        let end = units.index(units.startIndex, offsetBy: promptMax)
        // Never half of an emoji.
        guard let whole = end.samePosition(in: text.unicodeScalars) else {
            return String(text.unicodeScalars[..<units.index(before: end)])
        }
        return String(text.unicodeScalars[..<whole])
    }

    /// What a reader would not see: control and format characters, tags, fillers. An emoji's own joiner and selector stay.
    private static let unseen = try? NSRegularExpression(
        pattern: #"(?!\uFE0F|\u200D|[\n\t])[\p{Cc}\p{Cf}\p{Default_Ignorable_Code_Point}]|"#
            + #"(?<!\uFE0F|[\p{Extended_Pictographic}\p{Emoji_Modifier}])\u200D|\u200D(?!\p{Extended_Pictographic})"#)

    /// Text any web page may have put in a link, as a person may be shown it: nothing in it is there without being seen.
    private static func seen(_ raw: String) -> String {
        let lines = raw.replacingOccurrences(of: #"\r\n?|[\u2028\u2029]"#, with: "\n", options: .regularExpression)
        guard let unseen else { return "" }
        return unseen.stringByReplacingMatches(
            in: lines, range: NSRange(location: 0, length: (lines as NSString).length), withTemplate: ""
        ).trimmingCharacters(in: .whitespacesAndNewlines)
    }
}

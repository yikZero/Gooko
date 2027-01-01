import Foundation

/// What changed in a JSON value, as `turn` frames say it: Chord's delta (`@earendil-works/chord/delta`, MIT), applied here
/// as its `applyImmutable` does. `r` replaces all of it, `s` sets a field, `d` takes one away, `a` adds to the end of a
/// text and `t` takes from its start (both count as JavaScript does, in UTF-16), `p` replaces a piece of a list and `m`
/// puts one in another order.
public enum JSONDelta {
    /// It does not fit the value: something before it was missed, and all of it has to be asked for again.
    public struct Misfit: Error, Equatable {}

    public static func apply(_ ops: [JSONValue], to value: JSONValue) throws -> JSONValue {
        var root = value
        for op in ops {
            guard let args = op.arrayValue, args.count > 1, let name = args[0].stringValue else { throw Misfit() }
            if name == "r" {
                root = args[1]
                continue
            }
            guard let path = args[1].arrayValue else { throw Misfit() }
            try change(&root, at: path[...]) { try edit(&$0, name, args.dropFirst(2)) }
        }
        return root
    }

    private static func edit(_ value: inout JSONValue?, _ name: String, _ args: ArraySlice<JSONValue>) throws {
        switch (name, value, args.first) {
        case ("s", _, let next?):
            value = next
        case ("d", _, _):
            value = nil
        case ("a", .string(let text)?, .string(let more)?):
            value = .string(text + more)
        case ("t", .string(let text)?, let count?):
            guard let count = count.intValue, count >= 0, count <= text.utf16.count else { throw Misfit() }
            value = .string((text as NSString).substring(from: count))
        case ("p", .array(var items)?, let start?):
            guard let at = start.intValue, let gone = args.dropFirst().first?.intValue, at >= 0, gone >= 0,
                at + gone <= items.count
            else { throw Misfit() }
            items.replaceSubrange(at..<(at + gone), with: args.dropFirst(2).first?.arrayValue ?? [])
            value = .array(items)
        case ("m", .array(let items)?, .array(let order)?):
            let places = order.compactMap(\.intValue)
            guard places.count == order.count, places.allSatisfy(items.indices.contains) else { throw Misfit() }
            value = .array(places.map { items[$0] })
        default:
            throw Misfit()
        }
    }

    private static func change(
        _ value: inout JSONValue, at path: ArraySlice<JSONValue>, _ edit: (inout JSONValue?) throws -> Void
    ) throws {
        guard let first = path.first else {
            var whole: JSONValue? = value
            try edit(&whole)
            value = whole ?? .null
            return
        }
        let rest = path.dropFirst()
        switch value {
        case .object(var fields):
            guard let key = first.stringValue else { throw Misfit() }
            if rest.isEmpty {
                try edit(&fields[key])
            } else {
                guard var inner = fields[key] else { throw Misfit() }
                try change(&inner, at: rest, edit)
                fields[key] = inner
            }
            value = .object(fields)
        case .array(var items):
            guard let index = first.intValue, items.indices.contains(index) else { throw Misfit() }
            if rest.isEmpty {
                var item: JSONValue? = items[index]
                try edit(&item)
                guard let item else { throw Misfit() }
                items[index] = item
            } else {
                try change(&items[index], at: rest, edit)
            }
            value = .array(items)
        default:
            throw Misfit()
        }
    }
}

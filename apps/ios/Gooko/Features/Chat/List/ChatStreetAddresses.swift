import Foundation

/// Street addresses in a message, as links that show them on a map.
///
/// The system finds them (`NSDataDetector`), but it takes any word that ends in 路 or 道 and has a number after it for a
/// street: "思路 1 号", "这条线路 3 号". An address that is missed can still be copied, and a link that leads nowhere is
/// worse, so a Chinese one needs a street that is no common word, and a Western one its city.
///
/// On a phone with neither Chinese nor Japanese among its languages and a region outside China the system finds no
/// Chinese address at all.
enum ChatStreetAddresses {
    /// Safe on any thread, as every `NSRegularExpression` is.
    private static let detector = try? NSDataDetector(types: NSTextCheckingResult.CheckingType.address.rawValue)

    /// A street and a number: 文三路 131 号, 红星路三段1号; 500 Example Street. Only there the detector is asked. Not the
    /// line, exit or gate of a metro: 2 号线, 3 号口.
    private static let chinese = try! NSRegularExpression(
        pattern: #"[路街道巷弄](?:(?![路街道巷弄站口第的在是有和与及到])\p{Han}){0,3} ?[0-9]{1,5}(?:-[0-9]{1,4})? ?[号弄]"#
            + "(?!线|口|出口|入口|门(?!口)|桌|柜|窗口|机|台|位|车|灯|杆)")
    private static let western = try! NSRegularExpression(
        pattern: #"(?<![0-9A-Za-z.,])[0-9]{1,5}[A-Za-z]?(?:-[0-9]{1,5})? (?:[\p{Lu}0-9][\p{L}0-9.'’]* ){1,4}"#
            + "(?:Street|St|Avenue|Ave|Road|Rd|Drive|Dr|Lane|Ln|Boulevard|Blvd|Way"
            + "|Square|Sq|Court|Ct|Place|Pl|Loop|Highway|Hwy|Parkway|Pkwy|Terrace|Row)"
            + #"(?![\p{L}0-9])"#)

    /// An address ends at these. In a sentence the detector misses many that it finds by themselves.
    private static let bounds = CharacterSet.newlines.union(
        CharacterSet(charactersIn: "\t，。；：、！？（）()「」『』【】《》“”"))
    /// How much around a street and its number belongs to it: the city and the district before, the building after.
    private static let (before, after) = (24, 24)
    private static let westernAfter = 60

    /// Words, not names of streets. By the word and not by its end: 厦门路 and 交通路 are streets, 出路 and 马路 are none.
    private static let words = set(
        """
        出路 电路 集成电路 回路 短路 断路 链路 通路 支路 高速公路 马路 铁路 销路 纹路 门路 水路 油路 气路 光路 旁路 陆路 顺路 半路 \
        问路 后路 走路 绕路 退路 去路 来路 小路 大路 新路 老路 心路 迷路 岔路 小街 逛街 上街 步行街 商业街 美食街 人行道 行道 \
        下水道 水道 主干道 干道 管道 隧道 轨道 频道 赛道 味道 跑道 航道 弯道 匝道 便道 巷道 小道 地道 河道 街巷 小巷 里弄 知道 报道 \
        难道 说道 一道 这道 那道
        """)
    private static let noStreetEndsIn = [
        "思路", "套路", "线路", "网路", "道路", "之路", "的路", "段路", "弯路", "老路", "高速路", "渠道", "通道", "车道", "邪道", "康庄大道", "阳关道",
        "网红街",
    ]
    /// Streets only with a name or a direction before them: 西大街, 天目山路, 高新一路, 人民大街, 世纪大道, 沪太公路, 转塘街道.
    private static let needsName = set("山路 一路 大街 大道 公路 街道")
    private static let notNames = set("沿着 顺着 乡间 这个 那个 第一 第二 第三 网络 小区 社区 园区 景区")
    /// Words an address comes after in a sentence, and never has in it.
    private static let leads = set("从 去 到 到了 在 往 走 走到 寄 寄到 送 送到 位于 住 住在 的 是 为 了 把 和 跟 离 这个 那个")
    private static func set(_ words: String) -> Set<String> { Set(words.split(separator: " ").map(String.init)) }

    /// `isArriving`: the text goes on at its end. What may still be part of an address there is no link yet.
    static func find(in text: String, isArriving: Bool = false) -> [ChatFoundLink] {
        guard text.utf8.contains(where: { (0x30...0x39).contains($0) }) else { return [] }
        let ns = text as NSString
        let all = NSRange(location: 0, length: ns.length)
        var found: [ChatFoundLink] = []
        for (pattern, isChinese) in [(chinese, true), (western, false)] {
            // Where the last one of this kind ended.
            var last = 0
            for street in pattern.matches(in: text, range: all).map(\.range) where street.location >= last {
                guard
                    let window = window(
                        around: street, in: ns, from: last, isChinese: isChinese, isArriving: isArriving),
                    let place = read(
                        ns.substring(with: window),
                        street: NSRange(location: street.location - window.location, length: street.length),
                        isChinese: isChinese)
                else { continue }
                let range = NSRange(location: window.location + place.location, length: place.length)
                last = NSMaxRange(range)
                guard let url = ChatMapLinks.url(showing: ns.substring(with: range)) else { continue }
                found.append(ChatFoundLink(range: range, url: url))
            }
        }
        return found
    }

    /// The words an address may take, or nil while the text is being written and they are not all there: what is found in
    /// them then is final.
    private static func window(
        around street: NSRange, in text: NSString, from first: Int, isChinese: Bool, isArriving: Bool
    ) -> NSRange? {
        func isDigit(_ index: Int) -> Bool { (0x30...0x39).contains(text.character(at: index)) }
        func isBound(_ index: Int) -> Bool {
            // "2、3 层" is one. At the end of a text that goes on, what comes next is not known yet.
            if isChinese, index > NSMaxRange(street), text.character(at: index) == 0x3001, isDigit(index - 1) {
                let isLast = index + 1 == text.length
                if isLast ? isArriving : isDigit(index + 1) { return false }
            }
            return Unicode.Scalar(text.character(at: index)).map(bounds.contains) ?? false
                || isChinese && text.character(at: index) == 0x2C
        }
        var (start, end) = (street.location, NSMaxRange(street))
        while isChinese, start > max(first, street.location - before), !isBound(start - 1) { start -= 1 }
        let limit = NSMaxRange(street) + (isChinese ? after : westernAfter)
        while end < min(text.length, limit), !isBound(end) { end += 1 }
        if isArriving, end == text.length { return nil }
        let window = text.rangeOfComposedCharacterSequences(for: NSRange(location: start, length: end - start))
        guard isChinese else { return window }
        let numberEnd = NSMaxRange(street)
        let rest = NSRange(location: numberEnd, length: NSMaxRange(window) - numberEnd)
        // Of "从文三路131号走到龙井路1号" the detector makes one address, and of "龙井路1号0571-55550123" it takes the 0571.
        let hasNext = chinese.firstMatch(in: text as String, range: rest) != nil
        let phone = text.range(of: "[0-9](?:[ -]?[0-9]){6,}", options: .regularExpression, range: rest)
        let isCut = hasNext || phone.location != NSNotFound
        return NSRange(location: window.location, length: (isCut ? numberEnd : NSMaxRange(window)) - window.location)
    }

    /// The address in these few words that has this street and number. Asked once for the same words.
    private static func read(_ words: String, street: NSRange, isChinese: Bool) -> NSRange? {
        known.value(for: "\(street.location) \(words)") {
            let ns = words as NSString
            guard isChinese else {
                let match = detect(ns, from: 0, street: street)
                return match?.addressComponents?[.city] == nil ? nil : match?.range
            }
            let all = tokens(ns, in: NSRange(location: 0, length: street.location + 1))
            // Most words that end in 路 and have a number are no street, and the detector is slow.
            guard let name = streetName(all) else { return nil }
            let first = afterLead(all[...name.shortest])
            let hasDistrict = all[first...].contains { isDistrict($0.word) }
            guard isStreet(all[name.whole...].map(\.word), hasDistrict: hasDistrict) else { return nil }
            // All after "是" in "地址是上城区九华路 1 号". In a longer sentence the detector may find nothing, and does from
            // where the street's name begins.
            for start in Set([all[first].at, all[name.whole].at]).sorted() {
                guard let match = detect(ns, from: start, street: street) else { continue }
                // Never only the end of a name.
                guard match.range.location + start <= all[name.shortest].at else { continue }
                var place = NSRange(location: match.range.location + start, length: match.range.length)
                // The detector stops in the middle of "3 层" and of "2、3 层".
                let rest = ns.substring(from: NSMaxRange(place))
                let unit = /(?:\x20?[\-–—~～至、\/]\x20?[0-9]{1,4})?\x20?(?:层|楼|室|座|幢|栋|单元)/
                if let more = rest.prefixMatch(of: unit), ns.substring(with: place).last?.isNumber == true {
                    place.length += (String(more.0) as NSString).length
                }
                return place
            }
            return nil
        }
    }

    private static let known = ChatFoundCache<NSRange?>()

    /// What the detector finds from `start` on, if it has the street; its range counts from there.
    private static func detect(_ words: NSString, from start: Int, street: NSRange) -> NSTextCheckingResult? {
        let text = words.substring(from: start)
        let inside = NSRange(location: street.location - start, length: street.length)
        let matches = detector?.matches(in: text, range: NSRange(location: 0, length: words.length - start)) ?? []
        return matches.first {
            NSIntersectionRange($0.range, inside).length == inside.length && $0.addressComponents?[.street] != nil
        }
    }

    /// Where an address can begin: after the last of the `leads` before its street.
    private static func afterLead(_ words: ArraySlice<Token>) -> Int {
        guard let lead = words.dropLast().lastIndex(where: { leads.contains($0.word) }) else { return 0 }
        return lead + 1
    }

    /// Where the name of the street that ends here begins: the shortest it can be (去病路 is no 病路), and with the letters
    /// and districts right before it. A name the tokenizer does not know is single letters, and all of them belong to
    /// it: of 延, 河西, 大街 the last two are another street.
    private static func streetName(_ words: [Token]) -> (shortest: Int, whole: Int)? {
        var first = words.count
        while first > 0, words[first...].map(\.word).joined().count < 3 { first -= 1 }
        guard words[first...].map(\.word).joined().count > 2 else { return nil }
        let shortest = first
        while first > 0 {
            let (word, at) = words[first - 1]
            let isLetter = word.count == 1 && at + 1 == words[first].at && !leads.contains(word)
            guard isDistrict(word) || isLetter else { break }
            first -= 1
        }
        return (shortest, first)
    }

    /// 福田区, not 小区.
    private static func isDistrict(_ word: String) -> Bool {
        word.count > 2 && "省市区县镇乡".contains(word.last ?? " ")
    }

    /// Whether the words before a number name a street.
    private static func isStreet(_ tokens: [String], hasDistrict: Bool) -> Bool {
        guard var end = tokens.last, tokens.joined().count > 2 else { return false }
        let name = tokens.joined()
        if name.contains("条") || noStreetEndsIn.contains(where: name.hasSuffix) { return false }
        var before = tokens.dropLast()
        // Of a word it does not know it makes two: 光, 路.
        if end.count == 1, let last = before.last {
            if notNames.contains(last) { return false }
            if last.count == 1 { end = before.removeLast() + end }
        }
        if needsName.contains(end) {
            // Of a name it does not know it makes single letters: 福田区, 福, 华, 一路. A district says that it is one.
            return hasDistrict
                || before.last.map { ($0.count > 1 || "东西南北".contains($0)) && !notNames.contains($0) } ?? false
        }
        return !words.contains(end)
    }

    private typealias Token = (word: String, at: Int)

    /// The words, and where each begins.
    private static func tokens(_ text: NSString, in range: NSRange) -> [Token] {
        let tokenizer = CFStringTokenizerCreate(
            nil, text, CFRange(location: range.location, length: range.length), kCFStringTokenizerUnitWord,
            Locale(identifier: "zh-Hans") as CFLocale)
        var out: [Token] = []
        while !CFStringTokenizerAdvanceToNextToken(tokenizer).isEmpty {
            let token = CFStringTokenizerGetCurrentTokenRange(tokenizer)
            out.append((text.substring(with: NSRange(location: token.location, length: token.length)), token.location))
        }
        return out
    }
}

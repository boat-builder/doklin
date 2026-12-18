// Dates a comment's field offers after an `@`, as the note's list does.
//
// `@today`, `@tomorrow`, `@yesterday`, a weekday (`@friday` is the next
// one), or a typed date: a month's name, short or whole, with a day on
// either side of it ("dec 5", "5 December"), or the day first in numbers
// (`dd/mm`, `dd/mm/yy`, `dd/mm/yyyy`, and the same three with `-`). Picking
// one writes it as words, "November 28, 2026", with no record and no `@`: a
// date is text, and tells nobody.
//
// A port of src/docDates.ts (`dateWords`, `datesFor`, `dateBegun`,
// `todayHere`, and a date tag's `isoDay`, `dayOfIso`, `dayNamed` and `dayShort`):
// change both; verify-harness/dates-fixture.json holds them to it. The note's own list is the editor's page's (src/ios-editor/), so
// only a comment's fields ask here.

import Foundation

/// A day: `month` counts from 1.
public struct Day: Equatable, Sendable {
    public let year: Int
    public let month: Int
    public let day: Int

    public init(year: Int, month: Int, day: Int) {
        self.year = year
        self.month = month
        self.day = day
    }
}

/// What the list offers: what its row says, a few words beside it, and the
/// date as picking it writes it.
public struct DateOffer: Equatable, Sendable {
    public let label: String
    public let hint: String
    public let words: String
}

public enum Dates {
    static let months = ["January", "February", "March", "April", "May", "June", "July", "August", "September", "October", "November", "December"]
    static let weekdays = ["Sunday", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday"]

    /// How many offers a query gets at most.
    static let most = 3

    /// What the list says while the start of a typed date offers nothing
    /// yet (`DATE_HINT`, src/atList.ts: change both).
    public static let hint = "A date is a day and a month: “5 dec”, “dec 5” or “5/12”."

    /// A date as it is written: "November 28, 2026".
    public static func words(_ d: Day) -> String { "\(months[d.month - 1]) \(d.day), \(d.year)" }

    /* ---------- The calendar ---------- */

    /// The year JavaScript's `Date` takes `year` for: 0 to 99 are 1900 to
    /// 1999 there, and the days of a month and of a week follow it.
    private static func counted(_ year: Int) -> Int { (0...99).contains(year) ? 1900 + year : year }

    /// Days since January 1, 1970, of a day of the Gregorian calendar.
    private static func number(year: Int, month: Int, day: Int) -> Int {
        let y = month <= 2 ? year - 1 : year
        let era = (y >= 0 ? y : y - 399) / 400
        let yoe = y - era * 400
        let doy = (153 * (month > 2 ? month - 3 : month + 9) + 2) / 5 + day - 1
        let doe = yoe * 365 + yoe / 4 - yoe / 100 + doy
        return era * 146_097 + doe - 719_468
    }

    /// The day a number of days since January 1, 1970, is.
    private static func day(numbered z0: Int) -> Day {
        let z = z0 + 719_468
        let era = (z >= 0 ? z : z - 146_096) / 146_097
        let doe = z - era * 146_097
        let yoe = (doe - doe / 1460 + doe / 36_524 - doe / 146_096) / 365
        let doy = doe - (365 * yoe + yoe / 4 - yoe / 100)
        let mp = (5 * doy + 2) / 153
        let month = mp < 10 ? mp + 3 : mp - 9
        return Day(year: yoe + era * 400 + (month <= 2 ? 1 : 0), month: month, day: doy - (153 * mp + 2) / 5 + 1)
    }

    /// The day `days` after `d`.
    private static func plus(_ d: Day, _ days: Int) -> Day {
        day(numbered: number(year: counted(d.year), month: d.month, day: d.day) + days)
    }

    /// The day of the week, Sunday 0.
    private static func weekday(_ d: Day) -> Int {
        let n = number(year: counted(d.year), month: d.month, day: d.day)
        return ((n + 4) % 7 + 7) % 7
    }

    /// Whether there is such a day.
    private static func exists(_ d: Day) -> Bool {
        guard (1...12).contains(d.month), d.day >= 1 else { return false }
        let year = counted(d.year)
        let next = d.month == 12 ? number(year: year + 1, month: 1, day: 1) : number(year: year, month: d.month + 1, day: 1)
        return d.day <= next - number(year: year, month: d.month, day: 1)
    }

    /* ---------- What was typed ---------- */

    private static func isLetter(_ s: Unicode.Scalar) -> Bool { (97...122).contains(s.value) || (65...90).contains(s.value) }
    private static func isDigit(_ s: Unicode.Scalar) -> Bool { (48...57).contains(s.value) }

    /// Letters and nothing else, one at least: `/^[a-z]+$/i`.
    private static func letters(_ s: Substring.UnicodeScalarView) -> Bool { !s.isEmpty && s.allSatisfy(isLetter) }
    private static func letters(_ s: String) -> Bool { letters(Substring(s).unicodeScalars) }

    /// The number `s` writes, when it is `least` to `most` digits and
    /// nothing else.
    private static func digits(_ s: Substring.UnicodeScalarView, _ least: Int, _ most: Int) -> Int? {
        guard (least...most).contains(s.count), s.allSatisfy(isDigit) else { return nil }
        return s.reduce(0) { $0 * 10 + Int($1.value - 48) }
    }

    /// `text` with each run of white space one space.
    private static func spaced(_ text: String) -> String {
        var out = String.UnicodeScalarView()
        var gap = false
        for s in text.unicodeScalars {
            if s.properties.isWhitespace || s == "\u{FEFF}" {
                gap = true
                continue
            }
            if gap { out.append(" ") }
            gap = false
            out.append(s)
        }
        if gap { out.append(" ") }
        return String(out)
    }

    /// The month a name means, counted from 1: its whole name or its first
    /// three letters, in any case. 0 for anything else.
    private static func month(named word: String) -> Int {
        let w = word.lowercased()
        return (months.firstIndex { $0.lowercased() == w || $0.prefix(3).lowercased() == w } ?? -1) + 1
    }

    /// The two parts of `q` either side of its one space.
    private static func pair(_ q: String) -> (Substring.UnicodeScalarView, Substring.UnicodeScalarView)? {
        let parts = q.unicodeScalars.split(separator: " ", omittingEmptySubsequences: false)
        return parts.count == 2 ? (parts[0], parts[1]) : nil
    }

    /// The date typed, when `q` is one.
    private static func typed(_ q: String, _ today: Day) -> Day? {
        if let (first, second) = pair(q) {
            let named = letters(first) ? digits(second, 1, 2).map { (String(first), $0) } : nil
            let dayFirst = named == nil && letters(second) ? digits(first, 1, 2).map { (String(second), $0) } : nil
            if let (name, dayTyped) = named ?? dayFirst {
                let d = Day(year: today.year, month: month(named: name), day: dayTyped)
                return d.month > 0 && exists(d) ? d : nil
            }
            return nil
        }
        let scalars = q.unicodeScalars
        guard let mark = scalars.first(where: { $0 == "/" || $0 == "-" }) else { return nil }
        let parts = scalars.split(separator: mark, omittingEmptySubsequences: false)
        guard parts.count == 2 || parts.count == 3, let dayTyped = digits(parts[0], 1, 2), let monthTyped = digits(parts[1], 1, 2) else { return nil }
        var year = today.year
        if parts.count == 3 {
            guard parts[2].count == 2 || parts[2].count == 4, let said = digits(parts[2], 2, 4) else { return nil }
            year = parts[2].count == 2 ? 2000 + said : said
        }
        let d = Day(year: year, month: monthTyped, day: dayTyped)
        return exists(d) ? d : nil
    }

    /// The dates `query` (what follows the `@`) can mean on the day
    /// `today`. With nothing typed: today. A word that starts "today",
    /// "tomorrow", "yesterday" or a weekday offers those, a weekday being
    /// the next one after today. A typed date offers itself.
    public static func offers(for query: String, today: Day) -> [DateOffer] {
        let q = spaced(query).trimmingCharacters(in: CharacterSet(charactersIn: " "))
        func offer(_ label: String, _ d: Day) -> DateOffer { DateOffer(label: label, hint: words(d), words: words(d)) }
        if q.isEmpty { return [offer("Today", today)] }
        if letters(q) {
            let low = q.lowercased()
            var named: [(String, Day)] = [("Today", today), ("Tomorrow", plus(today, 1)), ("Yesterday", plus(today, -1))]
            for ahead in 1...7 {
                let d = plus(today, ahead)
                named.append((weekdays[weekday(d)], d))
            }
            return named.filter { $0.0.lowercased().hasPrefix(low) }.prefix(most).map { offer($0.0, $0.1) }
        }
        guard let d = typed(q, today) else { return [] }
        return [DateOffer(label: words(d), hint: weekdays[weekday(d)], words: words(d))]
    }

    /// Whether `query` is the start of a typed date that what is typed
    /// next could finish: "5 ", "5 de", "dec ", "5/", "05-12-".
    public static func begun(_ query: String) -> Bool {
        var q = spaced(query).lowercased()
        if q.hasPrefix(" ") { q.removeFirst() }
        if let (first, second) = pair(q) {
            if digits(first, 1, 2) != nil, second.allSatisfy(isLetter) {
                let start = String(second)
                return months.contains { $0.lowercased().hasPrefix(start) }
            }
            if letters(first), second.count <= 2, second.allSatisfy(isDigit) { return month(named: String(first)) > 0 }
            return false
        }
        // `/^\d{1,2}([/-](\d{1,2}([/-]\d{0,4})?)?)?$/`
        let parts = q.unicodeScalars.split(omittingEmptySubsequences: false) { $0 == "/" || $0 == "-" }
        guard (1...3).contains(parts.count), digits(parts[0], 1, 2) != nil else { return false }
        if parts.count == 1 { return true }
        if parts.count == 2 { return parts[1].isEmpty || digits(parts[1], 1, 2) != nil }
        return digits(parts[1], 1, 2) != nil && parts[2].count <= 4 && parts[2].allSatisfy(isDigit)
    }

    /* ---------- A day in a date tag's line, and the words that name one ---------- */

    /// A day as a date tag's line holds it: "2026-12-20", the date YAML and
    /// every Markdown tool read, which sorts as text.
    public static func iso(_ d: Day) -> String {
        func pad(_ n: Int, _ width: Int) -> String {
            let digits = String(n)
            return String(repeating: "0", count: max(0, width - digits.count)) + digits
        }
        return "\(pad(d.year, 4))-\(pad(d.month, 2))-\(pad(d.day, 2))"
    }

    /// The day a line's value holds, when it is a day written "2026-12-20"
    /// that exists: nothing else is one.
    public static func day(iso value: String) -> Day? {
        let parts = Substring(value).unicodeScalars.split(separator: "-", omittingEmptySubsequences: false)
        guard parts.count == 3, parts[0].count == 4, parts[1].count == 2, parts[2].count == 2,
              let year = digits(parts[0], 4, 4), let month = digits(parts[1], 2, 2), let day = digits(parts[2], 2, 2)
        else { return nil }
        let d = Day(year: year, month: month, day: day)
        return exists(d) ? d : nil
    }

    /// A day as a date tag's chip shows it: "Dec 20", with the year when it
    /// isn't `today`'s, "Dec 20, 2027".
    public static func short(_ d: Day, today: Day) -> String {
        "\(months[d.month - 1].prefix(3)) \(d.day)" + (d.year == today.year ? "" : ", \(d.year)")
    }

    /// The day `words` name, whole: a day written "2026-12-20", `today`,
    /// `tomorrow`, `yesterday`, a weekday (the next one, as the `@` list's),
    /// the words the `@` list writes ("December 20, 2026"), or a date typed as
    /// it reads one ("dec 20", "20/12/2026"). Any case. Where a filter or a
    /// date tag's picker takes words; never a part of a word, which only the
    /// `@` list offers from.
    public static func named(_ words: String, today: Day) -> Day? {
        let q = spaced(words).trimmingCharacters(in: CharacterSet(charactersIn: " "))
        if let iso = day(iso: q) { return iso }
        let low = q.lowercased()
        if low == "today" { return today }
        if low == "tomorrow" { return plus(today, 1) }
        if low == "yesterday" { return plus(today, -1) }
        for ahead in 1...7 {
            let d = plus(today, ahead)
            if weekdays[weekday(d)].lowercased() == low { return d }
        }
        // The words the `@` list writes: "December 20, 2026".
        let parts = q.unicodeScalars.split(separator: " ", omittingEmptySubsequences: false)
        if parts.count == 3, letters(parts[0]), parts[1].last == ",",
           let dayWritten = digits(parts[1].dropLast(), 1, 2), let year = digits(parts[2], 4, 4) {
            let d = Day(year: year, month: month(named: String(parts[0])), day: dayWritten)
            return d.month > 0 && exists(d) ? d : nil
        }
        return typed(q, today)
    }

    /// The calendar a day is counted on here: this device's zone.
    private static var here: Calendar {
        var calendar = Calendar(identifier: .gregorian)
        calendar.timeZone = .current
        return calendar
    }

    /// The day `date` falls on, as this device has it.
    public static func day(of date: Date) -> Day {
        let at = here.dateComponents([.year, .month, .day], from: date)
        return Day(year: at.year ?? 1970, month: at.month ?? 1, day: at.day ?? 1)
    }

    /// The start of `d` here: what a date picker holds for it.
    public static func date(of d: Day) -> Date {
        here.date(from: DateComponents(year: d.year, month: d.month, day: d.day)) ?? Date()
    }

    /// Today, as this device has it.
    public static func today() -> Day { day(of: Date()) }
}

// Cloudflare usage: what the domain's Cloudflare account used, as
// Cloudflare's analytics count it, against what its plan allows
// (cloud-worker/src/usage.ts) — the superadmin's and the owners'
// (`usage.see`). The Mac's view (src/UsageView.tsx) on this iPhone; its
// numbers and words are the Mac's (src/usageWords.ts — change both).
//
// Asked when the screen opens and when it is pulled down, never on a timer:
// each look is one request to the domain, and two from it to Cloudflare.

import Foundation
import Observation

/// The measures counted a day.
public enum UsageMeasure: String, CaseIterable, Sendable {
    case rowsWritten
    case rowsRead
    case requests

    public var title: String {
        switch self {
        case .rowsWritten: "Database rows written"
        case .rowsRead: "Database rows read"
        case .requests: "Requests"
        }
    }

    public var unit: String {
        switch self {
        case .rowsWritten, .rowsRead: "rows"
        case .requests: "requests"
        }
    }

    /// The measure's share of a day.
    public func of(_ day: UsageDay) -> UsageShare {
        switch self {
        case .rowsWritten: day.rowsWritten
        case .rowsRead: day.rowsRead
        case .requests: day.requests
        }
    }

    /// The measure's share of a column.
    public func of(_ slot: UsageSlot) -> UsageShare {
        switch self {
        case .rowsWritten: slot.rowsWritten
        case .rowsRead: slot.rowsRead
        case .requests: slot.requests
        }
    }

    /// What the plan allows of it.
    public func allowance(_ answer: UsageAnswer) -> UsageAllowance {
        switch self {
        case .rowsWritten: answer.allowances.rowsWritten
        case .rowsRead: answer.allowances.rowsRead
        case .requests: answer.allowances.requests
        }
    }
}

/// How far back the screen looks: the last 24 hours by the hour, or the last
/// 7 or 31 UTC days by the day — all out of the one answer.
public enum UsageRange: String, CaseIterable, Sendable {
    case day
    case week
    case month

    public var label: String {
        switch self {
        case .day: "1 day"
        case .week: "1 week"
        case .month: "1 month"
        }
    }
}

/// One column of a chart and one row of the numbers: a UTC day, or an hour
/// of the last day. `now` is the last, still counting.
public struct UsageSlot: Equatable, Sendable {
    /// "2026-12-10", or the hour's start in ms.
    public let key: String
    public let label: String
    public let now: Bool
    public let requests: UsageShare
    public let cutOff: Int
    public let cpuMedian: Double?
    public let cpuSlowest: Double?
    public let rowsRead: UsageShare
    public let rowsWritten: UsageShare
}

/// One of R2's meters: what is stored, or a class of operations this month.
public struct UsageMeter: Equatable, Sendable {
    public let title: String
    public let value: Int
    public let of: Int
    public let line: String
    public let note: String?

    public init(title: String, value: Int, of: Int, line: String, note: String?) {
        self.title = title
        self.value = value
        self.of = of
        self.line = line
        self.note = note
    }
}

/// How full a meter is, for its colour: past 80% needs watching, past 100%
/// is over.
public enum UsageLevel: Sendable {
    case ok
    case near
    case over
}

/// The usage screen's numbers and words, the Mac's (src/usageWords.ts).
public enum UsageWords {
    public static let title = "Cloudflare usage"

    private static let months = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"]

    /// Numbers as the Mac writes them, whatever this device's region: the
    /// two say the same.
    private static let english = Locale(identifier: "en_US")

    /// A whole number in full: 1,240.
    public static func full(_ n: Int) -> String { LimitWords.count(n, locale: english) }

    /// To one decimal place, without a trailing ".0": 62, 11.3.
    private static func tenth(_ v: Double) -> String {
        let r = (v * 10).rounded() / 10
        return r == r.rounded() ? String(Int(r)) : String(format: "%.1f", r)
    }

    /// A count as the view prints it: in full under 10,000, then 12.3K,
    /// 4.2M, 25B.
    public static func count(_ n: Int) -> String {
        if n < 10_000 { return full(n) }
        for (size, suffix) in [(1e9, "B"), (1e6, "M"), (1e3, "K")] where Double(n) >= size {
            let v = Double(n) / size
            return "\(v >= 100 ? String(Int(v.rounded())) : tenth(v))\(suffix)"
        }
        return full(n)
    }

    /// An allowance in words: 100,000, 5 million, 25 billion.
    public static func amount(_ n: Int) -> String {
        if n >= 1_000_000_000, n % 100_000_000 == 0 { return "\(tenth(Double(n) / 1e9)) billion" }
        if n >= 1_000_000, n % 100_000 == 0 { return "\(tenth(Double(n) / 1e6)) million" }
        return full(n)
    }

    /// Bytes, in Cloudflare's decimal units: 12 KB, 7.5 MB, 86 MB, 10 GB.
    public static func bytes(_ n: Int) -> String {
        for (size, unit) in [(1e9, "GB"), (1e6, "MB"), (1e3, "KB")] where Double(n) >= size {
            let v = Double(n) / size
            return "\(v >= 10 ? String(Int(v.rounded())) : tenth(v)) \(unit)"
        }
        return "\(n) bytes"
    }

    /// `n` as a share of `of`: 62%, 1.3%, under 0.1%, 0%.
    public static func percent(_ n: Int, of: Int) -> String {
        guard of > 0, n > 0 else { return "0%" }
        let p = Double(n) / Double(of) * 100
        if p < 0.1 { return "under 0.1%" }
        if p < 10 { return "\(tenth(p))%" }
        return "\(Int(p.rounded()))%"
    }

    /// "Dec 10" from "2026-12-10" — or "Today" for the answer's last day.
    public static func dayName(_ day: String, today: String? = nil) -> String {
        if day == today { return "Today" }
        let parts = day.split(separator: "-").compactMap { Int($0) }
        guard parts.count == 3 else { return day }
        let month = (1...12).contains(parts[1]) ? months[parts[1] - 1] : "?"
        return "\(month) \(parts[2])"
    }

    /// What the plan allows of a measure, in words: "100,000 a day",
    /// "10 million included a month".
    public static func allowance(_ a: UsageAllowance) -> String {
        a.per == "day" ? "\(amount(a.amount)) a day" : "\(amount(a.amount)) included a month"
    }

    /// The answer's last day: today, so far.
    public static func today(_ u: UsageAnswer) -> UsageDay? { u.days.last }

    /// The columns a range shows, oldest first. `hourName` says an hour's
    /// start in this device's time.
    public static func slots(_ u: UsageAnswer, _ range: UsageRange, hourName: (Int) -> String) -> [UsageSlot] {
        if range == .day {
            return u.hours.enumerated().map { i, h in
                let now = i == u.hours.count - 1
                return UsageSlot(
                    key: String(h.hour), label: now ? "This hour" : hourName(h.hour), now: now, requests: h.requests,
                    cutOff: h.cutOff, cpuMedian: h.cpuMedian, cpuSlowest: h.cpuSlowest, rowsRead: h.rowsRead, rowsWritten: h.rowsWritten
                )
            }
        }
        let last = today(u)?.day
        return (range == .week ? Array(u.days.suffix(7)) : u.days).map { d in
            UsageSlot(
                key: d.day, label: dayName(d.day, today: last), now: d.day == last, requests: d.requests, cutOff: d.cutOff,
                cpuMedian: d.cpuMedian, cpuSlowest: d.cpuSlowest, rowsRead: d.rowsRead, rowsWritten: d.rowsWritten
            )
        }
    }

    /// When a column was, in a sentence: "on Dec 10", "today", "at 5:30 AM".
    private static func when(_ slot: UsageSlot, _ range: UsageRange, hourName: (Int) -> String) -> String {
        if range == .day { return "at \(hourName(Int(slot.key) ?? 0))" }
        return slot.now ? "today" : "on \(slot.label)"
    }

    /// What a range covers, in a sentence: "in the last 24 hours".
    private static func span(_ range: UsageRange, _ n: Int) -> String {
        range == .day ? "in the last 24 hours" : "in these \(n) days"
    }

    /// The account's busiest column for a measure — the latest of equals —
    /// or nil when every one counted nothing.
    public static func busiest(_ columns: [UsageSlot], _ m: UsageMeasure) -> (slot: UsageSlot, value: Int)? {
        var best: (slot: UsageSlot, value: Int)?
        for slot in columns {
            let value = m.of(slot).account
            if value > 0, value >= (best?.value ?? 0) { best = (slot, value) }
        }
        return best
    }

    /// The account's count of a measure over the UTC month so far.
    public static func monthSoFar(_ u: UsageAnswer, _ m: UsageMeasure) -> Int {
        u.days.filter { $0.day >= u.month }.reduce(0) { $0 + m.of($1).account }
    }

    /// The line beneath a measure's title. On a plan whose allowance is a
    /// day's, today against it, and the range's busiest day — or, by the
    /// hour, the last 24 hours; on one whose allowance is a month's, the
    /// month so far.
    public static func summary(_ u: UsageAnswer, _ m: UsageMeasure, _ range: UsageRange, hourName: (Int) -> String) -> String {
        let allowance = m.allowance(u)
        let columns = slots(u, range, hourName: hourName)
        let lastDay = range == .day ? "\(count(columns.reduce(0) { $0 + m.of($1).account })) in the last 24 hours" : nil
        if allowance.per == "month" {
            let month = monthSoFar(u, m)
            let so = "\(count(month)) this month, \(percent(month, of: allowance.amount)) of \(amount(allowance.amount)) included"
            return lastDay.map { "\($0) · \(so)" } ?? so
        }
        let today = today(u).map { m.of($0).account } ?? 0
        if let lastDay {
            return "Today so far \(count(today)), \(percent(today, of: allowance.amount)) of the day’s \(amount(allowance.amount)) · \(lastDay)"
        }
        let so = "Today \(count(today))"
        guard let top = busiest(columns, m) else { return so }
        return "\(so) · busiest \(count(top.value)) on \(top.slot.label), \(percent(top.value, of: allowance.amount)) of the day’s \(amount(allowance.amount))"
    }

    /// Whether others on the account hold enough of a share to say this
    /// domain's part apart: a hundredth of it or more.
    public static func othersHold(_ s: UsageShare) -> Bool {
        s.account > s.domain && Double(s.account - s.domain) >= Double(s.account) / 100
    }

    /// Whether any of the account's count of a measure is another worker's
    /// or database's: then the view tells this domain's part apart.
    public static func othersCount(_ columns: [UsageSlot], _ m: UsageMeasure) -> Bool {
        columns.contains { m.of($0).account > m.of($0).domain }
    }

    /// Cloudflare's own count of the worker's requests it cut off, in the
    /// range.
    public static func cutOffs(_ u: UsageAnswer, _ range: UsageRange, hourName: (Int) -> String) -> String {
        let columns = slots(u, range, hourName: hourName)
        let cut = columns.filter { $0.cutOff > 0 }.reversed()
        if cut.isEmpty { return "Cloudflare cut off none of the worker’s requests \(span(range, columns.count))." }
        let total = cut.reduce(0) { $0 + $1.cutOff }
        let listed = cut.prefix(4).map { "\(count($0.cutOff)) \(when($0, range, hourName: hourName))" }
        let rest = cut.count - 4
        let unit = range == .day ? "hour" : "day"
        let more = rest > 0 ? ", and \(rest) more \(unit)\(rest == 1 ? "" : "s")" : ""
        return "Cloudflare cut off \(count(total)) of the worker’s request\(total == 1 ? "" : "s") \(span(range, columns.count)): \(listed.joined(separator: ", "))\(more)."
    }

    /// A CPU time, in ms.
    public static func ms(_ v: Double) -> String { "\(v < 10 ? tenth(v) : String(Int(v.rounded()))) ms" }

    /// The line beneath the CPU chart's title: the last column with any.
    public static func cpuSummary(_ u: UsageAnswer, _ range: UsageRange, hourName: (Int) -> String) -> String {
        let columns = slots(u, range, hourName: hourName)
        guard let last = columns.last(where: { $0.cpuMedian != nil && $0.cpuSlowest != nil }),
              let median = last.cpuMedian, let slowest = last.cpuSlowest
        else { return "No requests \(span(range, columns.count))" }
        return "\(last.label): half under \(ms(median)), the slowest 1% over \(ms(slowest))"
    }

    /// What the CPU chart's line means, on a plan that has one.
    public static func cpuNote(_ u: UsageAnswer) -> String? {
        u.allowances.cpuMs.map {
            "Workers Free stops a request past \($0) ms of CPU and answers it with an error, so a day whose slowest 1% passes the line is a day some were cut off or close to it."
        }
    }

    /// The database's size against what one may hold, and the account's
    /// when it has others.
    public static func database(_ u: UsageAnswer) -> (line: String, account: String?) {
        let a = u.allowances
        let line = "\(bytes(u.database.domain)) of \(bytes(a.database)), \(percent(u.database.domain, of: a.database))"
        let account = othersHold(u.database)
            ? "Every database on the account: \(bytes(u.database.account)) of \(bytes(a.databases)), \(percent(u.database.account, of: a.databases))"
            : nil
        return (line, account)
    }

    /// R2's three: storage, writes and reads this month — the account's,
    /// which the free allowance is, with this domain's part when others
    /// share it.
    public static func bucketMeters(_ u: UsageAnswer) -> [UsageMeter] {
        let a = u.allowances
        func part(_ s: UsageShare, _ say: (Int) -> String) -> String? {
            othersHold(s) ? "This domain’s part: \(say(s.domain))." : nil
        }
        let objects = "\(full(u.objects)) object\(u.objects == 1 ? "" : "s") in this domain’s bucket."
        return [
            UsageMeter(
                title: "Stored", value: u.bucket.account, of: a.bucket,
                line: "\(bytes(u.bucket.account)) of \(bytes(a.bucket)) free, \(percent(u.bucket.account, of: a.bucket))",
                note: [part(u.bucket, bytes), objects].compactMap { $0 }.joined(separator: " ")
            ),
            UsageMeter(
                title: "Writes this month (class A)", value: u.classA.account, of: a.classA,
                line: "\(count(u.classA.account)) of \(amount(a.classA)) free, \(percent(u.classA.account, of: a.classA))",
                note: part(u.classA, count)
            ),
            UsageMeter(
                title: "Reads this month (class B)", value: u.classB.account, of: a.classB,
                line: "\(count(u.classB.account)) of \(amount(a.classB)) free, \(percent(u.classB.account, of: a.classB))",
                note: part(u.classB, count)
            ),
        ]
    }

    /// How full a meter is.
    public static func level(_ value: Int, of: Int) -> UsageLevel {
        let p = of > 0 ? Double(value) / Double(of) : 0
        return p >= 1 ? .over : p >= 0.8 ? .near : .ok
    }

    /// A nice top for a chart's scale and its gridlines: the largest of the
    /// values and the line drawn, in at most five steps of 1, 2, 2.5 or 5 of
    /// a power of ten — so a round limit lands on a gridline.
    public static func scale(_ top: Double) -> (max: Double, ticks: [Double]) {
        guard top > 0 else { return (1, [0, 1]) }
        let raw = top / 5
        let power = pow(10, (log10(raw)).rounded(.down))
        let step = [1, 2, 2.5, 5, 10].map { $0 * power }.first { $0 >= raw } ?? 10 * power
        let max = (top / step).rounded(.up) * step
        return (max, stride(from: 0, through: max + step / 2, by: step).map { $0 })
    }

    /// What the screen says of the days it counts, and how current they are.
    public static func intro(_ domain: String, plan: CloudPlan?) -> String {
        let resets = plan == .paid
            ? "the month’s allowances start again on the 1st"
            : "the daily allowances start again at midnight UTC"
        return "Cloudflare’s own counts for the whole account \(domain) is on, since the plan’s allowances are the account’s. Days are UTC: \(resets)."
    }

    /// The table's two numbers: this domain's and the whole account's.
    public static func both(_ s: UsageShare) -> String {
        s.account > s.domain ? "\(full(s.domain)) · \(full(s.account))" : full(s.account)
    }

    public static let bothNote = "Where two numbers stand, the first is this domain’s and the second the whole account’s."
}

/// The usage screen: the worker's answer, asked when it opens and again when
/// pulled down.
@MainActor
@Observable
public final class UsageModel {
    public let workspace: Workspace
    public private(set) var answer: UsageAnswer?
    public private(set) var phase: LoadPhase = .idle
    /// Why the last refresh didn't come, while an earlier answer shows.
    public var problem: String?

    public init(workspace: Workspace) {
        self.workspace = workspace
    }

    public func load() async {
        if answer == nil { phase = .loading }
        problem = nil
        do {
            answer = try await Engine.shared.call("cloud_usage", ["root": .string(workspace.root)])
            phase = .loaded
        } catch {
            let message = (error as? DoklinError)?.message ?? error.localizedDescription
            if answer == nil { phase = .failed(message) } else { problem = message }
        }
    }
}

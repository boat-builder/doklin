// Cloudflare usage as this iPhone reads it: the engine's answer decoded, and
// what the screen says of it in the Mac's words (src/usageWords.ts). The
// expected sentences are what the Mac's module says of the same answer. No
// engine, no worker: the answer itself is the worker's, held by its tests.

import XCTest
@testable import DoklinKit

final class UsageTests: XCTestCase {
    /// 31 days to 2026-12-11, Dec 10 the busy one: 60 requests cut off then,
    /// and 3 on Dec 6. Others on the account send requests and hold a second
    /// database and bucket; the rows are this domain's alone. The 24 hours
    /// to 01:00 UTC on Dec 11, 4 requests cut off at 22:00 on Dec 10.
    private func answer(_ plan: String = "free") throws -> UsageAnswer {
        let paid = plan == "paid"
        var calendar = Calendar(identifier: .gregorian)
        calendar.timeZone = TimeZone(identifier: "UTC")!
        let end = calendar.date(from: DateComponents(year: 2026, month: 12, day: 11))!
        let format = DateFormatter()
        format.calendar = calendar
        format.timeZone = calendar.timeZone
        format.dateFormat = "yyyy-MM-dd"
        let days = (0..<31).map { k -> String in
            let i = 30 - k
            let busy = i == 1
            let written = busy ? 61950 : 1200 + ((k * 37) % 9) * 420
            let read = busy ? 360_290 : 26000 + ((k * 53) % 11) * 9000
            let requests = busy ? 6900 : 1800 + ((k * 29) % 7) * 310
            let day = format.string(from: calendar.date(byAdding: .day, value: -i, to: end)!)
            return """
            {"day":"\(day)","requests":{"domain":\(requests),"account":\(requests + 1200)},"cutOff":\(busy ? 60 : i == 5 ? 3 : 0),
             "cpuMedian":\(i == 0 ? 2.4 : 3),"cpuSlowest":\(busy ? 76 : 18.5),
             "rowsRead":{"domain":\(read),"account":\(read)},"rowsWritten":{"domain":\(written),"account":\(written)}}
            """
        }
        let start = Int(end.timeIntervalSince1970 * 1000)
        let hours = (0..<24).map { k -> String in
            let rows = k == 20 ? 9000 : 40 + k * 5
            return """
            {"hour":\(start + 3_600_000 - (23 - k) * 3_600_000),"requests":{"domain":\(60 + k * 3),"account":\(110 + k * 3)},
             "cutOff":\(k == 20 ? 4 : 0),"cpuMedian":\(k == 23 ? 1.9 : 2.5),"cpuSlowest":\(k == 20 ? 41 : 12),
             "rowsRead":{"domain":\(900 + k * 40),"account":\(900 + k * 40)},"rowsWritten":{"domain":\(rows),"account":\(rows)}}
            """
        }
        let allowances = paid
            ? """
            {"requests":{"amount":10000000,"per":"month"},"rowsRead":{"amount":25000000000,"per":"month"},
             "rowsWritten":{"amount":50000000,"per":"month"},"database":10000000000,"databases":5000000000,
             "bucket":10000000000,"classA":1000000,"classB":10000000,"cpuMs":null}
            """
            : """
            {"requests":{"amount":100000,"per":"day"},"rowsRead":{"amount":5000000,"per":"day"},
             "rowsWritten":{"amount":100000,"per":"day"},"database":500000000,"databases":5000000000,
             "bucket":10000000000,"classA":1000000,"classB":10000000,"cpuMs":10}
            """
        let json = """
        {"plan":"\(plan)","at":1796950800000,"days":[\(days.joined(separator: ","))],"hours":[\(hours.joined(separator: ","))],
         "database":{"domain":7467008,"account":9467008},"bucket":{"domain":86217994,"account":186218994},
         "objects":2708,"month":"2026-12-01","classA":{"domain":11264,"account":11264},
         "classB":{"domain":57730,"account":57735},"allowances":\(allowances)}
        """
        return try JSONDecoder().decode(UsageAnswer.self, from: Data(json.utf8))
    }

    func testTheEnginesAnswerIsRead() throws {
        let free = try answer()
        XCTAssertEqual(free.plan, .free)
        XCTAssertEqual(free.days.count, 31)
        XCTAssertEqual(free.days.first?.day, "2026-11-11")
        XCTAssertEqual(free.days.last?.day, "2026-12-11")
        XCTAssertEqual(free.days[29].rowsWritten, UsageShare(domain: 61950, account: 61950))
        XCTAssertEqual(free.allowances.rowsWritten.per, "day")
        XCTAssertEqual(free.allowances.cpuMs, 10)
        let paid = try answer("paid")
        XCTAssertEqual(paid.allowances.rowsRead.amount, 25_000_000_000)
        XCTAssertNil(paid.allowances.cpuMs)

        let quiet = try JSONDecoder().decode(
            UsageDay.self,
            from: Data(#"{"day":"2026-12-01","requests":{"domain":0,"account":0},"cutOff":0,"cpuMedian":null,"cpuSlowest":null,"rowsRead":{"domain":0,"account":0},"rowsWritten":{"domain":0,"account":0}}"#.utf8)
        )
        XCTAssertNil(quiet.cpuMedian, "a day the worker answered nothing has no CPU")
    }

    func testNumbersInTheMacsWords() {
        XCTAssertEqual(
            [0, 999, 9999, 10000, 61950, 113_680, 360_290, 5_000_000, 25_000_000_000].map(UsageWords.count),
            ["0", "999", "9,999", "10K", "62K", "114K", "360K", "5M", "25B"]
        )
        XCTAssertEqual(
            [100_000, 5_000_000, 25_000_000_000, 1_000_000, 12345].map(UsageWords.amount),
            ["100,000", "5 million", "25 billion", "1 million", "12,345"]
        )
        XCTAssertEqual(
            [512, 7_467_008, 86_217_994, 10_000_000_000, 1500].map(UsageWords.bytes),
            ["512 bytes", "7.5 MB", "86 MB", "10 GB", "1.5 KB"]
        )
        XCTAssertEqual(
            [(0, 5), (1, 100_000), (61950, 100_000), (1300, 100_000), (86_217_994, 10_000_000_000)].map { UsageWords.percent($0, of: $1) },
            ["0%", "under 0.1%", "62%", "1.3%", "0.9%"]
        )
        XCTAssertEqual([2.43, 9.96, 18.5, 76].map(UsageWords.ms), ["2.4 ms", "10 ms", "19 ms", "76 ms"])
        XCTAssertEqual(UsageWords.dayName("2026-12-10"), "Dec 10")
        XCTAssertEqual(UsageWords.dayName("2026-12-11", today: "2026-12-11"), "Today")
        XCTAssertEqual(UsageWords.allowance(UsageAllowance(amount: 100_000, per: "day")), "100,000 a day")
        XCTAssertEqual(UsageWords.allowance(UsageAllowance(amount: 10_000_000, per: "month")), "10 million included a month")
        XCTAssertEqual(UsageWords.level(1, of: 10), .ok)
        XCTAssertEqual(UsageWords.level(8, of: 10), .near)
        XCTAssertEqual(UsageWords.level(10, of: 10), .over)
    }

    func testAScaleLandsTheLimitOnAGridline() {
        XCTAssertEqual(UsageWords.scale(100_000).ticks, [0, 20000, 40000, 60000, 80000, 100_000])
        XCTAssertEqual(UsageWords.scale(61950).max, 80000)
        XCTAssertEqual(UsageWords.scale(5_000_000).ticks, [0, 1_000_000, 2_000_000, 3_000_000, 4_000_000, 5_000_000])
        XCTAssertEqual(UsageWords.scale(76).ticks, [0, 20, 40, 60, 80])
        XCTAssertEqual(UsageWords.scale(10).ticks, [0, 2, 4, 6, 8, 10])
        XCTAssertEqual(UsageWords.scale(0).ticks, [0, 1])
    }

    /// An hour as the Mac's check of these words names it: its UTC start.
    private func hourName(_ ms: Int) -> String {
        let format = DateFormatter()
        format.timeZone = TimeZone(identifier: "UTC")
        format.dateFormat = "HH:mm"
        return format.string(from: Date(timeIntervalSince1970: Double(ms) / 1000))
    }

    func testOnFreeEachDayIsSetAgainstTheDays() throws {
        let u = try answer()
        XCTAssertEqual(
            UsageWords.summary(u, .rowsWritten, .month, hourName: hourName), "Today 2,460 · busiest 62K on Dec 10, 62% of the day’s 100,000"
        )
        XCTAssertEqual(
            UsageWords.summary(u, .rowsRead, .month, hourName: hourName), "Today 80K · busiest 360K on Dec 10, 7.2% of the day’s 5 million"
        )
        XCTAssertEqual(
            UsageWords.summary(u, .requests, .month, hourName: hourName), "Today 3,620 · busiest 8,100 on Dec 10, 8.1% of the day’s 100,000"
        )
        XCTAssertEqual(
            UsageWords.cutOffs(u, .month, hourName: hourName),
            "Cloudflare cut off 63 of the worker’s requests in these 31 days: 60 on Dec 10, 3 on Dec 6."
        )
        XCTAssertEqual(UsageWords.cpuSummary(u, .month, hourName: hourName), "Today: half under 2.4 ms, the slowest 1% over 19 ms")
        XCTAssertEqual(
            UsageWords.cpuNote(u),
            "Workers Free stops a request past 10 ms of CPU and answers it with an error, so a day whose slowest 1% passes the line is a day some were cut off or close to it."
        )
        let month = UsageWords.slots(u, .month, hourName: hourName)
        XCTAssertTrue(UsageWords.othersCount(month, .requests), "others on the account send requests")
        XCTAssertFalse(UsageWords.othersCount(month, .rowsWritten))
    }

    func testOnPaidTheMonthIsSetAgainstWhatItIncludes() throws {
        let u = try answer("paid")
        XCTAssertEqual(UsageWords.summary(u, .rowsWritten, .month, hourName: hourName), "90.3K this month, 0.2% of 50 million included")
        XCTAssertEqual(UsageWords.summary(u, .rowsRead, .month, hourName: hourName), "1M this month, under 0.1% of 25 billion included")
        XCTAssertEqual(UsageWords.summary(u, .requests, .month, hourName: hourName), "47.1K this month, 0.5% of 10 million included")
        XCTAssertEqual(
            UsageWords.summary(u, .rowsWritten, .day, hourName: hourName),
            "11.2K in the last 24 hours · 90.3K this month, 0.2% of 50 million included"
        )
        XCTAssertNil(UsageWords.cpuNote(u), "Paid has no 10 ms line")
    }

    func testADayByTheHourAndAWeekByTheDay() throws {
        let u = try answer()
        let day = UsageWords.slots(u, .day, hourName: hourName)
        XCTAssertEqual(day.count, 24)
        XCTAssertEqual([day[0].label, day[1].label, day[23].label], ["02:00", "03:00", "This hour"])
        XCTAssertTrue(day[23].now)
        XCTAssertEqual(
            UsageWords.summary(u, .rowsWritten, .day, hourName: hourName),
            "Today so far 2,460, 2.5% of the day’s 100,000 · 11.2K in the last 24 hours"
        )
        XCTAssertEqual(
            UsageWords.summary(u, .requests, .day, hourName: hourName),
            "Today so far 3,620, 3.6% of the day’s 100,000 · 3,468 in the last 24 hours"
        )
        XCTAssertEqual(
            UsageWords.cutOffs(u, .day, hourName: hourName), "Cloudflare cut off 4 of the worker’s requests in the last 24 hours: 4 at 22:00."
        )
        XCTAssertEqual(UsageWords.cpuSummary(u, .day, hourName: hourName), "This hour: half under 1.9 ms, the slowest 1% over 12 ms")

        let week = UsageWords.slots(u, .week, hourName: hourName)
        XCTAssertEqual([week[0].label, week[1].label, week[6].label], ["Dec 5", "Dec 6", "Today"])
        XCTAssertEqual(
            UsageWords.cutOffs(u, .week, hourName: hourName),
            "Cloudflare cut off 63 of the worker’s requests in these 7 days: 60 on Dec 10, 3 on Dec 6."
        )
        XCTAssertEqual(
            UsageWords.summary(u, .rowsWritten, .week, hourName: hourName), "Today 2,460 · busiest 62K on Dec 10, 62% of the day’s 100,000"
        )
        XCTAssertEqual(UsageWords.slots(u, .month, hourName: hourName).count, 31)
    }

    func testTheDatabaseAndTheBucket() throws {
        let u = try answer()
        let database = UsageWords.database(u)
        XCTAssertEqual(database.line, "7.5 MB of 500 MB, 1.5%")
        XCTAssertEqual(database.account, "Every database on the account: 9.5 MB of 5 GB, 0.2%")
        XCTAssertEqual(
            UsageWords.bucketMeters(u),
            [
                UsageMeter(
                    title: "Stored", value: 186_218_994, of: 10_000_000_000, line: "186 MB of 10 GB free, 1.9%",
                    note: "This domain’s part: 86 MB. 2,708 objects in this domain’s bucket."
                ),
                UsageMeter(title: "Writes this month (class A)", value: 11264, of: 1_000_000, line: "11.3K of 1 million free, 1.1%", note: nil),
                UsageMeter(title: "Reads this month (class B)", value: 57735, of: 10_000_000, line: "57.7K of 10 million free, 0.6%", note: nil),
            ],
            "five more reads elsewhere on the account are too few to tell this domain's part apart"
        )
    }

    func testAQuietMonth() throws {
        let u = try JSONDecoder().decode(
            UsageAnswer.self,
            from: Data(
                """
                {"plan":"free","at":0,"days":[{"day":"2026-12-11","requests":{"domain":0,"account":0},"cutOff":0,"cpuMedian":null,"cpuSlowest":null,
                 "rowsRead":{"domain":0,"account":0},"rowsWritten":{"domain":0,"account":0}}],
                 "database":{"domain":0,"account":0},"bucket":{"domain":0,"account":0},"hours":[],"objects":1,"month":"2026-12-01",
                 "classA":{"domain":0,"account":0},"classB":{"domain":0,"account":0},
                 "allowances":{"requests":{"amount":100000,"per":"day"},"rowsRead":{"amount":5000000,"per":"day"},
                 "rowsWritten":{"amount":100000,"per":"day"},"database":500000000,"databases":5000000000,
                 "bucket":10000000000,"classA":1000000,"classB":10000000,"cpuMs":10}}
                """.utf8
            )
        )
        XCTAssertEqual(UsageWords.summary(u, .requests, .month, hourName: hourName), "Today 0")
        XCTAssertTrue(UsageWords.cutOffs(u, .month, hourName: hourName).hasPrefix("Cloudflare cut off none of the worker’s requests"))
        XCTAssertEqual(UsageWords.cpuSummary(u, .day, hourName: hourName), "No requests in the last 24 hours")
        XCTAssertEqual(UsageWords.bucketMeters(u)[0].note, "1 object in this domain’s bucket.")
    }
}

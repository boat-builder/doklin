import Charts
import DoklinKit
import SwiftUI

/// Cloudflare usage: what the domain's Cloudflare account used, as
/// Cloudflare's analytics count it, against what its plan allows — the
/// Mac's view (src/UsageView.tsx), in its words (`UsageWords`). The
/// superadmin's and the owners': Settings offers it to nobody else.
///
/// The database leads: D1's rows written are the allowance a workspace comes
/// nearest. The allowances are the account's, so each chart is the
/// account's, this domain's part in the accent and the rest in grey. Asked
/// when the screen opens and when it is pulled down, never on a timer.
struct UsageView: View {
    let workspace: Workspace

    @State private var model: UsageModel
    @State private var numbers = false
    @State private var range: UsageRange = .month

    init(workspace: Workspace) {
        self.workspace = workspace
        _model = State(initialValue: UsageModel(workspace: workspace))
    }

    var body: some View {
        List {
            Section {
                Text(UsageWords.intro(workspace.domain, plan: model.answer?.plan) + asOf)
                    .font(.footnote)
                    .foregroundStyle(Theme.text2)
                if model.answer != nil {
                    Picker("How far back", selection: $range) {
                        ForEach(UsageRange.allCases, id: \.self) { Text($0.label).tag($0) }
                    }
                    .pickerStyle(.segmented)
                    .accessibilityIdentifier("usage-range")
                    Picker("Show", selection: $numbers) {
                        Text("Charts").tag(false)
                        Text("Numbers").tag(true)
                    }
                    .pickerStyle(.segmented)
                    .accessibilityIdentifier("usage-show")
                }
            } header: {
                Text(workspace.domain)
                    .textCase(nil)
            }
            if let problem = model.problem {
                Section {
                    Text(problem)
                        .foregroundStyle(Theme.errorInk)
                        .accessibilityIdentifier("usage-problem")
                }
            }
            switch model.phase {
            case .failed(let why):
                Section {
                    Text(why)
                        .foregroundStyle(Theme.errorInk)
                        .accessibilityIdentifier("usage-problem")
                }
            case .idle, .loading:
                Section {
                    HStack(spacing: 10) {
                        ProgressView()
                        Text("Asking Cloudflare…")
                            .foregroundStyle(Theme.text2)
                    }
                }
            case .loaded:
                if let answer = model.answer {
                    if numbers {
                        UsageNumbers(answer: answer, range: range)
                    } else {
                        charts(answer)
                    }
                }
            }
        }
        .navigationTitle(UsageWords.title)
        .navigationBarTitleDisplayMode(.inline)
        .refreshable { await model.load() }
        .task { await model.load() }
    }

    /// When Cloudflare was asked, which its counts lag a few minutes behind.
    private var asOf: String {
        guard let at = model.answer?.at else { return "" }
        let time = Date(timeIntervalSince1970: Double(at) / 1000).formatted(date: .omitted, time: .shortened)
        return " As of \(time); Cloudflare’s counts run a few minutes behind."
    }

    @ViewBuilder private func charts(_ answer: UsageAnswer) -> some View {
        Section {
            DayColumns(answer: answer, measure: .rowsWritten, domain: workspace.domain, range: range)
            DayColumns(answer: answer, measure: .rowsRead, domain: workspace.domain, range: range)
            let database = UsageWords.database(answer)
            MeterRow(
                meter: UsageMeter(
                    title: "Stored", value: answer.database.domain, of: answer.allowances.database, line: database.line,
                    note: database.account
                )
            )
        } header: {
            Text("Database (D1)")
        }
        .listRowBackground(Theme.accentWash)
        Section {
            DayColumns(answer: answer, measure: .requests, domain: workspace.domain, range: range)
            let columns = UsageWords.slots(answer, range, hourName: hourName)
            Text(UsageWords.cutOffs(answer, range, hourName: hourName))
                .font(.footnote)
                .foregroundStyle(columns.contains { $0.cutOff > 0 } ? Theme.warnInk : Theme.text2)
                .accessibilityIdentifier("usage-cut-offs")
            CpuLines(answer: answer, range: range)
        } header: {
            Text("Worker")
        }
        Section {
            ForEach(UsageWords.bucketMeters(answer), id: \.title) { MeterRow(meter: $0) }
        } header: {
            Text("Files (R2)")
        }
    }
}

/// The grey the rest of the account is drawn in, beside this domain's accent.
private let rest = Theme.text3.opacity(0.7)
private let restName = "the rest of the account"

/// An hour's start, in this device's time: "5:30 AM".
private func hourName(_ ms: Int) -> String {
    Date(timeIntervalSince1970: Double(ms) / 1000).formatted(date: .omitted, time: .shortened)
}

/// The columns an x axis names: the first, the middle and the last.
private func axisKeys(_ columns: [UsageSlot]) -> [String] {
    guard let first = columns.first, let last = columns.last else { return [] }
    return [first.key, columns[columns.count / 2].key, last.key]
}

/// What a column is called on an axis.
private func axisName(_ key: String?, _ columns: [UsageSlot]) -> String {
    columns.first { $0.key == key }?.label ?? ""
}

/// A measure counted a day or an hour: a column each, this domain's part at
/// its foot and the rest of the account's above it, against the day's
/// allowance when the columns are days. A column touched shows its numbers.
private struct DayColumns: View {
    let answer: UsageAnswer
    let measure: UsageMeasure
    let domain: String
    let range: UsageRange

    @State private var picked: String?

    private var columns: [UsageSlot] { UsageWords.slots(answer, range, hourName: hourName) }
    private var allowance: UsageAllowance { measure.allowance(answer) }
    private var daily: Int? { allowance.per == "day" && range != .day ? allowance.amount : nil }
    private var others: Bool { UsageWords.othersCount(columns, measure) }

    var body: some View {
        let columns = self.columns
        let summary = UsageWords.summary(answer, measure, range, hourName: hourName)
        let top = max(Double(daily ?? 0), Double(columns.map { measure.of($0).account }.max() ?? 0))
        let scale = UsageWords.scale(top)
        // The surface between a column's two parts, in the chart's units:
        // about 2 points of its 120.
        let gap = scale.max / 60
        VStack(alignment: .leading, spacing: 6) {
            Text(measure.title)
                .font(.subheadline.weight(.semibold))
            Text(summary)
                .font(.footnote)
                .foregroundStyle(Theme.text2)
            Chart {
                ForEach(columns, id: \.key) { day in
                    let share = measure.of(day)
                    let own = Double(share.domain)
                    let elsewhere = Double(max(0, share.account - share.domain))
                    if own > 0 {
                        BarMark(x: .value("Day", day.key), yStart: .value("From", 0.0), yEnd: .value(measure.unit, own), width: .ratio(0.6))
                            .foregroundStyle(by: .value("Whose", domain))
                            .opacity(picked == nil || picked == day.key ? 1 : 0.45)
                    }
                    if elsewhere > 0 {
                        let from = own > 0 ? own + gap : 0
                        BarMark(
                            x: .value("Day", day.key), yStart: .value("From", from), yEnd: .value(measure.unit, max(from, own + elsewhere)),
                            width: .ratio(0.6)
                        )
                        .foregroundStyle(by: .value("Whose", restName))
                        .opacity(picked == nil || picked == day.key ? 1 : 0.45)
                    }
                }
                if let daily {
                    RuleMark(y: .value("Allowance", Double(daily)))
                        .foregroundStyle(Theme.text2)
                        .lineStyle(StrokeStyle(lineWidth: 1.5, dash: [6, 4]))
                        .annotation(position: .top, alignment: .trailing) {
                            Text(UsageWords.allowance(allowance))
                                .font(.caption2)
                                .foregroundStyle(Theme.text2)
                        }
                }
                if let picked, let day = columns.first(where: { $0.key == picked }) {
                    RuleMark(x: .value("Day", picked))
                        .foregroundStyle(Theme.text3.opacity(0.35))
                        .annotation(position: .top, spacing: 4, overflowResolution: .init(x: .fit(to: .chart), y: .disabled)) {
                            tip(day)
                        }
                }
            }
            .chartForegroundStyleScale(domain: [domain, restName], range: [Theme.accent, rest])
            .chartLegend(others ? .visible : .hidden)
            .chartYScale(domain: 0...scale.max)
            .chartYAxis {
                AxisMarks(position: .leading, values: scale.ticks) { value in
                    AxisGridLine(stroke: StrokeStyle(lineWidth: 0.5))
                    AxisValueLabel {
                        Text(UsageWords.count(Int(value.as(Double.self) ?? 0)))
                    }
                }
            }
            .chartXAxis {
                AxisMarks(values: axisKeys(columns)) { value in
                    AxisValueLabel {
                        Text(axisName(value.as(String.self), columns))
                    }
                }
            }
            .chartXSelection(value: $picked)
            .frame(height: 150)
            .accessibilityLabel(
                "\(measure.title) \(range == .day ? "an hour, the last 24 hours" : "a day, the last \(columns.count) days"). \(summary)."
            )
        }
        .padding(.vertical, 6)
        .onChange(of: range) { _, _ in picked = nil }
    }

    private func tip(_ day: UsageSlot) -> some View {
        let share = measure.of(day)
        return VStack(alignment: .leading, spacing: 2) {
            Text(day.label + (day.now ? ", so far" : ""))
                .font(.caption.weight(.semibold))
            Text("\(UsageWords.full(share.account)) \(measure.unit)")
            if let daily {
                Text("\(UsageWords.percent(share.account, of: daily)) of \(UsageWords.allowance(allowance))")
                    .foregroundStyle(Theme.text2)
            }
            if others {
                Text("\(domain): \(UsageWords.full(share.domain))")
                    .foregroundStyle(Theme.text2)
            }
            if measure == .requests, day.cutOff > 0 {
                Text("\(UsageWords.full(day.cutOff)) cut off by Cloudflare")
                    .foregroundStyle(Theme.warnInk)
            }
        }
        .font(.caption)
        .padding(8)
        .background(Theme.sheet, in: RoundedRectangle(cornerRadius: 8))
        .overlay(RoundedRectangle(cornerRadius: 8).stroke(Theme.border))
    }
}

/// CPU a request took, a day: the median and the slowest 1%, against the
/// most one may take.
private struct CpuLines: View {
    let answer: UsageAnswer
    let range: UsageRange

    @State private var picked: String?

    var body: some View {
        let columns = UsageWords.slots(answer, range, hourName: hourName)
        let summary = UsageWords.cpuSummary(answer, range, hourName: hourName)
        let limit = answer.allowances.cpuMs
        let top = max(Double(limit ?? 0), columns.compactMap(\.cpuSlowest).max() ?? 0)
        let scale = UsageWords.scale(top)
        VStack(alignment: .leading, spacing: 6) {
            Text("CPU per request")
                .font(.subheadline.weight(.semibold))
            Text(summary)
                .font(.footnote)
                .foregroundStyle(Theme.text2)
            Chart {
                if let limit {
                    RuleMark(y: .value("Limit", Double(limit)))
                        .foregroundStyle(Theme.text2)
                        .lineStyle(StrokeStyle(lineWidth: 1.5, dash: [6, 4]))
                        .annotation(position: .top, alignment: .trailing) {
                            Text("\(limit) ms")
                                .font(.caption2)
                                .foregroundStyle(Theme.text2)
                        }
                }
                ForEach(columns, id: \.key) { day in
                    if let slowest = day.cpuSlowest {
                        LineMark(x: .value("Day", day.key), y: .value("ms", slowest), series: .value("Which", "slowest 1%"))
                            .foregroundStyle(by: .value("Which", "slowest 1%"))
                            .lineStyle(StrokeStyle(lineWidth: 2, lineJoin: .round))
                    }
                    if let median = day.cpuMedian {
                        LineMark(x: .value("Day", day.key), y: .value("ms", median), series: .value("Which", "median"))
                            .foregroundStyle(by: .value("Which", "median"))
                            .lineStyle(StrokeStyle(lineWidth: 2, lineJoin: .round))
                    }
                }
                if let picked, let day = columns.first(where: { $0.key == picked }) {
                    RuleMark(x: .value("Day", picked))
                        .foregroundStyle(Theme.text3.opacity(0.35))
                        .annotation(position: .top, spacing: 4, overflowResolution: .init(x: .fit(to: .chart), y: .disabled)) {
                            tip(day)
                        }
                }
            }
            .chartForegroundStyleScale(domain: ["slowest 1%", "median"], range: [Theme.accent, Theme.text3])
            .chartYScale(domain: 0...scale.max)
            .chartYAxis {
                AxisMarks(position: .leading, values: scale.ticks) { value in
                    AxisGridLine(stroke: StrokeStyle(lineWidth: 0.5))
                    AxisValueLabel {
                        Text(UsageWords.ms(value.as(Double.self) ?? 0))
                    }
                }
            }
            .chartXAxis {
                AxisMarks(values: axisKeys(columns)) { value in
                    AxisValueLabel {
                        Text(axisName(value.as(String.self), columns))
                    }
                }
            }
            .chartXSelection(value: $picked)
            .frame(height: 150)
            .accessibilityLabel("CPU per request of the worker, \(range == .day ? "an hour" : "a day"): the median and the slowest 1%. \(summary).")
            if let note = UsageWords.cpuNote(answer) {
                Text(note)
                    .font(.footnote)
                    .foregroundStyle(Theme.text2)
            }
        }
        .padding(.vertical, 6)
        .onChange(of: range) { _, _ in picked = nil }
    }

    private func tip(_ day: UsageSlot) -> some View {
        VStack(alignment: .leading, spacing: 2) {
            Text(day.label)
                .font(.caption.weight(.semibold))
            if let median = day.cpuMedian, let slowest = day.cpuSlowest {
                Text("Median \(UsageWords.ms(median))")
                Text("Slowest 1% \(UsageWords.ms(slowest))")
            } else {
                Text("No requests")
            }
            if day.cutOff > 0 {
                Text("\(UsageWords.full(day.cutOff)) cut off by Cloudflare")
                    .foregroundStyle(Theme.warnInk)
            }
        }
        .font(.caption)
        .padding(8)
        .background(Theme.sheet, in: RoundedRectangle(cornerRadius: 8))
        .overlay(RoundedRectangle(cornerRadius: 8).stroke(Theme.border))
    }
}

/// A ratio against its allowance: a bar on a track, coloured by how near.
private struct MeterRow: View {
    let meter: UsageMeter

    private var tint: Color {
        switch UsageWords.level(meter.value, of: meter.of) {
        case .ok: Theme.accent
        case .near: Theme.warnInk
        case .over: Theme.errorInk
        }
    }

    var body: some View {
        VStack(alignment: .leading, spacing: 6) {
            HStack(alignment: .firstTextBaseline) {
                Text(meter.title)
                    .font(.subheadline.weight(.semibold))
                Spacer()
                Text(meter.line)
                    .font(.footnote)
                    .foregroundStyle(Theme.text2)
                    .multilineTextAlignment(.trailing)
            }
            ProgressView(value: meter.of > 0 ? min(1, Double(meter.value) / Double(meter.of)) : 0)
                .tint(tint)
            if let note = meter.note {
                Text(note)
                    .font(.footnote)
                    .foregroundStyle(Theme.text2)
            }
        }
        .padding(.vertical, 4)
        .accessibilityElement(children: .combine)
    }
}

/// Every number by day or hour, newest first: what the charts draw, to
/// read off.
private struct UsageNumbers: View {
    let answer: UsageAnswer
    let range: UsageRange

    var body: some View {
        Section {
            ForEach(UsageWords.slots(answer, range, hourName: hourName).reversed(), id: \.key) { day in
                VStack(alignment: .leading, spacing: 4) {
                    Text(day.label)
                        .font(.subheadline.weight(.semibold))
                    Grid(alignment: .leading, horizontalSpacing: 12, verticalSpacing: 2) {
                        figure("Rows written", UsageWords.both(day.rowsWritten))
                        figure("Rows read", UsageWords.both(day.rowsRead))
                        figure("Requests", UsageWords.both(day.requests))
                        if day.cutOff > 0 {
                            figure("Cut off", UsageWords.full(day.cutOff))
                        }
                        if let median = day.cpuMedian, let slowest = day.cpuSlowest {
                            figure("CPU", "median \(UsageWords.ms(median)), slowest 1% \(UsageWords.ms(slowest))")
                        }
                    }
                    .font(.footnote)
                }
                .padding(.vertical, 2)
                .accessibilityElement(children: .combine)
            }
        } header: {
            Text(range == .day ? "Hour" : "Day (UTC)")
        } footer: {
            Text(UsageWords.bothNote)
        }
    }

    private func figure(_ label: String, _ value: String) -> some View {
        GridRow {
            Text(label)
                .foregroundStyle(Theme.text2)
            Text(value)
                .monospacedDigit()
        }
    }
}

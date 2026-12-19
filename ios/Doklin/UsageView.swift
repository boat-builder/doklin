import Charts
import DoklinKit
import SwiftUI

/// Cloudflare usage: the plan first — the superadmin's to change, from any
/// device of theirs; the owners read it — then what the domain's Cloudflare
/// account used, as Cloudflare's analytics count it, against what its plan
/// allows. The Mac's page (src/UsageView.tsx), in its words (`UsageWords`,
/// `LimitWords`). The superadmin's and the owners': Settings offers it to
/// nobody else.
///
/// The database leads: D1's rows written are the allowance a workspace comes
/// nearest. The allowances are the account's, so each chart is the
/// account's, this domain's part in the accent and the rest in grey. Asked
/// when the screen opens, never on a timer.
struct UsageView: View {
    let workspace: Workspace

    @Environment(Workspaces.self) private var device
    @State private var model: UsageModel
    @State private var question: Question?
    @State private var failure: String?

    init(workspace: Workspace) {
        self.workspace = workspace
        _model = State(initialValue: UsageModel(workspace: workspace))
    }

    var body: some View {
        List {
            plan
            Section {
                Text(UsageWords.intro(workspace.domain, plan: model.answer?.plan) + asOf)
                    .font(.footnote)
                    .foregroundStyle(Theme.text2)
            } header: {
                Text(workspace.domain)
                    .textCase(nil)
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
                    charts(answer)
                }
            }
        }
        .navigationTitle(UsageWords.title)
        .navigationBarTitleDisplayMode(.inline)
        .task { await model.load() }
        .asking($question)
        .alert("That did not work", isPresented: Binding(get: { failure != nil }, set: { if !$0 { failure = nil } })) {
            Button("OK", role: .cancel) { failure = nil }
        } message: {
            Text(failure ?? "")
        }
    }

    /// The Cloudflare plan the domain's limits come from, what it means for
    /// sync, and this device's requests today beside everyone's.
    @ViewBuilder private var plan: some View {
        if let status = workspace.status {
            Section {
                if let plan = status.usage.plan {
                    if status.can.contains("workspace.manage") {
                        Picker(selection: Binding(get: { plan }, set: { ask(plan: $0, from: plan) })) {
                            ForEach(CloudPlan.allCases, id: \.self) { choice in
                                Text(LimitWords.plan(choice)).tag(choice)
                            }
                        } label: {
                            Label("Cloudflare plan", systemImage: "cloud")
                        }
                        .accessibilityIdentifier("usage-plan")
                    } else {
                        LabeledContent {
                            Text(LimitWords.plan(plan))
                        } label: {
                            Label("Cloudflare plan", systemImage: "cloud")
                        }
                        .accessibilityIdentifier("usage-plan")
                    }
                }
                Text(LimitWords.usageLine(status.usage, device: device.kind))
                    .font(.footnote.weight(.medium))
                    .accessibilityIdentifier("usage-line")
            } footer: {
                Text(LimitWords.planNote(status.usage.plan))
            }
        }
    }

    private func ask(plan: CloudPlan, from current: CloudPlan) {
        guard plan != current else { return }
        let named = LimitWords.plan(plan)
        question = Question(
            "Change the Cloudflare plan to \(named)?", LimitWords.planChange(to: plan), button: "Use \(named)", destructive: false
        ) {
            do {
                try await workspace.setPlan(plan)
            } catch {
                failure = (error as? DoklinError)?.message ?? error.localizedDescription
            }
        }
    }

    /// When Cloudflare was asked, which its counts lag a few minutes behind.
    private var asOf: String {
        guard let at = model.answer?.at else { return "" }
        let time = Date(timeIntervalSince1970: Double(at) / 1000).formatted(date: .omitted, time: .shortened)
        return " As of \(time); Cloudflare’s counts run a few minutes behind."
    }

    @ViewBuilder private func charts(_ answer: UsageAnswer) -> some View {
        Section {
            DayColumns(answer: answer, measure: .rowsWritten, domain: workspace.domain)
            DayColumns(answer: answer, measure: .rowsRead, domain: workspace.domain)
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
            DayColumns(answer: answer, measure: .requests, domain: workspace.domain)
            Text(UsageWords.cutOffs(answer))
                .font(.footnote)
                .foregroundStyle(answer.days.contains { $0.cutOff > 0 } ? Theme.warnInk : Theme.text2)
                .accessibilityIdentifier("usage-cut-offs")
            CpuLines(answer: answer)
        } header: {
            Text("Worker")
        }
        Section {
            ForEach(UsageWords.bucketMeters(answer), id: \.title) { MeterRow(meter: $0) }
            // What the Drive holds and its limits: the superadmin's.
            if workspace.may("workspace.manage") {
                NavigationLink(value: Route.driveStorage) {
                    Label(DriveWords.storageTitle, systemImage: "externaldrive")
                }
                .accessibilityIdentifier("usage-to-drive")
            }
        } header: {
            Text("Files (R2)")
        }
    }
}

/// The grey the rest of the account is drawn in, beside this domain's accent.
private let rest = Theme.text3.opacity(0.7)
private let restName = "the rest of the account"

/// The days an x axis names: the first, the middle and today.
private func axisDays(_ days: [UsageDay]) -> [String] {
    guard let first = days.first, let last = days.last else { return [] }
    return [first.day, days[days.count / 2].day, last.day]
}

/// A measure counted a day: a column a day, this domain's part at its foot
/// and the rest of the account's above it, against the day's allowance. A
/// day touched shows its numbers.
private struct DayColumns: View {
    let answer: UsageAnswer
    let measure: UsageMeasure
    let domain: String

    @State private var picked: String?

    private var today: String? { UsageWords.today(answer)?.day }
    private var allowance: UsageAllowance { measure.allowance(answer) }
    private var daily: Int? { allowance.per == "day" ? allowance.amount : nil }
    private var others: Bool { UsageWords.othersCount(answer, measure) }

    var body: some View {
        let top = max(Double(daily ?? 0), Double(answer.days.map { measure.of($0).account }.max() ?? 0))
        let scale = UsageWords.scale(top)
        // The surface between a column's two parts, in the chart's units:
        // about 2 points of its 120.
        let gap = scale.max / 60
        VStack(alignment: .leading, spacing: 6) {
            Text(measure.title)
                .font(.subheadline.weight(.semibold))
            Text(UsageWords.summary(answer, measure))
                .font(.footnote)
                .foregroundStyle(Theme.text2)
            Chart {
                ForEach(answer.days, id: \.day) { day in
                    let share = measure.of(day)
                    let own = Double(share.domain)
                    let elsewhere = Double(max(0, share.account - share.domain))
                    if own > 0 {
                        BarMark(x: .value("Day", day.day), yStart: .value("From", 0.0), yEnd: .value(measure.unit, own), width: .ratio(0.6))
                            .foregroundStyle(by: .value("Whose", domain))
                            .opacity(picked == nil || picked == day.day ? 1 : 0.45)
                    }
                    if elsewhere > 0 {
                        let from = own > 0 ? own + gap : 0
                        BarMark(
                            x: .value("Day", day.day), yStart: .value("From", from), yEnd: .value(measure.unit, max(from, own + elsewhere)),
                            width: .ratio(0.6)
                        )
                        .foregroundStyle(by: .value("Whose", restName))
                        .opacity(picked == nil || picked == day.day ? 1 : 0.45)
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
                if let picked, let day = answer.days.first(where: { $0.day == picked }) {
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
                AxisMarks(values: axisDays(answer.days)) { value in
                    AxisValueLabel {
                        Text(UsageWords.dayName(value.as(String.self) ?? "", today: today))
                    }
                }
            }
            .chartXSelection(value: $picked)
            .frame(height: 150)
            .accessibilityLabel("\(measure.title) a day, the last \(answer.days.count) days. \(UsageWords.summary(answer, measure)).")
        }
        .padding(.vertical, 6)
    }

    private func tip(_ day: UsageDay) -> some View {
        let share = measure.of(day)
        return VStack(alignment: .leading, spacing: 2) {
            Text(UsageWords.dayName(day.day, today: today) + (day.day == today ? ", so far" : ""))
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

    @State private var picked: String?

    private var today: String? { UsageWords.today(answer)?.day }

    var body: some View {
        let limit = answer.allowances.cpuMs
        let top = max(Double(limit ?? 0), answer.days.compactMap(\.cpuSlowest).max() ?? 0)
        let scale = UsageWords.scale(top)
        VStack(alignment: .leading, spacing: 6) {
            Text("CPU per request")
                .font(.subheadline.weight(.semibold))
            Text(UsageWords.cpuSummary(answer))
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
                ForEach(answer.days, id: \.day) { day in
                    if let slowest = day.cpuSlowest {
                        LineMark(x: .value("Day", day.day), y: .value("ms", slowest), series: .value("Which", "slowest 1%"))
                            .foregroundStyle(by: .value("Which", "slowest 1%"))
                            .lineStyle(StrokeStyle(lineWidth: 2, lineJoin: .round))
                    }
                    if let median = day.cpuMedian {
                        LineMark(x: .value("Day", day.day), y: .value("ms", median), series: .value("Which", "median"))
                            .foregroundStyle(by: .value("Which", "median"))
                            .lineStyle(StrokeStyle(lineWidth: 2, lineJoin: .round))
                    }
                }
                if let picked, let day = answer.days.first(where: { $0.day == picked }) {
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
                AxisMarks(values: axisDays(answer.days)) { value in
                    AxisValueLabel {
                        Text(UsageWords.dayName(value.as(String.self) ?? "", today: today))
                    }
                }
            }
            .chartXSelection(value: $picked)
            .frame(height: 150)
            .accessibilityLabel("CPU per request of the worker, a day: the median and the slowest 1%. \(UsageWords.cpuSummary(answer)).")
            if let note = UsageWords.cpuNote(answer) {
                Text(note)
                    .font(.footnote)
                    .foregroundStyle(Theme.text2)
            }
        }
        .padding(.vertical, 6)
    }

    private func tip(_ day: UsageDay) -> some View {
        VStack(alignment: .leading, spacing: 2) {
            Text(UsageWords.dayName(day.day, today: today))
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

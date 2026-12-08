// A table's panel, in the keyboard's place: what the Mac's column, row and
// cell menus hold, for a finger. It is up while the page says so
// (`EditorPage.tablePanel`) and draws what the page sends: which part is
// shown, what that part is about, and what it can do. An entry is run by
// its name, and the page sends the panel again as it is after.

import DoklinKit
import SwiftUI

struct TablePanelView: View {
    let panel: TablePanel
    /// The copy just made, by its entry's name: its button says so a moment.
    @State private var copied: String?

    private var page: EditorPage { EditorPage.shared }

    var body: some View {
        VStack(alignment: .leading, spacing: 12) {
            Picker("Part of the table", selection: Binding(get: { panel.shown }, set: { page.tablePanel(show: $0) })) {
                ForEach(TablePanel.Part.allCases, id: \.self) { part in
                    Text(part.title).tag(part)
                }
            }
            .pickerStyle(.segmented)
            .accessibilityIdentifier("table-panel-part")
            Text(panel.title)
                .font(.footnote.weight(.semibold))
                .foregroundStyle(Theme.text2)
                .lineLimit(1)
                .accessibilityIdentifier("table-panel-title")
            if !panel.change.isEmpty {
                LazyVGrid(columns: Array(repeating: GridItem(.flexible(), spacing: 8), count: 3), spacing: 8) {
                    ForEach(panel.change) { tile($0) }
                }
            }
            if !panel.sort.isEmpty || !panel.align.isEmpty {
                HStack(spacing: 8) {
                    ForEach(panel.sort) { wide($0, height: 40, radius: 10) }
                    HStack(spacing: 2) {
                        ForEach(panel.align) { align($0) }
                    }
                }
            }
            if !panel.tints.isEmpty {
                HStack(spacing: 0) {
                    ForEach(panel.tints) { swatch($0) }
                }
                .accessibilityElement(children: .contain)
                .accessibilityLabel("Colour")
            }
            ForEach(panel.switches) { flip($0) }
            if !panel.copy.isEmpty {
                HStack(spacing: 8) {
                    ForEach(panel.copy) { wide($0, height: 44, radius: 12) }
                }
            }
            if !panel.remove.isEmpty {
                HStack(spacing: 8) {
                    ForEach(panel.remove) { wide($0, height: 44, radius: 12) }
                }
            }
        }
        .padding(16)
        // As tall for a row, a cell or the table as for a column, which
        // holds most: the note above does not move as the part changes.
        .frame(minHeight: 386, alignment: .top)
        .background(Theme.sheet)
        // One thing that holds the others: without it the name below is
        // given to each of them in place of its own.
        .accessibilityElement(children: .contain)
        .accessibilityIdentifier("table-panel")
    }

    private func run(_ entry: TablePanel.Entry) {
        let part = panel.shown
        Task {
            guard await page.tableRun(part, entry.name) else { return }
            copied = entry.name
            try? await Task.sleep(nanoseconds: 1_500_000_000)
            if copied == entry.name { copied = nil }
        }
    }

    /// Something that makes, copies or moves a line: its drawing over its name.
    private func tile(_ entry: TablePanel.Entry) -> some View {
        Button {
            run(entry)
        } label: {
            VStack(spacing: 5) {
                Self.icon(of: entry.name)
                    .frame(height: 22)
                Text(entry.label)
                    .font(.caption)
                    .lineLimit(1)
                    .minimumScaleFactor(0.8)
            }
            .frame(maxWidth: .infinity, minHeight: 54)
            .foregroundStyle(Theme.text1)
            .background(Theme.sunken, in: RoundedRectangle(cornerRadius: 12))
        }
        .buttonStyle(.plain)
        .disabled(!entry.enabled)
        .opacity(entry.enabled ? 1 : 0.4)
        .accessibilityIdentifier("table-\(entry.name)")
    }

    /// An entry said in words, as wide as the row lets it be.
    private func wide(_ entry: TablePanel.Entry, height: CGFloat, radius: CGFloat) -> some View {
        Button {
            run(entry)
        } label: {
            Text(copied == entry.name ? "Copied" : entry.label)
                .font(.subheadline)
                .lineLimit(1)
                .minimumScaleFactor(0.8)
                .padding(.horizontal, 6)
                .frame(maxWidth: .infinity, minHeight: height)
                .foregroundStyle(entry.danger ? Theme.errorInk : Theme.text1)
                .background(Theme.sunken, in: RoundedRectangle(cornerRadius: radius))
        }
        .buttonStyle(.plain)
        .disabled(!entry.enabled)
        .opacity(entry.enabled ? 1 : 0.4)
        .accessibilityIdentifier("table-\(entry.name)")
    }

    private func align(_ entry: TablePanel.Align) -> some View {
        Button {
            Task { _ = await page.tableRun(panel.shown, entry.name) }
        } label: {
            Self.icon(of: entry.name)
                .frame(width: 40, height: 40)
                .foregroundStyle(entry.chosen ? Theme.accent : Theme.text1)
                .background(entry.chosen ? Theme.accentWash : Theme.sunken, in: RoundedRectangle(cornerRadius: 10))
        }
        .buttonStyle(.plain)
        .accessibilityLabel(entry.label)
        .accessibilityAddTraits(entry.chosen ? .isSelected : [])
        .accessibilityIdentifier("table-\(entry.name)")
    }

    /// A colour of the palette, or none: a round swatch, ringed when it is
    /// the one the part has. Each takes an even share of the row, so nine
    /// fit the narrowest phone with room for a finger.
    private func swatch(_ entry: TablePanel.Tint) -> some View {
        Button {
            Task { _ = await page.tableRun(panel.shown, entry.name) }
        } label: {
            ZStack {
                Circle()
                    .fill(Theme.sheet)
                if let colour = entry.tint {
                    // The tint a cell is drawn with, three times over: one
                    // colour is told from the next at the size of a fingertip.
                    ForEach(0..<3, id: \.self) { _ in
                        Circle()
                            .fill(Theme.tableTint(colour))
                    }
                } else {
                    // None: a stroke across an empty swatch.
                    Capsule()
                        .fill(Theme.text3)
                        .frame(width: 18, height: 1.5)
                        .rotationEffect(.degrees(-45))
                }
                Circle()
                    .strokeBorder(Theme.border, lineWidth: 1)
            }
            .frame(width: 28, height: 28)
            .padding(4)
            .overlay {
                if entry.chosen {
                    Circle()
                        .strokeBorder(Theme.accent, lineWidth: 2)
                }
            }
            .frame(maxWidth: .infinity, minHeight: 44)
            .contentShape(Rectangle())
        }
        .buttonStyle(.plain)
        .accessibilityLabel(entry.label)
        .accessibilityAddTraits(entry.chosen ? .isSelected : [])
        .accessibilityIdentifier("table-\(entry.name)")
    }

    /// Something of the table that is on or off.
    private func flip(_ entry: TablePanel.Switch) -> some View {
        Toggle(entry.label, isOn: Binding(get: { entry.on }, set: { _ in Task { _ = await page.tableRun(panel.shown, entry.name) } }))
            .font(.subheadline)
            .tint(Theme.accent)
            .padding(.horizontal, 12)
            .frame(minHeight: 44)
            .background(Theme.sunken, in: RoundedRectangle(cornerRadius: 12))
            .accessibilityIdentifier("table-\(entry.name)")
    }

    /// An entry's drawing, by the name the page gives it (`tableMenus.ts`).
    @ViewBuilder private static func icon(of name: String) -> some View {
        switch name {
        case "insert-left": InsertGlyph(side: .left)
        case "insert-right": InsertGlyph(side: .right)
        case "insert-above": InsertGlyph(side: .above)
        case "insert-below": InsertGlyph(side: .below)
        default:
            if let symbol = symbols[name] {
                Image(systemName: symbol)
                    .font(.body.weight(.medium))
            }
        }
    }

    private static let symbols = [
        "duplicate": "plus.square.on.square",
        "move-left": "arrow.left",
        "move-right": "arrow.right",
        "move-up": "arrow.up",
        "move-down": "arrow.down",
        "fit": "arrow.left.and.right",
        "sheet": "tablecells",
        "align-left": "text.alignleft",
        "align-center": "text.aligncenter",
        "align-right": "text.alignright",
    ]
}

/// A line put in beside another: the line there is as a box, and a plus on
/// the side the new one goes. The drawing the Mac's menus use.
struct InsertGlyph: View {
    enum Side { case left, right, above, below }
    let side: Side

    var body: some View {
        Outline(side: side)
            .stroke(style: StrokeStyle(lineWidth: 1.7, lineCap: .round, lineJoin: .round))
            .frame(width: 20, height: 20)
    }

    /// Drawn on a square of 20.
    private struct Outline: Shape {
        let side: Side

        func path(in rect: CGRect) -> Path {
            let unit = min(rect.width, rect.height) / 20
            func at(_ x: CGFloat, _ y: CGFloat) -> CGPoint {
                CGPoint(x: rect.midX + (x - 10) * unit, y: rect.midY + (y - 10) * unit)
            }
            let box: CGRect
            let plus: CGPoint
            switch side {
            case .left:
                box = CGRect(x: 10.5, y: 3, width: 6, height: 14)
                plus = CGPoint(x: 5, y: 10)
            case .right:
                box = CGRect(x: 3.5, y: 3, width: 6, height: 14)
                plus = CGPoint(x: 15, y: 10)
            case .above:
                box = CGRect(x: 3, y: 10.5, width: 14, height: 6)
                plus = CGPoint(x: 10, y: 5)
            case .below:
                box = CGRect(x: 3, y: 3.5, width: 14, height: 6)
                plus = CGPoint(x: 10, y: 15)
            }
            var path = Path()
            path.addRect(CGRect(origin: at(box.minX, box.minY), size: CGSize(width: box.width * unit, height: box.height * unit)))
            path.move(to: at(plus.x - 2.5, plus.y))
            path.addLine(to: at(plus.x + 2.5, plus.y))
            path.move(to: at(plus.x, plus.y - 2.5))
            path.addLine(to: at(plus.x, plus.y + 2.5))
            return path
        }
    }
}

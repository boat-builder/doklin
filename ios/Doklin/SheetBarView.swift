// The bar over a table open as a sheet. On an iPad with a keyboard the
// editor's page shows a table of the note as a sheet (src/ios-editor/
// sheet.ts) and says so (`EditorPage.sheet`); this is what the Mac shows
// over one (src/SheetBar.tsx), in the words the page sends: the note's
// name, which goes back to the table in it, the heading the table is
// under, how big it is, what the selected cells come to, Wrap and Fit
// columns.

import DoklinKit
import SwiftUI

struct SheetBarView: View {
    let sheet: SheetShown
    /// The note's name.
    let note: String
    /// The note cannot be changed here now: the bar says so, and offers
    /// nothing that changes it.
    let readOnly: Bool

    private var page: EditorPage { EditorPage.shared }

    /// How much of the bar shows, from all of it to the least. A pane too
    /// narrow for all of it gives up the table's size first, as the Mac's
    /// bar does (`.sheet-bar`, src/App.css), then its buttons' names, and
    /// last what the selected cells come to.
    private enum Form {
        case whole, unsized, unnamed, bare

        var size: Bool { self == .whole }
        var names: Bool { self == .whole || self == .unsized }
        var summary: Bool { self != .bare }
    }

    /// How wide the note's name and the table's heading count for, each,
    /// when the bar is fitted: both shorten to make room, and neither is
    /// a reason to let go of anything else until it is down to this.
    @ScaledMetric(relativeTo: .subheadline) private var least: CGFloat = 72

    var body: some View {
        ViewThatFits(in: .horizontal) {
            bar(.whole)
            bar(.unsized)
            bar(.unnamed)
            bar(.bare)
        }
        .font(.subheadline)
        .padding(.horizontal, 16)
        .frame(height: 44)
        .background(Theme.sheet)
        .overlay(alignment: .bottom) {
            Theme.border.frame(height: 1)
        }
        .accessibilityElement(children: .contain)
        .accessibilityIdentifier("sheet-bar")
    }

    private func bar(_ form: Form) -> some View {
        HStack(spacing: 10) {
            Button {
                page.sheetLeave()
            } label: {
                Label(note, systemImage: "doc.text")
                    .lineLimit(1)
                    .frame(idealWidth: least)
            }
            .buttonStyle(.plain)
            .foregroundStyle(Theme.text2)
            .accessibilityHint("Shows the table in the note.")
            .accessibilityIdentifier("sheet-note")
            Image(systemName: "chevron.right")
                .font(.caption2.weight(.semibold))
                .foregroundStyle(Theme.text3)
                .accessibilityHidden(true)
            Text(sheet.label)
                .fontWeight(.semibold)
                .foregroundStyle(Theme.text1)
                .lineLimit(1)
                .frame(idealWidth: least)
                .accessibilityIdentifier("sheet-heading")
            if form.size {
                Text(sheet.size)
                    .font(.footnote)
                    .foregroundStyle(Theme.text3)
                    .fixedSize()
                    .accessibilityIdentifier("sheet-size")
            }
            if readOnly {
                Text("Read-only")
                    .font(.caption.weight(.medium))
                    .foregroundStyle(Theme.text2)
                    .padding(.horizontal, 7)
                    .padding(.vertical, 2)
                    .background(Theme.sunken, in: Capsule())
                    .fixedSize()
            }
            Spacer(minLength: 0)
            if form.summary, let summary = sheet.summary {
                Text(summary)
                    .font(.footnote)
                    .monospacedDigit()
                    .foregroundStyle(Theme.text2)
                    .fixedSize()
                    .accessibilityIdentifier("sheet-summary")
            }
            action("Wrap", on: page.sheetWrap, titled: form.names) {
                page.wrapSheets(!page.sheetWrap)
            } icon: {
                WrapGlyph()
                    .stroke(style: StrokeStyle(lineWidth: 1.4, lineCap: .round, lineJoin: .round))
                    .frame(width: 16, height: 16)
            }
            .accessibilityHint(page.sheetWrap ? "Shows one line a cell." : "Shows all a cell holds, on as many lines as it takes.")
            .accessibilityIdentifier("sheet-wrap")
            if !readOnly {
                action("Fit columns", titled: form.names) {
                    page.sheetFit()
                } icon: {
                    Image(systemName: "arrow.left.and.right")
                        .font(.footnote.weight(.medium))
                }
                .accessibilityHint("Makes every column as wide as what it holds.")
                .accessibilityIdentifier("sheet-fit")
            }
        }
    }

    /// A button of the bar: its drawing and its name, or the drawing alone
    /// where there is no room for names. `on`: what it turns on is on.
    private func action(
        _ title: String, on: Bool = false, titled: Bool, _ run: @escaping () -> Void, @ViewBuilder icon: () -> some View
    ) -> some View {
        Button(action: run) {
            HStack(spacing: 5) {
                icon()
                if titled { Text(title) }
            }
            .padding(.horizontal, 9)
            .frame(height: 30)
            .foregroundStyle(on ? Theme.accent : Theme.text1)
            .background(on ? Theme.accentWash : Theme.sunken, in: RoundedRectangle(cornerRadius: 8))
        }
        .buttonStyle(.plain)
        .accessibilityLabel(title)
        .accessibilityAddTraits(on ? .isSelected : [])
    }
}

/// Lines of text, the second turned back onto a third: the drawing the
/// Mac's Wrap has (src/SheetBar.tsx). Drawn on a square of 14.
private struct WrapGlyph: Shape {
    func path(in rect: CGRect) -> Path {
        let unit = min(rect.width, rect.height) / 14
        func at(_ x: CGFloat, _ y: CGFloat) -> CGPoint {
            CGPoint(x: rect.midX + (x - 7) * unit, y: rect.midY + (y - 7) * unit)
        }
        var path = Path()
        path.move(to: at(2, 3.5))
        path.addLine(to: at(12, 3.5))
        path.move(to: at(2, 7))
        path.addLine(to: at(10.2, 7))
        path.addArc(center: at(10.2, 8.9), radius: 1.9 * unit, startAngle: .degrees(-90), endAngle: .degrees(90), clockwise: false)
        path.addLine(to: at(7.5, 10.8))
        path.move(to: at(2, 10.8))
        path.addLine(to: at(4.6, 10.8))
        path.move(to: at(8.9, 9.4))
        path.addLine(to: at(7.4, 10.8))
        path.addLine(to: at(8.9, 12.2))
        return path
    }
}

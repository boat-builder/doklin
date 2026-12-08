import SwiftUI

// The scroller a note is read in — a note (`DocumentView`), a version of one
// (`VersionView`), a search result held (`DocumentPeek`) — and how its rows
// are set across it.
//
// The scroller's place is bound to the block at its top
// (`scrollPosition(id:)`): where Edit starts, and what brings the same block
// back when the screen is turned or its window resized. SwiftUI puts that
// block back across the scroller as well as down it, by where the block
// starts in the scroller's content and how far the scroller is set in from
// the screen's side: a block that starts anywhere but at the scroller's own
// edge takes the note sideways with it, and iOS 26 leaves it there until a
// touch. So nothing here is set in from an edge by the scroller, or by what
// is around its rows:
// - the scroller runs across the whole screen, under its safe sides, which
//   are measured outside it (as the board does for the bars over its own,
//   `BoardView.board`);
// - every row is as wide as the scroller, and sets what it holds in from the
//   safe sides and in the text's column itself (`readerRow`).

extension EnvironmentValues {
    /// How much room a note is read in: its scroller's, clear of the bars
    /// and of the screen's safe sides.
    @Entry var readerRoom = CGSize.zero
    /// How wide the note's text is set in that room.
    @Entry var readerColumn: CGFloat = 0
    /// The screen's safe sides, which a row sets itself in from.
    @Entry var readerSides = EdgeInsets()
}

struct ReaderScroll<Content: View>: View {
    private let top: Binding<Int?>?
    private let content: Content
    /// The block at the top where nobody outside asks which it is.
    @State private var ownTop: Int?

    /// `top`: the block at the scroller's top (`MarkdownView`'s blocks are
    /// what it names), for a screen that starts something there.
    init(top: Binding<Int?>? = nil, @ViewBuilder content: () -> Content) {
        self.top = top
        self.content = content()
    }

    var body: some View {
        GeometryReader { room in
            ScrollView { content }
                .scrollPosition(id: top ?? $ownTop, anchor: .top)
                .ignoresSafeArea(.container, edges: .horizontal)
                .environment(\.readerRoom, room.size)
                .environment(\.readerColumn, ReaderRow.column(in: room.size.width))
                .environment(\.readerSides, room.safeAreaInsets)
        }
    }
}

extension View {
    /// A row of what a `ReaderScroll` holds: as wide as the scroller, with
    /// this in the text's column inside it.
    func readerRow() -> some View { modifier(ReaderRow()) }
}

private struct ReaderRow: ViewModifier {
    @Environment(\.readerSides) private var sides

    /// Between the text and the side of the room it is read in.
    private static let margin: CGFloat = 20
    /// The widest a note is set, its margins included.
    private static let widest: CGFloat = 700

    /// How wide the text is set in a room this wide.
    static func column(in room: CGFloat) -> CGFloat {
        max(0, min(room, widest) - 2 * margin)
    }

    func body(content: Content) -> some View {
        content
            .padding(.horizontal, ReaderRow.margin)
            .frame(maxWidth: ReaderRow.widest, alignment: .leading)
            .frame(maxWidth: .infinity)
            .padding(.leading, sides.leading)
            .padding(.trailing, sides.trailing)
    }
}

import DoklinKit
import SwiftUI

/// Recent: what changed in the workspace, newest first, by whom — and a dot
/// on what changed since this person last read it here.
struct RecentView: View {
    let workspace: Workspace

    @State private var model: RecentModel

    init(workspace: Workspace) {
        self.workspace = workspace
        _model = State(initialValue: RecentModel(workspace: workspace))
    }

    var body: some View {
        List {
            Section {
                filters
                    .listRowSeparator(.hidden)
                    .listRowInsets(EdgeInsets(top: 4, leading: 0, bottom: 8, trailing: 0))
            }
            ForEach(model.days()) { day in
                Section {
                    ForEach(day.items) { item in
                        NavigationLink(value: Route.document(item.path)) {
                            RecentRow(item: item, excerpt: model.excerpt(item), workspace: workspace)
                        }
                        .accessibilityIdentifier("recent-\(item.name)")
                    }
                } header: {
                    Text(day.label)
                        .font(.footnote.weight(.semibold))
                        .foregroundStyle(Theme.text2)
                        .textCase(nil)
                }
            }
        }
        .listStyle(.plain)
        .overlay { emptiness }
        .navigationTitle("Recent changes")
        .navigationBarTitleDisplayMode(.large)
        .refreshable {
            await workspace.syncNow()
            await model.load()
        }
        .task { await model.load() }
        .onChange(of: workspace.changes) { Task { await model.load() } }
        .onChange(of: workspace.status?.lastSyncMs) { Task { await model.load() } }
    }

    private var filters: some View {
        ScrollView(.horizontal, showsIndicators: false) {
            HStack(spacing: 8) {
                ForEach(RecentFilter.allCases, id: \.self) { filter in
                    let on = model.filter == filter
                    Button {
                        model.filter = filter
                    } label: {
                        Text(filter == .unread && model.unreadCount > 0 ? "\(filter.label) \(model.unreadCount)" : filter.label)
                            .font(.subheadline.weight(.medium))
                            .padding(.horizontal, 14)
                            .padding(.vertical, 7)
                            .foregroundStyle(on ? Theme.sheet : Theme.text1)
                            .background(on ? Theme.text1 : Theme.sunken, in: Capsule())
                    }
                    .buttonStyle(.plain)
                    .accessibilityAddTraits(on ? .isSelected : [])
                    .accessibilityIdentifier("filter-\(filter.rawValue)")
                }
            }
            .padding(.horizontal, 16)
        }
    }

    @ViewBuilder private var emptiness: some View {
        if model.items.isEmpty {
            switch model.phase {
            case .failed(let message):
                ContentUnavailableView("Could not read what changed", systemImage: "exclamationmark.triangle", description: Text(message))
            case .loaded where model.filter == .all:
                ContentUnavailableView(
                    "Nothing has changed yet",
                    systemImage: "clock",
                    description: Text("What anybody makes or changes in \(workspace.name) shows here, newest first.")
                )
            case .loaded:
                ContentUnavailableView(
                    model.filter == .unread ? "Nothing unread" : "Nothing here",
                    systemImage: "line.3.horizontal.decrease.circle",
                    description: Text(model.filter == .unread ? "You have read everything that changed." : "Nothing that changed lately matches.")
                )
            default:
                ProgressView()
            }
        }
    }
}

/// One document in Recent's list.
struct RecentRow: View {
    let item: RecentItem
    let excerpt: String?
    let workspace: Workspace

    var body: some View {
        HStack(alignment: .top, spacing: 10) {
            Circle()
                .fill(item.unread ? Theme.accent : Color.clear)
                .frame(width: 8, height: 8)
                .padding(.top, 7)
                .accessibilityHidden(true)
            VStack(alignment: .leading, spacing: 5) {
                HStack(alignment: .firstTextBaseline) {
                    if item.isPage {
                        Image(systemName: "doc.richtext")
                            .font(.footnote)
                            .foregroundStyle(Theme.text2)
                            .accessibilityLabel("Page")
                    }
                    Text(item.name)
                        .font(.body.weight(item.unread ? .semibold : .medium))
                        .foregroundStyle(Theme.text1)
                        .lineLimit(2)
                    Spacer(minLength: 8)
                    Text(RecentWords.time(item.changed))
                        .font(.footnote)
                        .foregroundStyle(Theme.text3)
                        .monospacedDigit()
                }
                HStack(spacing: 6) {
                    WhoBadge(item: item, size: 18)
                    Text("\(item.who) \(item.verb)")
                        .font(.footnote)
                        .foregroundStyle(Theme.text2)
                        .lineLimit(1)
                    if item.created, item.unread {
                        NewBadge()
                    }
                }
                if item.changedSinceRead {
                    Text("Changed since you read it")
                        .font(.footnote.weight(.semibold))
                        .foregroundStyle(Theme.accent)
                } else if let excerpt {
                    Text(excerpt)
                        .font(.footnote)
                        .foregroundStyle(Theme.text2)
                        .lineLimit(2)
                }
            }
        }
        .padding(.vertical, 4)
        .accessibilityElement(children: .combine)
        .accessibilityValue(item.unread ? "Unread" : "")
    }
}

/// Who changed something, as a small badge: an agent's mark, or a person's
/// initials.
struct WhoBadge: View {
    private let maker: Maker
    private let size: CGFloat

    init(_ maker: Maker, size: CGFloat) {
        self.maker = maker
        self.size = size
    }

    init(item: RecentItem, size: CGFloat) {
        self.init(Maker(name: item.who, agent: item.byAgent, me: item.byMe), size: size)
    }

    var body: some View {
        Group {
            if maker.agent {
                Image(systemName: "terminal")
                    .font(.system(size: size * 0.55, weight: .semibold))
                    .foregroundStyle(Theme.accent)
                    .frame(width: size, height: size)
                    .background(Theme.accentWash, in: RoundedRectangle(cornerRadius: size * 0.28))
            } else {
                Text(maker.me ? "Y" : WhoWords.initials(maker.name))
                    .font(.system(size: size * 0.42, weight: .semibold))
                    .foregroundStyle(Theme.text2)
                    .frame(width: size, height: size)
                    .background(Theme.sunken, in: Circle())
            }
        }
        .accessibilityHidden(true)
    }
}

struct NewBadge: View {
    var body: some View { WordBadge("New", ink: Theme.accent, wash: Theme.accentWash) }
}

/// Beside an agent's name.
struct AgentBadge: View {
    var body: some View { WordBadge("Agent", ink: Theme.text2, wash: Theme.hover) }
}

/// One word, small, on a wash of its colour.
struct WordBadge: View {
    private let word: String
    private let ink: Color
    private let wash: Color

    init(_ word: String, ink: Color, wash: Color) {
        self.word = word
        self.ink = ink
        self.wash = wash
    }

    var body: some View {
        Text(word)
            .font(.caption2.weight(.bold))
            .foregroundStyle(ink)
            .padding(.horizontal, 6)
            .padding(.vertical, 1)
            .background(wash, in: Capsule())
    }
}

import Foundation

/// Where a Drive share sits, as far as this app saw: the folder its owner
/// keeps it in, with the way down to that folder (itself the last, none at
/// a section's top), or Shared with me (`ShareSeat`, src/driveStore.ts).
public enum DriveSeat: Equatable, Sendable {
    case shared
    case folder(space: String, folder: String, way: [DriveCrumb])
}

/// What *Copy path* puts on the clipboard for something in the Drive, for a
/// person to hand an agent: `drive:Library/Brand/logo.svg`, and
/// `drive:Library/Brand/` for a folder (docs/drive.md, *Paths*). Nil when
/// this app cannot say: a share it has not seen, or a worker from before the
/// paths. The Mac's and the browser's is `drivePath` (src/driveStore.ts) —
/// change both.
public struct DrivePath {
    private let places: DrivePlaces?
    private let shares: [String: DriveShare]
    private let seats: [String: DriveSeat]

    /// `shares` and `seats`: the Drive shares seen, by id.
    public init(places: DrivePlaces?, shares: [String: DriveShare], seats: [String: DriveSeat]) {
        self.places = places
        self.shares = shares
        self.seats = seats
    }

    /// `way` is the names from the space's top down to it, its own the last;
    /// none for a section or a share itself, whose space it is.
    public func of(space: String, way: [String], isFolder: Bool) -> String? {
        top(space).map { ([$0] + way).joined(separator: "/") + (isFolder ? "/" : "") }
    }

    /// A file's: `trail` is the way down to its folder. A shared file is its
    /// share, whose path is the file's own.
    public func of(_ file: DriveFile, trail: [DriveCrumb]) -> String? {
        shares[file.space]?.kind == .file
            ? of(space: file.space, way: [], isFolder: false)
            : of(space: file.space, way: trail.map(\.name) + [file.name], isFolder: false)
    }

    /// The path of a space's top. A section and what is in Shared with me say
    /// their own (the worker names them, as two can have one name); a share
    /// that sits in a folder is under it.
    private func top(_ space: String) -> String? {
        if let section = places?.sections.first(where: { $0.space == space }) { return section.path }
        guard let seat = seats[space], let share = shares[space] else { return nil }
        switch seat {
        case .shared:
            return places?.shared.first { $0.id == space }?.path
        case .folder(let parent, _, let way):
            return top(parent).map { ([$0] + way.map(\.name) + [share.name]).joined(separator: "/") }
        }
    }
}

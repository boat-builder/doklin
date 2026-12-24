// A Drive file's comments as the viewer's Comments half holds them
// (docs/drive.md, *Comments*): its threads, read when the half shows a
// file and after a change made here, never on a timer (rule 9). A thread is
// on the whole file; anyone who can open the file reads, writes, resolves
// and removes one. Every change is the domain's: nothing is written here.
//
// A comment's mentions are `@` and a name, as a document's are. A Drive
// file has no sidecar, so whom a name means is the comment's own `people`:
// what the `@` list picked goes out with the comment, and a comment read
// draws its pills by what it came with, never by who has the name now.

import Foundation
import Observation

/* ---------- Words ---------- */

/// The iPhone's own words for comments, and the ones it shares with the
/// Mac's panel (`commentsOpen`, `NO_COMMENTS_HINT`, `ALL_RESOLVED`,
/// `resolvedBy`, `THREAD_MENU`, `COMMENT_SEND`, `mentionsTold`,
/// `notMention`, src/driveWords.ts: change both).
public extension DriveWords {
    /// The switch's Comments half with the file's open threads: "Comments · 2".
    static func commentsCount(_ n: Int) -> String { n > 0 ? "\(comments) · \(n)" : comments }
    /// The bar's Comments button for someone who cannot see its count:
    /// "Comments, 2 open".
    static func commentsOpen(_ n: Int) -> String { n > 0 ? "\(comments), \(n) open" : comments }
    /// Under "No comments yet."
    static let noCommentsHint = "Say what you think of this file below. @ and a name tells that person."
    /// Nothing open, some resolved.
    static let allResolved = "Every thread here is resolved."
    /// A resolved thread's line: "Resolved by Maya", "Resolved by you".
    static func resolvedBy(_ name: String) -> String { "Resolved by \(name == "You" ? "you" : name)" }
    /// A thread's menu.
    static let threadMenu = "More"
    /// The composer's button for a new thread.
    static let commentSend = "Comment"
    /// After a comment is written, whom it told: "Maya is told."
    static func mentionsTold(_ names: [String]) -> String {
        let listed = names.count < 2
            ? (names.first ?? "")
            : "\(names.dropLast().joined(separator: ", ")) and \(names[names.count - 1])"
        return "\(listed) \(names.count == 1 ? "is" : "are") told."
    }
    /// A name that mentions nobody, with the worker's own sentence of why:
    /// "@Sam is not a mention: 2 people here are called Sam, …".
    static func notMention(_ name: String, _ why: String) -> String {
        why.isEmpty ? "@\(name) is not a mention." : "@\(name) is not a mention: \(why)"
    }
    /// What a reply is to, said to someone who cannot see it: "Reply to Maya".
    static func replyTo(_ name: String) -> String { "\(reply) to \(name == "You" ? "yourself" : name)" }
}

/// What a comment on a Drive file shows.
public enum DriveCommentWords {
    /// A comment's own `people` as the records a document's mentions are
    /// found by: each under the name written for it, folded.
    static func records(_ people: [DrivePerson]?) -> [PersonRecord] {
        (people ?? []).map { PersonRecord(id: JSString(Mentions.fold($0.name)), member: JSString($0.id)) }
    }

    /// What `comment` says, as it shows: each `@` and a name its `people`
    /// give a meaning is a pill with that person's name now (`directory`),
    /// grey for somebody removed; everything else is the text it is. A name
    /// the comment gives no meaning stays text, whoever has it now.
    public static func parts(of comment: DriveComment, directory: [MentionPerson]) -> [WordsPart] {
        let records = records(comment.people)
        guard !records.isEmpty else { return comment.body.isEmpty ? [] : [.text(comment.body)] }
        // No directory here: the names are found by the comment's own
        // records alone, and each is then shown as its person is called now.
        return Mentions.parts(of: comment.body, records: records, people: []).map { part in
            switch part {
            case .text(let text):
                return .text(text)
            case .person(let member, let written, _):
                let now = Mentions.shown(member, written: written, people: directory)
                return .person(member: member, name: now.name, gone: now.gone)
            // A comment in the Drive tags no agent, so it is handed none.
            case .agent(_, let name):
                return .text("@" + name)
            }
        }
    }

    /// "on version 4" for a thread begun on an older version than the
    /// file's `current` one; nil while the file has not moved on.
    public static func onVersion(_ thread: DriveThread, current: Int) -> String? {
        thread.version < current ? DriveWords.onVersion(thread.version) : nil
    }

    /// What writing a comment told its author: a name that mentions nobody
    /// first, in the worker's sentence, else whom it newly told. Nil when
    /// it mentioned nobody new.
    public static func told(_ written: DriveCommented) -> (text: String, problem: Bool)? {
        if let not = written.notMentions?.first { return (DriveWords.notMention(not.name, not.why), true) }
        if let told = written.newMentions, !told.isEmpty { return (DriveWords.mentionsTold(told), false) }
        return nil
    }
}

/* ---------- The threads of one file ---------- */

@MainActor
@Observable
public final class DriveCommentsModel {
    public let workspace: Workspace
    /// The section the file is in ("" Library), and its `d-` id.
    public let space: String
    public let file: String
    /// The file's threads, oldest first; nil until they are read.
    public private(set) var threads: [DriveThread]?
    /// What the last read said, when it failed.
    public private(set) var problem: String?
    /// The file is not there any more, or not this person's to open.
    public private(set) var gone = false
    /// A comment is on its way.
    public private(set) var busy = false

    public init(workspace: Workspace, space: String, file: String) {
        self.workspace = workspace
        self.space = space
        self.file = file
    }

    private var client: DriveClient { workspace.drive.client }

    /// The threads the list shows, and the ones counted above it.
    public var open: [DriveThread] { Self.open(threads ?? []) }
    public var resolved: [DriveThread] { Self.resolved(threads ?? []) }
    /// How many threads are open, once they are read: the bar's count from
    /// then on, where the file's own `threads` is the folder's last word.
    public var openCount: Int? { threads.map { Self.open($0).count } }

    nonisolated static func open(_ threads: [DriveThread]) -> [DriveThread] { threads.filter { $0.resolved == nil } }
    nonisolated static func resolved(_ threads: [DriveThread]) -> [DriveThread] { threads.filter { $0.resolved != nil } }

    /// Read the threads: when the half shows, and when its person asks.
    public func load() async {
        do {
            threads = try await client.comments(space: space, file: file)
            problem = nil
            gone = false
        } catch {
            problem = DriveModel.words(error)
            if let refused = error as? DriveRefused, refused.code == "gone" { gone = true }
        }
    }

    /// Read them again after a change, saying nothing when that fails: what
    /// is on screen is what this person just did.
    private func refresh() async {
        if let fresh = try? await client.comments(space: space, file: file) { threads = fresh }
    }

    /* ---------- Showing ---------- */

    /// What a comment says, as it shows (`DriveCommentWords.parts`).
    public func parts(of comment: DriveComment) -> [WordsPart] {
        DriveCommentWords.parts(of: comment, directory: workspace.mentionable)
    }

    /* ---------- The list `@` opens ---------- */

    /// Who can open the file, by member id, as far as the Drive's places
    /// say; nil when everyone in the workspace can (Library), and while
    /// the places are not known.
    public var readers: Set<String>? {
        let drive = workspace.drive
        if let place = drive.place(space) {
            switch place.kind {
            case "team": return Set(place.people)
            case "private": return workspace.status?.meId.map { Set([$0]) }
            default: return nil
            }
        }
        if let share = drive.shared(space) { return Set(share.people + [share.owner]) }
        return nil
    }

    /// What the list offers the composer from: the workspace's people, and
    /// no documents (a comment here links none by a pick).
    public var source: AtSource {
        AtSource(people: workspace.status == nil ? nil : workspace.mentionable, readers: readers, documents: nil)
    }

    /// What the composer's text is asking the list for; nil when the list
    /// is not up. `settled`: where what was picked already ends.
    public func asking(in text: String, from settled: Int) -> AtList.Asking? {
        AtList.asking(in: text, from: settled, source: source, today: Dates.today())
    }

    /* ---------- Changing ---------- */

    /// Write a comment: a new thread, or a reply to `thread`. `people` is
    /// whom the `@` list picked. It shows at once, as written; the list is
    /// then read again for what the domain made of it (whom a name typed by
    /// hand means).
    @discardableResult
    public func send(_ body: String, to thread: String? = nil, people: [DrivePerson] = []) async throws -> DriveCommented {
        busy = true
        defer { busy = false }
        do {
            let said = try await client.comment(space: space, file: file, body: body, thread: thread, people: people)
            let comment = DriveComment(
                id: said.comment, by: workspace.status?.meId ?? "", at: Clock.now, body: body, people: people.isEmpty ? nil : people
            )
            threads = Self.adding(comment, to: said.thread, version: said.version, in: threads ?? [])
            Task { await refresh() }
            return said
        } catch {
            await missed(error)
            throw error
        }
    }

    /// Mark a thread resolved, or open it again.
    public func resolve(_ thread: String, _ resolved: Bool) async throws {
        do {
            let now = try await client.resolve(space: space, thread: thread, resolved: resolved)
            threads = Self.replacing(now, in: threads ?? [])
        } catch {
            await missed(error)
            throw error
        }
    }

    /// Remove a thread and every comment of it.
    public func remove(_ thread: String) async throws {
        do {
            try await client.removeThread(space: space, thread: thread)
            threads = (threads ?? []).filter { $0.id != thread }
        } catch {
            await missed(error)
            throw error
        }
    }

    /// A change the domain refused as gone: the thread was removed
    /// meanwhile, or the file was. The list is read again, so it shows
    /// which.
    private func missed(_ error: Error) async {
        guard let refused = error as? DriveRefused, refused.code == "gone" else { return }
        await load()
    }

    /// `threads` with `comment` at the end of `thread`, or as a new thread
    /// on `version` after the others when no thread has that id.
    nonisolated static func adding(_ comment: DriveComment, to thread: String, version: Int, in threads: [DriveThread]) -> [DriveThread] {
        guard let at = threads.firstIndex(where: { $0.id == thread }) else {
            return threads + [DriveThread(id: thread, version: version, resolved: nil, comments: [comment])]
        }
        var next = threads
        let held = threads[at]
        // The domain's own read may have brought it already.
        guard !held.comments.contains(where: { $0.id == comment.id }) else { return threads }
        next[at] = DriveThread(id: held.id, version: held.version, resolved: held.resolved, comments: held.comments + [comment])
        return next
    }

    /// `threads` with `thread` as it is now, in its place.
    nonisolated static func replacing(_ thread: DriveThread, in threads: [DriveThread]) -> [DriveThread] {
        threads.map { $0.id == thread.id ? thread : $0 }
    }
}

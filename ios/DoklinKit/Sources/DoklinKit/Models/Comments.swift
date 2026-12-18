// A document's comment threads on this iPhone: read off its files, and
// changed by writing them — the markdown when a thread starts or goes, the
// `<stem>.meta.jsonl` beside it always. Sync carries both to every other
// device and merges the meta file line by line with what they wrote, which
// is why each change starts from the files as they are now.

import Foundation
import Observation

@MainActor
@Observable
public final class CommentsModel {
    public let workspace: Workspace
    /// The document: a note's markdown, or a page's html.
    public let path: String
    public private(set) var threads: [CommentThread] = []
    /// Whom the document's mentions mean, from its sidecar: what a
    /// comment's pills are drawn by.
    public private(set) var records: [PersonRecord] = []
    /// The files the document's links mean, from its sidecar: what a
    /// comment's links go by.
    public private(set) var links: [LinkRecord] = []
    /// A change is being written.
    public private(set) var busy = false

    public init(workspace: Workspace, path: String) {
        self.workspace = workspace
        self.path = path
    }

    private var files: WorkspaceFiles { workspace.files }
    private var isNote: Bool { FileKind.of(path) == .markdown }
    private var metaPath: String { DocLinks.metaFile(of: path) }

    /// The page: the document itself, or a note's rendition beside it.
    private var pagePath: String? {
        if FileKind.of(path) == .html { return path }
        let rendition = MetaFile.stem(of: path) + ".html"
        return files.exists(rendition) ? rendition : nil
    }

    /// The threads on one form of the document, in the order they are listed.
    public func threads(on version: CommentVersion) -> [CommentThread] {
        threads.filter { $0.version == version }
    }

    /// Whether a change of the workspace's files is this document's comments'.
    public func isAffected(by changed: Set<String>) -> Bool {
        [path, metaPath, pagePath].compactMap { $0?.lowercased() }.contains { changed.contains($0) }
    }

    /// The files as they are now, and what the meta file said.
    private func read() throws -> (document: DocumentComments, meta: String?) {
        let meta = files.exists(metaPath) ? try files.text(metaPath) : nil
        let md = isNote ? try files.text(path) : nil
        let html = try pagePath.map { try files.text($0) }
        return (DocumentComments(md: md, meta: meta, html: html), meta)
    }

    /// Read the threads again. A document that cannot be read has none to show.
    public func load() {
        let document = try? read().document
        threads = document?.threads ?? []
        records = document?.meta.people ?? []
        links = document?.meta.links ?? []
    }

    /* ---------- What a comment shows ---------- */

    /// What a comment says, as it shows: each mention with its person's
    /// name now, each link to a document with where its file is now. The
    /// comment keeps the words it was written with.
    public func parts(of entry: CommentEntry) -> [WordsPart] {
        Words.parts(
            of: entry.body.string,
            people: Words.People(records: records, list: workspace.mentionable),
            links: Words.Links(from: path, records: links, documents: workspace.knownDocuments)
        )
    }

    /// Where a tap on a comment's link leads.
    public enum Followed: Equatable, Sendable {
        /// The document at this path opens.
        case open(String)
        /// It opens nothing, and this says why.
        case problem(String)
    }

    /// Follow the address of a comment's link (`Words.follow`), written
    /// from this document. Nil for what is no path to a document, which no
    /// such link is.
    public func follow(_ href: String) -> Followed? {
        switch DocLinks.target(of: href, from: path) {
        case .document(let to):
            return workspace.files.exists(to) ? .open(to) : .problem(LinkProblem.notHere(to))
        case .nowhere:
            return .problem(LinkProblem.outside)
        case .heading, .external:
            return nil
        }
    }

    /// What a tap on a link whose file this person can't open says.
    public var closedProblem: String { LinkProblem.closed(in: workspace.name) }

    /* ---------- The list `@` opens ---------- */

    /// The section the document is in, as a document's `section` names
    /// it: nil for Library.
    public var section: String? { workspace.section(of: path) }

    /// What the list offers a field from: the workspace's people, unless
    /// the document is in no section, where nobody is there to mention; who
    /// can open the document; and the workspace's documents, once they are
    /// known.
    public var source: AtSource {
        let nobody = workspace.status == nil || workspace.place(of: path) == .nowhere
        return AtSource(
            people: nobody ? nil : workspace.mentionable,
            readers: workspace.readers(of: path),
            documents: AtSource.Documents(
                index: workspace.knownDocuments, from: path, recent: workspace.recent?.files.map(\.path) ?? []
            )
        )
    }

    /// What a field's text is asking the list for; nil when the list is
    /// not up. `settled`: where what was picked already ends.
    public func asking(in text: String, from settled: Int) -> AtList.Asking? {
        AtList.asking(in: text, from: settled, source: source, today: Dates.today())
    }

    /// What picking `person` in a field tells the author, when it tells
    /// them anything: the document, or the field (`picked`), already means
    /// somebody else by that name, or the person can't open it (`share`:
    /// sharing it with them would let them). As a Mac says it
    /// (`pickedInComment`, src/App.tsx: change both).
    public func notice(onPicking person: MentionPerson, picked: [PersonRecord]) -> (text: String, share: Bool)? {
        let name = JSString(Mentions.fold(person.name))
        if let held = (records + picked).first(where: { $0.id == name }), held.member.string != person.id {
            return (Mentions.sameNameNotice(person), false)
        }
        if !Mentions.canOpen(person, readers: workspace.readers(of: path)) {
            return (Mentions.cannotOpenNotice(person), workspace.shareable(shareTarget))
        }
        return nil
    }

    /// The document, as *Share* takes it.
    public var shareTarget: ShareTarget { ShareTarget(path: path, isFolder: false) }

    /// The record a pick files: the name as the field wrote it, folded.
    public nonisolated static func record(of person: MentionPerson) -> PersonRecord {
        PersonRecord(id: JSString(Mentions.fold(person.name)), member: JSString(person.id))
    }

    /// What picking `document` in a field writes, and the record it files
    /// so that the link is to that file whatever is at its path later (nil
    /// for a document never synced, which its path finds).
    public func link(to document: WorkspaceDocument) -> (words: String, record: LinkRecord?) {
        (DocLinks.wordsLink(from: path, to: document), DocLinks.wordsRecord(from: path, to: document))
    }

    /// What picking `document` tells the author, when the people who read
    /// this document are not all people who can open that one. As a Mac
    /// says it (`pickedDocInComment`, src/App.tsx: change both).
    public func notice(onPicking document: WorkspaceDocument) -> String? {
        DocLinks.pickNotice(document, from: section, share: document.section.flatMap { Sections.named(in: workspace.status)[$0] })
    }

    /* ---------- Changing ---------- */

    /// Start a thread on `words` of the note. `picked`: the people chosen
    /// from the field's list, each to be filed under the name it wrote;
    /// `links`: the documents chosen there, each under the destination it
    /// wrote.
    public func start(on words: String, saying body: String, picked: [PersonRecord] = [], links: [LinkRecord] = []) async throws {
        try await change(picked: picked, links: links) { document, author, now, random in
            try document.start(on: words, body: body, author: author, at: now, id: document.freshId(using: &random))
        }
    }

    public func reply(to id: String, saying body: String, picked: [PersonRecord] = [], links: [LinkRecord] = []) async throws {
        try await change(picked: picked, links: links) { document, author, now, _ in
            try document.reply(to: id, body: body, author: author, at: now)
        }
    }

    /// Remove a thread: the conversation goes, the words it was on stay.
    public func remove(_ id: String) async throws {
        try await change { document, _, _, _ in try document.remove(id) }
    }

    /// Delete a reply: `entry`, shown at `index` of the thread.
    public func deleteReply(of id: String, entry: CommentEntry, at index: Int) async throws {
        try await change { document, _, _, _ in try document.deleteReply(of: id, entry: entry, at: index) }
    }

    /// The name comments written here are signed with: the person's, as the
    /// domain names them, as a Mac, a browser and an agent sign (`signsAs`,
    /// src/cloud.ts — change both). This device's until the domain has named
    /// them (`me` is their member id while the engine has no name for it).
    private func author() async -> String {
        if let status = workspace.status, !status.me.isEmpty, status.me != status.meId { return status.me }
        return (try? await Engine.shared.call("device_name", as: String.self)) ?? "This iPhone"
    }

    private func change(
        picked: [PersonRecord] = [], links: [LinkRecord] = [],
        _ edit: (inout DocumentComments, String, Double, inout SystemRandomNumberGenerator) throws -> Void
    ) async throws {
        busy = true
        defer { busy = false }
        let author = await author()
        let (before, metaText) = try read()
        var document = before
        var random = SystemRandomNumberGenerator()
        do {
            try edit(&document, author, (Date().timeIntervalSince1970 * 1000).rounded(.down), &random)
        } catch let refusal as CommentRefusal {
            throw DoklinError(refusal.message)
        }
        // Whom the comments mention, and the documents they link, go into
        // the sidecar with them.
        document.filePeople(picked: picked, directory: workspace.mentionable)
        document.fileLinks(picked: links, from: path, section: section, documents: workspace.knownDocuments)
        // Only what changed is written: a file written for nothing is one
        // more change for every other device to take.
        var changed: [String] = []
        if let md = document.md, let disk = before.disk, md != JSString(disk) {
            changed += try files.write(path, Data(md.string.utf8))
        }
        if let text = document.metaText(fileExists: metaText != nil), metaText.map(JSText.key) != JSText.key(text) {
            changed += try files.write(metaPath, Data(text.utf8))
        }
        if !changed.isEmpty { await workspace.wrote(changed) }
        load()
    }
}

// A document's comment threads on this iPhone: read off its files, and
// changed by writing them — the markdown when a thread starts or goes, the
// `<stem>.meta.jsonl` beside it always. Sync carries both to every other
// device and merges the meta file line by line with what they wrote, which
// is why each change starts from the files as they are now.
//
// A comment on a note can tag an agent of the reader's own (DocAgents.swift).
// Writing one here is what calls it: the engine is told of the tag, sends it
// once the comment is on the domain, and says what became of it.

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
    /// comment keeps the words it was written with. In a comment of the
    /// reader's own, each agent it tags shows too.
    public func parts(of entry: CommentEntry, on version: CommentVersion) -> [WordsPart] {
        Words.parts(
            of: entry.body.string,
            people: Words.People(records: records, list: workspace.mentionable, agents: isMine(entry) ? taggable(on: version) : []),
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

    /// Nobody is there to mention: the document is in no section.
    private var alone: Bool { workspace.status == nil || workspace.place(of: path) == .nowhere }

    /// What the list offers a field from: the workspace's people, unless
    /// the document is in no section, where nobody is there to mention; who
    /// can open the document; the agents a comment on this `version` of it
    /// can tag; and the workspace's documents, once they are known.
    public func source(on version: CommentVersion) -> AtSource {
        AtSource(
            people: alone ? nil : workspace.mentionable,
            readers: workspace.readers(of: path),
            agents: taggable(on: version),
            documents: AtSource.Documents(
                index: workspace.knownDocuments, from: path, recent: workspace.recent?.files.map(\.path) ?? []
            )
        )
    }

    /// What a field's text is asking the list for; nil when the list is
    /// not up. `settled`: where what was picked already ends.
    public func asking(in text: String, from settled: Int, on version: CommentVersion) -> AtList.Asking? {
        AtList.asking(in: text, from: settled, source: source(on: version), today: Dates.today())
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

    /* ---------- Agents ---------- */

    /// The reader's own agents a comment on this note calls when it tags
    /// one: none on its page.
    private func taggable(on version: CommentVersion) -> [MentionPerson] {
        version == .md && !alone ? Agents.taggable(Agents.callable(in: workspace.directory), records: records) : []
    }

    /// Whether the reader wrote `entry`: it is signed as this device signs.
    private func isMine(_ entry: CommentEntry) -> Bool { signs.map { CriticMarkup.sanitizeAuthor($0) == entry.author } ?? false }

    /// Whether an agent wrote `entry`.
    public func byAgent(_ entry: CommentEntry) -> Bool {
        Agents.wrote(entry.author.string, agents: workspace.agents, people: workspace.mentionable)
    }

    /// The lines under an entry of a thread that only its author sees: what
    /// became of the agents it tags.
    public func tagLines(in thread: CommentThread, at index: Int) -> [TagLine] {
        guard isMine(thread.comments[index]) else { return [] }
        return Agents.lines(
            thread: thread.id, comments: thread.comments, index: index, tags: workspace.tags(on: path),
            agents: taggable(on: thread.version),
            reach: .of(workspace.status?.phase ?? .offline)
        )
    }

    /// The reader's comments that tag an agent and have no line yet: what
    /// became of each is asked for once, when one shows. `again`: how soon
    /// to ask again, in seconds, while a call is on its way.
    public struct TagsAsked: Equatable, Sendable {
        public let unsaid: [String]
        public let again: Int?
    }

    public var tagsAsked: TagsAsked {
        let own = taggable(on: .md)
        guard !own.isEmpty else { return TagsAsked(unsaid: [], again: nil) }
        let tags = workspace.tags(on: path)
        let unsaid = threads(on: .md).flatMap { thread in
            thread.comments.filter(isMine).compactMap { entry -> String? in
                let at = Agents.time(entry.at)
                let tagged = Agents.tagged(in: entry.body.string, records: records, people: workspace.mentionable, agents: own)
                let said = tagged.allSatisfy { id in tags.contains { $0.agent == id && $0.thread == thread.id && $0.comment == at } }
                return said ? nil : "\(thread.id) \(at)"
            }
        }
        return TagsAsked(unsaid: unsaid, again: Agents.askAgain(in: tags))
    }

    /// Ask what became of the tags on this note: now, for a comment that
    /// says nothing of its own, and again while one is on its way, until this
    /// is cancelled. A tag that could not be asked about says what was last
    /// known.
    public func followTags(_ asked: TagsAsked) async {
        if !asked.unsaid.isEmpty { await tags("cloud_agent_tags") }
        while let again = asked.again {
            try? await Task.sleep(nanoseconds: UInt64(again) * 1_000_000_000)
            if Task.isCancelled { return }
            await tags("cloud_agent_tags")
        }
    }

    /// The comments are looked at again, after another screen or another
    /// app: what they say of a tag may be out of date.
    public func lookAtTags() async {
        if Agents.unsettled(workspace.tags(on: path)) { await tags("cloud_agent_tags") }
    }

    /// Say that the comment written at `at` in `thread` tags `agent`, or try
    /// that tag again now.
    public func tag(_ agent: String, thread: String, at: Double) async {
        await tags("cloud_agent_tag", ["agent": .string(agent), "thread": .string(thread), "comment": .int(Agents.time(at))])
    }

    private func tags(_ command: String, _ more: [String: JSONValue] = [:]) async {
        let asked = more.merging(["path": .string(files.absolute(path))]) { _, new in new }
        guard let tags: [AgentTag] = try? await Engine.shared.call(command, asked) else { return }
        workspace.heard(tags, on: path)
    }

    /// Call the agents a comment just written here tags.
    private func call(saying body: String, thread: String, at: Double) async {
        let version = threads.first { $0.id == thread }?.version ?? .md
        let said = CriticMarkup.sanitizeBody(body)
        for agent in Agents.tagged(in: said, records: records, people: workspace.mentionable, agents: taggable(on: version)) {
            await tag(agent, thread: thread, at: at)
        }
    }

    /* ---------- Changing ---------- */

    /// Start a thread on `words` of the note. `picked`: the people chosen
    /// from the field's list, each to be filed under the name it wrote;
    /// `links`: the documents chosen there, each under the destination it
    /// wrote.
    public func start(on words: String, saying body: String, picked: [PersonRecord] = [], links: [LinkRecord] = []) async throws {
        var made = (thread: "", at: 0.0)
        try await change(picked: picked, links: links) { document, author, now, random in
            made = (document.freshId(using: &random), now)
            try document.start(on: words, body: body, author: author, at: now, id: made.thread)
        }
        await call(saying: body, thread: made.thread, at: made.at)
    }

    public func reply(to id: String, saying body: String, picked: [PersonRecord] = [], links: [LinkRecord] = []) async throws {
        var at = 0.0
        try await change(picked: picked, links: links) { document, author, now, _ in
            at = now
            try document.reply(to: id, body: body, author: author, at: now)
        }
        await call(saying: body, thread: id, at: at)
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
    private var signs: String? {
        guard let status = workspace.status, !status.me.isEmpty, status.me != status.meId else { return nil }
        return status.me
    }

    private func author() async -> String {
        if let signs { return signs }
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

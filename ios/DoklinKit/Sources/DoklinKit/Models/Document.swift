// One document, open: read off this iPhone's copy, and written back to it.
// Sync carries a change to every other device and merges one made
// elsewhere meanwhile; a version store keeps every state, so nothing
// written here is ever the only copy of what it replaced.

import Foundation
import Observation

@MainActor
@Observable
public final class DocumentModel {
    /// A save that found the note changed under it — by sync, from another
    /// device — and wrote nothing.
    public struct ChangedElsewhere: Error {}

    public let workspace: Workspace
    /// The file it opened as: a note's markdown, a page's html, or any file.
    /// A new title moves it (`rename`), and a page a note came beside is that
    /// note's (`load`).
    public private(set) var path: String
    /// What it is, by its file.
    public var kind: FileKind { FileKind.of(path) }
    /// The markdown, as the file has it.
    public private(set) var text: String?
    /// The markdown, read into blocks, each link to a document resolved
    /// (`DocLinks.resolving`).
    public private(set) var document: MarkdownDocument?
    /// The files the note's links mean, from its sidecar, and the people
    /// its mentions mean.
    private var links: [LinkRecord] = []
    private var people: [PersonRecord] = []
    /// The widths set for its tables' columns, from its sidecar too, and
    /// which table of `document` each is of, by the table's block
    /// (`TableWidths.saved`).
    private var tables: [TableCols] = []
    public private(set) var tableWidths: [Int: [Double]] = [:]
    /// The html: a page's own, or a note's rendition beside it.
    public private(set) var html: String?
    /// The note's custom view (docs/views.md): its `<stem>.view` file, as it
    /// is on disk; nil when it has none. The editor's page draws it
    /// (src/ios-editor/), and says whether it reads and fits.
    public private(set) var view: String?
    /// Any other file, as bytes.
    public private(set) var data: Data?
    public private(set) var phase: LoadPhase = .idle
    /// Something a person should read; the view shows it and sets it back.
    public var problem: String?
    /// What changed in the note since this person last read it here — nil
    /// when nothing did, it was their own change, or they never read it.
    public private(set) var sinceRead: ChangeMarks?
    /// When the version they read was kept, ms.
    public private(set) var readAt: Int?
    /// It changed since they read it, but that version is not kept here,
    /// so what changed can't be shown.
    public private(set) var changedUnmarked = false
    /// Made since this person last looked, and not read here until now.
    public private(set) var newToYou = false
    /// The notes that link to this document, by name: *Linked from*.
    public private(set) var linkedFrom: [LinkedNote] = []
    /// How often they were asked for: only the last answer is taken.
    private var linkersAsked = 0
    /// When it was made and last changed, and by whom: its automatic tags.
    public private(set) var facts: DocFacts?
    private var factsAsked = 0

    public init(workspace: Workspace, path: String) {
        self.workspace = workspace
        self.path = path
    }

    /// Its name, which is its title: the file's, without the extension.
    public var title: String { DocLinks.stem(of: DocLinks.name(of: path)) }
    public var isNote: Bool { kind == .markdown }
    /// A note with an html rendition beside it.
    public var htmlPath: String? {
        guard isNote else { return nil }
        let rendition = DocLinks.directory(of: path).isEmpty ? "\(title).html" : "\(DocLinks.directory(of: path))/\(title).html"
        return workspace.files.exists(rendition) ? rendition : nil
    }

    /// Who may change it here: this person's role allows work, and no other
    /// device holds it (`lease`).
    public var canEdit: Bool { isNote && text != nil && workspace.may("work") }

    /// The other device that has it open for editing.
    public var lease: LeaseHolder? { workspace.lease(of: path) }

    /* ---------- Tags ---------- */

    /// The note's tags, in the list's order.
    public var tags: [NoteTag] {
        guard isNote, let text else { return [] }
        return Tags.noteTags(text, list: workspace.tagList)
    }

    /// Whom a person tag of the note means, as its chip shows them: the
    /// person whose record the sidecar files its name under, by their name
    /// now, and whether they were removed (grey). A name no record holds
    /// shows as written.
    public func person(of tag: NoteTag) -> (id: String?, name: String, gone: Bool) {
        guard let text, let member = Tags.taggedPeople(text, list: workspace.tagList, records: people)[tag.name] else {
            return (nil, tag.value, false)
        }
        let now = Mentions.shown(member, written: tag.value, people: workspace.mentionable)
        return (member, now.name, now.gone)
    }

    /// What picking `person` for one of the note's person tags tells the
    /// author, as a comment's pick does (`CommentsModel.notice`): another
    /// person of their name is filed here already, so the tag means them;
    /// or they can't open the note, with whether it can be shared with them.
    public func notice(onTagging person: MentionPerson) -> (text: String, share: Bool)? {
        let name = JSString(Mentions.fold(person.name))
        if let held = people.first(where: { $0.id == name }), held.member.string != person.id {
            return (Mentions.sameNameNotice(person), false)
        }
        if !Mentions.canOpen(person, readers: workspace.readers(of: path)) {
            return (Mentions.cannotOpenNotice(person), workspace.shareable(ShareTarget(path: path, isFolder: false)))
        }
        return nil
    }

    /// What its *Frontmatter* disclosure shows: the block, unless it holds
    /// the note's tags alone.
    public var otherFrontmatter: String? {
        guard let text else { return nil }
        return workspace.otherFrontmatter(of: text, reader: document?.frontmatter)
    }

    /// Give the note `value` for the tag `name`, both spelled as the list
    /// spells them, or (nil) clear it: the tag's line alone changes, and the
    /// note is saved as any change of it is. A change sync made meanwhile is
    /// read first, and the tag set on it. A person tag's value is the name
    /// of the person picked (`person`), whose record the sidecar files.
    public func setTag(_ name: String, to value: String?, person: MentionPerson? = nil) async {
        guard canEdit, lease == nil else { return }
        let picked = person.map { [PersonRecord(id: JSString(Mentions.fold($0.name)), member: JSString($0.id))] } ?? []
        for _ in 0..<2 {
            guard let source = text else { return }
            let next = Tags.writeTag(source, at: name, tag: value.map { (name: name, value: $0) })
            guard next != source else { return }
            do {
                try await save(next, picked: picked, over: source)
                return
            } catch is ChangedElsewhere {
                load()
            } catch {
                problem = (error as? DoklinError)?.message ?? error.localizedDescription
                return
            }
        }
        problem = "\(title) kept changing while its tags were saved. Try again in a moment."
    }

    /// Whether a change of the workspace's files is this document's: one of
    /// its files (its sidecar and its view among them), a folder it is in,
    /// or the other half of its pair, there or not — a page that came beside
    /// the note or went, a note that came beside the page.
    public func isAffected(by changed: Set<String>) -> Bool {
        let lower = path.lowercased()
        let mine = [lower, DocLinks.metaFile(of: path).lowercased(), DocLinks.viewFile(of: path).lowercased()]
        return changed.contains { mine.contains($0) || lower.hasPrefix($0 + "/") || isOtherHalf($0) }
    }

    /// Whether `file`, lower-cased as changes are, is the other half of this
    /// document's pair: a page of its stem beside a note, a note of its stem
    /// beside a page.
    private func isOtherHalf(_ file: String) -> Bool {
        guard isNote || kind == .html, FileKind.of(file) == (isNote ? FileKind.html : FileKind.markdown) else { return false }
        return DocLinks.directory(of: file) == DocLinks.directory(of: path).lowercased()
            && DocLinks.stem(of: DocLinks.name(of: file)) == title.lowercased()
    }

    /// Whether the note is still on this iPhone.
    public var exists: Bool { workspace.files.exists(path) }

    /// Read it off the disk. A page a note came beside is that note's page:
    /// from then on the document is the note, and reads as one.
    public func load() {
        if kind == .html, let note = workspace.files.note(of: path) { path = note }
        do {
            switch kind {
            case .markdown:
                let source = try workspace.files.text(path)
                text = source
                readRecords()
                show(reading(source))
                html = try htmlPath.map { try workspace.files.text($0) }
                readView()
            case .html:
                html = try workspace.files.text(path)
            default:
                data = try workspace.files.read(path)
            }
            phase = .loaded
        } catch let error as DoklinError {
            if phase == .loaded { problem = error.message } else { phase = .failed(error.message) }
        } catch {
            phase = .failed(error.localizedDescription)
        }
    }

    /// Read the note's page again, and only that: it came, went or was
    /// written while the note is edited, when nothing else is read.
    public func readPage() {
        guard isNote else { return }
        html = htmlPath.flatMap { try? workspace.files.text($0) }
    }

    /// Read the note's view again, and only that: it came, went or was
    /// written while the note is edited, when nothing else is read.
    public func readView() {
        guard isNote else { return }
        let file = DocLinks.viewFile(of: path)
        var now: String?
        if workspace.files.exists(file) { now = try? workspace.files.text(file) }
        if now != view { view = now }
    }

    /// Take the note's view away (*Remove the view…*): the note stays as it
    /// is, and shows plain on every device. This iPhone has no Trash: the
    /// note's history keeps the view, so what is pending goes into it first.
    public func removeView() async throws {
        let file = DocLinks.viewFile(of: path)
        guard isNote, workspace.files.exists(file) else {
            view = nil
            return
        }
        try? await Engine.shared.run("versions_flush", ["ms": 2000])
        let gone = try workspace.files.remove(.file(FileRow(path: file, size: 0, modified: nil)))
        view = nil
        await workspace.wrote(gone)
    }

    /// What the note's sidecar files for its links, its mentions and its
    /// tables.
    private func readRecords() {
        let meta = (try? workspace.files.text(DocLinks.metaFile(of: path))).map(MetaFile.parse)
        links = meta?.links ?? []
        people = meta?.people ?? []
        tables = meta?.tcols ?? []
    }

    /// The note as it was read, and the widths of the tables it has now.
    private func show(_ read: MarkdownDocument) {
        document = read
        tableWidths = TableWidths.saved(tables, in: read)
    }

    /// The note as the reader shows it: its links to documents lead where
    /// their files are now, as the workspace last listed them, and each
    /// mention is a pill with its person's name now.
    private func reading(_ source: String) -> MarkdownDocument {
        let linked = DocLinks.resolving(MarkdownDocument.parse(source), in: path, records: links, documents: workspace.documents)
        return Mentions.resolving(linked, records: people, people: workspace.mentionable)
    }

    /// The workspace's documents or its people changed: read the links and
    /// the mentions again.
    public func relink() {
        guard isNote, let text else { return }
        let next = reading(text)
        if next != document { show(next) }
    }

    /* ---------- Linked from ---------- */

    /// Ask the engine which notes link to this document, in every section
    /// on this iPhone (`cloud_linkers`): a link to a note's page is a link
    /// to the note. What was listed stays when the engine can't say.
    public func loadLinkedFrom() async {
        guard isNote || kind == .html else { return }
        linkersAsked += 1
        let asked = linkersAsked
        guard let paths: [String] = try? await Engine.shared.call(
            "cloud_linkers", ["root": .string(workspace.root), "path": .string(workspace.files.absolute(path))]
        ) else { return }
        // An answer that comes after a later one was asked for is older.
        guard asked == linkersAsked else { return }
        let notes = LinkedFrom.notes(at: paths)
        if notes != linkedFrom { linkedFrom = notes }
    }

    /* ---------- Its automatic tags ---------- */

    /// Ask the engine when it was made and last changed, and by whom
    /// (`Workspace.facts`). What was said stays when the engine can't say.
    public func loadFacts() async {
        guard isNote || kind == .html else { return }
        factsAsked += 1
        let asked = factsAsked
        let all = await workspace.facts()
        guard asked == factsAsked, let found = all[path] else { return }
        if found != facts { facts = found }
    }

    /* ---------- What was read ---------- */

    /// It is on screen: what changed since this person last read it here is
    /// worked out — against the version they read, when this device keeps
    /// it — and what it holds now is what they have read.
    public func shown() async {
        try? await workspace.loadRecent()
        let (seen, now) = workspace.lastRead(path)
        let me = workspace.recent?.me
        if let item = workspace.recentItem(path) { newToYou = item.created && item.unread }
        if isNote, let seen, let current = now?.hash, seen != current, now?.by != me, !(now?.by.isEmpty ?? true),
           let document {
            await compare(with: seen, now: document)
        }
        await workspace.markRead(path)
    }

    private func compare(with seen: String, now document: MarkdownDocument) async {
        do {
            let history: FileHistory = try await Engine.shared.call(
                "versions_history", ["path": .string(workspace.files.absolute(path))]
            )
            guard let version = history.versions.first(where: { $0.hash.hasPrefix(seen) }) else {
                changedUnmarked = true
                return
            }
            let read: String = try await Engine.shared.call(
                "versions_read", ["root": .string(history.root), "hash": .string(version.hash)]
            )
            let marks = ChangeMarks.between(reading(read), document)
            sinceRead = marks.isEmpty ? nil : marks
            readAt = version.ts
        } catch {
            changedUnmarked = true
        }
    }

    /// Put the marks of what changed away.
    public func hideChanges() {
        sinceRead = nil
        changedUnmarked = false
    }

    /* ---------- Writing ---------- */

    /// Put new markdown down, as the person typed it over `expected` — what
    /// the file held when they started. When the file holds something else
    /// now, sync wrote it from another device: `ChangedElsewhere`, and
    /// nothing is written over it.
    ///
    /// `links` and `people`, from the editor, are the records its sidecar
    /// is to hold for the text's links and its mentions (nil: the records
    /// are not this save's); the ones its comments use stay with them
    /// (`MetaFile.withRecords`). `tables`, from the editor too, are the
    /// widths of its tables' columns. The sidecar is written first,
    /// with the records of the text there now as well, then the text, then
    /// the sidecar with only the new records: whatever stops a save halfway
    /// leaves every link of the text on disk its record. If the sidecar
    /// can't be written, neither is the text.
    ///
    /// The records of the text's person tags are kept with them, and when
    /// the records are not this save's, the sidecar gains the ones its
    /// person tags now need, `picked` among them (`MetaFile.withTagged`).
    public func save(
        _ source: String, links: [LinkRecord]? = nil, people: [PersonRecord] = [], tables: [TableCols] = [],
        picked: [PersonRecord] = [], over expected: String
    ) async throws {
        guard isNote else { throw DoklinError("Only a note's markdown can be edited here.") }
        guard exists else {
            throw DoklinError("\(title) was not saved: it is no longer on this iPhone — moved or removed on another device, or its folder left.")
        }
        let now = try workspace.files.text(path)
        guard now == expected || now == source else { throw ChangedElsewhere() }
        let sidecar = DocLinks.metaFile(of: path)
        let named = Tags.personTagMentions(source, list: workspace.tagList)
        var plan: (whileWriting: String?, then: String?)?
        // A sidecar that is there but can't be read is never written over.
        if let links {
            plan = MetaFile.withRecords(
                workspace.files.exists(sidecar) ? try workspace.files.text(sidecar) : nil, links: links, people: people, named: named,
                tables: tables, directory: workspace.mentionable, from: path, section: workspace.section(of: path),
                documents: workspace.knownDocuments
            )
        } else if !picked.isEmpty || named != Tags.personTagMentions(now, list: workspace.tagList) {
            let during = MetaFile.withTagged(
                workspace.files.exists(sidecar) ? try workspace.files.text(sidecar) : nil, named: named, picked: picked,
                directory: workspace.mentionable
            )
            plan = (during, nil)
        }
        var wrote: [String] = []
        if let during = plan?.whileWriting { wrote += try workspace.files.write(sidecar, Data(during.utf8)) }
        if now != source { wrote += try workspace.files.write(path, Data(source.utf8)) }
        if let after = plan?.then { wrote += try workspace.files.write(sidecar, Data(after.utf8)) }
        text = source
        if plan != nil { readRecords() }
        show(reading(source))
        if !wrote.isEmpty { await workspace.wrote(Array(Set(wrote))) }
    }

    /// Tick or untick the task on a line of the source (0-based).
    public func toggleTask(line: Int) async {
        guard canEdit, let source = text else { return }
        guard let ticked = MarkdownEditing.togglingTask(in: source, line: line) else {
            // The line moved under the reader: read the note again.
            load()
            return
        }
        do {
            try await save(ticked, over: source)
        } catch is ChangedElsewhere {
            load()
            problem = "This note changed on another device, so it was read again. Tick the box once more."
        } catch {
            problem = (error as? DoklinError)?.message ?? error.localizedDescription
        }
    }

    /// Make `title` the note's name: its file, with its rendition and its
    /// sidecar, renamed in its folder. A name another document there has —
    /// its markdown or its html, whatever its case — is refused in words, as
    /// is one a file can't have; a change of case alone is a rename.
    public func rename(to title: String) async throws {
        let name = title.trimmingCharacters(in: .whitespacesAndNewlines)
        guard isNote, name != self.title else { return }
        if let problem = WorkspaceFiles.nameProblem(name) { throw DoklinError(problem) }
        let dir = DocLinks.directory(of: path)
        if name.lowercased() != self.title.lowercased(), workspace.files.stemTaken(name, in: dir) {
            throw DoklinError("There’s already a document called “\(name)” here.")
        }
        let row = DocumentRow(path: path, html: htmlPath, modified: nil)
        let (to, moved) = try workspace.files.rename(.document(row), to: name)
        // Where it is before anyone hears it moved: a save that lands now
        // writes to the new name.
        path = to
        await workspace.moved(moved)
    }

    /// Sync moved this document on this iPhone, or renamed it as somebody
    /// renamed it: it is read and written where it is now. True when it was
    /// this one that moved.
    public func follow(_ moved: SharesMoved) -> Bool {
        guard let now = moved.now(path) else { return false }
        path = now
        return true
    }

    /// Say which document this device is editing — or, with nil, that it is
    /// editing none. Other devices show it as being edited here, and open it
    /// view-only while this one holds it.
    public func editing(_ yes: Bool) async {
        let path: JSONValue = yes ? .string(workspace.files.absolute(self.path)) : .null
        try? await Engine.shared.run("cloud_set_activity", ["path": path])
    }

    /// Edit here instead of the device that holds it: that one goes
    /// view-only once it next hears from the domain.
    public func takeOver() async {
        try? await Engine.shared.run(
            "cloud_take_over", ["root": .string(workspace.root), "path": .string(workspace.files.absolute(path))]
        )
    }
}

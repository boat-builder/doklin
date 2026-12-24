// What a comment says, as it is shown. A comment's body is plain words in
// which two things are read: a mention, `@Maya Chen` (Mentions.swift), and
// a link to a document, `[launch-plan](../GTM/launch-plan.md)`
// (`DocLinks.links(inWords:)`). Each mention shows as a pill with its
// person's name now, and so does an agent the reader tagged (DocAgents.swift);
// each link as its words, a named one's its document's name now, opening the
// file its record means wherever that is now. Nothing else in a comment is
// markdown, and a link that is not to a document (the web, a file of another
// kind) stays the words it is.
//
// A port of src/commentWords.ts (`wordsParts`, `linkToFollow`): change
// both; verify-harness/words-fixture.json holds them to it.

import Foundation

/// A link to a document as a comment shows it: `link` its destination as
/// written, `words` what it shows, `document` the document it opens (nil:
/// none here), `closed` a link whose file this person can't open here,
/// greyed.
public struct WordsLink: Equatable, Sendable {
    public let link: String
    public let words: String
    public let document: WorkspaceDocument?
    public let closed: Bool
}

/// A comment's words in the order they are said: text, people, the reader's
/// agents, links.
public enum WordsPart: Equatable, Sendable {
    case text(String)
    case person(member: String, name: String, gone: Bool)
    case agent(id: String, name: String)
    case link(WordsLink)
}

public enum Words {
    /// The people a comment's mentions are drawn by: its document's person
    /// records, and the workspace's people; and, for a comment of the
    /// reader's own, the agents a tag in it calls.
    public struct People: Sendable {
        public var records: [PersonRecord]
        public var list: [MentionPerson]
        public var agents: [MentionPerson]

        public init(records: [PersonRecord], list: [MentionPerson], agents: [MentionPerson] = []) {
            self.records = records
            self.list = list
            self.agents = agents
        }
    }

    /// The documents a comment's links are drawn by: the document the
    /// comment is on (workspace-relative, what a link's destination starts
    /// from), its link records, and the workspace's documents (nil until
    /// they are known).
    public struct Links: Sendable {
        public var from: String
        public var records: [LinkRecord]
        public var documents: DocumentIndex?

        public init(from: String, records: [LinkRecord], documents: DocumentIndex?) {
            self.from = from
            self.records = records
            self.documents = documents
        }
    }

    /// What `text` shows: with no `people` its mentions are text, with no
    /// `links` its links are.
    public static func parts(of text: String, people: People?, links: Links?) -> [WordsPart] {
        let units = Array(text.utf16)
        var parts: [WordsPart] = []
        func said(_ from: Int, _ to: Int) {
            guard to > from else { return }
            let words = String(decoding: units[from..<to], as: UTF16.self)
            guard let people else {
                parts.append(.text(words))
                return
            }
            for part in Mentions.parts(of: words, records: people.records, people: people.list, agents: people.agents) {
                switch part {
                case .text(let text): parts.append(.text(text))
                case .person(let member, let name, let gone): parts.append(.person(member: member, name: name, gone: gone))
                case .agent(let id, let name): parts.append(.agent(id: id, name: name))
                }
            }
        }
        var from = 0
        if let links {
            for found in DocLinks.links(inWords: text) {
                guard let part = link(found.href, found.words, links) else { continue }
                said(from, found.at)
                parts.append(.link(part))
                from = found.end
            }
        }
        said(from, units.count)
        return parts
    }

    /// The link `[words](href)` as a comment shows it; nil for one that is
    /// not to a document, which stays text. Until the workspace's documents
    /// are known it shows as written, and opens nothing.
    private static func link(_ href: String, _ words: String, _ links: Links) -> WordsLink? {
        guard let documents = links.documents else {
            return DocLinks.key(of: href) == nil ? nil : WordsLink(link: href, words: words, document: nil, closed: false)
        }
        guard let resolved = DocLinks.resolve(href, from: links.from, records: links.records, in: documents) else { return nil }
        var closed = false
        if case .record = resolved, resolved.document == nil { closed = true }
        return WordsLink(link: href, words: DocLinks.shownWords(words, resolved), document: resolved.document, closed: closed)
    }

    /// What `encodeURIComponent` leaves as it is.
    private static let unescaped = CharacterSet(charactersIn: "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_.!~*'()")

    /// The address a tap on `link` follows, from the document at `from`: to
    /// where its document is now, each name in the path escaped so that it
    /// is read back as it is (`DocLinks.target`); a link with no document
    /// here goes as it is written.
    public static func follow(_ link: WordsLink, from: String) -> String {
        guard let document = link.document else { return link.link }
        return DocLinks.relativePath(from: from, to: document.path)
            .split(separator: "/", omittingEmptySubsequences: false)
            .map { $0.addingPercentEncoding(withAllowedCharacters: unescaped) ?? String($0) }
            .joined(separator: "/")
    }
}

// The agents Doklin calls, held to the cases the Mac's are held to:
// verify-harness/webhooks-fixture.json, which verify-harness/webhooks.test.mjs
// checks src/docAgents.ts, src/atList.ts, src/commentWords.ts and
// src/webhookPage.ts against. What the domain answers is the engine's, which
// its own tests drive.

import XCTest
@testable import DoklinKit

final class WebhooksTests: XCTestCase {
    private struct Person: Decodable {
        let id: String, name: String, gone: Bool
        var mention: MentionPerson { MentionPerson(id: id, name: name, gone: gone) }
    }
    private struct Record: Decodable {
        let id: String, member: String
        var record: PersonRecord { PersonRecord(id: JSString(id), member: JSString(member)) }
    }
    private struct Callable: Decodable { let about: String; let directory: [DirectoryPerson]; let callable: [String]; let agents: [String] }
    private struct Taggable: Decodable { let about: String; let records: [Record]; let out: [String] }
    private struct Part: Decodable, Equatable {
        var text: String?
        var person: String?
        var agent: String?
        var name: String?
        var gone: Bool?
    }
    private struct Comment: Decodable { let about: String; let body: String; let records: [Record]; let tags: [String]; let parts: [Part] }
    private struct Row: Decodable, Equatable {
        var person: String?
        var agent: String?
    }
    private struct Rows: Decodable { let query: String; let rows: [Row] }
    private struct ByAgent: Decodable { let author: String; let `is`: Bool }
    private struct ReachCase: Decodable { let phase: CloudPhase; let reach: String }
    private struct Entry: Decodable { let author: String; let at: Double; let body: String }
    private struct Line: Decodable, Equatable {
        struct Act: Decodable, Equatable { let label: String; let does: String }
        let agent: String, icon: String, text: String
        let act: Act?
    }
    private struct Lines: Decodable { let about: String; let reach: String; let index: Int; let comments: [Entry]; let tags: [AgentTag]; let lines: [Line] }
    private struct Said: Decodable, Equatable { let tone: String; let text: String }
    private struct Trouble: Decodable { let title: String; let text: String; let act: String }
    private struct WebhookCase: Decodable {
        let about: String
        let webhook: Webhook?
        let waiting: Int?
        let row: Said?
        let badge: Said?
        let trouble: Trouble?
    }
    private struct Others: Decodable { let webhook: AgentWebhook; let row: Said }
    private struct FolderCase: Decodable { let folder: WebhookFolder; let last: String? }
    private struct Added: Decodable { let n: Int; let line: String }
    private struct Most: Decodable { let most: Int; let choices: [Int] }
    private struct Setup: Decodable { let setup: WebhookSetup; let label: String; let ready: String; let paste: String }
    private struct Call: Decodable { let call: WebhookCall; let note: String?; let folder: String?; let title: String; let state: String; let tone: String }
    private struct Asks: Decodable {
        let about: String
        let tags: [AgentTag]
        let again: Int?
        let unsettled: Bool
    }

    private struct Fixture: Decodable {
        let callable: [Callable]
        let people: [Person]
        let agents: [Person]
        let taggable: [Taggable]
        let comments: [Comment]
        let rows: [Rows]
        let byAgent: [ByAgent]
        let reach: [ReachCase]
        let lines: [Lines]
        let asks: [Asks]
        let webhooks: [WebhookCase]
        let others: [Others]
        let folders: [FolderCase]
        let added: [Added]
        let most: [Most]
        let setups: [Setup]
        let calls: [Call]
    }

    private func fixture() throws -> Fixture {
        let url = URL(fileURLWithPath: #filePath)
            .deletingLastPathComponent().deletingLastPathComponent().deletingLastPathComponent()
            .deletingLastPathComponent().deletingLastPathComponent()
            .appendingPathComponent("verify-harness/webhooks-fixture.json")
        return try JSONDecoder().decode(Fixture.self, from: Data(contentsOf: url))
    }

    private func said(_ words: (text: String, warns: Bool)?) -> Said? { words.map { Said(tone: $0.warns ? "warn" : "ok", text: $0.text) } }

    /* ---------- In the comments ---------- */

    func testWhichAgentsACommentCanTag() throws {
        let fixture = try fixture()
        for c in fixture.callable {
            XCTAssertEqual(Agents.callable(in: c.directory).map(\.id), c.callable, "who can be called: \(c.about)")
            XCTAssertEqual(Agents.all(in: c.directory).map(\.id), c.agents, "who is an agent: \(c.about)")
        }
        let agents = fixture.agents.map(\.mention)
        for c in fixture.taggable { XCTAssertEqual(Agents.taggable(agents, records: c.records.map(\.record)).map(\.id), c.out, c.about) }
    }

    func testWhatACommentThatTagsOneSays() throws {
        let fixture = try fixture()
        let people = fixture.people.map(\.mention)
        for c in fixture.comments {
            let records = c.records.map(\.record)
            let own = Agents.taggable(fixture.agents.map(\.mention), records: records)
            XCTAssertEqual(Agents.tagged(in: c.body, records: records, people: people, agents: own), c.tags, "tags: \(c.about)")
            let parts = Words.parts(of: c.body, people: Words.People(records: records, list: people, agents: own), links: nil).map { part -> Part in
                switch part {
                case .text(let text): return Part(text: text)
                case .person(let member, let name, let gone): return Part(person: member, name: name, gone: gone)
                case .agent(let id, let name): return Part(agent: id, name: name)
                case .link(let link): return Part(text: link.words)
                }
            }
            XCTAssertEqual(parts, c.parts, "drawn: \(c.about)")
        }
    }

    func testTheListOffersThemUnderTheirOwnHeading() throws {
        let fixture = try fixture()
        let people = fixture.people.map(\.mention)
        let source = AtSource(people: people, readers: nil, agents: fixture.agents.map(\.mention), documents: nil)
        let today = Day(year: 2026, month: 12, day: 2)
        for c in fixture.rows {
            let rows = AtList.rows(for: c.query, from: source, today: today).compactMap { row -> Row? in
                switch row {
                case .person(let person, _): return Row(person: person.id)
                case .agent(let agent): return Row(agent: agent.id)
                case .date, .document: return nil
                }
            }
            XCTAssertEqual(rows, c.rows, "the list for \(c.query.debugDescription)")
        }
        XCTAssertEqual(AtRow.agent(people[0]).group, "Your agents")
        let without = AtList.rows(for: "re", from: AtSource(people: people, readers: nil, documents: nil), today: today)
        XCTAssertFalse(without.contains { if case .agent = $0 { return true } else { return false } }, "a comment on a file is offered no agent")
    }

    func testWhoseAnEntryIsAndWhatIsSaidUnderATag() throws {
        let fixture = try fixture()
        let people = fixture.people.map(\.mention)
        let agents = fixture.agents.map(\.mention)
        for c in fixture.byAgent { XCTAssertEqual(Agents.wrote(c.author, agents: agents, people: people), c.is, c.author.debugDescription) }
        let namesake = agents + [MentionPerson(id: "a-3", name: "Bo Li")]
        XCTAssertFalse(Agents.wrote("Bo Li", agents: namesake, people: people), "a person's name is a person's")
        for c in fixture.reach { XCTAssertEqual(Agents.Reach.of(c.phase).rawValue, c.reach, "\(c.phase)") }
        for c in fixture.lines {
            let comments = c.comments.map { CommentEntry(author: JSString($0.author), at: $0.at, body: JSString($0.body)) }
            let reach = try XCTUnwrap(Agents.Reach(rawValue: c.reach))
            let lines = Agents.lines(thread: "t-1", comments: comments, index: c.index, tags: c.tags, agents: agents, reach: reach)
            XCTAssertEqual(
                lines.map { Line(agent: $0.agent, icon: $0.icon.rawValue, text: $0.text, act: $0.act.map { Line.Act(label: $0.label, does: $0.does.rawValue) }) },
                c.lines, c.about
            )
        }
        for c in fixture.asks {
            XCTAssertEqual(Agents.askAgain(in: c.tags), c.again, "asked again: \(c.about)")
            XCTAssertEqual(Agents.unsettled(c.tags), c.unsettled, "looked at again: \(c.about)")
        }
    }

    /* ---------- The webhook's screens ---------- */

    func testHowAWebhookStands() throws {
        let fixture = try fixture()
        for c in fixture.webhooks {
            XCTAssertEqual(said(WebhookWords.row(c.webhook.map(AgentWebhook.own))), c.row, "row: \(c.about)")
            guard let webhook = c.webhook else { continue }
            XCTAssertEqual(said(WebhookWords.badge(webhook)), c.badge, "badge: \(c.about)")
            let now = webhook.failingAt ?? 1
            let dates = HistoryDates(now: Date(timeIntervalSince1970: Double(now) / 1000))
            let trouble = WebhookWords.trouble("Research bot", webhook, waiting: c.waiting ?? 0, dates: dates)
            XCTAssertEqual(trouble?.title, c.trouble?.title, "trouble: \(c.about)")
            XCTAssertEqual(
                trouble?.text, c.trouble?.text.replacingOccurrences(of: "{since}", with: IntegrationWords.when(now, dates: dates)),
                "trouble: \(c.about)"
            )
            XCTAssertEqual(trouble?.act.rawValue, c.trouble?.act, "trouble: \(c.about)")
        }
        for c in fixture.others { XCTAssertEqual(said(WebhookWords.row(c.webhook)), c.row, "somebody else's") }
    }

    func testWhatItIsCalledAbout() throws {
        let fixture = try fixture()
        for c in fixture.folders { XCTAssertEqual(c.folder.last?.rawValue, c.last, "the last box: \(c.folder)") }
        XCTAssertEqual(WebhookFolder(space: "", dir: "", added: true, changed: true, removed: false).words, "Added, changed")
        XCTAssertEqual(WebhookFolder(space: "", dir: "", added: false, changed: false, removed: true).words, "Removed")
        for c in fixture.added { XCTAssertEqual(WebhookWords.added(c.n), c.line) }
        for c in fixture.most { XCTAssertEqual(WebhookWords.mostChoices(c.most), c.choices) }
        for c in fixture.setups { XCTAssertEqual([c.setup.label, c.setup.ready, c.setup.pastes], [c.label, c.ready, c.paste], c.setup.id) }
        for c in fixture.calls {
            let dates = HistoryDates(now: Date(timeIntervalSince1970: Double(c.call.at) / 1000))
            let words = WebhookWords.call(c.call, note: c.note, folder: c.folder, dates: dates)
            XCTAssertEqual(words.title, c.title)
            XCTAssertEqual(words.state, "\(c.state) · \(IntegrationWords.when(c.call.at, dates: dates))", c.title)
            XCTAssertEqual(words.warns, c.tone == "warn", c.title)
        }
        let old = WebhookWords.call(fixture.calls[0].call, note: nil, folder: nil, dates: HistoryDates())
        XCTAssertFalse(old.state.contains("· on "), "a day alone after the dot")
    }

    /// What each thing asked goes to the engine as (`WebhookAsk`,
    /// engine/src/cloud/webhooks.rs).
    func testWhatIsAsked() {
        let folder = WebhookFolder(space: "s-1", dir: "Briefs", added: true, changed: false, removed: true)
        XCTAssertEqual(WebhookAsk.show.json, .object(["do": "show"]))
        XCTAssertEqual(
            WebhookAsk.set(service: "grok", url: nil, key: "k").json,
            .object(["do": "set", "service": "grok", "url": nil, "key": "k"])
        )
        XCTAssertEqual(WebhookAsk.most(50).json, .object(["do": "most", "most": 50]))
        XCTAssertEqual(
            WebhookAsk.follow(folder).json,
            .object(["do": "follow", "space": "s-1", "dir": "Briefs", "added": true, "changed": false, "removed": true])
        )
        XCTAssertEqual(WebhookAsk.unfollow(folder.at).json, .object(["do": "unfollow", "space": "s-1", "dir": "Briefs"]))
    }
}

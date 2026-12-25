// What the People, Devices and Agents screens say and offer, held to the
// cases the Mac's pages are held to: verify-harness/access-fixture.json,
// which verify-harness/access.test.mjs checks src/accessPage.ts against.

import XCTest
@testable import DoklinKit

final class AccessTests: XCTestCase {
    private struct Choice: Decodable, Equatable { let label: String; let what: String }
    private struct Scope: Decodable, Equatable { let scope: String; let label: String; let what: String }
    private struct Roles: Decodable { let owner: String; let member: String }
    private struct Words: Decodable {
        let peopleLede: String, devicesLede: String, agentsLede: String
        let whose: [String: String], roles: [String: String]
        let roleText: Roles, removePerson: Roles
        let withdraw: String, signOut: String
        let scopes: [Scope], usualScopes: [String], scopesText: String
        let whoseAgent: [String: Choice]
        let workspaceText: String, othersText: String, noAgents: String, logOut: String
    }
    private struct Roster: Decodable, Equatable { let here: [String]; let invited: [String] }
    private struct Row: Decodable { let id: String; let line: String; let can: PersonActions; let signsOut: Bool }
    private struct Group: Decodable, Equatable { let person: String; let things: [String] }
    private struct Viewer: Decodable {
        let about: String
        let people: People
        let roster: Roster
        let rows: [Row]
        let others: [Group]
        let lost: String
    }
    private struct Note: Decodable { let viewer: String; let email: String; let may: Bool; let text: String }
    private struct Device: Decodable { let deviceName: String?; let name: String; let kind: String }
    private struct Added: Decodable { let createdAt: Int; let line: String }
    private struct Agent: Decodable {
        let about: String
        let agent: AgentRecord
        let scopes: String, standing: String, lede: String, nowhere: String, remove: String, others: String
        let waiting: String?
    }
    private struct Fixture: Decodable {
        let now: Int
        let name: String, domain: String
        let words: Words
        let people: [Viewer]
        let inviteNotes: [Note]
        let devices: [Device]
        let added: [Added]
        let agents: [Agent]
    }

    private func fixture() throws -> Fixture {
        let url = URL(fileURLWithPath: #filePath)
            .deletingLastPathComponent().deletingLastPathComponent().deletingLastPathComponent()
            .deletingLastPathComponent().deletingLastPathComponent()
            .appendingPathComponent("verify-harness/access-fixture.json")
        // A day is said as this device's language writes it, and `agoOrDay`
        // is held to its rule in TagsTests.swift.
        struct When: Decodable { let now: Int }
        var cases = try String(contentsOf: url, encoding: .utf8)
        let now = try JSONDecoder().decode(When.self, from: Data(cases.utf8)).now
        while let mark = cases.range(of: #"\{\d+\}"#, options: .regularExpression) {
            let ms = try XCTUnwrap(Int(cases[mark].dropFirst().dropLast()))
            cases.replaceSubrange(mark, with: Clock.agoOrDay(ms, now: now))
        }
        return try JSONDecoder().decode(Fixture.self, from: Data(cases.utf8))
    }

    func testWhatNeverChanges() throws {
        let fx = try fixture()
        let words = fx.words
        XCTAssertEqual(AccessWords.peopleLede(fx.name), words.peopleLede)
        XCTAssertEqual(AccessWords.devicesLede(fx.name), words.devicesLede)
        XCTAssertEqual(AccessWords.agentsLede(fx.name), words.agentsLede)
        XCTAssertEqual(Dictionary(uniqueKeysWithValues: Whose.allCases.map { ($0.rawValue, $0.label) }), words.whose)
        XCTAssertEqual(AccessWords.roleText(owner: true), words.roleText.owner)
        XCTAssertEqual(AccessWords.roleText(owner: false), words.roleText.member)
        XCTAssertEqual(AccessWords.removePersonText(fx.name, owner: true), words.removePerson.owner)
        XCTAssertEqual(AccessWords.removePersonText(fx.name, owner: false), words.removePerson.member)
        XCTAssertEqual(AccessWords.withdrawText, words.withdraw)
        XCTAssertEqual(AccessWords.signOutText(fx.name), words.signOut)
        XCTAssertEqual(AgentScope.allCases.map { Scope(scope: $0.rawValue, label: $0.label, what: $0.what) }, words.scopes)
        XCTAssertEqual(AgentScope.ordered(AgentScope.usual), words.usualScopes)
        XCTAssertEqual(AccessWords.scopesText, words.scopesText)
        for (key, choice) in words.whoseAgent {
            let said = AccessWords.whoseAgent(workspace: key == "workspace")
            XCTAssertEqual(Choice(label: said.label, what: said.what), choice)
        }
        XCTAssertEqual(AccessWords.workspaceText, words.workspaceText)
        XCTAssertEqual(AccessWords.othersText, words.othersText)
        XCTAssertEqual(AccessWords.noAgentsText, words.noAgents)
        XCTAssertEqual(AccessWords.logOutText, words.logOut)
    }

    func testWhoIsHereAndWhatMayBeDoneToThem() throws {
        let fx = try fixture()
        for viewer in fx.people {
            let people = viewer.people
            let roster = AccessWords.roster(of: people)
            XCTAssertEqual(Roster(here: roster.here.map(\.id), invited: roster.invited.map(\.id)), viewer.roster, viewer.about)
            for row in viewer.rows {
                let person = try XCTUnwrap(people.members.first { $0.id == row.id })
                XCTAssertEqual(AccessWords.role(person), fx.words.roles[person.role])
                XCTAssertEqual(AccessWords.personLine(person, in: people, now: fx.now), row.line, "\(row.id), to \(viewer.about)")
                XCTAssertEqual(AccessWords.actions(on: person, in: people), row.can, "\(row.id), by \(viewer.about)")
                XCTAssertEqual(AccessWords.signsOut(devicesOf: person, in: people), row.signsOut, "\(row.id)'s devices, by \(viewer.about)")
            }
            let others = AccessWords.byPerson(people, people.devices, whose: \.memberId).map { Group(person: $0.person.id, things: $0.things.map(\.id)) }
            XCTAssertEqual(others, viewer.others, viewer.about)
            XCTAssertEqual(AccessWords.loseEveryDevice(people, domain: fx.domain), viewer.lost, viewer.about)
        }
    }

    func testWhatAnInviteComesTo() throws {
        let fx = try fixture()
        for note in fx.inviteNotes {
            let people = try XCTUnwrap(fx.people.first { $0.about == note.viewer }).people
            XCTAssertEqual(AccessWords.inviteNote(people, name: fx.name, email: note.email), InviteNote(may: note.may, text: note.text), "\(note.viewer), \(note.email)")
        }
    }

    func testADevicesNameAndPicture() throws {
        let fx = try fixture()
        func device(_ name: String?, at: Int = 0) -> DeviceRecord {
            DeviceRecord(id: "t", memberId: "m", email: "m@example.com", deviceId: nil, deviceName: name, createdAt: at)
        }
        for one in fx.devices {
            XCTAssertEqual(AccessWords.deviceName(device(one.deviceName)), one.name)
            XCTAssertEqual(AccessWords.deviceKind(device(one.deviceName)).rawValue, one.kind, one.name)
        }
        for one in fx.added { XCTAssertEqual(AccessWords.deviceLine(device("Mac", at: one.createdAt), now: fx.now), one.line) }
    }

    func testHowAnAgentStands() throws {
        let fx = try fixture()
        let people = fx.people[0].people
        for one in fx.agents {
            let agent = one.agent
            XCTAssertEqual(AccessWords.scopes(of: agent), one.scopes, one.about)
            XCTAssertEqual(AccessWords.standing(of: agent, now: fx.now), one.standing, one.about)
            XCTAssertEqual(AccessWords.agentLede(agent, people: people, now: fx.now), one.lede, one.about)
            XCTAssertEqual(AccessWords.nowhere(agent, now: fx.now), one.nowhere, one.about)
            XCTAssertEqual(AccessWords.waiting(agent, now: fx.now), one.waiting, one.about)
            XCTAssertEqual(AccessWords.removeAgentText(agent), one.remove, one.about)
            XCTAssertEqual(AccessWords.othersAgentText(agent, people: people), one.others, one.about)
        }
    }
}

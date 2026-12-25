// What the People, Devices and Agents screens say and work out, apart from
// how they are drawn (PeopleView.swift, DevicesView.swift, AgentsView.swift):
// who is here and who is only invited, what may be done to whom, what kind of
// device one is, how an agent stands. The Mac's pages say the same by the
// same rules (src/accessPage.ts): change both;
// verify-harness/access-fixture.json holds them to it.

import Foundation

/// Whose devices or agents a screen lists. An owner has the choice; everybody
/// else has their own, and no choice to make.
public enum Whose: String, CaseIterable, Identifiable, Sendable {
    case mine, workspace, others

    public var id: String { rawValue }

    public var label: String {
        switch self {
        case .mine: return "Yours"
        case .workspace: return "Workspace"
        case .others: return "Other people’s"
        }
    }
}

/// Which picture a device has.
public enum DeviceKind: String, Sendable {
    case browser, phone, tablet, mac
}

/// What can be done to a person from here.
public struct PersonActions: Decodable, Equatable, Sendable {
    public let role: Bool
    public let code: Bool
    public let withdraw: Bool
    public let remove: Bool

    public var none: Bool { !role && !code && !withdraw && !remove }
}

/// What an invite to an address comes to; `may` false: it is not this
/// person's to make.
public struct InviteNote: Equatable, Sendable {
    public let may: Bool
    public let text: String
}

public enum AccessWords {
    /* ---------- What each screen is ---------- */

    public static func peopleLede(_ name: String) -> String { "Everyone in \(name). Owners invite people and remove them." }
    public static func devicesLede(_ name: String) -> String { "The Macs, iPhones and browsers signed in to \(name)." }
    public static func agentsLede(_ name: String) -> String { "Bots that work in \(name) through the doklin command line." }

    /* ---------- People ---------- */

    public static func nameOf(_ person: MemberRecord) -> String { person.name.isEmpty ? person.email : person.name }

    public static func role(_ person: MemberRecord) -> String {
        switch person.role {
        case "superadmin": return "Superadmin"
        case "owner": return "Owner"
        default: return "Member"
        }
    }

    /// Whether anybody has ever signed in as them: until then they are
    /// invited, and that is all.
    public static func hasJoined(_ person: MemberRecord) -> Bool { person.isSuperadmin || person.lastSeenAt != nil || person.devices > 0 }

    /// The people here, you first, and those who are invited and have not
    /// come.
    public static func roster(of people: People) -> (here: [MemberRecord], invited: [MemberRecord]) {
        let here = people.members.filter(hasJoined)
        return (here.filter(people.isYou) + here.filter { !people.isYou($0) }, people.members.filter { !hasJoined($0) })
    }

    /// The code waiting for a person, for whoever may see one.
    public static func code(of member: MemberRecord, in people: People) -> InviteRecord? { people.invites.first { $0.memberId == member.id } }

    /// Under a person's name: their address, unless it is the name, and when
    /// they were last here or how long their code has left.
    public static func personLine(_ member: MemberRecord, in people: People, now: Int = Clock.now) -> String {
        var said = member.name.isEmpty ? [] : [member.email]
        let joined = hasJoined(member)
        if joined, !people.isYou(member), let seen = member.lastSeenAt { said.append("seen \(Clock.agoOrDay(seen, now: now))") }
        if let code = code(of: member, in: people) {
            said.append("the code runs out in \(Clock.left(code.expiresAt, now: now))")
        } else if !joined {
            said.append(people.may("people.invite") ? "no code is waiting" : "has not joined yet")
        }
        return said.joined(separator: " · ")
    }

    /// What a person can have done to them from here, by whoever reads this:
    /// the domain refuses the rest, so nothing else is offered. Nobody
    /// changes their own row, and nobody the superadmin's.
    public static func actions(on member: MemberRecord, in people: People) -> PersonActions {
        let changeable = !people.isYou(member) && !member.isSuperadmin
        return PersonActions(
            role: changeable && people.may("people.roles"),
            code: !people.isYou(member) && people.mayInviteAgain(member.id),
            withdraw: code(of: member, in: people) != nil && people.may("people.invite"),
            remove: changeable && people.may("people.remove")
        )
    }

    /// `owner`: what they are to be made; else a member.
    public static func roleText(owner: Bool) -> String {
        owner
            ? "They will be able to invite and remove people, and make other owners."
            : "They keep working here, and stop being able to invite or remove people. Codes nobody has used yet are withdrawn."
    }

    public static func removePersonText(_ name: String, owner: Bool) -> String {
        "Every device of theirs is signed out, and deletes what it keeps of \(name), the next time it is used. Nothing in the cloud is deleted, and their name stays on what they wrote."
            + (owner ? " Codes nobody has used yet are withdrawn with them." : "")
    }

    public static let withdrawText = "The code stops working. They stay on this list, for a new one."

    /// What an invite to the address typed comes to.
    public static func inviteNote(_ people: People, name: String, email: String) -> InviteNote {
        let typed = email.trimmingCharacters(in: .whitespacesAndNewlines).lowercased()
        guard let member = people.members.first(where: { $0.email.lowercased() == typed }) else {
            return InviteNote(may: true, text: "They join with one line you send them. Only the code in it runs out: once they are in, they stay until an owner removes them.")
        }
        let who = nameOf(member)
        if people.isYou(member) {
            return InviteNote(may: true, text: "That is you. For another device of yours, Add a device under Devices is quicker.")
        }
        if !people.mayInviteAgain(member.id) {
            return InviteNote(may: false, text: "\(who) has signed in to \(name) before, so a new code is theirs to make, under Devices, or the superadmin’s.")
        }
        return hasJoined(member)
            ? InviteNote(may: true, text: "\(who) is in \(name) already. This makes them a fresh code to sign in with, and stops the one they had.")
            : InviteNote(may: true, text: "\(who) has not joined yet. This makes them a fresh code, and stops the one they had.")
    }

    /* ---------- Devices ---------- */

    public static func deviceName(_ device: DeviceRecord) -> String { device.deviceName.flatMap { $0.isEmpty ? nil : $0 } ?? "A device" }

    /// Which picture a device has. The domain keeps a device's name and not
    /// its kind: a browser is called by the app itself ("Chrome on a Mac",
    /// src/web/http.ts), an iPhone and an iPad say what they are, and the
    /// rest are Macs. Nothing but the picture hangs on it.
    public static func deviceKind(_ device: DeviceRecord) -> DeviceKind {
        let name = deviceName(device)
        let browsers = ["A browser", "Chrome", "Edge", "Firefox", "Safari"]
        if browsers.contains(where: { name == $0 || (name.hasPrefix("\($0) on ") && name.count > $0.count + 4) }) { return .browser }
        let lower = name.lowercased()
        return lower.contains("iphone") ? .phone : lower.contains("ipad") ? .tablet : .mac
    }

    public static func deviceLine(_ device: DeviceRecord, now: Int = Clock.now) -> String { "Added \(Clock.agoOrDay(device.createdAt, now: now))" }

    /// What signing a device out does. A list of devices does not say which
    /// are browsers, so this is true of each kind: a Mac or an iPhone deletes
    /// its copy, a browser what it stored.
    public static func signOutText(_ name: String) -> String { "It is signed out, and deletes what it keeps of \(name), the next time it is used." }

    /// The way back in for somebody with no device left.
    public static func loseEveryDevice(_ people: People, domain: String) -> String {
        if people.role == "superadmin" {
            return "On a new Mac: the gear → Cloud… → Recover with your Cloudflare account. An agent puts a fresh key on \(domain)’s worker, and that Mac signs in as you."
        }
        let superadmin = people.members.first(where: \.isSuperadmin)
        return "\(superadmin.map { "\(nameOf($0)), the superadmin," } ?? "The workspace’s superadmin") can make you a new code to join with."
    }

    /// Whether the reader may sign out a device of `member`'s: their own, or
    /// anybody's but the superadmin's, whose devices are theirs alone.
    public static func signsOut(devicesOf member: MemberRecord, in people: People) -> Bool {
        people.isYou(member) || (!member.isSuperadmin && people.may("people.remove"))
    }

    /// Other people's things under the person each belongs to, in the order
    /// the people are listed; nobody who has none.
    public static func byPerson<Thing>(_ people: People, _ things: [Thing], whose: (Thing) -> String?) -> [(person: MemberRecord, things: [Thing])] {
        people.members
            .filter { !people.isYou($0) }
            .map { person in (person: person, things: things.filter { whose($0) == person.id }) }
            .filter { !$0.things.isEmpty }
    }

    /* ---------- Agents ---------- */

    /// What the switches come to, whichever are on.
    public static let scopesText = "A change reaches it on its next command. Whatever is ticked, it can’t see or change who is here, the history or the settings."

    /// Whose a new agent is, for an owner to choose.
    public static func whoseAgent(workspace: Bool) -> (label: String, what: String) {
        workspace
            ? ("The workspace’s", "Nobody’s own, for a bot many people use. It sees Library and the private libraries it is added to, and no one’s My files.")
            : ("Yours", "It sees what you see: Library, your My files, and what is shared with you.")
    }

    /// Over the workspace agents, over other people's, and where one's own
    /// would be.
    public static let workspaceText = "Bots many people use. Each sees Library and the private libraries their people add it to, and no one’s My files. Owners look after them."
    public static let othersText = "Each sees what its person sees. You can log one out or remove it. The rest is its person’s to change."
    public static let noAgentsText = "Add one for any bot that can run a command. It signs what it does with a name of its own, and you can take its access back."

    /// "Read, comment, edit".
    public static func scopes(of agent: AgentRecord) -> String {
        sentence(AgentScope.allCases.filter { agent.scopes.contains($0.rawValue) }.map { $0.label.lowercased() }.joined(separator: ", "))
    }

    /// How long the login code nobody has used yet has left, while it is
    /// good.
    private static func codeLeft(_ agent: AgentRecord, _ now: Int) -> String? {
        agent.code.flatMap { $0.expiresAt > now ? Clock.left($0.expiresAt, now: now) : nil }
    }

    /// How an agent stands, on its row and under its name.
    public static func standing(of agent: AgentRecord, now: Int = Clock.now) -> String {
        if agent.machines.isEmpty { return codeLeft(agent, now) == nil ? "Not logged in" : "Login code waiting" }
        return agent.lastUsedAt.map { "Used \(Clock.agoOrDay($0, now: now))" } ?? "Not used yet"
    }

    /// Under an agent's name on its own screen: whose it is, and how it
    /// stands.
    public static func agentLede(_ agent: AgentRecord, people: People?, now: Int = Clock.now) -> String {
        let person = people?.members.first { $0.id == agent.memberId }
        let whose = agent.isWorkspace ? "Workspace agent" : agent.mine ? "Your agent" : person.map { "\(nameOf($0))’s agent" } ?? "Somebody’s agent"
        return "\(whose) · \(inSentence(standing(of: agent, now: now)))"
    }

    /// Where an agent is logged in, while that is nowhere.
    public static func nowhere(_ agent: AgentRecord, now: Int = Clock.now) -> String {
        codeLeft(agent, now).map { "Nowhere yet. A login code is waiting, for \($0) more." } ?? "Nowhere yet. A login code logs it in on one machine."
    }

    /// What is said of a waiting code where it is logged in already.
    public static func waiting(_ agent: AgentRecord, now: Int = Clock.now) -> String? {
        agent.machines.isEmpty ? nil : codeLeft(agent, now).map { "A login code is waiting, for \($0) more." }
    }

    public static let logOutText = "Its next command from there is refused."

    /// What removing an agent does, by where it is logged in and whose it is.
    public static func removeAgentText(_ agent: AgentRecord) -> String {
        let n = agent.machines.count
        if n == 0 { return "Its login codes stop working\(agent.isWorkspace ? ", and it comes off every library it is on" : ""). What it wrote stays." }
        let machines = n == 1 ? "the machine" : n == 2 ? "both machines" : "all \(n.formatted()) machines"
        return "It is refused from its next command on \(machines) it is logged in on\(agent.isWorkspace ? ", and comes off every library it is on" : ""). What it wrote stays."
    }

    /// What its screen says when it is somebody else's.
    public static func othersAgentText(_ agent: AgentRecord, people: People?) -> String {
        let person = people?.members.first { $0.id == agent.memberId }
        return "As an owner you can log it out or remove it. The rest is \(person.map { "\(nameOf($0))’s" } ?? "its person’s") to change."
    }

    /// Words with their first letter a capital, and as they stand inside a
    /// sentence.
    private static func sentence(_ words: String) -> String { words.prefix(1).uppercased() + words.dropFirst() }
    public static func inSentence(_ words: String) -> String { words.prefix(1).lowercased() + words.dropFirst() }
}

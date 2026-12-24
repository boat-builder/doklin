// A person's own agents in the comments on a note. Tagging one calls it
// through its webhook (cloud-worker/src/webhooks.ts); what a tag is, and when
// it is sent, is the engine's (engine/src/cloud/agent_tags.rs). Here is what
// the comments show: which agents the `@` list offers, which a comment tags,
// and the line that only its author sees under it.
//
// Only the person's own agents that have a webhook, and only in what they
// wrote themselves: to everyone else the tag is plain words, and an agent, or
// a teammate, who writes the same name calls nobody. What goes by a name is
// told apart by it alone, as a mention is, so a name a person has is theirs.
//
// A port of src/docAgents.ts: change both;
// verify-harness/webhooks-fixture.json holds them to it.

import Foundation

/// What the author of a comment is told of one agent it tags.
public struct TagLine: Equatable, Sendable {
    public enum Icon: String, Sendable { case sent, wait, warn }

    /// What its button does: try again now, or show where the key is put
    /// right.
    public enum Act: String, Sendable { case again, key }

    public let agent: String
    public let icon: Icon
    public let text: String
    public let act: (label: String, does: Act)?

    public static func == (a: TagLine, b: TagLine) -> Bool {
        a.agent == b.agent && a.icon == b.icon && a.text == b.text && a.act?.label == b.act?.label && a.act?.does == b.act?.does
    }
}

public enum Agents {
    private static func person(_ row: DirectoryPerson) -> MentionPerson { MentionPerson(id: row.id, name: row.name, gone: row.gone) }

    /// Every agent of a workspace: whose entries in a thread say they are an
    /// agent's.
    public static func all(in directory: [DirectoryPerson]) -> [MentionPerson] {
        directory.filter { $0.person != nil || $0.workspaceAgent }.map(person)
    }

    /// The reader's own agents that can be called: the directory marks them
    /// for each reader. One whose name a person has too, or another of them,
    /// is left out: a tag could not say whom it means.
    public static func callable(in directory: [DirectoryPerson]) -> [MentionPerson] {
        let own = directory.filter { $0.webhook && !$0.gone }
        let named = Dictionary((own + directory.filter { $0.isPerson && !$0.gone }).map { (Mentions.fold($0.name), 1) }, uniquingKeysWith: +)
        return own.filter { named[Mentions.fold($0.name)] == 1 }.map(person)
    }

    /// Those of them a tag on one document calls: a name its person records
    /// file is that person's there, whoever has it now.
    public static func taggable(_ agents: [MentionPerson], records: [PersonRecord]) -> [MentionPerson] {
        agents.filter { agent in !records.contains { $0.id == JSString(Mentions.fold(agent.name)) } }
    }

    /// The agents a comment tags, by id, in the order it says them.
    public static func tagged(in body: String, records: [PersonRecord], people: [MentionPerson], agents: [MentionPerson]) -> [String] {
        Mentions.parts(of: body, records: records, people: people, agents: agents).reduce(into: []) { ids, part in
            if case .agent(let id, _) = part, !ids.contains(id) { ids.append(id) }
        }
    }

    /// Whether an entry of a thread is an agent's: a comment is signed with
    /// a name, and this one is an agent's and no person's.
    public static func wrote(_ author: String, agents: [MentionPerson], people: [MentionPerson]) -> Bool {
        let name = Mentions.fold(author)
        func has(_ list: [MentionPerson]) -> Bool { list.contains { Mentions.fold($0.name) == name } }
        return !name.isEmpty && has(agents) && !has(people)
    }

    /// A comment, as its tags are filed: the whole second it was written in.
    public static func time(_ at: Double) -> Int { Int((at / 1000).rounded(.down)) * 1000 }

    /// Whether this device's changes reach the domain: they do, it is
    /// offline, or they wait for something its person has to put right (sync
    /// paused, a held deletion, an update).
    public enum Reach: String, Sendable {
        case now, offline, held

        public static func of(_ phase: CloudPhase) -> Reach {
            switch phase {
            case .offline: return .offline
            case .idle, .syncing, .pendingAdds: return .now
            default: return .held
            }
        }
    }

    private static func line(_ tag: AgentTag, _ name: String, _ reach: Reach) -> TagLine {
        func line(_ icon: TagLine.Icon, _ text: String, _ act: (label: String, does: TagLine.Act)? = nil) -> TagLine {
            TagLine(agent: tag.agent, icon: icon, text: text, act: act)
        }
        switch tag.state {
        case .waiting:
            switch reach {
            case .now: return line(.wait, "Sending to \(name)…")
            case .offline: return line(.wait, "Goes to \(name) when you’re back online.")
            case .held: return line(.wait, "Goes to \(name) once this note syncs.")
            }
        case .sent:
            return line(.sent, "Sent to \(name). Only you see this.")
        case .trying:
            return tag.why == nil
                ? line(.wait, "Sending to \(name)…")
                : line(.warn, "Couldn’t reach \(name). Trying again.", ("Try now", .again))
        case .failed:
            return tag.why == .key
                ? line(.warn, "The key for \(name) was refused.", ("Update key", .key))
                : line(.warn, "Not delivered to \(name).", ("Try again", .again))
        }
    }

    /// How soon to ask again what became of a note's tags, in seconds: a call
    /// being made is answered in seconds, and one that nothing answered is
    /// tried every five minutes. Nil when none is on its way.
    public static func askAgain(in tags: [AgentTag]) -> Int? {
        let trying = tags.filter { $0.state == .trying }
        return trying.isEmpty ? nil : trying.contains { $0.why == nil } ? 10 : 60
    }

    /// Whether what a note's tags say may be out of date by the time the note
    /// is looked at again: a refused key is put right on the agent's screen,
    /// or on another device, which sends the tag and tells nobody here.
    public static func unsettled(_ tags: [AgentTag]) -> Bool { tags.contains { $0.state == .trying || $0.state == .failed } }

    /// The lines under `comments[index]` of a thread, one for each agent it
    /// tags that was called: an entry the reader wrote. One that was sent,
    /// and that agent has written in the thread since, has nothing left to
    /// say.
    public static func lines(
        thread: String, comments: [CommentEntry], index: Int, tags: [AgentTag], agents: [MentionPerson], reach: Reach
    ) -> [TagLine] {
        let at = time(comments[index].at)
        return tags.compactMap { tag in
            guard let agent = agents.first(where: { $0.id == tag.agent }), tag.thread == thread, tag.comment == at else { return nil }
            let name = Mentions.fold(agent.name)
            let answered = comments.dropFirst(index + 1).contains { Mentions.fold($0.author.string) == name }
            return tag.state == .sent && answered ? nil : line(tag, agent.name, reach)
        }
    }
}

// The engine itself, linked into this process, against the real worker —
// the harness worker over the seed workspace, started by
// verify-harness/drive-ios.mjs, which also mints the device code this joins
// with, and answers what only the domain's side can do (another person
// sharing a folder with this one, something shared deleted on another
// device, whether somebody was told they were mentioned). Skipped when run
// without it.
//
// One journey, because the engine is one per process and a device code
// works once: join as a device through the models the screens use, hold the
// whole workspace locally — what everyone has in `Library/` — sync a change
// up, make and rename the workspace's tags, share from My files, take what is
// shared with this person, be told of it — in the app, and through the relay
// as a phone whose app is closed is — have what she reads on another device
// take its banner down here, mention somebody, and leave.

import XCTest
#if canImport(FoundationNetworking)
import FoundationNetworking
#endif
@testable import DoklinKit
import DoklinPush

@MainActor
final class EngineLiveTests: XCTestCase {
    /// The line a person would paste: `doklin-invite <address> <code>`.
    private func line() throws -> String {
        guard let line = ProcessInfo.processInfo.environment["DOKLIN_TEST_DEVICE_LINE"], !line.isEmpty else {
            throw XCTSkip("no worker to talk to — run verify-harness/drive-ios.mjs")
        }
        return line
    }

    /// Wait until the workspace at `root` has synced after `after`, and is idle.
    private func synced(_ device: Workspaces, _ root: String, after: Int = 0, within seconds: Double = 60) async throws {
        let deadline = Date().addingTimeInterval(seconds)
        while Date() < deadline {
            await device.refresh()
            if let status = device.status(root), status.phase == .idle, (status.lastSyncMs ?? 0) > after { return }
            try await Task.sleep(nanoseconds: 200_000_000)
        }
        XCTFail("the workspace did not finish syncing: \(String(describing: device.status(root)))")
    }

    /// Send what was last written at `root`, and wait until it has gone. A
    /// pass under way may have looked at the folder before the write and
    /// ends after it all the same: the pass that counts is one that began
    /// after another ended.
    private func sent(_ device: Workspaces, _ root: String) async throws {
        for _ in 0..<2 {
            await device.refresh()
            let last = try XCTUnwrap(device.status(root)?.lastSyncMs)
            await device.syncNow(root)
            try await synced(device, root, after: last)
        }
    }

    /// Ask the drive for something only the domain's side can do
    /// (`serveAsks`, verify-harness/drive-ios.mjs).
    @discardableResult
    private func ask(_ what: String) async throws -> Data {
        let said = ProcessInfo.processInfo.environment["DOKLIN_TEST_DRIVE"].flatMap { URL(string: $0) }
        let url = try XCTUnwrap(URL(string: what, relativeTo: try XCTUnwrap(said, "the drive did not say where it answers")))
        let (data, response) = try await URLSession.shared.data(from: url)
        XCTAssertEqual((response as? HTTPURLResponse)?.statusCode, 200, "\(what): \(String(decoding: data, as: UTF8.self))")
        return data
    }

    /// What the relay was handed for a phone, as the drive opened it
    /// (`pushedTo`, verify-harness/drive-ios.mjs).
    private struct Handed: Decodable {
        let env: String
        let kind: String
        let opened: Pushed
    }

    /// The same, for word of what is left unread after a read on another
    /// device (`readElsewhere`, verify-harness/drive-ios.mjs).
    private struct HandedRead: Decodable {
        let env: String
        let kind: String
        let opened: PushedRead
    }

    /// Wait until `met` says so, asking the engine for its model again
    /// each time and syncing now and then.
    private func eventually(_ device: Workspaces, _ root: String, _ what: String, within seconds: Double = 60, _ met: () -> Bool) async throws {
        let deadline = Date().addingTimeInterval(seconds)
        var asked = 0
        while Date() < deadline {
            await device.refresh()
            if met() { return }
            if asked % 10 == 0 { await device.syncNow(root) }
            asked += 1
            try await Task.sleep(nanoseconds: 300_000_000)
        }
        let status = device.status(root)
        XCTFail(
            "\(what) — never: \(String(describing: status?.phase)), \(status?.error ?? "no error"), hold \(String(describing: status?.hold)), \(String(describing: status?.spaces))"
        )
    }

    func testJoinAsADeviceHoldTheWorkspaceSyncAndLeave() async throws {
        let line = try line()
        let fm = FileManager.default
        // The app's container, as iOS would hand it over.
        let container = fm.temporaryDirectory.appendingPathComponent("doklin-engine-\(UUID().uuidString)")
        defer { try? fm.removeItem(at: container) }
        let data = container.appendingPathComponent("Library/Application Support/Doklin")
        let keychain = MemorySecretStore()
        let remembered = try XCTUnwrap(UserDefaults(suiteName: "doklin-test-\(UUID().uuidString)"))
        // The banners iOS would still be showing: this test's own.
        let banners = Banners()
        let device = Workspaces(remembered: remembered, banners: banners)
        device.start(EngineSetup(
            secrets: keychain,
            dataDirectory: data,
            workspacesDirectory: container.appendingPathComponent("Documents"),
            anchor: container,
            client: "ios/drive",
            deviceName: "iPhone (engine drive)",
            deviceKind: "iPhone"
        ))
        await device.refresh()
        XCTAssertNil(device.failure)

        // Nothing is connected on a device that has never joined.
        XCTAssertTrue(device.statuses.isEmpty)

        // What is not a line, and a line cut short, are refused in sentences.
        do {
            try await device.join(pasted: "hello there")
            XCTFail("a line that is no line was taken")
        } catch let error as DoklinError {
            XCTAssertTrue(error.message.hasPrefix("That is not a line from Doklin."), error.message)
        }
        let endpointOnly = line.split(separator: " ").dropLast().joined(separator: " ")
        do {
            try await device.join(pasted: endpointOnly)
            XCTFail("half a line was taken")
        } catch let error as DoklinError {
            XCTAssertTrue(error.message.contains("cut short"), error.message)
        }

        // Join, from the whole message the line came in: the code becomes
        // this device's own sign-in, and the whole workspace comes down.
        let root = try await device.join(pasted: "Here you go:\n\(line)\n")
        XCTAssertTrue(root.hasPrefix(container.appendingPathComponent("Documents").path), root)
        XCTAssertEqual(device.selected, root)
        XCTAssertNotNil(device.status(root), "listed by the time the join answers")
        let workspace = device.workspace(root)

        // What everyone has is in Library; nothing shared is at the top.
        let home = try workspace.files.text("Library/Home.md")
        XCTAssertTrue(home.hasPrefix("# Home"), home)
        XCTAssertTrue(workspace.files.exists("Library/Projects/Roadmap/Ship the boat.md"))
        XCTAssertEqual(try workspace.files.list("").filter { TreeSection.of(top: $0) == .nowhere }, [], "a stray at the top")
        try await synced(device, root)

        // The sign-in is in the keeper, by workspace id, and nowhere on disk;
        // what is written down holds no absolute path, since iOS moves the
        // container.
        let status = try XCTUnwrap(device.status(root))
        XCTAssertEqual(keychain.keys, [status.wsId])
        let cloud = try String(contentsOf: data.appendingPathComponent("cloud.json"), encoding: .utf8)
        XCTAssertFalse(cloud.contains(container.path), cloud)
        XCTAssertTrue(cloud.contains("\"Documents/"), cloud)
        XCTAssertTrue(cloud.contains("\"token\": \"\""), cloud)
        XCTAssertFalse(cloud.contains(try XCTUnwrap(keychain.secret(for: status.wsId))), cloud)

        // A folder reads as the Mac's sidebar shows it: a page beside its
        // note is that note's, and comment files are nobody's row.
        let projects = try workspace.files.list("Library/Projects")
        XCTAssertTrue(projects.contains(.folder("Library/Projects/Roadmap")))
        let plan = projects.first { $0.path == "Library/Projects/plan.md" }
        guard case .document(let row) = plan else { return XCTFail("the plan is not a document: \(projects)") }
        XCTAssertEqual(row.html, "Library/Projects/plan.html")
        XCTAssertFalse(try workspace.files.list("Library").contains { $0.path.hasSuffix(".meta.jsonl") })

        // What links to documents resolve against: every document, by id,
        // the page beside a note part of it (`cloud_documents`).
        await workspace.loadDocuments()
        let listed = workspace.documents.documents.map(\.path)
        XCTAssertNotNil(workspace.documents.document(at: "Library/Projects/plan.md")?.fileId, "\(listed)")
        XCTAssertFalse(listed.contains("Library/Projects/plan.html"), "the page is the note's: \(listed)")
        XCTAssertFalse(listed.contains { $0.hasSuffix(".meta.jsonl") }, "\(listed)")
        XCTAssertEqual(listed, listed.sorted(), "by path")
        if let home = workspace.documents.document(at: "Library/Home.md")?.fileId {
            XCTAssertEqual(workspace.documents.document(id: home)?.path, "Library/Home.md")
        } else {
            XCTFail("Home has no id: \(listed)")
        }

        // *Linked from*: the notes that link to a document, read off this
        // copy of the workspace (`cloud_linkers`). The seed's Home and its
        // status link to the plan; the plan's own page beside it is the plan.
        let linkedTo = DocumentModel(workspace: workspace, path: "Library/Projects/plan.md")
        await linkedTo.loadLinkedFrom()
        XCTAssertEqual(linkedTo.linkedFrom.map(\.path), ["Library/Home.md", "Library/Projects/status.md"])
        XCTAssertEqual(linkedTo.linkedFrom.map(\.place), ["Library", "Library › Projects"])

        // A rename writes the links to the note from where it is now, in
        // the notes this copy holds (`cloud_links_moved`): a note made a
        // moment ago has no file id yet and is followed by its path, and
        // the plan, which has one, gets its record as in any save.
        let pointers = try await FolderModel(workspace: workspace, dir: TreeModel.libraryFolder).createFolder(named: "Pointers")
        _ = try workspace.files.write("\(pointers)/target.md", Data("# Target\n".utf8))
        _ = try workspace.files.write("\(pointers)/pointer.md", Data("See [target](target.md) and [the plan](../Projects/plan.md).\n".utf8))
        await workspace.wrote(["\(pointers)/target.md", "\(pointers)/pointer.md"])
        let target = try XCTUnwrap(try workspace.files.list(pointers).first { $0.name == "target" })
        try await FolderModel(workspace: workspace, dir: pointers).rename(target, to: "Aim")
        XCTAssertEqual(try workspace.files.text("\(pointers)/pointer.md"), "See [Aim](Aim.md) and [the plan](../Projects/plan.md).\n")
        XCTAssertTrue(workspace.files.exists("\(pointers)/pointer.meta.jsonl"), "the plan's record")

        // A note made here reaches the domain: write it, say so, sync. New
        // things land in Library, where everyone sees them.
        let before = try XCTUnwrap(device.status(root)?.lastSyncMs)
        let folder = FolderModel(workspace: workspace, dir: TreeModel.libraryFolder)
        XCTAssertEqual(folder.whoSeesNew, "Everyone in \(workspace.name) will see it.")
        let untitled = try await folder.createNote()
        XCTAssertEqual(untitled, "Library/Untitled.md")
        let note = DocumentModel(workspace: workspace, path: untitled)
        note.load()
        // Named by its title: the file is renamed.
        try await note.rename(to: "From the phone")
        let made = note.path
        XCTAssertEqual(made, "Library/From the phone.md")
        try await note.save("Written on a device.\n\n- [ ] a box to tick\n", over: "")
        await note.toggleTask(line: 2)
        XCTAssertEqual(note.text, "Written on a device.\n\n- [x] a box to tick\n")
        await device.syncNow(root)
        try await synced(device, root, after: before)

        // Search reads this copy.
        let search = SearchModel(workspace: workspace)
        await search.run("written on a device")
        XCTAssertEqual(search.results.map(\.path), [made])
        XCTAssertEqual(search.inText.map(\.path), [made], "found by its words, not its name")

        // Recent: what changed, newest first — the note made here, by this
        // person — and the seed's documents, by the people who wrote them.
        let recent = RecentModel(workspace: workspace)
        await recent.load()
        let mine = try XCTUnwrap(recent.all.first { $0.path == made }, "the note made here, among what changed")
        XCTAssertEqual(mine.who, "You")
        XCTAssertTrue(mine.byMe)
        XCTAssertFalse(mine.unread, "your own change is never unread")
        XCTAssertTrue(recent.all.contains { $0.path == "Library/Projects/plan.md" && $0.html == "Library/Projects/plan.html" }, "the plan and its page, one row")
        XCTAssertEqual(recent.all.map(\.changed), recent.all.map(\.changed).sorted(by: >), "newest first")
        await note.shown()
        XCTAssertNotNil(workspace.lastRead(made).seen, "shown, so read")

        // A link to that note opens it again, through the call iOS hands a
        // tapped link to; a link into a workspace this device is not in
        // says which one.
        let link = try await workspace.link(to: made)
        XCTAssertTrue(link.url.hasPrefix("https://doklin.cc/open#d="), link.url)
        XCTAssertTrue(link.who.hasPrefix("Everyone in "), link.who)
        XCTAssertTrue(Workspaces.isPageLink(try XCTUnwrap(URL(string: link.url))))
        let handedOn = link.url.replacingOccurrences(of: "https://doklin.cc/open", with: "doklin://open")
        await device.follow(try XCTUnwrap(URL(string: handedOn)))
        XCTAssertNil(device.linkProblem)
        let opening = try XCTUnwrap(device.opening)
        XCTAssertEqual(opening.root, root)
        XCTAssertEqual(opening.path, made)
        device.opened(opening)
        XCTAssertNil(device.opening)
        await device.follow(try XCTUnwrap(URL(string: "https://doklin.cc/open#d=elsewhere.example.com&w=w-000000000000&f=f-000000000000")))
        XCTAssertEqual(device.linkProblem, LinkWords.notJoined(domain: "elsewhere.example.com", kind: "iPhone"))
        XCTAssertNil(device.arrivingPage, "a workspace not joined waits for nothing")
        device.dismissLinkProblem()

        // This device is one of its person's, and can add another.
        let people: People = try await Engine.shared.call("cloud_people", ["root": .string(root)])
        XCTAssertEqual(people.role, "superadmin")
        XCTAssertTrue(people.can.contains("devices.own"))
        XCTAssertTrue(people.devices.contains { $0.deviceName == "iPhone (engine drive)" }, "\(people.devices.map(\.deviceName))")
        let another: DeviceCode = try await Engine.shared.call("cloud_device_code", ["root": .string(root)])
        XCTAssertTrue(another.blob.hasPrefix("doklin-invite "), another.blob)

        // People, agents and sharing, through the models their screens use:
        // each change made, and the list read back.
        let roster = PeopleModel(workspace: workspace)
        await roster.load()
        XCTAssertTrue(roster.people?.members.contains { $0.email == "sherin@example.com" && $0.isSuperadmin } ?? false, "\(String(describing: roster.people))")
        let invited = await roster.invite(email: "kit@example.com", name: " Kit ", days: 1)
        XCTAssertTrue(invited, roster.problem ?? "")
        XCTAssertTrue(roster.invited?.blob.hasPrefix("doklin-invite ") ?? false)
        let waiting = try XCTUnwrap(roster.people?.invites.first { $0.email == "kit@example.com" })
        XCTAssertEqual(waiting.name, "Kit")
        await roster.withdraw(waiting)
        XCTAssertNil(roster.problem)
        XCTAssertNil(roster.invited)
        XCTAssertFalse(roster.people?.invites.contains { $0.id == waiting.id } ?? true)

        let agents = AgentsModel(workspace: workspace)
        let added = await agents.add(name: "Kit bot", scopes: AgentScope.usual)
        XCTAssertTrue(added, agents.problem ?? "")
        XCTAssertNil(agents.problem)
        XCTAssertTrue(agents.login?.login.line.hasPrefix("doklin login ") ?? false)
        let bot = try XCTUnwrap(agents.mine.first { $0.name == "Kit bot" })
        XCTAssertEqual(bot.scopes, ["read", "comment", "edit"])
        await agents.remove(bot)
        XCTAssertFalse(agents.mine.contains { $0.id == bot.id })

        // Sharing in place. A folder made in My files, with a note in it, is
        // shared with Kit where it is: nothing moves, and it is a section of
        // its own from then on.
        try await eventually(device, root, "My files, once the domain has said it is this person's") { workspace.myFiles != nil }
        let myFiles = FolderModel(workspace: workspace, dir: try XCTUnwrap(workspace.myFiles).path)
        XCTAssertEqual(myFiles.dir, "My files")
        XCTAssertEqual(myFiles.whoSeesNew, "Only you will see it.")
        let shelf = try await myFiles.createFolder(named: "For Kit")
        let draft = try await FolderModel(workspace: workspace, dir: shelf).createNote()
        XCTAssertEqual(draft, "My files/For Kit/Untitled.md")
        XCTAssertEqual(workspace.audience(of: draft), "Only you")
        let shelfTarget = ShareTarget(path: shelf, isFolder: true)
        XCTAssertTrue(workspace.shareable(shelfTarget))
        XCTAssertFalse(workspace.shareable(ShareTarget(path: "Library/Projects", isFolder: true)), "nothing in Library is shared separately")
        let sharing = ShareModel(workspace: workspace, target: shelfTarget)
        await sharing.load()
        XCTAssertNil(sharing.space)
        let kit = try XCTUnwrap(sharing.others?.first { $0.email == "kit@example.com" }, "Kit, to share with: \(String(describing: sharing.others))")
        await sharing.share(with: [kit.id])
        XCTAssertNil(sharing.problem)
        let shared = try XCTUnwrap(sharing.space, "the folder, shared")
        XCTAssertEqual(shared.kind, .folder)
        XCTAssertEqual(shared.path, shelf, "it stays where it is")
        XCTAssertEqual(shared.name, "For Kit")
        XCTAssertTrue(shared.placed, "its owner places it")
        XCTAssertEqual(shared.members, [kit.id])
        XCTAssertEqual(sharing.people.map(\.id), [people.me, kit.id])
        XCTAssertEqual(sharing.people.map(\.tags), [["you", "owner"], []])
        XCTAssertTrue(sharing.mayDelete)
        XCTAssertFalse(sharing.mayLeave)
        XCTAssertTrue(workspace.files.exists(draft), "nothing moved")
        XCTAssertEqual(workspace.share(at: shelf, isFolder: true)?.id, shared.id)
        XCTAssertEqual(workspace.audience(of: draft), "You and 1 other")
        if case .share(let around) = workspace.place(of: draft) {
            XCTAssertEqual(around.id, shared.id)
        } else {
            XCTFail("the note in the shared folder is in \(workspace.place(of: draft))")
        }
        // Stopped, and shared again: it stays a share with nobody on it.
        await sharing.stop(kit.id)
        XCTAssertNil(sharing.problem)
        XCTAssertEqual(sharing.space?.members, [])
        XCTAssertEqual(sharing.addable.map(\.id), [kit.id])
        await sharing.add(kit.id)
        XCTAssertEqual(sharing.space?.members, [kit.id])

        // One document, shared on its own — then renamed and edited in one
        // breath. The app says what it moved, so it is the same share still.
        let memoAt = try await myFiles.createNote()
        let memo = DocumentModel(workspace: workspace, path: memoAt)
        memo.load()
        try await memo.rename(to: "Memo")
        try await memo.save("For Kit.\n", over: "")
        let memoSharing = ShareModel(workspace: workspace, target: ShareTarget(path: memo.path, isFolder: false))
        await memoSharing.load()
        await memoSharing.share(with: [kit.id])
        XCTAssertNil(memoSharing.problem)
        let sharedMemo = try XCTUnwrap(memoSharing.space, "the document, shared")
        XCTAssertEqual(sharedMemo.kind, .document)
        XCTAssertEqual(sharedMemo.path, "My files/Memo", "a document without its extension")
        XCTAssertEqual(workspace.share(at: "My files/Memo.md", isFolder: false)?.id, sharedMemo.id)
        let beforeRename = try XCTUnwrap(device.status(root)?.lastSyncMs)
        try await memo.rename(to: "Memo for Kit")
        try await memo.save("For Kit, renamed and then edited.\n", over: "For Kit.\n")
        await device.syncNow(root)
        try await synced(device, root, after: beforeRename)
        try await eventually(device, root, "the shared document, where it was renamed to") {
            workspace.space(id: sharedMemo.id)?.path == "My files/Memo for Kit"
        }
        XCTAssertEqual(workspace.space(id: sharedMemo.id)?.members, [kit.id], "still shared with Kit")
        XCTAssertEqual(try workspace.files.text("My files/Memo for Kit.md"), "For Kit, renamed and then edited.\n")
        XCTAssertFalse(workspace.files.exists("My files/Memo.md"), "the old name came back")

        // Deleted for everyone: gone from here, kept to be restored — and
        // restored, with its people and its files.
        await sharing.giveUp()
        XCTAssertNil(sharing.problem)
        try await eventually(device, root, "the deleted folder, gone from this device") { !workspace.files.exists(shelf) }
        XCTAssertTrue(sharing.gone, "its sheet closes")
        XCTAssertTrue(workspace.left?.holds(draft) ?? false, "what left is the folder: \(String(describing: workspace.left))")
        XCTAssertTrue(device.notices.isEmpty, "a share given up here was told as news: \(device.notices.map(\.text))")
        try await eventually(device, root, "the deleted folder, listed to restore") {
            DeletedShare.listed(in: workspace.status).contains { $0.id == shared.id }
        }
        let deletedShare = try XCTUnwrap(DeletedShare.listed(in: workspace.status).first { $0.id == shared.id })
        XCTAssertTrue(deletedShare.words().hasPrefix("shared folder · deleted ") && deletedShare.words().hasSuffix(" · kept 30 more days"), deletedShare.words())
        try await workspace.restore(deletedShare)
        try await eventually(device, root, "the restored folder, back with its note") {
            workspace.space(id: shared.id)?.deletedAt == nil && workspace.files.exists(draft)
        }
        XCTAssertEqual(workspace.space(id: shared.id)?.members, [kit.id], "with its people")
        XCTAssertEqual(workspace.space(id: shared.id)?.path, shelf, "where it was")

        // This iPhone signs up to be told while its app is closed: where
        // Apple reaches it, and a secret of its own that never leaves it.
        // The engine signs up with the workspace's domain, under a key made
        // from the secret for that domain alone.
        let address = String(repeating: "5a", count: 32)
        let secret = Data((0..<32).map { UInt8(($0 * 7 + 3) % 256) })
        XCTAssertEqual(workspace.status?.push, CloudPush(on: true, signedUp: false), "on unless the superadmin says otherwise")
        XCTAssertEqual(PushState.of(try XCTUnwrap(workspace.status), banners: true, permission: .allowed, problem: nil), .pending)
        try await device.setPush(address: address, env: .sandbox, secret: secret)
        try await eventually(device, root, "this iPhone, signed up to be told while its app is closed") {
            workspace.status?.push.signedUp == true
        }
        XCTAssertEqual(PushState.of(try XCTUnwrap(workspace.status), banners: true, permission: .allowed, problem: nil), .told)

        // What somebody else shares with this person shows under Shared with
        // me: theirs to read, edit and share on, not theirs to move. They
        // copy it into their own files, or leave it.
        try await ask("shared?name=Budget")
        let theirNote = "Shared with me/Budget/Numbers.md"
        try await eventually(device, root, "the folder Cy shared, under Shared with me") { workspace.files.exists(theirNote) }
        let budget = try XCTUnwrap(workspace.share(at: "Shared with me/Budget", isFolder: true), "\(String(describing: workspace.status?.spaces))")
        XCTAssertFalse(budget.placed, "it sits in Cy's files")
        XCTAssertNil(budget.parent, "where, this person is not told")
        XCTAssertEqual(budget.members, [people.me])
        XCTAssertEqual(workspace.audience(of: theirNote), "You and 1 other")
        XCTAssertEqual(ShareWords.mark(budget, in: workspace.status), "Shared with you")

        // She is told: a line says so as it comes, the Notifications tab
        // and the icon count it, and its row leads to the folder and is
        // read from then on.
        try await eventually(device, root, "what Cy shared, said as it came") {
            device.news?.items.contains { $0.kind == .shared } == true
        }
        let news = try XCTUnwrap(device.news)
        XCTAssertEqual(news.root, root)
        // Cy joined after this device last asked who is here: the line
        // names him all the same.
        XCTAssertEqual(news.items.first { $0.kind == .shared }?.by, "Cy")
        device.said(news)
        XCTAssertNil(device.news, "said once")
        let unread = try XCTUnwrap(workspace.status?.notifications.unread)
        XCTAssertGreaterThanOrEqual(unread, 1)
        XCTAssertEqual(device.unread, unread, "the icon counts every workspace's")
        let told = NotificationsModel(workspace: workspace)
        await told.load()
        XCTAssertNil(told.error)
        let sharedRow = try XCTUnwrap(told.items?.first { $0.kind == .shared && $0.name == "Budget" }, "\(String(describing: told.items))")
        XCTAssertEqual(sharedRow.text, "Cy shared “Budget” with you")
        XCTAssertEqual(sharedRow.path, "Shared with me/Budget")
        XCTAssertTrue(sharedRow.dir)
        XCTAssertFalse(sharedRow.read)
        XCTAssertEqual(NotificationWords.sub(sharedRow, now: sharedRow.at), "Shared with me · just now")
        XCTAssertEqual(NotificationWords.banner([sharedRow]), sharedRow.text)

        // The same was handed to the relay for this iPhone, sealed: it names
        // the service the address is from, and opens under this device's
        // secret to the row's own sentence, under the workspace's name.
        let hex = secret.map { String(format: "%02x", $0) }.joined()
        let handed = try JSONDecoder().decode(Handed.self, from: try await ask("pushed?to=\(address)&id=\(sharedRow.id)&secret=\(hex)"))
        XCTAssertEqual(handed.env, "sandbox")
        XCTAssertEqual(handed.kind, "shared")
        XCTAssertEqual(handed.opened.v, Pushed.format)
        XCTAssertEqual(handed.opened.id, sharedRow.id)
        XCTAssertEqual(handed.opened.text, sharedRow.text)
        XCTAssertEqual(handed.opened.title, workspace.name)
        XCTAssertEqual(handed.opened.ws, workspace.status?.wsId)
        XCTAssertEqual(handed.opened.unread, unread, "the count its icon shows")
        // A tap on its banner opens what the row with that id is about.
        let tapped = await workspace.notification(sharedRow.id)
        XCTAssertEqual(tapped?.path, sharedRow.path)
        let unknown = await workspace.notification("n-0000000000000000")
        XCTAssertNil(unknown)

        // Cy mentions her in his note: a second banner, were the app
        // closed. Both are up, with one of another workspace's, one written
        // later than anything she has read, and one that does not say when
        // it was written.
        try await ask("mentions?name=Budget")
        try await eventually(device, root, "Cy's mention, counted") { workspace.status?.notifications.unread == unread + 1 }
        await told.load()
        let mentionRow = try XCTUnwrap(told.items?.first { $0.kind == .mention && !$0.read }, "\(String(describing: told.items))")
        XCTAssertEqual(mentionRow.text, "Cy mentioned you in “Numbers”")
        let wsId = try XCTUnwrap(workspace.status?.wsId)
        let ofShare = PushInfo.Named(id: sharedRow.id, ws: wsId, at: Double(sharedRow.at))
        let ofMention = PushInfo.Named(id: mentionRow.id, ws: wsId, at: Double(mentionRow.at))
        let up = [
            PushBanner(key: "share", named: ofShare),
            PushBanner(key: "mention", named: ofMention),
            PushBanner(key: "elsewhere", named: PushInfo.Named(id: mentionRow.id, ws: "w-another", at: Double(mentionRow.at))),
            PushBanner(key: "later", named: PushInfo.Named(id: "n-00000000000000ff", ws: wsId, at: Double(mentionRow.at) + 3_600_000)),
            PushBanner(key: "unplaced", named: PushInfo.Named(id: "n-00000000000000fe", ws: wsId)),
        ]
        banners.put(up)

        // She reads the mention on her Mac. This iPhone is sent word of what
        // she has left, sealed for it, as what shows nothing: the share, and
        // not what she read.
        let word = try JSONDecoder().decode(
            HandedRead.self, from: try await ask("read?id=\(mentionRow.id)&to=\(address)&secret=\(hex)")
        )
        XCTAssertEqual(word.env, "sandbox")
        XCTAssertEqual(word.kind, "read")
        XCTAssertEqual(word.opened.v, Pushed.format)
        XCTAssertEqual(word.opened.ws, wsId)
        XCTAssertEqual(word.opened.unread, unread)
        XCTAssertTrue(word.opened.left.contains(sharedRow.id) && !word.opened.left.contains(mentionRow.id), "\(word.opened.left)")
        XCTAssertEqual(word.opened.left.count, unread)
        XCTAssertNil(word.opened.since)
        XCTAssertGreaterThanOrEqual(word.opened.at, Double(mentionRow.at), "by the clock a notification is written by")
        XCTAssertTrue(word.opened.read.covers(ofMention))
        XCTAssertFalse(word.opened.read.covers(ofShare))
        // Whether or not Apple brings that word, the banner comes down once
        // this device's own poll says her count moved: it asks the list.
        try await eventually(device, root, "the banner of what she read on her Mac, down") {
            banners.up.map(\.key) == ["share", "elsewhere", "later", "unplaced"]
        }
        XCTAssertEqual(banners.takenDown, [["mention"]])
        XCTAssertEqual(workspace.status?.notifications.unread, unread)
        // And by the word alone, as the app takes it when Apple does.
        banners.put(up)
        await banners.clear(word.opened.read)
        XCTAssertEqual(banners.up.map(\.key), ["share", "elsewhere", "later", "unplaced"])
        banners.put([])

        // The superadmin turns it off for everybody, and on again: every
        // app can then say why a phone is not told.
        try await workspace.setWorkspacePush(false)
        try await eventually(device, root, "the workspace, telling no phone") { workspace.status?.push.on == false }
        XCTAssertEqual(PushState.of(try XCTUnwrap(workspace.status), banners: true, permission: .allowed, problem: nil), .workspaceOff)
        XCTAssertTrue(workspace.status?.push.signedUp == true, "who signed up is kept")
        try await workspace.setWorkspacePush(true)
        try await eventually(device, root, "the workspace, telling phones again") { workspace.status?.push.on == true }

        told.chose(sharedRow)
        XCTAssertEqual(told.items?.first { $0.id == sharedRow.id }?.read, true, "read here at once")
        try await eventually(device, root, "the row she opened, read for her everywhere") {
            workspace.status?.notifications.unread == unread - 1
        }
        await told.follow(try XCTUnwrap(workspace.status?.notifications))
        XCTAssertEqual(told.items?.first { $0.id == sharedRow.id }?.read, true)

        // She mentions Cy in his note, as the editor's page hands a save
        // over: the words, and whom the name means. He can open it, so the
        // list offers him first; the reader shows his name as a pill; and
        // once the save has synced, he is told.
        await workspace.loadDirectory(fresh: true)
        let cy = try XCTUnwrap(workspace.mentionable.first { $0.name == "Cy" }, "\(workspace.directory)")
        let offered = Mentions.offered(for: "c", people: workspace.mentionable, readers: workspace.readers(of: theirNote))
        XCTAssertEqual(offered.first?.person.id, cy.id)
        XCTAssertEqual(offered.first?.opens, true)
        let numbers = DocumentModel(workspace: workspace, path: theirNote)
        numbers.load()
        let asShared = try XCTUnwrap(numbers.text)
        try await numbers.save(asShared + "\n@Cy are these final?\n", links: [], people: [CommentsModel.record(of: cy)], over: asShared)
        XCTAssertEqual(
            MetaFile.parse(try workspace.files.text(DocLinks.metaFile(of: theirNote))).people, [CommentsModel.record(of: cy)]
        )
        XCTAssertTrue(
            numbers.document?.blocks.contains { $0.block == .paragraph([.person(name: "Cy", gone: false), .text(" are these final?")]) } ?? false,
            "\(String(describing: numbers.document?.blocks))"
        )
        try await sent(device, root)
        try await ask("mentioned?path=Numbers.md")

        let sharedWithMe = FolderModel(workspace: workspace, dir: "Shared with me")
        XCTAssertFalse(sharedWithMe.movable(.folder("Shared with me/Budget")))
        XCTAssertTrue(sharedWithMe.copiesToMyFiles(.folder("Shared with me/Budget")))
        XCTAssertFalse(sharedWithMe.canHoldNotes)
        XCTAssertTrue(workspace.shareable(ShareTarget(path: "Shared with me/Budget", isFolder: true)), "anyone who can open it shares it on")
        let copy = try await workspace.copyToMyFiles(.folder("Shared with me/Budget"))
        XCTAssertEqual(copy, .folder("My files/Budget"))
        XCTAssertTrue(try workspace.files.text("My files/Budget/Numbers.md").hasPrefix("# Numbers"))
        XCTAssertFalse(workspace.files.exists("My files/Budget/.doklin"), "a copy is shared with nobody")
        XCTAssertNil(workspace.share(copy), "the copy is an ordinary folder of hers")
        let theirs = ShareModel(workspace: workspace, target: ShareTarget(path: "Shared with me/Budget", isFolder: true))
        await theirs.load()
        XCTAssertEqual(theirs.people.map(\.tags), [["owner"], ["you"]])
        XCTAssertTrue(theirs.sharedHint.hasPrefix("Cy shared this folder with you. It sits in their files, so only they move it or delete it."), theirs.sharedHint)
        XCTAssertTrue(theirs.mayLeave)
        XCTAssertFalse(theirs.mayDelete)
        await theirs.giveUp()
        XCTAssertNil(theirs.problem)
        try await eventually(device, root, "the folder she left, gone from this device") { !workspace.files.exists("Shared with me/Budget") }
        XCTAssertTrue(theirs.gone)
        XCTAssertNil(workspace.share(at: "Shared with me/Budget", isFolder: true))
        XCTAssertTrue(workspace.files.exists("My files/Budget/Numbers.md"), "her copy went with what she left")
        XCTAssertTrue(device.notices.isEmpty, "something left here was told as news: \(device.notices.map(\.text))")

        // The folder she shares, deleted for everyone on another device of
        // hers: it goes from this one too, and this time that is news.
        try await ask("deleted?name=For%20Kit")
        try await eventually(device, root, "the folder deleted elsewhere, gone from this device") { !workspace.files.exists(shelf) }
        try await eventually(device, root, "why it went, said") { !device.notices.isEmpty }
        XCTAssertEqual(device.notices.map(\.text), ["“For Kit” is no longer on this iPhone — it is no longer shared with you, or it was deleted."])
        XCTAssertTrue(workspace.left?.holds(draft) ?? false)
        XCTAssertTrue(DeletedShare.listed(in: workspace.status).contains { $0.id == shared.id }, "hers to restore still")

        // A private library she is added to is a section under its own
        // name, beside Library: hers to read and write in with the people
        // in it, and nobody else's. No app makes one yet; Cy made this one
        // on the domain.
        try await ask("library?name=Founders")
        let capTable = "Founders/Cap table.md"
        try await eventually(device, root, "the private library Cy added her to, at the top of the workspace") {
            workspace.files.exists(capTable)
        }
        let founders = try XCTUnwrap(workspace.status?.spaces.first { $0.kind == .team }, "\(String(describing: workspace.status?.spaces))")
        XCTAssertEqual(founders.name, "Founders")
        XCTAssertEqual(founders.path, "Founders", "its folder, under its own name")
        XCTAssertEqual(founders.owner, "", "it is nobody's")
        XCTAssertNil(founders.parent, "it sits in no section")
        XCTAssertTrue(founders.placed, "its people delete and restore it")
        XCTAssertEqual(founders.members.count, 2)
        XCTAssertFalse(founders.isShare)
        XCTAssertEqual(workspace.place(of: capTable), .team(founders))
        XCTAssertEqual(workspace.audience(of: capTable), "You and 1 other")
        XCTAssertEqual(Sections.agentPath(capTable, isFolder: false, in: workspace.status), "Founders/Cap table")
        XCTAssertTrue(workspace.isSectionFolder("Founders"))
        XCTAssertNil(workspace.share(at: "Founders", isFolder: true), "a library is nobody's share")
        XCTAssertTrue(workspace.shareable(ShareTarget(path: capTable, isFolder: false)), "what is in it is shared where it is")

        // The tree lists it under its own heading, after Library, with how
        // many are in it; its folder is not in no section.
        let browse = TreeModel(workspace: workspace)
        browse.load()
        let heading = try XCTUnwrap(browse.groups.first { $0.section == .team(founders.id) }, "\(browse.groups.map(\.section))")
        XCTAssertEqual(browse.groups.map(\.section).firstIndex(of: .team(founders.id)), 1, "after Library: \(browse.groups.map(\.section))")
        XCTAssertEqual(heading.name, "Founders")
        XCTAssertEqual(heading.folder, "Founders")
        XCTAssertEqual(heading.people, 2)
        XCTAssertEqual(heading.rows.map(\.entry.path), [capTable])
        XCTAssertFalse(browse.groups.contains { $0.section == .nowhere && $0.rows.contains { $0.entry.path == "Founders" } })
        XCTAssertEqual(browse.row(showing: "Founders"), capTable.lowercased(), "its heading is shown by the first row under it")

        // She is told she was added, in a library's words, and its row
        // leads to its list.
        let toldOfIt = NotificationsModel(workspace: workspace)
        await toldOfIt.load()
        XCTAssertNil(toldOfIt.error)
        let addedRow = try XCTUnwrap(toldOfIt.items?.first { $0.library }, "\(String(describing: toldOfIt.items))")
        XCTAssertEqual(addedRow.kind, .shared)
        XCTAssertEqual(addedRow.text, "Cy added you to “Founders”")
        XCTAssertEqual(addedRow.path, "Founders")
        XCTAssertTrue(addedRow.dir)
        XCTAssertEqual(NotificationWords.sub(addedRow, now: addedRow.at), "Private library · just now")

        // Search looks in it, and what she writes in it reaches its people.
        let inFounders = SearchModel(workspace: workspace)
        await inFounders.run("kept by cy")
        XCTAssertEqual(inFounders.results.map(\.path), [capTable])
        let board = FolderModel(workspace: workspace, dir: "Founders")
        XCTAssertEqual(board.whoSeesNew, "Everyone in “Founders” will see it.")
        let minutes = DocumentModel(workspace: workspace, path: try await board.createNote())
        minutes.load()
        try await minutes.rename(to: "Minutes")
        XCTAssertEqual(minutes.path, "Founders/Minutes.md")
        try await minutes.save("Written in the library, on a phone.\n", over: "")
        try await sent(device, root)
        try await ask("inLibrary?name=Founders&path=Minutes.md")

        // Taken out of it, its folder leaves this device, and she is told
        // in a library's words.
        let saidBefore = device.notices.count
        try await ask("outOfLibrary?name=Founders")
        try await eventually(device, root, "the library she was taken out of, gone from this device") { !workspace.files.exists(capTable) }
        try await eventually(device, root, "why it went, said") { device.notices.count > saidBefore }
        XCTAssertEqual(device.notices.last?.text, "“Founders” is no longer on this iPhone — you are no longer in it, or it was deleted.")
        XCTAssertFalse(workspace.status?.spaces.contains { $0.kind == .team } ?? true)
        browse.load()
        XCTAssertFalse(browse.groups.contains { $0.section == .team(founders.id) })

        // Library has a history of its own; the workspace's root, which
        // holds the sections, has none.
        XCTAssertTrue(device.versions.contains { $0.root == workspace.libraryStore && $0.snapshots >= 1 }, "\(device.versions.map(\.root))")
        XCTAssertFalse(device.versions.contains { $0.root == root }, "\(device.versions.map(\.root))")
        XCTAssertEqual(device.stores(of: workspace).first, workspace.libraryStore)

        // A note's history keeps what was typed here once it is opened; an
        // older version reads, compares and goes back, and the restore undoes.
        let history = NoteHistory(workspace: workspace, path: made)
        await history.load()
        let kept = history.versions.count
        XCTAssertGreaterThanOrEqual(kept, 1, "\(history.versions)")
        try await note.save("A second thought.\n", over: try workspace.files.text(made))
        await history.load()
        XCTAssertEqual(history.versions.count, kept + 1, "\(history.versions)")
        XCTAssertTrue(history.versions[0].current)
        let older = try XCTUnwrap(history.open(history.versions[1]))
        let reader = VersionReader(workspace: workspace, opened: older)
        await reader.load()
        XCTAssertEqual(reader.text, "Written on a device.\n\n- [x] a box to tick\n")
        await reader.compare()
        XCTAssertTrue(reader.changes?.contains { $0.kind == .added && $0.text == "A second thought." } ?? false, "\(String(describing: reader.changes))")
        let outcome = try await reader.restore()
        XCTAssertEqual(try workspace.files.text(made), reader.text)
        try await VersionReader.undo(outcome, of: older, in: workspace)
        XCTAssertEqual(try workspace.files.text(made), "A second thought.\n")

        // Library's moments start where this device joined; restoring that
        // one would take away the note made since. A moment's paths are
        // Library's own, without its name.
        let library = workspace.libraryStore
        let inLibrary = "From the phone.md"
        XCTAssertEqual(workspace.path(inLibrary, in: library), made)
        let timeline = WorkspaceTimeline(workspace: workspace, store: library)
        await timeline.load()
        let joined = try XCTUnwrap(timeline.moments.last)
        XCTAssertEqual(joined.reason, "seed")
        let restoring = MomentPlan(workspace: workspace, store: library, moment: joined)
        await restoring.load()
        XCTAssertTrue(restoring.rows.contains(PlanRow(path: inLibrary, kind: .isRemoved)), "\(restoring.rows)")

        // Restoring that row alone removes the note outright — this device
        // has no Trash — and keeps the moment before it for good, so the note
        // stays under Recently deleted; the undo brings it back as it was.
        for row in restoring.rows where row.path != inLibrary { restoring.toggle(row.path) }
        XCTAssertEqual(restoring.scope(all: false), [PlanRow(path: inLibrary, kind: .isRemoved)])
        XCTAssertEqual(restoring.question(all: false), "Remove 1?")
        let (report, paths) = try await restoring.restore(all: false)
        XCTAssertEqual(report.trashed, 1)
        XCTAssertEqual(report.written, 0)
        XCTAssertEqual(paths, [inLibrary])
        XCTAssertFalse(workspace.files.exists(made))
        let preRestore = try XCTUnwrap(report.preRestoreTs)
        await timeline.load()
        XCTAssertTrue(timeline.moments.contains { $0.ts == preRestore && $0.pinned }, "\(timeline.moments)")
        let removed = RecentlyDeleted(workspace: workspace)
        await removed.load(stores: device.stores(of: workspace))
        XCTAssertTrue(removed.documents.contains { $0.store == library && $0.primary.path == inLibrary }, "\(removed.documents)")
        try await MomentPlan.undo(report, paths: paths, store: library)
        XCTAssertEqual(try workspace.files.text(made), "A second thought.\n")

        // Its title changed and typed on at once, the note stays the same
        // document: a link to it still leads to it.
        let restored = try XCTUnwrap(device.status(root)?.lastSyncMs)
        await device.syncNow(root)
        try await synced(device, root, after: restored)
        await workspace.loadDocuments()
        let id = try XCTUnwrap(workspace.documents.document(at: made)?.fileId)
        let renaming = try XCTUnwrap(device.status(root)?.lastSyncMs)
        try await note.rename(to: "Renamed on the phone")
        XCTAssertEqual(note.path, "Library/Renamed on the phone.md")
        try await note.save("A second thought, renamed.\n", over: try workspace.files.text(note.path))
        await device.syncNow(root)
        try await synced(device, root, after: renaming)
        await workspace.loadDocuments()
        XCTAssertEqual(workspace.documents.document(at: note.path)?.fileId, id)
        XCTAssertNil(workspace.documents.document(at: made))

        // A note removed here is under Recently deleted, and comes back where
        // it was: into Library, the store's own folder.
        let ideas = try XCTUnwrap(try workspace.files.list("Library").first { $0.path == "Library/Ideas.md" })
        try await folder.remove(ideas)
        let deleted = RecentlyDeleted(workspace: workspace)
        await deleted.load(stores: device.stores(of: workspace))
        let gone = try XCTUnwrap(deleted.documents.first { $0.primary.path == "Ideas.md" }, "\(deleted.documents)")
        XCTAssertEqual(deleted.place(of: gone), "Library")
        let back = try await gone.bringBack(in: workspace)
        XCTAssertEqual(back, "Library/Ideas.md")
        let ideasText = try workspace.files.text("Library/Ideas.md")
        XCTAssertTrue(ideasText.hasPrefix("# Ideas"))

        // Tags: the workspace's list is its manifest's, changed through the
        // engine and shown before it syncs; a note's tag is a line of the
        // note, and a rename changes every note that has it.
        XCTAssertEqual(workspace.tagList, [], "the seed has no tags")
        let workflow = TagDef(name: "Status", values: ["Todo", "Doing", "Done"], desc: "Where a piece of work is.")
        let tagMade = await workspace.createTag(workflow, value: "Doing", on: "Library/Ideas.md")
        XCTAssertNil(tagMade)
        XCTAssertEqual(workspace.tagList, [workflow])
        let tagged = DocumentModel(workspace: workspace, path: "Library/Ideas.md")
        tagged.load()
        XCTAssertEqual(tagged.tags, [NoteTag(name: "Status", value: "Doing", known: true)])
        XCTAssertNil(tagged.otherFrontmatter, "a block of tags alone has no disclosure")

        // Search: a listed tag's token, spelled as the list spells it; with
        // no words, every note that has it.
        let byTag = SearchModel(workspace: workspace)
        await byTag.run("status:doing")
        XCTAssertTrue(byTag.onlyTags)
        XCTAssertEqual(byTag.tags, [TagFilter(name: "Status", value: "Doing")])
        XCTAssertEqual(byTag.tagged.map(\.path), ["Library/Ideas.md"])

        // A value renamed: both in the list while the notes change, then the
        // new one alone.
        let underway = TagEdit(
            from: "Status", def: TagDef(name: "Status", values: ["Todo", "Underway", "Done"], desc: workflow.desc),
            renames: [TagEdit.Rename(from: "Doing", to: "Underway")]
        )
        let beside = await workspace.saveTagEdit(underway)
        XCTAssertNil(beside)
        XCTAssertEqual(workspace.tagList.map(\.values), [["Todo", "Doing", "Underway", "Done"]])
        let valueRenamed = await workspace.renameInNotes(underway) { _ in }
        XCTAssertEqual(valueRenamed, TagRenamed(changed: 1, failed: [], listLeft: nil))
        XCTAssertEqual(workspace.tagList, [underway.def])
        XCTAssertEqual(try workspace.files.text("Library/Ideas.md"), "---\nStatus: Underway\n---\n" + ideasText)

        // The tag renamed: the old name at the end until the notes have the
        // new — the seed's note with a value the list lacks too — and a
        // board grouped by it grouped by the new name.
        try workspace.files.write("Library/Projects/Roadmap/boards.json", Data(Boards.serialize(Board(tag: "Status")).utf8))
        let stage = TagEdit(from: "Status", def: TagDef(name: "Stage", values: underway.def.values, desc: workflow.desc), renames: [])
        let named = await workspace.saveTagEdit(stage)
        XCTAssertNil(named)
        XCTAssertEqual(workspace.tagList.map(\.name), ["Stage", "Status"])
        let nameRenamed = await workspace.renameInNotes(stage) { _ in }
        XCTAssertEqual(nameRenamed, TagRenamed(changed: 2, failed: [], listLeft: nil))
        XCTAssertEqual(workspace.tagList, [stage.def])
        XCTAssertEqual(try workspace.files.text("Library/Ideas.md"), "---\nStage: Underway\n---\n" + ideasText)
        XCTAssertTrue(try workspace.files.text("Library/Projects/Roadmap/Ship the boat.md").hasPrefix("---\nStage: In progress\nowner: Ada\n"))
        XCTAssertEqual(try workspace.files.text("Library/Projects/Roadmap/boards.json"), Boards.serialize(Board(tag: "Stage")))

        // A tag deleted leaves the list; a note keeps its line, now plain
        // frontmatter.
        let size = TagDef(name: "Size", values: ["S", "M"])
        let sized = await workspace.createTag(size, value: "M", on: "Library/Ideas.md")
        XCTAssertNil(sized)
        XCTAssertEqual(workspace.tagList, [stage.def, size])
        let onto = await workspace.saveTagEdit(TagEdit(from: "Size", def: TagDef(name: "stage", values: size.values), renames: []))
        XCTAssertEqual(onto, "There's already a tag called Stage.", "refused in the worker's words")
        XCTAssertEqual(workspace.tagList, [stage.def, size])
        let unsized = await workspace.deleteTag("size")
        XCTAssertNil(unsized)
        XCTAssertEqual(workspace.tagList, [stage.def])
        tagged.load()
        XCTAssertEqual(tagged.tags, [NoteTag(name: "Stage", value: "Underway", known: true)])
        XCTAssertEqual(tagged.otherFrontmatter, "Stage: Underway\nSize: M")
        await tagged.setTag("Size", to: nil)
        XCTAssertNil(tagged.problem)

        // Synced, the list is the manifest's: what drive-ios.mjs reads back.
        // Each change to the list began a pass of its own, so one may be
        // under way.
        try await sent(device, root)
        XCTAssertEqual(workspace.tagList, [stage.def])

        // Leaving ends the sign-in and takes the copy, and the keeper's
        // sign-in, with it.
        try await device.leave(root)
        XCTAssertFalse(fm.fileExists(atPath: root))
        XCTAssertTrue(device.statuses.isEmpty)
        XCTAssertTrue(keychain.keys.isEmpty, "\(keychain.keys)")
    }
}

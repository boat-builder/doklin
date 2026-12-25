// An agent's webhook, through the real screens against the harness worker
// and the bot it stands in for: set up from its own screen, under Agents, a
// key the bot refuses said in words, its own taken by a test call; a login made for
// the agent to keep; a folder added, and what it is called about there
// changed. Then the agent tagged in a comment, what became of that said
// under it, its answer read in the thread and opened from the notification
// it sent; a tag its key was refused for, sent with a new one; the calls
// listed; and the webhook removed.

import XCTest

final class WebhooksUITests: UITestCase {
    /// The bot, as the drive has it.
    private struct Bot: Decodable {
        let url: String
        let key: String
    }

    /// The screen of the agent's webhook, from Settings.
    private func openWebhook() {
        setting("Agents")
        expect(marked("agent-Scout"), "the agent, among yours").tap()
        reveal(marked("agent-webhook"), "the webhook's row, on the agent's screen").tap()
    }

    private func startSetUp(at service: String) {
        expect(marked("webhook-set-up"), "Set up webhook").tap()
        expect(marked("webhook-service-\(service)"), "\(service), among the services").tap()
    }

    func testAWebhookSetUpTheAgentTaggedItsAnswerReadAndRemoved() throws {
        try ask("hired?name=Scout")
        try ask("commented?name=Pricing")
        let bot = try JSONDecoder().decode(Bot.self, from: Data(try ask("bot").utf8))
        launchAndJoin()

        openWebhook()
        expect(text(containing: "So Doklin can call Scout"), "what a webhook is for")
        record("an agent with no webhook")

        // A service whose runs start on a new computer: a login to keep
        // there, shown once.
        startSetUp(at: "claude")
        reveal(marked("webhook-login-make"), "Make a login").tap()
        let login = expect(marked("webhook-login"), "the login").label
        expect(text(containing: "the only time it is shown"), "that it is shown once")
        record("setting up a webhook: a login")
        app.buttons["Cancel"].firstMatch.tap()
        expectGone(marked("webhook-login"), "the set-up, cancelled")

        // The address, with a key the bot refuses, then with its own.
        startSetUp(at: "grok")
        reveal(marked("webhook-copy-lines"), "the lines the bot is given, to copy")
        record("setting up a webhook")
        reveal(marked("webhook-read-lines"), "the lines, to read").tap()
        expect(text(containing: "Doklin calls this routine"), "the lines")
        record("the lines a bot is given")
        app.navigationBars["The lines"].buttons["BackButton"].firstMatch.tap()
        type(bot.url + "\n", into: reveal(app.textFields["webhook-url"], "the address's field"))
        let key = app.secureTextFields["webhook-key"]
        type("not-its-key\n", into: reveal(key, "the key's field"))
        // What it says is under the field, which may be at the screen's edge.
        app.swipeUp()
        waits(for: expect(marked("webhook-problem"), "the key refused, and why"), "label BEGINSWITH %@", "Grok Bot refused the key", "why it was refused")
        record("a webhook's key, refused")
        type(String(repeating: XCUIKeyboardKey.delete.rawValue, count: 12) + bot.key, into: key)
        marked("webhook-save").tap()
        expectGone(key, "the set-up, done once the bot answered")
        expect(marked("webhook-taken"), "that it answered")
        XCTAssertEqual(expect(marked("webhook-badge"), "the webhook's badge").label, "Webhook on")
        expectNoPasswordKept("the bot's key")
        record("a webhook, on")

        // A folder it is called about, and what about: the last of its
        // switches stays on.
        reveal(marked("webhook-add-folder"), "Add a folder").tap()
        expect(marked("webhook-folder-choose"), "which folder").tap()
        reveal(marked("webhook-folder-Library/Projects"), "a folder of Library's").tap()
        expect(text(containing: "in the last 30 days"), "how many files that comes to")
        let more = app.switches["webhook-kind-changed"].firstMatch
        tick(more)
        waits(for: more, "value == %@", "1", "changed files, ticked")
        record("a folder to be called about")
        reveal(marked("webhook-folder-save"), "Add folder").tap()
        let folder = expect(marked("webhook-folder"), "the folder's row")
        waits(for: folder, "label CONTAINS %@", "Added, changed", "what it is called about there")
        folder.tap()
        let changed = expect(app.switches["webhook-kind-changed"].firstMatch, "the switch for a file changed")
        tick(changed)
        waits(for: changed, "value == %@", "0", "changed files, off")
        waits(for: app.switches["webhook-kind-added"].firstMatch, "value == %@ AND enabled == false", "1", "the last switch, held on")
        record("a folder it is called about")
        back()
        expect(marked("webhook-folder"), "the webhook's screen, back")

        // Tagged in a comment: the @ list has the agent, and the line under
        // the comment says it was sent.
        browse()
        tap(marked("entry-Pricing"), "the note with a comment on it", for: text(containing: "and more after it"), "the note's text")
        marked("comments").tap()
        expect(marked("comments-list"), "the comments sheet").swipeUp()
        expect(marked("reply-to-plain1"), "Reply").tap()
        let reply = expect(marked("reply-field"), "the reply field")
        type("@Sco", into: reply)
        expect(marked("agent-Scout"), "the agent, offered")
        record("the list an @ opens, with an agent")
        let tagging = app.textFields.matching(NSPredicate(format: "identifier == %@ AND value BEGINSWITH %@", "reply-field", "@Scout")).firstMatch
        tap(marked("agent-Scout"), "the agent in the list", for: tagging, "the agent, tagged in the field")
        reply.typeText("make it one line.")
        XCTAssertEqual(reply.value as? String, "@Scout make it one line.")
        marked("send-reply").tap()
        waits(for: expect(marked("tag-line"), "what became of the tag"), "label CONTAINS %@", "Sent to Scout", "the agent, called", timeout: 60)
        record("an agent, tagged")

        // Its answer, an agent's; the line has nothing left to say.
        var replies = URLComponents()
        replies.path = "replies"
        replies.queryItems = [
            URLQueryItem(name: "login", value: login), URLQueryItem(name: "path", value: "Library/Pricing"),
            URLQueryItem(name: "thread", value: "plain1"), URLQueryItem(name: "body", value: "It is one line now."),
        ]
        try ask(try XCTUnwrap(replies.string))
        let answered = expect(marked("reply-plain1-2"), "the agent's answer", timeout: 60)
        XCTAssertTrue(answered.label.contains("Agent") && answered.label.contains("It is one line now."), answered.label)
        expectGone(marked("tag-line"), "the line under the comment, once it is answered")
        record("an agent's answer")
        app.buttons["Done"].firstMatch.tap()

        // The notification of it opens the note.
        tab("Notifications")
        expect(marked("notification-answered"), "the notification of the answer", timeout: 60).tap()
        expect(text(containing: "and more after it"), "the note, from the notification")

        // Tagged again, once its bot takes another key: the line leads to
        // where the new one goes, and then says the comment was sent.
        try ask("botKey?is=its-newer-key")
        marked("comments").tap()
        expect(marked("comments-list"), "the comments sheet, again").swipeUp()
        expect(marked("reply-to-plain1"), "Reply, again").tap()
        type("@Sco", into: reply)
        tap(marked("agent-Scout"), "the agent in the list", for: tagging, "the agent, tagged again")
        reply.typeText("and date it.")
        marked("send-reply").tap()
        waits(for: expect(marked("tag-line"), "what became of the second tag"), "label BEGINSWITH %@", "The key for Scout was refused", "the key, refused", timeout: 60)
        record("an agent tagged, its key refused")
        reveal(marked("tag-line-act"), "Update key").tap()
        type("its-newer-key\n", into: expect(key, "the new key's field"))
        expectGone(key, "the new key's screen, once the bot answered")
        marked("comments").tap()
        expect(marked("comments-list"), "the comments sheet, after the new key").swipeUp()
        waits(for: expect(marked("tag-line"), "what became of the tag then"), "label CONTAINS %@", "Sent to Scout", "the tag, sent with the new key", timeout: 60)
        record("a tag sent with the new key")
        app.buttons["Done"].firstMatch.tap()

        // What was called about, and the webhook removed.
        openWebhook()
        reveal(marked("webhook-recent"), "Recent calls").tap()
        waits(for: expect(marked("webhook-call"), "the last call"), "label CONTAINS %@", "Tagged in Pricing", "the tag, among the calls")
        record("a webhook's calls")
        back()
        reveal(marked("webhook-remove"), "Remove webhook").tap()
        answer("Remove webhook")
        expect(marked("webhook-set-up"), "Set up webhook, once it is removed")
    }
}

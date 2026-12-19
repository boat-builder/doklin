import Foundation
import XCTest

@testable import DoklinKit

/// A Drive file's comments as the viewer's Comments half holds them: what
/// a comment shows, which threads are listed, and what a change made here
/// leaves on screen.
final class DriveCommentsTests: XCTestCase {
    private let people = [
        MentionPerson(id: "m1", name: "Maya Chen"),
        MentionPerson(id: "m2", name: "Sherin"),
        MentionPerson(id: "m3", name: "Sam", gone: true),
    ]

    private func comment(_ id: String, _ body: String, people: [DrivePerson]? = nil) -> DriveComment {
        DriveComment(id: id, by: "m1", at: 1, body: body, people: people)
    }

    private func thread(_ id: String, version: Int = 3, resolved: Bool = false, _ comments: [DriveComment]) -> DriveThread {
        DriveThread(id: id, version: version, resolved: resolved ? DriveResolved(by: "m2", at: 9) : nil, comments: comments)
    }

    func testACommentsMentionsAreItsOwnPeople() {
        // A name the comment gives a meaning is a pill, called as its
        // person is called now; the stored name is folded.
        let said = comment("c-1", "@sherin is this right, @Maya Chen?", people: [DrivePerson(name: "sherin", id: "m2")])
        XCTAssertEqual(
            DriveCommentWords.parts(of: said, directory: people),
            [.person(member: "m2", name: "Sherin", gone: false), .text(" is this right, @Maya Chen?")]
        )
        // Renamed since: the name now. Removed since: grey.
        let renamed = [MentionPerson(id: "m2", name: "Sherin K")]
        XCTAssertEqual(
            DriveCommentWords.parts(of: said, directory: renamed).first, .person(member: "m2", name: "Sherin K", gone: false)
        )
        let gone = comment("c-2", "Ask @Sam", people: [DrivePerson(name: "sam", id: "m3")])
        XCTAssertEqual(
            DriveCommentWords.parts(of: gone, directory: people), [.text("Ask "), .person(member: "m3", name: "Sam", gone: true)]
        )
        // Somebody the directory does not list yet shows as written.
        XCTAssertEqual(
            DriveCommentWords.parts(of: gone, directory: []), [.text("Ask "), .person(member: "m3", name: "Sam", gone: false)]
        )
        // No people: every `@` is text, whoever has the name now.
        XCTAssertEqual(DriveCommentWords.parts(of: comment("c-3", "@Sherin hello"), directory: people), [.text("@Sherin hello")])
        XCTAssertEqual(DriveCommentWords.parts(of: comment("c-4", ""), directory: people), [])
    }

    func testAThreadSaysItsVersionOnceTheFileMovedOn() {
        let began = thread("c-1", version: 4, [comment("c-1", "Thicker?")])
        XCTAssertEqual(DriveCommentWords.onVersion(began, current: 5), "on version 4")
        XCTAssertNil(DriveCommentWords.onVersion(began, current: 4))
    }

    func testResolvedThreadsLeaveTheListAndAreCounted() {
        let threads = [
            thread("c-1", [comment("c-1", "One")]),
            thread("c-2", resolved: true, [comment("c-2", "Two")]),
            thread("c-3", [comment("c-3", "Three")]),
        ]
        XCTAssertEqual(DriveCommentsModel.open(threads).map(\.id), ["c-1", "c-3"])
        XCTAssertEqual(DriveCommentsModel.resolved(threads).map(\.id), ["c-2"])
        XCTAssertEqual(DriveWords.resolvedCount(DriveCommentsModel.resolved(threads).count), "1 resolved")
    }

    func testACommentWrittenHereShowsAtOnce() {
        let threads = [thread("c-1", [comment("c-1", "One")]), thread("c-2", resolved: true, [comment("c-2", "Two")])]
        // A reply joins its thread, last; a resolved thread stays resolved.
        let replied = DriveCommentsModel.adding(comment("c-9", "Yes."), to: "c-2", version: 5, in: threads)
        XCTAssertEqual(replied[1].comments.map(\.id), ["c-2", "c-9"])
        XCTAssertNotNil(replied[1].resolved)
        XCTAssertEqual(replied[1].version, 3)
        // The same comment read from the domain meanwhile is not there twice.
        XCTAssertEqual(DriveCommentsModel.adding(comment("c-9", "Yes."), to: "c-2", version: 5, in: replied), replied)
        // A new thread comes after the others, on the version it was written on.
        let begun = DriveCommentsModel.adding(comment("c-8", "New"), to: "c-8", version: 5, in: threads)
        XCTAssertEqual(begun.map(\.id), ["c-1", "c-2", "c-8"])
        XCTAssertEqual(begun[2].version, 5)
        XCTAssertNil(begun[2].resolved)
        // A thread as the domain says it is now takes its place.
        let reopened = DriveCommentsModel.replacing(thread("c-2", [comment("c-2", "Two")]), in: threads)
        XCTAssertEqual(DriveCommentsModel.open(reopened).map(\.id), ["c-1", "c-2"])
    }

    func testWhatWritingACommentToldItsAuthor() throws {
        func written(_ json: String) throws -> DriveCommented { try JSONDecoder().decode(DriveCommented.self, from: Data(json.utf8)) }
        XCTAssertNil(DriveCommentWords.told(try written(#"{"thread":"c-1","comment":"c-1","version":1}"#)))
        // Told before, and still unread: nobody new.
        XCTAssertNil(DriveCommentWords.told(try written(#"{"thread":"c-1","comment":"c-2","version":1,"mentions":["Sherin"]}"#)))
        let told = DriveCommentWords.told(
            try written(#"{"thread":"c-1","comment":"c-2","version":1,"mentions":["Sherin","Maya"],"newMentions":["Sherin","Maya"]}"#)
        )
        XCTAssertEqual(told?.text, "Sherin and Maya are told.")
        XCTAssertEqual(told?.problem, false)
        let not = DriveCommentWords.told(
            try written(
                #"{"thread":"c-1","comment":"c-2","version":1,"newMentions":["Sherin"],"notMentions":[{"name":"Sam","why":"2 people here are called Sam, so the name alone mentions nobody."}]}"#
            )
        )
        XCTAssertEqual(not?.text, "@Sam is not a mention: 2 people here are called Sam, so the name alone mentions nobody.")
        XCTAssertEqual(not?.problem, true)
    }

    func testTheIPhonesCommentWords() {
        XCTAssertEqual(DriveWords.commentsOpen(2), "Comments, 2 open")
        XCTAssertEqual(DriveWords.commentsOpen(0), "Comments")
        XCTAssertEqual(DriveWords.commentsCount(2), "Comments · 2")
        XCTAssertEqual(DriveWords.commentsCount(0), "Comments")
        XCTAssertEqual(DriveWords.resolvedBy("Maya"), "Resolved by Maya")
        XCTAssertEqual(DriveWords.resolvedBy("You"), "Resolved by you")
        XCTAssertEqual(DriveWords.mentionsTold(["Maya"]), "Maya is told.")
        XCTAssertEqual(DriveWords.mentionsTold(["Maya", "Sam", "Ines"]), "Maya, Sam and Ines are told.")
        XCTAssertEqual(DriveWords.notMention("Sam", ""), "@Sam is not a mention.")
        XCTAssertEqual(DriveWords.replyTo("Maya"), "Reply to Maya")
    }
}

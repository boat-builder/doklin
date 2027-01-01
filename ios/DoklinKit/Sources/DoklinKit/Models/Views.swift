// A note's custom view on the iPhone (docs/views.md): what the app says of it,
// and which notes this device shows plain. The view is drawn, read and
// checked by the editor's page (src/ios-editor/, the same code a Mac runs);
// this is the little around it that is the app's own.

import Foundation
import Observation

/// What the apps say about a note's custom view: its switch, its menu, and
/// the prompts that hand a view's making to an agent. This file ⇄
/// src/viewWords.ts, change both: both are held to the words in
/// verify-harness/views-fixture.json.
public enum ViewWords {
    /// The switch, by what a tap does.
    public static let showPlain = "Show the plain note"
    public static let showView = "Show the note’s view"
    /// Said beside the switch's dot.
    public static let viewMisfit = "The view no longer fits the note."

    public static let copyChangePrompt = "Copy a prompt to change the view"
    public static let copyFixPrompt = "Copy a prompt to fix the view"
    public static let copyMakePrompt = "Copy a prompt for a view"
    public static let removeView = "Remove the view…"
    /// Of a page from before custom views, which Doklin shows and no longer
    /// writes (docs/custom-views-plan.md, "The html that is left"): said
    /// above the prompt that hands its move to an agent.
    public static let htmlLeaving = "A designed page is now a custom view of its note. Your agent can move this HTML page to one."
    public static let copyMovePrompt = "Copy a prompt to move this page to a view"
    public static let promptCopied = "Prompt copied. Paste it into your agent’s chat, and add what you want."

    public static let removeViewTitle = "Remove this note’s view?"
    /// `trash`: the view goes to the Trash (a Mac); otherwise the note's
    /// history keeps it, as on an iPhone.
    public static func removeViewBody(trash: Bool) -> String {
        "The note stays as it is, and shows plain for everyone. \(trash ? "The view goes to the Trash." : "Its history keeps the view.")"
    }
    public static let removeViewConfirm = "Remove view"
    public static let viewRemoved = "View removed. The note shows plain."
    public static func viewNotRemoved(_ why: String) -> String { "Couldn’t remove the view: \(why)." }

    /// What a prompt asks an agent for.
    public enum Prompt: String, Sendable {
        case make, change, fix, move
    }

    /// A prompt for an agent: make the note's view, change it, fix what no
    /// longer fits (`problems`), or move an html page from before views to
    /// one. `path` is the note as `doklin` names it (`Sections.agentPath`),
    /// `name` as the person knows it.
    public static func prompt(_ kind: Prompt, name: String, path: String, problems: [String] = []) -> String {
        let doc = "\"\(path)\""
        let read = "doklin read \(doc)"
        let rules = "Keep Markdown as the default. Create Views only for requested designs, appearance changes or HTML presentations. Run `doklin help views` and `doklin view inspect \(doc)`. Use `doklin view scaffold \(doc)` for starter CSS if helpful. Bind templates to Markdown parts and keep all prose in Markdown. Run `doklin view validate \(doc) --from design.view` on the proposed file before writing."
        let fits = "Every write says whether the view fits the note: it must."
        switch kind {
        case .make:
            return [
                "In my Doklin workspace, make a custom view for the note “\(name)” (\(path)).",
                "",
                "\(rules) Read the note with `\(read)`, then write the view with `doklin write \(doc) --view`. \(fits) Change the note only to name a block that nothing else picks.",
                "",
                "How it should look:",
                "",
            ].joined(separator: "\n")
        case .change:
            return [
                "In my Doklin workspace, change the custom view of the note “\(name)” (\(path)).",
                "",
                "\(rules) Read the note and its view with `\(read)` and `\(read) --view`, then write the view back with `doklin write \(doc) --view --if-rev <its revision>`. \(fits)",
                "",
                "What to change:",
                "",
            ].joined(separator: "\n")
        case .fix:
            return (
                ["In my Doklin workspace, the custom view of the note “\(name)” (\(path)) no longer fits the note:"]
                    + problems.map { "- \($0)" }
                    + [
                        "",
                        "\(rules) Read the note and its view with `\(read)` and `\(read) --view`, then change the view, or the note's part names if those are what is wrong, until the write says the view fits. Keep the note's words as they are.",
                        "",
                    ]
            ).joined(separator: "\n")
        case .move:
            return [
                "In my Doklin workspace, the page “\(name)” (\(path)) is an html version from before custom views. Move it to a custom view of its note.",
                "",
                "First run `doklin help html` and `doklin help views` and keep to them: the note says everything the page says, in plain Markdown, and the view gives it the page's look. Inspect the parts and validate the proposed templates first. Write the view with `doklin write \(doc) --view` until the write says it fits the note. Keep the html version until I have seen the note in its view and said it can go, then remove it with `doklin rm \(doc) --html`.",
                "",
                "If the page is no note's look (an app, a game, a file to hand out), say so before you change anything: it can be a file in the Drive instead.",
                "",
            ].joined(separator: "\n")
        }
    }
}

/// What the editor's page says of a note's view (`window.doklin.fit`,
/// src/ios-editor/main.ts): whether Doklin can read it, and what of it no
/// longer fits the note, a sentence each (why it can't be read, when it
/// can't). Drawn only when it reads; a dot while anything is said.
public struct ViewFit: Equatable, Sendable {
    /// The view's text this was said of.
    public let view: String
    public let reads: Bool
    public let problems: [String]

    public init(view: String, reads: Bool, problems: [String]) {
        self.view = view
        self.reads = reads
        self.problems = problems
    }

    public var fits: Bool { problems.isEmpty }
}

/// Which notes this device shows plain though they have a custom view: each
/// person's choice on each device, never synced, as src/viewChoice.ts keeps
/// it on a Mac and in a browser. A note is shown in its view until it is
/// switched to plain here, and a note renamed or moved is shown in its view
/// again. Notes are kept by where they are on this iPhone, so two
/// workspaces' notes of one name are two.
@MainActor
@Observable
public final class ViewChoice {
    public static let shared = ViewChoice(defaults: .standard)
    static let key = "notesShownPlain"

    @ObservationIgnored private let defaults: UserDefaults
    /// The notes shown plain, by where they are on this iPhone.
    public private(set) var plain: Set<String>

    public init(defaults: UserDefaults) {
        self.defaults = defaults
        plain = Set(defaults.stringArray(forKey: Self.key) ?? [])
    }

    public func showsPlain(_ note: String) -> Bool {
        plain.contains(note)
    }

    /// Show the note at `note` plain, or (false) in its view, from now on
    /// on this device.
    public func show(_ note: String, plain wanted: Bool) {
        guard plain.contains(note) != wanted else { return }
        if wanted {
            plain.insert(note)
        } else {
            plain.remove(note)
        }
        defaults.set(plain.sorted(), forKey: Self.key)
    }
}

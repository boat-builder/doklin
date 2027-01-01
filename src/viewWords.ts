// What the apps say about a note's custom view (docs/views.md): its switch,
// its menu, and the prompts that hand a view's making to an agent. The
// iPhone says the same (`ViewWords`, ios/DoklinKit/Sources/DoklinKit/Models/
// Views.swift): change both. Both are held to the words and prompts in
// verify-harness/views-fixture.json.

/** The switch, by what a tap does. */
export const SHOW_PLAIN = "Show the plain note";
export const SHOW_VIEW = "Show the note’s view";
/** Said beside the switch's dot. */
export const VIEW_MISFIT = "The view no longer fits the note.";
export const VIEW_MENU = "View options";

export const COPY_CHANGE_PROMPT = "Copy a prompt to change the view";
export const COPY_FIX_PROMPT = "Copy a prompt to fix the view";
export const COPY_MAKE_PROMPT = "Copy a prompt for a view";
export const REMOVE_VIEW = "Remove the view…";
/** Of a page from before custom views, which Doklin shows and no longer
 *  writes (docs/custom-views-plan.md, "The html that is left"): said over
 *  the page, with the prompt that hands its move to an agent. */
export const HTML_LEAVING = "A designed page is now a custom view of its note. Your agent can move this HTML page to one.";
export const COPY_MOVE_PROMPT = "Copy a prompt to move this page to a view";
export const COPY_MOVE_SHORT = "Copy a prompt";
export const PROMPT_COPIED = "Prompt copied. Paste it into your agent’s chat, and add what you want.";
export const promptNotCopied = (why: string) => `Couldn’t copy the prompt: ${why}.`;

export const REMOVE_VIEW_TITLE = "Remove this note’s view?";
/** `trash`: the view goes to the Trash (a Mac); otherwise the note's
 *  history keeps it. */
export const removeViewBody = (trash: boolean) =>
  `The note stays as it is, and shows plain for everyone. ${trash ? "The view goes to the Trash." : "Its history keeps the view."}`;
export const REMOVE_VIEW_CONFIRM = "Remove view";
export const VIEW_REMOVED = "View removed. The note shows plain.";
export const viewNotRemoved = (why: string) => `Couldn’t remove the view: ${why}.`;

const quoted = (path: string) => `"${path}"`;

/** A prompt for an agent: make the note's view, change it, fix what no
 *  longer fits (`problems`), or move an html page from before views to one.
 *  `path` is the note as `doklin` names it, `name` as the person knows it. */
export function viewPrompt(kind: "make" | "change" | "fix" | "move", name: string, path: string, problems: readonly string[] = []): string {
  const doc = quoted(path);
  const read = `doklin read ${doc}`;
  const rules = `Keep Markdown as the default. Create Views only for requested designs, appearance changes or HTML presentations. Run \`doklin help views\` and \`doklin view inspect ${doc}\`. Use \`doklin view scaffold ${doc}\` for starter CSS if helpful. Bind templates to Markdown parts and keep all prose in Markdown. Run \`doklin view validate ${doc} --from design.view\` on the proposed file before writing.`;
  const fits = "Every write says whether the view fits the note: it must.";
  switch (kind) {
    case "make":
      return [
        `In my Doklin workspace, make a custom view for the note “${name}” (${path}).`,
        "",
        `${rules} Read the note with \`${read}\`, then write the view with \`doklin write ${doc} --view\`. ${fits} Change the note only to name a block that nothing else picks.`,
        "",
        "How it should look:",
        "",
      ].join("\n");
    case "change":
      return [
        `In my Doklin workspace, change the custom view of the note “${name}” (${path}).`,
        "",
        `${rules} Read the note and its view with \`${read}\` and \`${read} --view\`, then write the view back with \`doklin write ${doc} --view --if-rev <its revision>\`. ${fits}`,
        "",
        "What to change:",
        "",
      ].join("\n");
    case "fix":
      return [
        `In my Doklin workspace, the custom view of the note “${name}” (${path}) no longer fits the note:`,
        ...problems.map((p) => `- ${p}`),
        "",
        `${rules} Read the note and its view with \`${read}\` and \`${read} --view\`, then change the view, or the note's part names if those are what is wrong, until the write says the view fits. Keep the note's words as they are.`,
        "",
      ].join("\n");
    case "move":
      return [
        `In my Doklin workspace, the page “${name}” (${path}) is an html version from before custom views. Move it to a custom view of its note.`,
        "",
        `First run \`doklin help html\` and \`doklin help views\` and keep to them: the note says everything the page says, in plain Markdown, and the view gives it the page's look. Inspect the parts and validate the proposed templates first. Write the view with \`doklin write ${doc} --view\` until the write says it fits the note. Keep the html version until I have seen the note in its view and said it can go, then remove it with \`doklin rm ${doc} --html\`.`,
        "",
        "If the page is no note's look (an app, a game, a file to hand out), say so before you change anything: it can be a file in the Drive instead.",
        "",
      ].join("\n");
  }
}

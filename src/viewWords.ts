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

/** A prompt for an agent: make the note's view, change it, or fix what no
 *  longer fits (`problems`). `path` is the note as `doklin` names it,
 *  `name` as the person knows it. */
export function viewPrompt(kind: "make" | "change" | "fix", name: string, path: string, problems: readonly string[] = []): string {
  const doc = quoted(path);
  const read = `doklin read ${doc}`;
  const rules = "First run `doklin help views` and keep to it.";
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
  }
}

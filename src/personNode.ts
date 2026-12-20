// A mention of a person, inside the editor.
//
// In a note's text a mention is `@Maya Chen` (src/docPeople.ts). In the
// editor it is one inline node, drawn as a pill: the caret does not enter
// it and Backspace removes it whole. The node holds whom it means (`member`)
// and the name it shows.
//
// - **Reading a note.** Text that says `@` and a name the note's records
//   hold, or a name exactly one person here has, becomes a node, showing
//   that person's name now (`readPeople`).
// - **What the editor hands back.** Each node is written `@` and its
//   person's name now, with its record. An `@` and a name typed by hand
//   gets its record by the same rule, and is a pill the next time the note
//   is read (`writePeople`, by `peopleToSave`).
// - **A rename while the note is open** shows each pill's name now
//   (`renamePeople`), without a step in the undo history. Somebody removed
//   keeps their pill, greyed (`goneDecorations`).
//
// src/linkMark.ts wires these into the editor: it holds the note's place
// and the workspace's people (`LinkContext`), and nothing here reads a
// context of its own. Like every serializer handler of this editor, the one
// here keeps no state between runs (src/criticMark.ts says why).

import type { Node as ProseNode, NodeType } from "@milkdown/kit/prose/model";
import { TextSelection, type Transaction } from "@milkdown/kit/prose/state";
import { Decoration, type EditorView } from "@milkdown/kit/prose/view";
import { $nodeSchema } from "@milkdown/kit/utils";
import {
  foldName,
  mentionsIn,
  namesMeant,
  peopleToSave,
  shownPerson,
  uniqueNames,
  type NoteMention,
  type Person,
} from "./docPeople";
import type { PersonRecord } from "./metaFile";
import { markRewritten } from "./asWritten";

export const PERSON_NODE = "person";
/** The node as the markdown tree has it, between a parse and the editor. */
export const MD_PERSON = "doklinPerson";

type MdNode = {
  type: string;
  value?: string;
  children?: MdNode[];
  member?: string;
  name?: string;
  data?: Record<string, unknown>;
};

export const personSchema = $nodeSchema(PERSON_NODE, () => ({
  group: "inline",
  inline: true,
  atom: true,
  selectable: true,
  attrs: {
    member: { default: "", validate: "string" },
    name: { default: "", validate: "string" },
  },
  // What a search, a copy of plain text and the `@` list read it as.
  leafText: (node: ProseNode) => `@${node.attrs.name}`,
  // Only a pill of this app's own reads back as one.
  parseDOM: [
    {
      tag: "span.person-pill[data-person]",
      getAttrs: (dom: HTMLElement) => {
        const member = dom.getAttribute("data-person");
        const name = dom.getAttribute("data-name");
        return member && name ? { member, name } : false;
      },
    },
  ],
  toDOM: (node: ProseNode) => [
    "span",
    { class: "person-pill", "data-person": node.attrs.member, "data-name": node.attrs.name },
    `@${node.attrs.name}`,
  ],
  parseMarkdown: {
    match: (node: { type: string }) => node.type === MD_PERSON,
    runner: (state: any, node: any, type: NodeType) => {
      state.addNode(type, { member: (node.member as string) ?? "", name: (node.name as string) ?? "" });
    },
  },
  toMarkdown: {
    match: (node: ProseNode) => node.type.name === PERSON_NODE,
    runner: (state: any, node: ProseNode) => {
      state.addNode(MD_PERSON, undefined, undefined, { member: node.attrs.member, name: node.attrs.name });
    },
  },
}));

/** A mention as the note's text has it: `@` and the name, with whatever
 *  markdown would read as its own escaped. The serializer's handler for the
 *  node. */
export function personMarkdown(node: MdNode, _parent: unknown, state: any, info: any): string {
  return `@${state.safe(node.name ?? "", { ...info, before: "@" })}`;
}
personMarkdown.peek = () => "@";

/* ---------- The markdown tree ---------- */

/** No mention is read inside these: a link's words, code, raw html. */
const NO_MENTION = new Set(["link", "linkReference", "inlineCode", "code", "html", "image", "imageReference", "definition", "yaml", MD_PERSON]);

/**
 * The note as read in: each run of text that mentions somebody split around
 * a node for them. `records` are the note's; a name exactly one person has
 * needs none. Must run after the comments' own reading of the text
 * (`criticRemark`), which needs a comment whole in one run.
 */
export function readPeople(tree: MdNode, records: PersonRecord[], people: Person[] | null) {
  const meant = namesMeant(records, people ?? []);
  if (meant.size === 0) return;
  const walk = (parent: MdNode) => {
    const kids = parent.children;
    if (!kids) return;
    for (let i = 0; i < kids.length; i += 1) {
      const node = kids[i];
      if (NO_MENTION.has(node.type)) continue;
      if (node.type !== "text" || typeof node.value !== "string") {
        walk(node);
        continue;
      }
      const text = node.value;
      const found = mentionsIn(text, meant.keys());
      if (found.length === 0) continue;
      const parts: MdNode[] = [];
      let from = 0;
      for (const mention of found) {
        if (mention.at > from) parts.push({ type: "text", value: text.slice(from, mention.at) });
        const member = meant.get(mention.name)!;
        const written = text.slice(mention.at + 1, mention.end);
        const pill: MdNode = { type: MD_PERSON, member, name: shownPerson(member, written, people).name };
        // A pill showing another name than the file's: its block is written
        // as a save writes it (src/asWritten.ts).
        if (pill.name !== written) markRewritten(pill);
        parts.push(pill);
        from = mention.end;
      }
      if (from < text.length) parts.push({ type: "text", value: text.slice(from) });
      kids.splice(i, 1, ...parts);
      i += parts.length - 1;
    }
  };
  walk(tree);
}

/**
 * Each mention written as a save writes it, and the records the sidecar is
 * to hold: one for each pill, and one for each `@` and name typed by hand
 * that a pill's name or exactly one person's fits. The tree is the
 * serializer's own for this run.
 */
export function writePeople(tree: MdNode, people: Person[] | null): PersonRecord[] {
  const pills: MdNode[] = [];
  const texts: string[] = [];
  const walk = (parent: MdNode) => {
    for (const node of parent.children ?? []) {
      if (node.type === MD_PERSON) pills.push(node);
      else if (NO_MENTION.has(node.type)) continue;
      else if (node.type === "text" && typeof node.value === "string") texts.push(node.value);
      else walk(node);
    }
  };
  walk(tree);
  const list = people ?? [];
  const mentions: NoteMention[] = pills.map((pill) => ({ name: pill.name ?? "", member: pill.member ?? "" }));
  const names = new Set([
    ...mentions.map((m) => foldName(shownPerson(m.member!, m.name, people).name)),
    ...uniqueNames(list).keys(),
  ]);
  for (const text of texts) for (const found of mentionsIn(text, names)) mentions.push({ name: found.name });
  if (mentions.length === 0) return [];
  const saved = peopleToSave(mentions, [], list);
  pills.forEach((pill, i) => {
    pill.name = saved.names[i] ?? pill.name;
  });
  return saved.records;
}

/* ---------- The document on screen ---------- */

/** Every pill of the document, with where it is. */
function pillsOf(doc: ProseNode): { pos: number; node: ProseNode }[] {
  const out: { pos: number; node: ProseNode }[] = [];
  doc.descendants((node, pos) => {
    if (node.type.name === PERSON_NODE) out.push({ pos, node });
  });
  return out;
}

/** A removed person's pill, greyed. */
export function goneDecorations(doc: ProseNode, people: Person[] | null): Decoration[] {
  if (!people) return [];
  return pillsOf(doc)
    .filter(({ node }) => shownPerson(node.attrs.member, node.attrs.name, people).gone)
    .map(({ pos, node }) => Decoration.node(pos, pos + node.nodeSize, { class: "is-gone" }));
}

/** Show each pill its person's name now, as steps of `tr`. A pill is one
 *  position wide whatever it says, so no position moves. False when no name
 *  changed. */
export function renamePeople(doc: ProseNode, tr: Transaction, people: Person[] | null): boolean {
  let changed = false;
  for (const { pos, node } of pillsOf(doc)) {
    const name = shownPerson(node.attrs.member, node.attrs.name, people).name;
    if (name === node.attrs.name) continue;
    tr.setNodeMarkup(pos, undefined, { ...node.attrs, name }, node.marks);
    changed = true;
  }
  return changed;
}

/** Whom the document already mentions under `name`, by member id; null when
 *  nobody. */
export function mentionedAs(doc: ProseNode, name: string): string | null {
  const key = foldName(name);
  return pillsOf(doc).find(({ node }) => foldName(node.attrs.name) === key)?.node.attrs.member ?? null;
}

/**
 * Put a pill for `person` in place of `from`–`to`, and a space after it,
 * with the caret past the space: what picking a person from the `@` list
 * does.
 */
export function insertPerson(view: EditorView, from: number, to: number, person: Person) {
  const { schema } = view.state;
  const around = view.state.doc.resolve(from).marks().filter((m) => m.type !== schema.marks.link);
  const pill = schema.nodes[PERSON_NODE].create({ member: person.id, name: person.name }, null, around);
  const tr = view.state.tr.replaceWith(from, to, [pill, schema.text(" ", around)]);
  view.dispatch(tr.setSelection(TextSelection.create(tr.doc, from + 2)).setStoredMarks(around).scrollIntoView());
}

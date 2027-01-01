// Inline surfaces for a designed part. These own neither document history
// nor persistence. The outer EditorView receives the real steps and selection.
import { toggleMark } from "@milkdown/kit/prose/commands";
import { closeHistory, redo, undo } from "@milkdown/kit/prose/history";
import type { Node as ProseNode } from "@milkdown/kit/prose/model";
import { EditorState, TextSelection } from "@milkdown/kit/prose/state";
import { StepMap } from "@milkdown/kit/prose/transform";
import { Decoration, DecorationSet, EditorView } from "@milkdown/kit/prose/view";
import { criticActiveKey } from "./criticPlugin";
import { PART } from "./viewSections";
import { partNameOf, layoutsOf, TemplateError, type Layout } from "./viewTemplate";
import type { ViewNode } from "./viewSelector";
import type { View } from "./viewFile";

type Binding = { node: ProseNode; base: number };
type Field = { inner: EditorView; index: number; binding: Binding };
type Surface = { fields: Field[]; refresh: () => void };
const mounted = new WeakMap<EditorView, Set<Surface>>();
const focused = new WeakMap<EditorView, Field>();
const byElement = new WeakMap<Element, Field>();
const sending = new WeakSet<Field>();

// Preorder within the part is stable for inline edits, including undo.
// Structural edits build a fresh plan. A position is BEFORE its textblock
// in the outline and INSIDE it in a binding (inside the paragraph for cells).
function bindings(owner: ProseNode, start: number): Binding[] {
  if (owner.isTextblock) return [{ node: owner, base: start + 1 }];
  const result: Binding[] = [];
  owner.descendants((node, offset) => {
    if (node.isTextblock) result.push({ node, base: start + 2 + offset });
    return !node.isTextblock;
  });
  return result;
}
const position = (n: ViewNode) => (n as ViewNode & { pos: number }).pos;

export function projectParts(doc: ProseNode, root: ViewNode, view: View, moved: () => void): Decoration[] {
  const decos: Decoration[] = [];
  const plans = layoutsOf(root, view.templates);
  const ids = new Set<string>();
  function walk(n: ViewNode) {
    const name = partNameOf(n);
    const pos = position(n);
    const owner = pos === undefined ? null : doc.nodeAt(pos);
    const plan = name && plans.get(name);
    if (owner && plan && plan.source === n) {
      const boxed = doc.resolve(pos).parent.type.name === PART ? 1 : 0;
      const at = pos - boxed;
      const sources = bindings(owner, pos);
      const positions = new Map(sources.map((b, i) => [b.base, i]));
      const indexes = new Map<ViewNode, number>();
      function check(layout: Layout) {
        if (layout.field) {
          const field = layout.field;
          const p = position(field);
          const index = positions.get(p + 1) ?? (/^(td|th)$/.test(field.tag) ? positions.get(p + 2) : undefined);
          if (index === undefined)
            throw new TemplateError("This part contains a block that requires the plain editor.");
          indexes.set(field, index);
        }
        layout.children.forEach(check);
      }
      check(plan.layout);
      if (new Set(indexes.values()).size !== sources.length)
        throw new TemplateError("This template needs a field for every textblock.");
      let dispose: (() => void) | undefined;
      decos.push(Decoration.widget(at, (editor, getPos) => {
        const surface = mount(editor, getPos, boxed, plan.layout, indexes, moved);
        dispose = surface.dispose;
        return surface.dom;
      }, { side: 1, raw: true, stopEvent: () => true, ignoreSelection: true, destroy: () => dispose?.() }));
      decos.push(Decoration.node(at, at + doc.nodeAt(at)!.nodeSize, { "data-dk-source": "" }));
      return;
    }
    if (name && owner && !ids.has(name)) {
      ids.add(name);
      decos.push(Decoration.node(pos, pos + owner.nodeSize, { "data-dk-anchor": name }));
    }
    n.children.forEach(walk);
  }
  walk(root);
  return decos;
}

function mount(editor: EditorView, getPos: () => number | undefined, boxed: number, layout: Layout, indexes: Map<ViewNode, number>, moved: () => void) {
  let last: ProseNode | null = null;
  let lastAt = -1;
  let active: string | null | undefined;
  let editable = editor.editable;
  let sources: Binding[] = [];
  const fields: Field[] = [];
  function refresh() {
    const at = getPos();
    if (at === undefined) return;
    const start = at + boxed;
    const owner = editor.state.doc.nodeAt(start);
    if (!owner) return;
    const id = criticActiveKey.getState(editor.state)?.id;
    if (last === owner && start === lastAt && active === id && editor.editable === editable) return;
    if (last !== owner || lastAt !== start) sources = bindings(owner, start);
    const changed = last !== owner;
    const repaint = active !== id || editable !== editor.editable;
    last = owner;
    lastAt = start;
    active = id;
    editable = editor.editable;
    for (const f of fields) {
      f.binding = sources[f.index];
      if (sending.has(f) || (!changed && !repaint)) continue;
      const { inner, binding: { node, base } } = f;
      if (inner.state.doc.content.eq(node.content)) {
        if (repaint) inner.updateState(inner.state);
        continue;
      }
      const tr = inner.state.tr.replaceWith(0, inner.state.doc.content.size, node.content);
      const { anchor, head } = editor.state.selection;
      const within = (pos: number) => Math.max(0, Math.min(node.content.size, pos - base));
      tr.setSelection(TextSelection.create(tr.doc, within(anchor), within(head)));
      inner.updateState(inner.state.apply(tr));
    }
  }
  refresh();
  function build(l: Layout): HTMLElement {
    const el = document.createElement(l.tag);
    if (l.classes.length) el.classList.add(...l.classes);
    if (l.anchor) el.dataset.dkAnchor = l.anchor;
    if (l.field) {
      const index = indexes.get(l.field)!;
      const f = { index, binding: sources[index] } as Field;
      f.inner = attach(editor, el, f, moved);
      byElement.set(el, f);
      fields.push(f);
    } else for (const child of l.children) el.append(build(child));
    return el;
  }
  const dom = build(layout);
  dom.contentEditable = "false";
  dom.dataset.dkLayout = "";
  const set = mounted.get(editor) ?? new Set<Surface>();
  mounted.set(editor, set);
  const surface = { fields, refresh };
  set.add(surface);
  return { dom, dispose() {
    set.delete(surface);
    for (const f of fields) {
      if (focused.get(editor) === f) focused.delete(editor);
      f.inner.destroy();
    }
  } };
}

function attach(editor: EditorView, el: HTMLElement, f: Field, moved: () => void) {
  const history = (forward: boolean) => (forward ? redo : undo)(editor.state, editor.dispatch);
  const inner = new EditorView({ mount: el }, {
    state: EditorState.create({ doc: f.binding.node }),
    editable: () => editor.editable,
    attributes: () => ({
      "data-dk-field": "",
      role: editor.editable ? "textbox" : "document",
      tabindex: editor.editable ? "0" : "-1",
    }),
    decorations(state) {
      const ranges = criticActiveKey.getState(editor.state)?.decos.find(f.binding.base, f.binding.base + state.doc.content.size) ?? [];
      return DecorationSet.create(state.doc, ranges.filter(r => r.from >= f.binding.base && r.to <= f.binding.base + state.doc.content.size)
        .map(r => Decoration.inline(r.from - f.binding.base, r.to - f.binding.base, { class: "critic-anchor-active" })));
    },
    dispatchTransaction(this: EditorView, tr) {
      if (this.isDestroyed || (!editor.editable && tr.docChanged)) return;
      const next = this.state.apply(tr);
      const { base, node } = f.binding;
      if (!this.state.doc.content.eq(node.content) || !node.type.validContent(next.doc.content)) return;
      const tx = editor.state.tr;
      const map = StepMap.offset(base);
      for (const step of tr.steps) {
        const mapped = step.map(map);
        if (!mapped || tx.maybeStep(mapped).failed) return;
      }
      tx.setSelection(TextSelection.create(tx.doc, base + next.selection.anchor, base + next.selection.head));
      if (tr.getMeta("paste")) closeHistory(tx);
      sending.add(f);
      try {
        if (tx.docChanged || !tx.selection.eq(editor.state.selection)) editor.dispatch(tx);
        if (!this.isDestroyed) this.updateState(f.binding.node.content.eq(next.doc.content) ? next : EditorState.create({ doc: f.binding.node }));
      } finally {
        sending.delete(f);
      }
    },
    handleKeyDown(v, e) {
      if (!editor.editable || e.isComposing) return false;
      if (e.key === "Enter") return true;
      if (!(e.metaKey || e.ctrlKey)) return false;
      const key = e.key.toLowerCase();
      if (key === "z" || key === "y") { history(key === "y" || e.shiftKey); return true; }
      if (key === "a") {
        v.dispatch(v.state.tr.setSelection(TextSelection.create(v.state.doc, 0, v.state.doc.content.size)));
        return true;
      }
      const mark = key === "b" ? "strong" : key === "i" ? "emphasis" : null;
      if (mark && v.state.schema.marks[mark]) return toggleMark(v.state.schema.marks[mark])(v.state, v.dispatch);
      return false;
    },
    handlePaste(v, e) {
      const text = e.clipboardData?.getData("text/plain");
      if (text && !/[\r\n\t]/.test(text)) v.dispatch(v.state.tr.insertText(text).setMeta("paste", true));
      return true;
    },
    handleDrop: () => true,
    handleDOMEvents: {
      dragstart(_, e) { e.preventDefault(); return true; },
      beforeinput(_, e) {
        if (!editor.editable) { e.preventDefault(); return true; }
        if (e.inputType === "historyUndo" || e.inputType === "historyRedo") {
          e.preventDefault(); history(e.inputType === "historyRedo"); return true;
        }
        if (e.inputType === "insertParagraph" || e.inputType === "insertLineBreak") { e.preventDefault(); return true; }
        return false;
      },
    },
  });
  el.addEventListener("focus", () => {
    focused.set(editor, f);
    moved();
  });
  return inner;
}

export function refreshFields(editor: EditorView) {
  mounted.get(editor)?.forEach(s => s.refresh());
}

export function fieldAt(editor: EditorView, pos: number) {
  const has = (f: Field) => pos >= f.binding.base && pos <= f.binding.base + f.binding.node.content.size;
  const current = focused.get(editor);
  if (current && has(current)) return { view: current.inner, offset: pos - current.binding.base };
  for (const s of mounted.get(editor) ?? []) {
    const f = s.fields.find(has);
    if (f) return { view: f.inner, offset: pos - f.binding.base };
  }
}

export function fieldHit(e: MouseEvent) {
  const target = (e.target as Element | null)?.closest?.("[data-dk-field]");
  const field = target && byElement.get(target);
  if (!field) return null;
  // The browser can deliver click before ProseMirror’s selectionchange.
  // Read the caret before activating the comment decorates the selection.
  const sel = field.inner.dom.ownerDocument.getSelection();
  if (sel?.anchorNode && sel.focusNode && field.inner.hasFocus() &&
      field.inner.dom.contains(sel.anchorNode) && field.inner.dom.contains(sel.focusNode)) {
    const v = field.inner;
    const anchor = v.posAtDOM(sel.anchorNode, sel.anchorOffset);
    const head = v.posAtDOM(sel.focusNode, sel.focusOffset);
    if (anchor >= 0 && head >= 0 && (v.state.selection.anchor !== anchor || v.state.selection.head !== head))
      v.dispatch(v.state.tr.setSelection(TextSelection.create(v.state.doc, anchor, head)));
  }
  const hit = field.inner.posAtCoords({ left: e.clientX, top: e.clientY });
  return { pos: field.binding.base + (hit?.pos ?? field.inner.state.selection.head) };
}

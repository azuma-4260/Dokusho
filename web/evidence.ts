import type { BookDocument } from "../cli/book.d.ts";
import { notesByTarget } from "./notes.ts";

export function element(tag: string, text: string) {
  const node = document.createElement(tag);
  node.textContent = text;
  return node;
}

export const origins = {
  explicit: "著者の明示",
  paraphrase: "言い換え",
  synthesis: "統合",
  implicit: "AIが補った暗黙の前提",
  interpretation: "AI独自の解釈",
};

export function markOrigin(label: HTMLElement, origin: keyof typeof origins) {
  if (origin === "implicit" || origin === "interpretation") label.classList.add("supplement");
}

export function excerpts(sources: BookDocument["sources"][number][]) {
  const fragment = document.createDocumentFragment();
  fragment.append(element("h4", "出典と原文"));
  for (const source of sources) {
    const location = [source.chapter, source.section, source.page && source.page + "頁", source.block];
    fragment.append(element("small", location.filter(Boolean).join(" ／ ")), element("blockquote", source.quote));
  }
  return fragment;
}

export function evidence(doc: BookDocument) {
  const sources = new Map(doc.sources.map(source => [source.id, source]));
  const notes = notesByTarget(doc);

  function cite(refs: string[]) {
    return excerpts(refs.map(id => sources.get(id)!));
  }

  function annotations(id: string) {
    const fragment = document.createDocumentFragment();
    for (const note of notes.get(id) ?? []) {
      const section = document.createElement("aside");
      const criticism = note.kind === "批判";
      if (criticism) section.className = "criticism";
      section.append(element("h4", criticism ? "AIの批判" : note.kind), element("p", note.text), cite(note.refs));
      fragment.append(section);
    }
    return fragment;
  }

  return { cite, annotations };
}

export type Evidence = ReturnType<typeof evidence>;

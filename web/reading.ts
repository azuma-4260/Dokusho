import { memo } from "./memo.ts";
import type { BookDocument } from "../cli/book.d.ts";
import { element, markOrigin, origins, type Evidence } from "./evidence.ts";

export function connections(doc: BookDocument, id: string) {
  const upper = doc.nodes.filter(node => node.children.includes(id)).map(node => node.id);
  const premises = new Set<string>();
  const conclusions = new Set<string>();
  for (const edge of doc.edges) {
    if (edge.target === id) {
      for (const parent of edge.parents) premises.add(parent);
    }
    if (edge.parents.includes(id)) conclusions.add(edge.target);
  }
  return { upper, premises: [...premises], conclusions: [...conclusions] };
}

export function reading(
  doc: BookDocument,
  details: Evidence,
  id: string,
  via: string | undefined,
  go: (id: string) => void,
): HTMLElement {
  const nodes = new Map(doc.nodes.map(node => [node.id, node]));
  const node = nodes.get(id)!;
  const { upper, premises, conclusions } = connections(doc, id);
  const article = document.createElement("article");
  const title = element("h3", node.title);
  title.tabIndex = -1;
  article.append(title, element("small", origins[node.origin]), element("p", node.text));
  markOrigin(article, node.origin);
  if (via && upper.includes(via)) {
    article.append(element("p", "「" + nodes.get(via)!.title + "」の説明を読んでいます。"));
  }

  function links(label: string, ids: string[]) {
    if (!ids.length) return;
    const group = document.createElement("section");
    group.append(element("h4", label));
    for (const target of ids) {
      const next = nodes.get(target)!;
      const button = document.createElement("button");
      button.textContent = next.title;
      button.onclick = () => go(target);
      markOrigin(button, next.origin);
      group.append(button);
    }
    article.append(group);
  }

  links("上位", upper);
  links("前提", premises);
  links("結論", conclusions);
  links("直下の説明", node.children);
  article.append(details.cite(node.refs), details.annotations(id), memo(doc.book, `node/${id}`, "命題のメモ"));
  links("全体の入口", doc.roots.filter(root => root !== id));
  return article;
}

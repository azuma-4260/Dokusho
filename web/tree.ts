import { markOrigin, origins, type Evidence } from "./evidence.ts";
import type { BookDocument } from "../cli/book.d.ts";

export function tree(
  doc: BookDocument,
  ids: string[],
  details: Evidence,
  focus: (id: string, parent?: string) => void,
  read: (id: string, parent?: string) => void,
  expandRoot = false,
  rootParent?: string,
): HTMLElement {
  const nodes = new Map(doc.nodes.map(node => [node.id, node]));

  function branch(id: string, expanded = false, parent?: string) {
    const node = nodes.get(id)!;
    const count = node.children.length;
    const frame = document.createElement("div");
    frame.className = "branch";
    const claim = document.createElement("button");
    claim.className = "claim";
    const title = document.createElement("b");
    title.textContent = node.title;
    const text = document.createElement("span");
    text.textContent = node.text;
    const meta = document.createElement("small");
    meta.textContent = origins[node.origin] + " ／ " + (count ? "子の命題 " + count + "件" : "詳細・出典");
    markOrigin(claim, node.origin);
    claim.append(title, text, meta);
    const openReader = document.createElement("button");
    openReader.textContent = "読む";
    openReader.setAttribute("aria-label", node.title + "を読む");
    openReader.onclick = () => read(id, parent);
    frame.append(claim, openReader);

    if (count && !expanded) {
      const button = document.createElement("button");
      button.className = "focus";
      button.textContent = "集中";
      button.onclick = () => focus(id, parent);
      frame.append(button);
    }

    const children = document.createElement("div");
    children.className = "children";
    function setOpen(open: boolean) {
      claim.setAttribute("aria-expanded", String(open));
      if (!open) {
        children.replaceChildren();
        children.remove();
        return;
      }
      frame.append(children);
      children.append(details.cite(node.refs), details.annotations(id));
      for (const child of node.children) children.append(branch(child, false, id));
    }

    claim.onclick = () => setOpen(!children.parentNode);
    setOpen(expanded);
    return frame;
  }

  const root = document.createElement("div");
  for (const id of ids) root.append(branch(id, expandRoot && id === ids[0], rootParent));
  return root;
}

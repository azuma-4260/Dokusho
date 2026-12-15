import { markOrigin, origins, type Evidence } from "./evidence.ts";
import type { BookDocument } from "../cli/book.d.ts";

export function tree(
  doc: BookDocument,
  focused: string[],
  details: Evidence,
  focus: (path: string[]) => void,
  read: (path: string[]) => void,
  expanded: Map<string, string[]>,
  select: (path: string[]) => void,
): HTMLElement {
  const nodes = new Map(doc.nodes.map(node => [node.id, node]));

  function branch(path: string[]) {
    const id = path.at(-1)!;
    const key = path.join("/");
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
    openReader.onclick = () => read(path);
    frame.append(claim, openReader);

    if (count && path !== focused) {
      const button = document.createElement("button");
      button.className = "focus";
      button.textContent = "集中";
      button.onclick = () => focus(path);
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
      for (const child of node.children) children.append(branch([...path, child]));
    }

    claim.onclick = () => {
      const open = !children.parentNode;
      if (open) expanded.set(key, path);
      else {
        for (const entry of expanded.keys()) {
          if (entry === key || entry.startsWith(key + "/")) expanded.delete(entry);
        }
      }
      setOpen(open);
      select(path);
    };
    setOpen(expanded.has(key));
    return frame;
  }

  const root = document.createElement("div");
  if (focused.length) root.append(branch(focused));
  else for (const id of doc.roots) root.append(branch([id]));
  return root;
}

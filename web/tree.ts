import type { BookDocument } from "../cli/book.d.ts";

export function tree(
  doc: BookDocument,
  ids: string[],
  origins: Record<string, string>,
  focus: (id: string) => void,
  expandRoot = false,
): HTMLElement {
  const nodes = new Map(doc.nodes.map(node => [node.id, node]));
  const sources = new Map(doc.sources.map(source => [source.id, source]));

  function branch(id: string, expanded = false) {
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
    claim.append(title, text, meta);
    frame.append(claim);

    if (count && !expanded) {
      const button = document.createElement("button");
      button.className = "focus";
      button.textContent = "集中";
      button.onclick = () => focus(id);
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
      if (count) {
        for (const child of node.children) children.append(branch(child));
      } else {
        for (const ref of node.refs) {
          const { chapter, section, page, block, quote } = sources.get(ref)!;
          const location = document.createElement("small");
          location.textContent = [chapter, section, page && page + "頁", block].filter(Boolean).join(" ／ ");
          const excerpt = document.createElement("blockquote");
          excerpt.textContent = quote;
          children.append(location, excerpt);
        }
      }
    }

    claim.onclick = () => setOpen(!children.parentNode);
    setOpen(expanded);
    return frame;
  }

  const root = document.createElement("div");
  for (const id of ids) root.append(branch(id, expandRoot && id === ids[0]));
  return root;
}

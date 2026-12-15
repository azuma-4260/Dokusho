import type { openPosition, Page } from "./position.ts";
import { memo } from "./memo.ts";
import { reading } from "./reading.ts";
import { element, markOrigin, origins, type Evidence } from "./evidence.ts";
import type { BookDocument } from "../cli/book.d.ts";
import { tree } from "./tree.ts";
import { move } from "./viewport.ts";

function button(label: string, action: () => void) {
  const control = document.createElement("button");
  control.textContent = label;
  control.onclick = action;
  return control;
}

export function reader(doc: BookDocument, details: Evidence, wide: boolean, initial?: string, sync?: Awaited<ReturnType<typeof openPosition>>) {
  const section = document.createElement("section");
  section.className = "reader";
  const trail = document.createElement("nav");
  const tools = document.createElement("div");
  tools.className = "tools";
  const frame = document.createElement("div");
  frame.className = "viewport";
  const glossary = document.createElement("details");
  glossary.append(element("summary", "用語集"));
  glossary.className = "glossary";
  const nodes = new Map(doc.nodes.map(node => [node.id, node]));

  for (const term of doc.terms) {
    const entry = document.createElement("details");
    entry.append(element("summary", term.name), element("p", term.definition));
    for (const id of term.stages) {
      const node = nodes.get(id)!;
      const link = button(node.title, () => {
        glossary.open = false;
        if (graph.hidden) read([id]);
        else focus([id]);
      });
      markOrigin(link, node.origin);
      link.append(element("small", origins[node.origin]));
      entry.append(link);
    }
    entry.append(details.cite(term.refs), memo(doc.book, `term/${term.id}`, "用語のメモ"));
    glossary.append(entry);
  }
  const graph = document.createElement("div");
  graph.append(trail, tools, frame);
  const pane = document.createElement("div");
  const controls = document.createElement("div");
  controls.className = "tools";
  section.append(controls);
  if (doc.terms.length) section.append(glossary);
  section.append(pane, graph);

  const valid = (path: string[]) => path.length && path.every(id => nodes.has(id));
  const saved = !initial && sync?.saved && valid(sync.saved.path) ? sync.saved : null;
  const visits: string[][] = [];
  let position = saved?.path ?? [initial ?? doc.roots[0]];
  const log = document.createElement("details");
  log.append(element("summary", "閲覧履歴"));
  const status = document.createElement("small");
  status.role = "status";
  section.append(log, status);
  if (!sync) status.textContent = "読書位置を取得できないため、この間の操作は保存されません。";
  function record(path: string[]) {
    const entry = button(path.map(id => nodes.get(id)!.title).join(" › "), () => {
      log.open = false;
      read(path);
    });
    log.querySelector("summary")!.after(entry);
  }
  for (const {path} of sync?.history.slice().reverse() ?? []) if (valid(path)) record(path);

  let wheelSave: number | undefined;
  function save() {
    clearTimeout(wheelSave);
    if (!sync) return;
    const pages = [...history, current].map(({path, anchor, expanded, view}) =>
      ({path, anchor, expanded: [...expanded.values()], view: {...view}}));
    status.textContent = "位置を保存中…";
    void sync.save({pages, path: position, single: graph.hidden, width: innerWidth}).then(
      () => status.textContent = "",
      error => status.textContent = error instanceof TypeError ? "位置を保存できませんでした。" : error.message,
    );
  }

  const back = button("戻る", () => {
    position = visits.pop()!;
    display(true);
    save();
  });
  const switchView = button("", () => {
    if (graph.hidden && history.length) {
      current = history[0];
      history.length = 0;
      show();
    }
    display(!graph.hidden);
    if (!graph.hidden) fit();
    save();
  });
  controls.append(switchView, back);

  function read(path: string[]) {
    if (graph.hidden) visits.push(position);
    else visits.length = 0;
    position = path;
    display(true);
    record(path);
    save();
  }

  function display(single: boolean, moveFocus = true) {
    graph.hidden = single;
    pane.hidden = !single;
    back.hidden = !single || !visits.length;
    switchView.textContent = single ? "全景" : "読解";
    if (single) {
      const id = position.at(-1)!;
      pane.replaceChildren(reading(doc, details, id, position.at(-2), next =>
        read(nodes.get(id)!.children.includes(next) ? [...position, next] :
          next === position.at(-2) ? position.slice(0, -1) : [next])));
      const heading = pane.querySelector("h3")!;
      if (moveFocus) heading.focus();
    } else if (moveFocus) {
      tools.querySelector("button")!.focus();
    }
  }

  function page(path: string[] = [], restored?: Page) {
    const expanded = new Map<string, string[]>();
    for (const item of restored?.expanded ?? (path.length ? [path] : [])) expanded.set(item.join("/"), item);
    const layer = tree(doc, path, details, focus, read, expanded, selected => {
      current.anchor = position = selected;
      record(selected);
      save();
    });
    return {
      path, expanded, layer, anchor: restored?.anchor ?? (path.length ? path : [doc.roots[0]]),
      title: path.length ? nodes.get(path.at(-1)!)!.title : "全体",
      view: restored?.view ?? { x: 0, y: 0, scale: 1 },
    };
  }

  const history = (saved?.pages ?? []).filter(item =>
    (!item.path.length || valid(item.path)) && valid(item.anchor)).map(item => page(item.path, item));
  let current = history.pop() ?? page();
  const percent = document.createElement("span");

  function render() {
    const { x, y, scale } = current.view;
    current.layer.style.transform = `translate(${x}px, ${y}px) scale(${scale})`;
    percent.textContent = new Intl.NumberFormat("ja", { style: "percent", maximumSignificantDigits: 3 }).format(scale);
  }

  function show() {
    frame.replaceChildren(current.layer);
    trail.replaceChildren();
    history.forEach((previous, index) => {
      trail.append(button(previous.title, () => {
        current = previous;
        history.length = index;
        position = current.anchor;
        show();
        save();
      }), " › ");
    });
    trail.append(current.title);
    render();
    if (frame.isConnected && !graph.hidden) tools.querySelector("button")!.focus();
  }

  function focus(path: string[]) {
    position = path;
    visits.length = 0;
    history.push(current);
    current = page(path);
    show();
    frame.querySelector("button")?.focus();
    record(path);
    save();
  }

  function fit() {
    const { clientWidth, clientHeight } = frame;
    const { offsetWidth, offsetHeight } = current.layer;
    const scale = Math.min(1, clientWidth / (offsetWidth + 1), clientHeight / (offsetHeight + 1));
    current.view = {
      x: (clientWidth - offsetWidth * scale) / 2,
      y: (clientHeight - offsetHeight * scale) / 2,
      scale,
    };
    render();
  }

  function zoom(factor: number, point?: {x: number; y: number}) {
    const center = point ?? { x: frame.clientWidth / 2, y: frame.clientHeight / 2 };
    current.view = move(current.view, center, center, factor);
    render();
    if (point) {
      clearTimeout(wheelSave);
      wheelSave = window.setTimeout(save, 150);
    } else save();
  }

  tools.append(button("縮小", () => zoom(0.8)), percent, button("拡大", () => zoom(1.25)), button("全景", () => { fit(); save(); }));
  function point(event: MouseEvent) {
    const rect = frame.getBoundingClientRect();
    return { x: event.clientX - rect.left, y: event.clientY - rect.top };
  }
  frame.onwheel = event => {
    event.preventDefault();
    zoom(event.deltaY < 0 ? 1.15 : 1 / 1.15, point(event));
  };

  const pointers = new Map<number, ReturnType<typeof point>>();
  let dragged = false;
  frame.onpointerdown = event => {
    if (event.button !== 0) return;
    dragged = pointers.size > 0;
    pointers.set(event.pointerId, point(event));
    (event.target as Element).setPointerCapture(event.pointerId);
  };

  function gesture() {
    const [a, b = a] = pointers.values();
    return {
      x: (a.x + b.x) / 2, y: (a.y + b.y) / 2,
      distance: Math.hypot(b.x - a.x, b.y - a.y),
    };
  }

  frame.onpointermove = event => {
    const start = pointers.get(event.pointerId);
    if (!start) return;
    const next = point(event);
    if (!dragged && Math.hypot(next.x - start.x, next.y - start.y) < 5) return;
    dragged = true;
    const before = gesture();
    pointers.set(event.pointerId, next);
    const after = gesture();
    current.view = move(current.view, before, after, before.distance ? after.distance / before.distance : 1);
    render();
  };
  frame.onpointerup = frame.onpointercancel = (event: PointerEvent) => {
    pointers.delete(event.pointerId);
    if (dragged && !pointers.size) save();
  };
  frame.addEventListener("click", event => {
    if (dragged && event.detail) event.stopPropagation();
  }, true);
  frame.addEventListener("focusin", event => {
    if (!(event.target instanceof HTMLElement) || !event.target.matches(":focus-visible")) return;
    const target = event.target.getBoundingClientRect();
    const bounds = frame.getBoundingClientRect();
    const view = current.view;
    if (target.top < bounds.top || target.bottom > bounds.bottom) view.y += bounds.top - target.top;
    if (target.left < bounds.left || target.right > bounds.right) view.x += bounds.left - target.left;
    render();
  });
  show();
  display(saved?.single ?? (!!initial || !wide), false);
  if (saved) requestAnimationFrame(() => {
    const target = graph.hidden ? pane.querySelector("h3") : frame;
    target?.scrollIntoView({block: "nearest"});
  });
  return section;
}

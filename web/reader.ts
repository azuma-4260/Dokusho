import { addVisit, type openPosition, type Page, type Visit } from "./position.ts";
import { memo } from "./memo.ts";
import { reading } from "./reading.ts";
import { element, markOrigin, origins, type Evidence } from "./evidence.ts";
import type { BookDocument } from "../cli/book.d.ts";
import { tree } from "./tree.ts";
import { inferences } from "./inferences.ts";
import { compactScale, fit, leastScale, move } from "./viewport.ts";

type Edge = BookDocument["edges"][number];
type GraphPage = Omit<Page, "expanded"> & {expanded: Map<string, string[]>; placed: boolean};
type Step = {
  single: boolean;
  position: string[];
  edge: Edge | undefined;
  pages: GraphPage[];
  scrollTop: number;
};

const key = (path: string[]) => path.join("/");
const prefix = (path: string[], root: string[]) => root.every((id, index) => path[index] === id);

function button(label: string, action: () => void) {
  const control = document.createElement("button");
  control.textContent = label;
  control.onclick = action;
  return control;
}

export function reader(
  doc: BookDocument,
  details: Evidence,
  wide: boolean,
  toolbar: HTMLElement,
  close: () => void,
  overview: HTMLDetailsElement,
  initial?: string,
  sync?: Awaited<ReturnType<typeof openPosition>>,
) {
  const section = element("section", "");
  section.className = "reader";
  const graph = element("div", "");
  graph.className = "reader-graph";
  const trail = element("nav", "");
  trail.setAttribute("aria-label", "集中表示の経路");
  const tools = element("div", "");
  tools.className = "tools map-tools";
  const frame = element("div", "");
  frame.className = "viewport";
  frame.tabIndex = 0;
  frame.setAttribute("aria-label", "命題の全景");
  const sidebar = element("section", "");
  sidebar.className = "graph-detail";
  sidebar.setAttribute("aria-label", "選択した項目");
  const workspace = element("div", "");
  workspace.className = "graph-workspace";
  const context = element("div", "");
  context.className = "graph-context";
  context.append(sidebar);
  workspace.append(frame, context);
  const legend = element("div", "");
  legend.className = "map-legend";
  for (const [style, label] of [["branch-mark", "詳細化"], ["logic-mark", "論理関係"], ["ai-mark", "AI補完"]]) {
    const item = element("span", label);
    item.className = style;
    legend.append(item);
  }
  graph.append(trail, tools, legend, workspace);
  const pane = element("div", "");
  pane.className = "reading-pane";
  const nodes = new Map(doc.nodes.map(node => [node.id, node]));
  const vertical = matchMedia("(orientation: portrait)");
  const inferencesByNode = new Map<string, ReturnType<typeof inferences>>();
  for (const inference of inferences(doc)) {
    for (const id of new Set([...inference.edge.parents, inference.target.id])) {
      const entries = inferencesByNode.get(id) ?? [];
      entries.push(inference);
      inferencesByNode.set(id, entries);
    }
  }
  const glossary = document.createElement("details");
  glossary.className = "glossary";
  glossary.append(element("summary", "用語集"));
  for (const term of doc.terms) {
    const entry = document.createElement("details");
    entry.append(element("summary", term.name), element("p", term.definition));
    for (const id of term.stages) {
      const node = nodes.get(id)!;
      const link = button(node.title, () => {
        glossary.open = false;
        if (single) read([id]);
        else concentrate([id]);
      });
      markOrigin(link, node.origin);
      link.append(element("small", origins[node.origin]));
      entry.append(link);
    }
    entry.append(details.cite(term.refs), memo(doc.book, `term/${term.id}`, "用語のメモ"));
    glossary.append(entry);
  }
  const readingOverview = element("div", "");
  readingOverview.className = "reading-overview";
  section.append(readingOverview, pane, graph);
  if (doc.terms.length) section.append(glossary);

  function valid(path: string[]) {
    return path.length > 0 && nodes.has(path[0]) && path.slice(1).every((id, index) =>
      nodes.get(path[index])?.children.includes(id));
  }

  const saved = !initial && sync?.saved && valid(sync.saved.path) ? sync.saved : undefined;
  let position = saved?.path ?? [initial ?? doc.roots[0]];
  let single = saved?.single ?? (!!initial || !wide);
  let edge: Edge | undefined;
  const steps: Step[] = [];
  const dialog = toolbar.closest("dialog")!;
  function page(path: string[], restored?: Page): GraphPage {
    const paths = (restored?.expanded ?? (path.length ? [path] : [])).filter(item => valid(item) && prefix(item, path));
    return {
      path, expanded: new Map(paths.map(item => [key(item), item])),
      anchor: restored?.anchor ?? (path.length ? path : [doc.roots[0]]),
      view: restored?.view ?? {x: 0, y: 0, scale: 1},
      placed: !!restored,
    };
  }
  let pages = (saved?.pages ?? []).filter(item =>
    (!item.path.length || valid(item.path)) && valid(item.anchor)).map(item => page(item.path, item));
  if (pages[0]?.path.length || !pages.length) pages.unshift(page([]));
  if (!saved && !single && !vertical.matches) {
    const root = doc.roots.find(id => nodes.get(id)!.children.length);
    if (root) pages[0].expanded.set(root, [root]);
  }
  const current = () => pages.at(-1)!;
  let map: ReturnType<typeof tree> | undefined;

  const log = document.createElement("details");
  log.append(element("summary", "閲覧履歴"));
  const status = element("small", "");
  status.role = "status";
  section.append(log, status);
  if (!sync) status.textContent = "読書位置を取得できないため、この間の操作は保存されません。";
  let visits: Visit[] = [];
  function record(path: string[]) {
    const next = addVisit(visits, path);
    if (next === visits) return;
    visits = next;
    const entry = button(path.map(id => nodes.get(id)!.title).join(" › "), () => {
      log.open = false;
      read(path);
    });
    log.querySelector("summary")!.after(entry);
  }
  for (const item of sync?.history.slice().reverse() ?? []) if (valid(item.path)) record(item.path);

  let wheelSave: number | undefined;
  function save() {
    clearTimeout(wheelSave);
    if (!sync) return;
    const graphPages = pages.map(({path, anchor, expanded, view}) =>
      ({path, anchor, expanded: [...expanded.values()], view: {...view}}));
    status.textContent = "位置を保存中…";
    void sync.save({pages: graphPages, path: position, single, width: innerWidth}).then(
      () => status.textContent = "",
      error => status.textContent = error instanceof TypeError ? "位置を保存できませんでした。" : error.message,
    );
  }

  function remember() {
    steps.push({
      single, position, edge, scrollTop: dialog.scrollTop,
      pages: pages.map(page => ({...page, expanded: new Map(page.expanded), view: {...page.view}})),
    });
  }

  const back = button("戻る", () => {
    const previous = steps.pop();
    if (previous) {
      ({single, position, edge, pages} = previous);
    } else if (pages.length > 1) {
      pages.pop();
      position = current().anchor;
      single = false;
      edge = undefined;
    } else {
      close();
      return;
    }
    display();
    if (previous) dialog.scrollTop = previous.scrollTop;
    else frame.scrollIntoView({block: "nearest"});
    save();
  });
  back.setAttribute("aria-label", "戻る");
  const overviewButton = button("全景", () => {
    if (!single) return;
    remember();
    single = false;
    edge = undefined;
    const path = mapPath(position);
    if (!prefix(path, current().path)) pages = [pages[0]];
    const opened = reveal(path);
    const moved = key(current().anchor) !== key(path);
    position = current().anchor = path;
    display();
    if (opened || moved) center(path, Math.max(current().view.scale, 0.75));
    frame.scrollIntoView({block: "nearest"});
    save();
  });
  const readingButton = button("読解", () => {
    if (!single) read(position);
  });
  toolbar.replaceChildren(back, overviewButton, readingButton);

  function mapPath(path: string[]) {
    if (doc.roots.includes(path[0]) || prefix(path, current().path) && current().path.length) return path;
    const visited = new Set<string>();
    function find(id: string): string[] | undefined {
      if (id === path[0]) return [id];
      if (visited.has(id)) return;
      visited.add(id);
      for (const child of nodes.get(id)!.children) {
        const found = find(child);
        if (found) return [id, ...found];
      }
    }
    for (const root of doc.roots) {
      const found = find(root);
      if (found) return [...found, ...path.slice(1)];
    }
    return path;
  }

  function reveal(path: string[]) {
    let opened = false;
    for (let length = Math.max(1, current().path.length); length < path.length; length++) {
      const ancestor = path.slice(0, length);
      if (!current().expanded.has(key(ancestor))) {
        current().expanded.set(key(ancestor), ancestor);
        opened = true;
      }
    }
    return opened;
  }

  function read(path: string[]) {
    if (single && !edge && key(position) === key(path)) return;
    remember();
    position = path;
    single = true;
    edge = undefined;
    display();
    const heading = pane.querySelector("h3");
    heading?.focus({preventScroll: true});
    heading?.scrollIntoView({block: "nearest"});
    record(path);
    save();
  }

  function reason(relation: Edge) {
    if (edge === relation) return;
    remember();
    edge = relation;
    if (!single) updateSelection();
    renderDetails(true);
    save();
  }

  function select(path: string[]) {
    if (key(position) === key(path) && !edge) return;
    remember();
    current().anchor = position = path;
    edge = undefined;
    updateSelection();
    renderDetails();
    record(path);
    save();
  }

  function go(id: string) {
    const previous = position.at(-1)!;
    const path = nodes.get(previous)!.children.includes(id) ? [...position, id] :
      position.at(-2) === id ? position.slice(0, -1) : [id];
    if (single) {
      read(path);
      return;
    }
    const target = mapPath(path);
    remember();
    if (!prefix(target, current().path)) pages = [pages[0]];
    reveal(target);
    current().anchor = position = target;
    edge = undefined;
    display();
    center(target, Math.max(0.75, current().view.scale));
    frame.scrollIntoView({block: "nearest"});
    record(target);
    save();
  }

  function concentrate(path: string[]) {
    if (key(path) === key(current().path)) return;
    remember();
    position = path;
    edge = undefined;
    pages.push(page(path));
    display();
    frame.querySelector<HTMLElement>(".claim")?.focus({preventScroll: true});
    frame.scrollIntoView({block: "nearest"});
    record(path);
    save();
  }

  function relations(id: string) {
    const group = element("section", "");
    group.className = "related-inferences";
    for (const {edge: relation, parents, target, joint} of inferencesByNode.get(id) ?? []) {
      const premises = parents.map(parent => parent.title).join(" ＋ ");
      const type = (joint ? "AND · " : "") + relation.kind;
      const link = button(type + "　" + premises + " → " + target.title, () => reason(relation));
      link.dataset.edge = relation.id;
      markOrigin(link, relation.origin);
      if (link.classList.contains("supplement")) link.append(element("small", origins[relation.origin]));
      group.append(link);
    }
    if (group.childElementCount) group.prepend(element("h4", "論理関係"));
    return group;
  }

  function renderDetails(focusHeading = false) {
    const panel = single ? pane : sidebar;
    const id = position.at(-1)!;
    const node = nodes.get(id)!;
    if (edge) {
      const relation = edge;
      const article = element("article", "");
      const title = element("h3", "接続理由");
      title.tabIndex = -1;
      const joint = relation.parents.length > 1;
      article.append(element("small", (joint ? "AND · " : "") + relation.kind + " ／ " + origins[relation.origin]),
        title, element("p", relation.reason), element("h4", joint ? "一緒に使う前提" : "前提"));
      markOrigin(article, relation.origin);
      for (const parent of relation.parents) article.append(button(nodes.get(parent)!.title, () => go(parent)));
      article.append(element("h4", "結論"), button(nodes.get(relation.target)!.title, () => go(relation.target)),
        details.cite(relation.refs), details.annotations(relation.id), memo(doc.book, `edge/${relation.id}`, "接続のメモ"));
      panel.replaceChildren(article);
    } else if (single) {
      const article = reading(doc, details, id, position.at(-2), go);
      article.append(relations(id));
      panel.replaceChildren(article);
    } else {
      const article = element("article", "");
      const title = element("h3", node.title);
      title.tabIndex = -1;
      const actions = element("div", "");
      actions.className = "detail-actions";
      actions.append(button("この命題を読む", () => read(position)));
      if (node.children.length && key(position) !== key(current().path)) {
        actions.append(button("枝に集中", () => concentrate(position)));
      }
      article.append(element("small", origins[node.origin]), title, element("p", node.text), actions);
      markOrigin(article, node.origin);
      if (node.children.length) {
        const group = element("section", "");
        group.className = "related-inferences";
        group.append(element("h4", "直下の説明"));
        for (const child of node.children) group.append(button(nodes.get(child)!.title, () => go(child)));
        article.append(group);
      }
      article.append(relations(id), details.cite(node.refs), details.annotations(id));
      panel.replaceChildren(article);
    }
    sidebar.scrollTop = 0;
    if (focusHeading) {
      const heading = panel.querySelector("h3");
      heading?.focus({preventScroll: true});
      if (!wide) heading?.scrollIntoView({block: "nearest"});
    }
  }

  const percent = element("output", "");
  function renderView() {
    const {x, y, scale} = current().view;
    if (map) {
      map.layer.style.transform = `translate(${x}px, ${y}px) scale(${scale})`;
      map.layer.classList.toggle("compact", scale < compactScale);
    }
    percent.textContent = new Intl.NumberFormat("ja", {style: "percent", maximumSignificantDigits: 3}).format(scale);
  }

  function cardFor(path: string[]) {
    return map?.layer.querySelector<HTMLElement>(`.branch[data-path="${CSS.escape(key(path))}"]`);
  }

  function center(path: string[], scale: number) {
    const card = cardFor(path);
    if (!card) {
      showAll();
      return;
    }
    current().view = {
      x: frame.clientWidth / 2 - (card.offsetLeft + card.offsetWidth / 2) * scale,
      y: frame.clientHeight / 2 - (card.offsetTop + card.offsetHeight / 2) * scale,
      scale,
    };
    renderView();
  }

  function showAll() {
    if (!map || !frame.clientWidth) return;
    current().view = fit(
      {width: map.layer.offsetWidth, height: map.layer.offsetHeight},
      {width: frame.clientWidth, height: frame.clientHeight},
      vertical.matches ? leastScale : 0,
    );
    renderView();
  }

  function updateSelection() {
    if (!map) return;
    for (const card of map.layer.querySelectorAll<HTMLElement>(".branch")) {
      const active = !edge && card.dataset.path === key(position);
      card.classList.toggle("selected", active);
      card.querySelector(".claim")!.setAttribute("aria-pressed", String(active));
    }
    for (const label of map.layer.querySelectorAll<HTMLElement>(".logic-edge")) {
      label.setAttribute("aria-pressed", String(label.dataset.edge === edge?.id));
    }
    for (const line of map.layer.querySelectorAll<SVGPathElement>(".logic-line")) {
      line.classList.toggle("selected", line.dataset.edge === edge?.id);
    }
  }

  function toggle(path: string[]) {
    const card = cardFor(path)!;
    const left = card.offsetLeft;
    const top = card.offsetTop;
    const page = current();
    const branch = key(path);
    const open = page.expanded.has(branch);
    if (open) page.expanded.delete(branch);
    else page.expanded.set(branch, path);
    if (open && prefix(position, path) && position.length > path.length) {
      page.anchor = position = path;
      edge = undefined;
      renderDetails();
    }
    buildMap();
    placeMap();
    const next = cardFor(path)!;
    page.view = {
      ...page.view,
      x: page.view.x + (left - next.offsetLeft) * page.view.scale,
      y: page.view.y + (top - next.offsetTop) * page.view.scale,
    };
    renderView();
    next.querySelector<HTMLElement>(".toggle")?.focus({preventScroll: true});
    save();
  }

  function buildMap() {
    const page = current();
    map = tree(doc, page.path, page.expanded, position, edge, {select, toggle, reason});
    frame.replaceChildren(map.layer);
    updateSelection();
  }

  function showTrail() {
    trail.hidden = pages.length === 1;
    trail.replaceChildren();
    for (const [index, page] of pages.entries()) {
      const title = page.path.length ? nodes.get(page.path.at(-1)!)!.title : "全体";
      if (page === current()) trail.append(element("span", title));
      else trail.append(button(title, () => {
        remember();
        pages = pages.slice(0, index + 1);
        position = current().anchor;
        edge = undefined;
        display();
        back.focus({preventScroll: true});
        frame.scrollIntoView({block: "nearest"});
        save();
      }), " › ");
    }
  }

  function placeMap() {
    const page = current();
    if (!frame.clientWidth || !map) return;
    map.layout(vertical.matches, vertical.matches ? frame.clientWidth / leastScale : undefined);
    if (!page.placed) {
      showAll();
      if (page.view.scale < 0.75) {
        if (wide && !page.path.length && position[0] === doc.roots[0]) {
          page.view = {x: 10, y: 10, scale: 0.75};
          renderView();
        } else center(position, 0.75);
      }
      page.placed = true;
    } else renderView();
  }

  function display() {
    graph.hidden = single;
    pane.hidden = !single;
    readingOverview.hidden = !single;
    if (single) readingOverview.append(overview);
    else if (wide) context.prepend(overview);
    else {
      readingOverview.hidden = false;
      readingOverview.append(overview);
    }
    overviewButton.setAttribute("aria-pressed", String(!single));
    readingButton.setAttribute("aria-pressed", String(single));
    showTrail();
    renderDetails();
    if (!single) {
      buildMap();
      placeMap();
    }
  }

  function zoom(factor: number, point?: {x: number; y: number}) {
    const center = point ?? {x: frame.clientWidth / 2, y: frame.clientHeight / 2};
    current().view = move(current().view, center, center, factor);
    renderView();
    if (point) {
      clearTimeout(wheelSave);
      wheelSave = window.setTimeout(save, 150);
    } else save();
  }

  tools.append(button("縮小", () => zoom(0.8)), percent, button("拡大", () => zoom(1.25)), button("全体に戻る", () => {
    if (pages.length > 1) {
      remember();
      pages = [pages[0]];
      position = current().anchor;
      edge = undefined;
      display();
    }
    showAll();
    save();
  }));
  function point(event: MouseEvent) {
    const rect = frame.getBoundingClientRect();
    return {x: event.clientX - rect.left, y: event.clientY - rect.top};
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
    current().view = move(current().view, before, after, before.distance ? after.distance / before.distance : 1);
    renderView();
  };
  frame.onpointerup = frame.onpointercancel = event => {
    pointers.delete(event.pointerId);
    if (dragged && !pointers.size) save();
  };
  frame.addEventListener("click", event => {
    if (dragged && event.detail) event.stopPropagation();
  }, true);
  frame.addEventListener("focusin", event => {
    if (!(event.target instanceof HTMLElement) || event.target === frame || !event.target.matches(":focus-visible")) return;
    const target = event.target.getBoundingClientRect();
    const bounds = frame.getBoundingClientRect();
    const view = current().view;
    if (target.top < bounds.top || target.bottom > bounds.bottom) view.y += bounds.top + (bounds.height - target.height) / 2 - target.top;
    if (target.left < bounds.left || target.right > bounds.right) view.x += bounds.left + (bounds.width - target.width) / 2 - target.left;
    renderView();
  });
  frame.addEventListener("keydown", event => {
    if (event.target !== frame) return;
    const distance = 45;
    if (event.key === "ArrowLeft") current().view.x += distance;
    else if (event.key === "ArrowRight") current().view.x -= distance;
    else if (event.key === "ArrowUp") current().view.y += distance;
    else if (event.key === "ArrowDown") current().view.y -= distance;
    else return;
    event.preventDefault();
    renderView();
    save();
  });
  const resize = new ResizeObserver(() => {
    if (!section.isConnected) resize.disconnect();
    else if (!single) placeMap();
  });
  resize.observe(frame);
  display();
  if (saved) requestAnimationFrame(() => {
    if (!section.isConnected) return;
    if (!single && map) {
      const bounds = (cardFor(position) ?? map.layer).getBoundingClientRect();
      const viewport = frame.getBoundingClientRect();
      if (bounds.right <= viewport.left || bounds.left >= viewport.right ||
          bounds.bottom <= viewport.top || bounds.top >= viewport.bottom) center(position, 0.75);
    }
    (single ? pane : frame).scrollIntoView({block: "nearest"});
  });
  return section;
}

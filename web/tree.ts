import { element, markOrigin, origins } from "./evidence.ts";
import { arrange, type Box } from "./layout.ts";
import type { BookDocument } from "../cli/book.d.ts";

type Node = BookDocument["nodes"][number];
type Edge = BookDocument["edges"][number];
type Branch = {
  path: string[];
  node: Node;
  card: HTMLElement;
  children: Branch[];
};
type Actions = {
  select: (path: string[]) => void;
  toggle: (path: string[]) => void;
  reason: (edge: Edge) => void;
};

const svgNamespace = "http://www.w3.org/2000/svg";
let treeId = 0;

function sharedDepth(left: string[], right: string[]) {
  const mismatch = left.findIndex((id, index) => right[index] !== id);
  return mismatch < 0 ? left.length : mismatch;
}

export function tree(
  doc: BookDocument,
  focused: string[],
  expanded: Map<string, string[]>,
  selected: string[],
  activeEdge: Edge | undefined,
  actions: Actions,
) {
  const nodes = new Map(doc.nodes.map(node => [node.id, node]));
  const layer = element("div", "");
  layer.className = "tree";
  const branches: Branch[] = [];
  const occurrences = new Map<string, Branch[]>();
  const svg = document.createElementNS(svgNamespace, "svg");
  svg.setAttribute("aria-hidden", "true");
  const marker = document.createElementNS(svgNamespace, "marker");
  const markerId = "inference-arrow-" + ++treeId;
  marker.id = markerId;
  marker.setAttribute("viewBox", "0 0 10 10");
  marker.setAttribute("refX", "9");
  marker.setAttribute("refY", "5");
  marker.setAttribute("markerWidth", "7");
  marker.setAttribute("markerHeight", "7");
  marker.setAttribute("orient", "auto");
  const arrow = document.createElementNS(svgNamespace, "path");
  arrow.setAttribute("d", "M0,0 L10,5 L0,10 Z");
  marker.append(arrow);
  svg.append(marker);
  layer.append(svg);

  function add(path: string[], depth: number): Branch {
    const node = nodes.get(path.at(-1)!)!;
    const key = path.join("/");
    const card = element("div", "");
    card.className = depth ? "branch" : "branch root";
    card.dataset.path = key;
    card.classList.toggle("selected", key === selected.join("/"));
    const claim = document.createElement("button");
    claim.className = "claim";
    claim.append(element("small", origins[node.origin]), element("b", node.title), element("span", node.text));
    claim.setAttribute("aria-pressed", String(key === selected.join("/")));
    claim.onclick = () => actions.select(path);
    card.append(claim);
    markOrigin(card, node.origin);
    const open = expanded.has(key);
    if (node.children.length) {
      const toggle = document.createElement("button");
      toggle.className = "toggle";
      toggle.textContent = (open ? "−" : "＋") + node.children.length;
      toggle.setAttribute("aria-label", node.title + "の枝を" + (open ? "閉じる" : "開く"));
      toggle.setAttribute("aria-expanded", String(open));
      toggle.onclick = () => actions.toggle(path);
      card.append(toggle);
    }
    layer.append(card);
    const branch: Branch = {path, node, card, children: []};
    branches.push(branch);
    const copies = occurrences.get(node.id) ?? [];
    if (!copies.length) occurrences.set(node.id, copies);
    copies.push(branch);
    if (open) branch.children = node.children.map(id => add([...path, id], depth + 1));
    return branch;
  }

  const roots = (focused.length ? [focused] : doc.roots.map(id => [id])).map(path => add(path, 0));
  const connections = doc.edges.flatMap(edge => {
    const targets = occurrences.get(edge.target);
    const sources = edge.parents.map(id => occurrences.get(id));
    if (!targets || sources.some(copies => !copies)) return [];
    return targets.map(target => ({
      edge, target,
      sources: sources.map(copies => copies!.reduce((best, branch) =>
        sharedDepth(branch.path, target.path) > sharedDepth(best.path, target.path) ? branch : best)),
    }));
  });
  const labels = connections.map(({edge, target}) => {
    const control = document.createElement("button");
    control.className = "logic-edge";
    control.dataset.edge = edge.id;
    control.dataset.target = target.path.join("/");
    const label = (edge.parents.length > 1 ? "AND · " : "") + edge.kind;
    markOrigin(control, edge.origin);
    control.textContent = label + (control.classList.contains("supplement") ? " · AI補完" : "");
    control.setAttribute("aria-label", control.textContent + " → " + target.node.title + "の接続理由");
    control.setAttribute("aria-pressed", String(edge.id === activeEdge?.id));
    control.onclick = () => actions.reason(edge);
    layer.append(control);
    return control;
  });

  function draw(d: string, relation?: Edge, end = false) {
    const line = document.createElementNS(svgNamespace, "path");
    line.setAttribute("d", d);
    line.setAttribute("class", relation ? "logic-line" : "branch-line");
    if (relation) {
      line.dataset.edge = relation.id;
      if (relation.id === activeEdge?.id) line.classList.add("selected");
    }
    if (end) line.setAttribute("marker-end", "url(#" + markerId + ")");
    svg.append(line);
    if (relation) {
      const hit = document.createElementNS(svgNamespace, "path");
      hit.setAttribute("d", d);
      hit.setAttribute("class", "logic-hit");
      hit.addEventListener("click", () => actions.reason(relation));
      svg.append(hit);
    }
  }

  function plan(vertical: boolean, room?: number) {
    const boxes = new Map<Branch, Box>();
    function measure(branch: Branch): Box {
      const {offsetWidth: width, offsetHeight: height} = branch.card;
      branch.card.style.height = height + "px";
      const box = {width, height, children: branch.children.map(measure)};
      boxes.set(branch, box);
      return box;
    }
    const drawing = arrange(roots.map(measure), connections.map(({target, sources}, index) => ({
      target: boxes.get(target)!, sources: sources.map(source => boxes.get(source)!),
      label: {width: labels[index].offsetWidth, height: labels[index].offsetHeight},
    })), vertical, room);
    return {vertical, boxes, ...drawing};
  }

  function apply({vertical, boxes, ...drawing}: ReturnType<typeof plan>) {
    const move = (item: HTMLElement, {left, top}: {left: number; top: number}) => {
      item.style.left = left + "px";
      item.style.top = top + "px";
    };
    layer.dataset.direction = vertical ? "vertical" : "horizontal";
    for (const [branch, box] of boxes) move(branch.card, drawing.cards.get(box)!);
    labels.forEach((label, index) => move(label, drawing.labels[index]));
    svg.replaceChildren(marker);
    for (const {d, link, end} of drawing.lines) draw(d, link === undefined ? undefined : connections[link].edge, end);
    layer.style.width = drawing.width + "px";
    layer.style.height = drawing.height + "px";
    svg.setAttribute("width", String(drawing.width));
    svg.setAttribute("height", String(drawing.height));
  }

  return { layer, plan, apply };
}

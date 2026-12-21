import { element, markOrigin, origins } from "./evidence.ts";
import type { BookDocument } from "../cli/book.d.ts";

type Node = BookDocument["nodes"][number];
type Edge = BookDocument["edges"][number];
type Branch = {
  path: string[];
  node: Node;
  card: HTMLElement;
  children: Branch[];
  depth: number;
  primary: number;
  breadth: number;
  length: number;
  size: number;
  span: number;
};
type Actions = {
  select: (path: string[]) => void;
  toggle: (path: string[]) => void;
  reason: (edge: Edge) => void;
};

const gap = 26;
const margin = 20;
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
  const lengths: number[] = [];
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
    const branch: Branch = {
      path, node, card, children: [], depth, primary: 0, breadth: 0, length: 0, size: 0, span: 0,
    };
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

  function layout(vertical: boolean) {
    layer.dataset.direction = vertical ? "vertical" : "horizontal";
    const xy = (primary: number, breadth: number) => vertical ? [breadth, primary] : [primary, breadth];
    const point = (primary: number, breadth: number) => xy(primary, breadth).join(",");
    const place = (item: HTMLElement, primary: number, breadth: number) => {
      const [left, top] = xy(primary, breadth);
      item.style.left = left + "px";
      item.style.top = top + "px";
    };
    function connect(points: string[], relation?: Edge, end = false) {
      const line = document.createElementNS(svgNamespace, "path");
      line.setAttribute("d", "M" + points.join(" L"));
      line.setAttribute("class", relation ? "logic-line" : "branch-line");
      if (relation) {
        line.dataset.edge = relation.id;
        if (relation.id === activeEdge?.id) line.classList.add("selected");
      }
      if (end) line.setAttribute("marker-end", "url(#" + markerId + ")");
      svg.append(line);
      if (relation) {
        const hit = document.createElementNS(svgNamespace, "path");
        hit.setAttribute("d", line.getAttribute("d")!);
        hit.setAttribute("class", "logic-hit");
        hit.addEventListener("click", () => actions.reason(relation));
        svg.append(hit);
      }
    }

    lengths.length = 0;
    svg.replaceChildren(marker);
    for (const branch of branches) {
      branch.length = vertical ? branch.card.offsetHeight : branch.card.offsetWidth;
      branch.size = vertical ? branch.card.offsetWidth : branch.card.offsetHeight;
      lengths[branch.depth] = Math.max(lengths[branch.depth] ?? 0, branch.length);
    }
    const groupSpan = (group: Branch[]) =>
      group.reduce((total, branch) => total + branch.span, Math.max(0, group.length - 1) * gap);
    function measure(branch: Branch) {
      branch.children.forEach(measure);
      branch.span = Math.max(branch.size, groupSpan(branch.children));
    }
    roots.forEach(measure);

    const crossDepth = connections.filter(({target, sources}) => sources.some(source => source.depth !== target.depth));
    const rail = new Map(crossDepth.map((connection, index) => [connection, margin + index * 9]));
    const first = margin + crossDepth.length * 9;
    function arrange(group: Branch[], start: number) {
      for (const branch of group) {
        branch.breadth = start + branch.span / 2;
        arrange(branch.children, branch.breadth - groupSpan(branch.children) / 2);
        start += branch.span + gap;
      }
    }
    arrange(roots, first);
    const sourcePort = (branch: Branch, index: number) => branch.breadth + (vertical ? 36 : 14) + index % 3 * 4;
    const targetPort = (branch: Branch) => branch.breadth - (vertical ? 36 : 15);
    const bands: {size: number; spans: [number, number][]}[][] = lengths.map(() => []);
    const lanes = connections.map((connection, index) => {
      const {target, sources} = connection;
      const label = labels[index];
      const center = targetPort(target);
      const across = vertical ? label.offsetWidth : label.offsetHeight;
      const positions = [center - across / 2, center + across / 2,
        ...sources.filter(source => source.depth === target.depth).map(sourcePort)];
      if (rail.has(connection)) positions.push(rail.get(connection)!);
      const start = Math.min(...positions) - 5;
      const end = Math.max(...positions) + 5;
      const band = bands[target.depth];
      let lane = band.findIndex(item => item.spans.every(([left, right]) => end < left || right < start));
      if (lane < 0) {
        lane = band.length;
        band.push({size: 0, spans: []});
      }
      band[lane].spans.push([start, end]);
      band[lane].size = Math.max(band[lane].size, vertical ? label.offsetHeight : label.offsetWidth);
      return lane;
    });
    const offsets = bands.map(band => {
      let start = 28;
      return band.map(({size}) => {
        const center = start + size / 2;
        start += size + 10;
        return center;
      });
    });
    const depthStarts = [margin];
    lengths.forEach((length, depth) => {
      const labelsWidth = bands[depth].reduce((total, lane) => total + lane.size + 10, 0);
      depthStarts.push(depthStarts[depth] + length + Math.max(vertical ? 92 : 130, labelsWidth + 62));
    });
    for (const branch of branches) {
      branch.primary = depthStarts[branch.depth];
      place(branch.card, branch.primary, branch.breadth - branch.size / 2);
    }
    for (const branch of branches) {
      for (const child of branch.children) {
        const turn = child.primary - 18;
        connect([
          point(branch.primary + branch.length, branch.breadth), point(turn, branch.breadth),
          point(turn, child.breadth), point(child.primary, child.breadth),
        ]);
      }
    }

    function exit(branch: Branch) {
      return depthStarts[branch.depth] + lengths[branch.depth];
    }
    connections.forEach((connection, index) => {
      const {edge, target, sources} = connection;
      const junction = exit(target) + offsets[target.depth][lanes[index]];
      const targetSide = targetPort(target);
      sources.forEach((source, sourceIndex) => {
        const sourceSide = sourcePort(source, sourceIndex);
        const start = point(source.primary + source.length, sourceSide);
        if (source.depth === target.depth) {
          connect([start, point(junction, sourceSide), point(junction, targetSide)], edge);
        } else {
          const lane = exit(source) + 14 + index % 5 * 7;
          const across = rail.get(connection)!;
          connect([start, point(lane, sourceSide), point(lane, across),
            point(junction, across), point(junction, targetSide)], edge);
        }
      });
      connect([point(junction, targetSide), point(target.primary + target.length + 1, targetSide)], edge, true);
      const label = labels[index];
      place(label, junction - (vertical ? label.offsetHeight : label.offsetWidth) / 2,
        targetSide - (vertical ? label.offsetWidth : label.offsetHeight) / 2);
    });

    const lastDepth = lengths.length - 1;
    const trailing = connections.filter(({target, sources}) => target.depth === lastDepth || sources.some(source => source.depth === lastDepth));
    const end = trailing.length ? depthStarts.at(-1)! : depthStarts[lastDepth] + lengths[lastDepth] + margin;
    const [width, height] = xy(end, first + groupSpan(roots) + margin);
    layer.style.width = width + "px";
    layer.style.height = height + "px";
    svg.setAttribute("width", String(width));
    svg.setAttribute("height", String(height));
  }

  return { layer, layout };
}

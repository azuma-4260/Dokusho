export type Box = {width: number; height: number; children: Box[]};
export type Link = {target: Box; sources: Box[]; label: {width: number; height: number}};
type Place = {left: number; top: number};
type Line = {d: string; link?: number; end?: boolean};
type Branch = {
  box: Box;
  children: Branch[];
  depth: number;
  primary: number;
  breadth: number;
  length: number;
  size: number;
  span: number;
};

const gap = 26;
const margin = 20;

export function arrange(boxes: Box[], links: Link[], vertical: boolean) {
  const xy = (primary: number, breadth: number) => vertical ? [breadth, primary] : [primary, breadth];
  const point = (primary: number, breadth: number) => xy(primary, breadth).join(",");
  const place = (primary: number, breadth: number): Place => {
    const [left, top] = xy(primary, breadth);
    return {left, top};
  };
  const lines: Line[] = [];
  const connect = (points: string[], link?: number, end = false) =>
    lines.push({d: "M" + points.join(" L"), link, end});

  const branches = new Map<Box, Branch>();
  const lengths: number[] = [];
  const groupSpan = (group: Branch[]) =>
    group.reduce((total, branch) => total + branch.span, Math.max(0, group.length - 1) * gap);
  function measure(box: Box, depth: number): Branch {
    const length = vertical ? box.height : box.width;
    const size = vertical ? box.width : box.height;
    const branch: Branch = {box, children: [], depth, primary: 0, breadth: 0, length, size, span: 0};
    branches.set(box, branch);
    lengths[depth] = Math.max(lengths[depth] ?? 0, length);
    branch.children = box.children.map(child => measure(child, depth + 1));
    branch.span = Math.max(size, groupSpan(branch.children));
    return branch;
  }
  const roots = boxes.map(box => measure(box, 0));
  const connections = links.map(({target, sources, label}) => ({
    target: branches.get(target)!, sources: sources.map(source => branches.get(source)!),
    along: vertical ? label.height : label.width, across: vertical ? label.width : label.height,
  }));

  const crossDepth = connections.filter(({target, sources}) => sources.some(source => source.depth !== target.depth));
  const rail = new Map(crossDepth.map((connection, index) => [connection, margin + index * 9]));
  const first = margin + crossDepth.length * 9;
  function spread(group: Branch[], start: number) {
    for (const branch of group) {
      branch.breadth = start + branch.span / 2;
      spread(branch.children, branch.breadth - groupSpan(branch.children) / 2);
      start += branch.span + gap;
    }
  }
  spread(roots, first);
  const sourcePort = (branch: Branch, index: number) => branch.breadth + (vertical ? 36 : 14) + index % 3 * 4;
  const targetPort = (branch: Branch) => branch.breadth - (vertical ? 36 : 15);
  const bands: {size: number; spans: [number, number][]}[][] = lengths.map(() => []);
  const lanes = connections.map(connection => {
    const {target, sources, along, across} = connection;
    const center = targetPort(target);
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
    band[lane].size = Math.max(band[lane].size, along);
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
  const exit = (branch: Branch) => depthStarts[branch.depth] + lengths[branch.depth];

  for (const branch of branches.values()) branch.primary = depthStarts[branch.depth];
  for (const branch of branches.values()) {
    for (const child of branch.children) {
      const turn = child.primary - 18;
      connect([
        point(branch.primary + branch.length, branch.breadth), point(turn, branch.breadth),
        point(turn, child.breadth), point(child.primary, child.breadth),
      ]);
    }
  }
  const labels = connections.map((connection, index) => {
    const {target, sources, along, across} = connection;
    const junction = exit(target) + offsets[target.depth][lanes[index]];
    const targetSide = targetPort(target);
    sources.forEach((source, sourceIndex) => {
      const sourceSide = sourcePort(source, sourceIndex);
      const start = point(source.primary + source.length, sourceSide);
      if (source.depth === target.depth) {
        connect([start, point(junction, sourceSide), point(junction, targetSide)], index);
      } else {
        const lane = exit(source) + 14 + index % 5 * 7;
        const side = rail.get(connection)!;
        connect([start, point(lane, sourceSide), point(lane, side),
          point(junction, side), point(junction, targetSide)], index);
      }
    });
    connect([point(junction, targetSide), point(target.primary + target.length + 1, targetSide)], index, true);
    return place(junction - along / 2, targetSide - across / 2);
  });

  const lastDepth = lengths.length - 1;
  const trailing = connections.some(({target, sources}) =>
    target.depth === lastDepth || sources.some(source => source.depth === lastDepth));
  const end = trailing ? depthStarts.at(-1)! : depthStarts[lastDepth] + lengths[lastDepth] + margin;
  const [width, height] = xy(end, first + groupSpan(roots) + margin);
  const cards = new Map([...branches.values()].map(branch =>
    [branch.box, place(branch.primary, branch.breadth - branch.size / 2)]));
  return {width, height, cards, labels, lines};
}

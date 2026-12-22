import { arrange, type Box, type Link } from "./layout.ts";
import { fit, leastScale, titleSize } from "./viewport.ts";

function assert(passed: boolean, message: string) {
  if (!passed) throw new Error(message);
}

const frames = [[375, 347, 307], [390, 362, 305], [430, 402, 340]] as const;
const card = (height: number, children: Box[] = []): Box => ({width: 240, height, children});
const label = {width: 52, height: 26};

function book(count: number, open: number, height = 118) {
  const roots = Array.from({length: count}, (_, index) =>
    card(height, index < open ? Array.from({length: 3}, () => card(height)) : []));
  const link = (sources: number[], target: number): Link =>
    ({sources: sources.map(index => roots[index]), target: roots[target], label});
  const links = [link([1], 2), link([0, 2, 3], 4), link([5], 4), link([6], 4), link([count - 1], 0)];
  if (open) links.push({sources: [roots[0].children[0]], target: roots[0].children[1], label});
  return {roots, links};
}

function inspect(plan: ReturnType<typeof arrange>, links: Link[]) {
  const cards = [...plan.cards].map(([box, place]) =>
    ({left: place.left, top: place.top, right: place.left + box.width, bottom: place.top + box.height}));
  for (const [index, a] of cards.entries()) {
    assert(a.left >= 0 && a.top >= 0 && a.right <= plan.width && a.bottom <= plan.height, "カードが図の外に出ました");
    for (const b of cards.slice(index + 1)) {
      assert(a.right <= b.left || b.right <= a.left || a.bottom <= b.top || b.bottom <= a.top, "カードが重なりました");
    }
  }
  const lines = plan.lines.map(line => ({...line, points: line.d.slice(1).split(" L").map(text => text.split(",").map(Number))}));
  for (const {points} of lines) {
    for (const [index, [x2, y2]] of points.slice(1).entries()) {
      const [x1, y1] = points[index];
      assert(x1 === x2 || y1 === y2, "線が斜めになりました");
      for (const {left, top, right, bottom} of cards) {
        assert(Math.max(x1, x2) <= left || Math.min(x1, x2) >= right ||
          Math.max(y1, y2) <= top || Math.min(y1, y2) >= bottom, "線がカードを横切りました");
      }
    }
  }
  const touches = ([x, y]: number[], box: Box) => {
    const {left, top} = plan.cards.get(box)!;
    return x >= left - 1 && x <= left + box.width + 1 && y >= top - 1 && y <= top + box.height + 1;
  };
  for (const [index, {target, sources}] of links.entries()) {
    const drawn = lines.filter(line => line.link === index);
    for (const source of sources) assert(drawn.some(line => touches(line.points[0], source)), "矢印が前提から出ていません");
    assert(drawn.some(line => line.end && touches(line.points.at(-1)!, target)), "矢印が結論に届いていません");
  }
  const branches = lines.filter(line => line.link === undefined);
  for (const parent of plan.cards.keys()) for (const child of parent.children) {
    assert(branches.some(line => touches(line.points[0], parent) && touches(line.points.at(-1)!, child)),
      "親子の線がつながっていません");
  }
}

function rootsFit(roots: Box[], plan: ReturnType<typeof arrange>, width: number, height: number, name: string) {
  const {x, y, scale} = fit(plan, {width, height}, leastScale);
  assert(scale * titleSize >= 9.99, `${name}：見出しが${(scale * titleSize).toFixed(1)}pxになりました`);
  for (const root of roots) {
    const left = x + plan.cards.get(root)!.left * scale;
    assert(left >= 0 && left + root.width * scale <= width, `${name}：最上位の命題が画面の横にはみ出しました`);
  }
  assert(y + plan.cards.get(roots[0])!.top * scale >= 0, `${name}：先頭の命題が画面の上にはみ出しました`);
}

for (const [phone, width, height] of frames) {
  for (const count of [7, 25]) for (const open of [0, 3]) for (const cardHeight of [95, 260]) {
    const {roots, links} = book(count, open, cardHeight);
    const plan = arrange(roots, links, true, width / leastScale);
    inspect(plan, links);
    rootsFit(roots, plan, width, height, `幅${phone}・最上位${count}件・開いた枝${open}本・カードの高さ${cardHeight}`);
  }
  const wide = [card(118), card(118, Array.from({length: 8}, () => card(118))), card(118)];
  const plan = arrange(wide, [], true, width / leastScale);
  inspect(plan, []);
  rootsFit(wide, plan, width, height, `幅${phone}・子が8件の枝`);
}

const {roots, links} = book(7, 3);
const plan = arrange(roots, links, false);
inspect(plan, links);
const places = roots.map(root => plan.cards.get(root)!);
assert(places.every(({left, top}, index) => !index || left === places[0].left && top > places[index - 1].top),
  "横長の画面で最上位の命題が縦一列に並びませんでした");
assert(roots[0].children.every(child => plan.cards.get(child)!.left > places[0].left + roots[0].width),
  "横長の画面で枝が右へ伸びませんでした");

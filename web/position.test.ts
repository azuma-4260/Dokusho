import { openPosition, type Snapshot } from "./position.ts";

const saved: Snapshot = {
  path: ["root", "child"], single: false, width: 1200,
  pages: [{path: [], anchor: ["root", "child"], expanded: [["root"]], view: {x: 5, y: -7, scale: 2}}],
};
const bases: number[] = [];
async function open(sameDevice: boolean, width: number) {
  return openPosition("choice", 1, width, async (url, options) => {
    if (options?.method === "POST") {
      const body = JSON.parse(String(options.body));
      bases.push(body.base);
      return Response.json({revision: body.base + 1});
    }
    return Response.json(String(url).endsWith("/session") ? {csrf: "token"} :
      {position: saved, sameDevice, revision: 3, history: [{path: saved.path}]});
  });
}

const pc = await open(true, 1200);
if (pc.saved?.pages[0].view.y !== -7 || pc.saved.single) throw Error("PCの位置を復元できません");
for (const other of [await open(false, 1200), await open(true, 390)]) {
  if (other.saved?.pages[0]?.expanded[0]?.[0] !== "root" || other.saved.pages[0].view.scale !== 1) throw Error("別端末では展開を引き継ぎ、倍率を戻してください");
  if (!other.saved?.single || other.saved.path.join("/") !== "root/child") throw Error("再開する経路が異なります");
}
await Promise.all([pc.save(saved), pc.save(saved)]);
if (bases.join() !== "3,4") throw Error("連続操作で直前の保存結果を使っていません");

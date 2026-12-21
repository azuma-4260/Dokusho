import { addVisit, flushPositions, openPosition, type Snapshot } from "./position.ts";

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

const entries = new Map<string, unknown>();
const store = {
  async get<T>(key: string) { return structuredClone(entries.get(key)) as T | undefined; },
  async put(key: string, value: unknown) { entries.set(key, structuredClone(value)); },
  async keys() { return [...entries.keys()]; },
};
let online = true;
let revision = 5;
const posts: {base: number; update: string; position: Snapshot}[] = [];
const request: typeof fetch = async (url, options) => {
  if (!online) throw new TypeError("offline");
  if (String(url).endsWith("/session")) return Response.json({csrf: "token"});
  if (!options) return Response.json({revision, position: null, history: [], sameDevice: false});
  const body = JSON.parse(String(options.body));
  posts.push(body);
  if (body.base !== revision) return new Response(null, {status: 409});
  return Response.json({revision: ++revision});
};
const resume = () => openPosition("choice", 1, 1200, request, store);
const first = await resume();
online = false;
await first.save(saved);
const reopened = await resume();
if (reopened.saved?.path.join() !== "root,child" || reopened.history[0].path.join() !== "root,child") {
  throw Error("オフラインで位置と履歴を復元できません");
}
await reopened.save({...saved, path: ["root"]});
online = true;
await flushPositions(store, request);
await flushPositions(store, request);
if (posts.map(p => p.base).join() !== "5,6" || posts[1].position.path.join() !== "root") {
  throw Error("再接続時に操作順に同期できません");
}
online = false;
await reopened.save(saved);
revision++;
online = true;
const conflict = await flushPositions(store, request).then(() => false, () => true);
await flushPositions(store, request);
if (!conflict || revision !== 8 || posts.length !== 3) throw Error("別の端末の位置を保持できません");

const denied = await openPosition("choice", 1, 1200, async () => new Response(null, {status: 401}), store)
  .then(() => false, () => true);
if (!denied) throw Error("認証に失敗したときは端末から復元できません");
const afterConflict = await resume();
let sent = "";
const interrupted: typeof fetch = async (url, options) => {
  if (options?.method !== "POST") return request(url, options);
  const {update} = JSON.parse(String(options.body));
  if (!sent) {
    sent = update;
    throw new TypeError("offline");
  }
  if (sent !== update) throw Error("再送時に更新IDが変わりました");
  return Response.json({revision: 9});
};
online = false;
await afterConflict.save(saved);
online = true;
await flushPositions(store, interrupted).catch(() => {});
await flushPositions(store, interrupted);
if (!sent) throw Error("未送信の位置が失われました");

if (addVisit(addVisit([], ["root", "child"]), ["root", "child"]).length !== 1) throw Error("直前と同じ経路を履歴に加えました");
if (addVisit(addVisit(addVisit([], ["root", "child"]), ["root"]), ["root", "child"]).map(item => item.path.join("/")).join() !== "root/child,root,root/child") {
  throw Error("別の命題を挟んだ再訪を新しい項目として残していません");
}

entries.clear();
online = true;
const cached = await resume();
online = false;
await cached.save(saved);
await cached.save({...saved, pages: [{...saved.pages[0], view: {x: 0, y: 0, scale: 0.8}}]});
const offline = await resume();
if (offline.history.length !== 1) throw Error("オフラインで同じ経路の保存を履歴に重ねました");
await offline.save({...saved, path: ["root"]});
await offline.save(saved);
if ((await resume()).history.map(item => item.path.join("/")).join() !== "root/child,root,root/child") {
  throw Error("オフラインで別の命題を挟んだ再訪を残していません");
}

import { Offline, logout, prepare, request } from "./offline.ts";

const entries = new Map<string, string>();
let screen = "保存した本とメモ";
Object.defineProperty(globalThis, "localStorage", {value: {
  getItem: (key: string) => entries.get(key) ?? null,
  removeItem: (key: string) => entries.delete(key),
  setItem: (key: string, value: string) => entries.set(key, value),
}});
Object.assign(globalThis, {
  document: {
    createElement: () => ({}),
    body: {replaceChildren(...nodes: (string | {textContent: string; href: string})[]) {
      screen = nodes.map(node => typeof node === "string" ? node : `[${node.textContent}](${node.href})`).join("");
    }},
  },
  indexedDB: {open() { throw Error("端末の保存領域を開けません"); }},
});

const key = "dokusho-access";
for (const status of [401, 403, 503, 0]) {
  entries.clear();
  screen = "保存した本とメモ";
  entries.set(key, JSON.stringify({id: "device", offlineUntil: Date.now() + 60000}));
  globalThis.fetch = async () => {
    if (!status) throw new TypeError("通信断");
    return new Response(null, {status});
  };
  const result = await request("/api/session").catch(error => error);
  if (status === 401 || status === 403) {
    if (entries.has(key) || !screen.includes("](/auth/login)") || result instanceof Offline) {
      throw Error(status + " で保存版をロックできません");
    }
  } else if (!entries.has(key) || (result instanceof Offline) !== (status === 0)) {
    throw Error("通信断とサーバーエラーを区別できません");
  }
}

globalThis.fetch = async () => { throw new TypeError("通信断"); };
entries.set(key, JSON.stringify({id: "device", offlineUntil: Date.now()}));
screen = "保存した本とメモ";
if (await prepare().catch(() => false)) throw Error("期限後に本棚を開けます");
if (entries.has(key) || !screen.includes("期限")) throw Error("期限後も閲覧許可か表示が残っています");

let contacted = false;
globalThis.fetch = async () => {
  contacted = true;
  return Response.json({remember: false});
};
if (await prepare().catch(() => false) || contacted) throw Error("消去の完了前に再開しました");

const done = <T>(target: T & {[key: string]: unknown}, event: string) => setTimeout(() => (target[event] as () => void)());
Object.assign(globalThis, {indexedDB: {open() {
  const store = {clear: () => ({result: undefined})};
  const database = {transaction() {
    const tx = {objectStore: () => store, oncomplete: () => {}};
    done(tx, "oncomplete");
    return tx;
  }};
  const open = {result: database, onsuccess: () => {}};
  done(open, "onsuccess");
  return open;
}}});
globalThis.fetch = async url => url === "/api/session" ? Response.json({csrf: "token"}) : new Response(null, {status: 204});
await logout();
if (!screen.startsWith("ログアウトしました。") || !screen.includes("](/auth/login)")) {
  throw Error("ログアウト後にログイン画面へ移れません: " + screen);
}

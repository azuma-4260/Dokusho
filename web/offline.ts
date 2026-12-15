import type { PositionStore } from "./position.ts";

type Access = {id: string; offlineUntil: number};
const accessKey = "dokusho-access";
const pending = "dokusho-logout";
let database: IDBDatabase | undefined;
export let storage: PositionStore | undefined;

function access(): Access | null {
  return JSON.parse(localStorage.getItem(accessKey) ?? "null");
}

async function connect() {
  if (database) return database;
  return new Promise<IDBDatabase>((resolve, reject) => {
    const open = indexedDB.open("dokusho", 1);
    open.onupgradeneeded = () => open.result.createObjectStore("reader");
    open.onerror = () => reject(open.error);
    open.onsuccess = () => {
      database = open.result;
      database.onversionchange = () => {
        database?.close();
        database = undefined;
      };
      resolve(open.result);
    };
  });
}

function run<T>(db: IDBDatabase, mode: IDBTransactionMode, action: (s: IDBObjectStore) => IDBRequest<T>) {
  return new Promise<T>((resolve, reject) => {
    const tx = db.transaction("reader", mode);
    const result = action(tx.objectStore("reader"));
    tx.oncomplete = () => resolve(result.result);
    tx.onabort = () => reject(tx.error);
  });
}

async function clear() {
  storage = undefined;
  localStorage.removeItem(accessKey);
  await run(await connect(), "readwrite", s => s.clear());
}

export async function logout() {
  localStorage.setItem(pending, "1");
  document.body.replaceChildren("ログアウト処理中です。接続後にサーバーのログインを解除します。");
  await clear();
  const session = await fetch("/api/session");
  if (session.ok) {
    const {csrf} = await session.json();
    const result = await fetch("/api/logout", {method: "POST", headers: {"x-csrf-token": csrf}});
    if (!result.ok) throw Error();
  } else if (session.status !== 401) throw Error();
  localStorage.removeItem(pending);
  document.body.replaceChildren("ログアウトしました。");
}

export class Offline extends TypeError {}

export const request: typeof fetch = async (url, options) => {
  const response = await fetch(url, options).catch(error => {
    if (error instanceof TypeError) throw new Offline("通信できませんでした");
    throw error;
  });
  if (response.status === 401 || response.status === 403) {
    document.body.replaceChildren("ログインし直してください。");
    await clear();
    throw Error("ログインしてください");
  }
  if (storage && url === "/api/session" && response.ok) {
    const session = await response.clone().json();
    if (!session.remember || session.id !== access()?.id) {
      await clear();
      location.reload();
      throw Error("ログインが変わりました");
    }
  }
  return response;
};

export async function prepare() {
  if (localStorage.getItem(pending)) {
    await logout();
    return false;
  }
  const previous = access();
  let current: Access;
  try {
    const response = await request("/api/session");
    if (!response.ok) throw Error();
    const {id, remember, offlineUntil} = await response.json();
    if (previous && (previous.id !== id || !remember || !(offlineUntil > Date.now()))) await clear();
    if (!remember || !id || !(offlineUntil > Date.now())) return true;
    current = {id, offlineUntil};
  } catch (error) {
    if (!(error instanceof Offline) || !previous || !(previous.offlineUntil > Date.now())) throw error;
    current = previous;
  }
  let db: IDBDatabase;
  try {
    db = await connect();
    if (!previous && !access()) await run(db, "readwrite", s => s.clear());
    if (localStorage.getItem(pending)) return false;
    localStorage.setItem(accessKey, JSON.stringify(current));
  } catch {
    return true;
  }
  function checked() {
    const active = access();
    if (!active || active.id !== current.id || !(active.offlineUntil > Date.now())) throw Error("閲覧期限が切れました");
    return db;
  }
  storage = {
    async get(key) { return run(checked(), "readonly", s => s.get(key)); },
    async put(key, value) { await run(checked(), "readwrite", s => s.put(value, key)); },
    async keys() { return (await run(checked(), "readonly", s => s.getAllKeys())).map(String); },
  };
  return true;
}

export function monitor(reconnect: () => Promise<void>) {
  window.addEventListener("storage", event => {
    if (!event.key || (event.key === accessKey && !event.newValue) || event.key === pending) location.reload();
  });
  window.addEventListener("online", () => {
    if (localStorage.getItem(pending)) void logout().catch(() => {});
    else void reconnect();
  });
}

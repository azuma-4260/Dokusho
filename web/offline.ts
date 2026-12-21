import type { PositionStore } from "./position.ts";

type Access = {id: string; offlineUntil: number};
const accessKey = "dokusho-access";
const clearing = "dokusho-clearing";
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

let expiryTimer: number | undefined;

async function clear() {
  clearTimeout(expiryTimer);
  storage = undefined;
  localStorage.setItem(clearing, "1");
  localStorage.removeItem(accessKey);
  await run(await connect(), "readwrite", s => s.clear());
  localStorage.removeItem(clearing);
}

async function expire() {
  document.body.replaceChildren("閲覧期限が切れました。接続してページを再読み込みしてください。");
  await clear();
  return false;
}

function watchExpiry() {
  clearTimeout(expiryTimer);
  if (!storage) return;
  const remaining = (access()?.offlineUntil ?? 0) - Date.now();
  if (remaining > 0) expiryTimer = window.setTimeout(watchExpiry, remaining);
  else void expire().catch(() => {});
}

export async function logout() {
  localStorage.setItem(pending, "1");
  document.body.replaceChildren("ログアウト処理中です。接続後にサーバーのログインを解除します。");
  await clear();
  const session = await fetch("/api/session");
  if (session.ok) {
    const {csrf} = await session.json();
    const result = await fetch("/api/logout", {method: "POST", headers: {"x-csrf-token": csrf}});
    if (!result.ok && result.status !== 401) throw Error();
  } else if (session.status !== 401) throw Error();
  localStorage.removeItem(pending);
  showLogin("ログアウトしました。");
}

function showLogin(message: string) {
  const login = document.createElement("a");
  login.href = "/auth/login";
  login.textContent = "ログイン画面を開く";
  document.body.replaceChildren(message, login);
}

export class Offline extends TypeError {}

export const request: typeof fetch = async (url, options) => {
  const response = await fetch(url, options).catch(error => {
    if (error instanceof TypeError) throw new Offline("通信できませんでした");
    throw error;
  });
  if (response.status === 401 || response.status === 403) {
    showLogin("ログインし直してください。");
    await clear();
    throw Error("ログインしてください");
  }
  if (storage && url === "/api/session" && response.ok) {
    const session = await response.clone().json();
    if (!storage || localStorage.getItem(pending)) throw Error("ログアウトしました");
    if (!session.remember || session.id !== access()?.id) {
      await clear();
      location.reload();
      throw Error("ログインが変わりました");
    }
    const {id, offlineUntil} = session;
    if (!(offlineUntil > Date.now())) {
      await expire();
      throw Error("閲覧期限が切れました");
    }
    localStorage.setItem(accessKey, JSON.stringify({id, offlineUntil}));
    watchExpiry();
  }
  return response;
};

export async function prepare() {
  if (localStorage.getItem(pending)) {
    await logout();
    return false;
  }
  if (localStorage.getItem(clearing)) await clear();
  const previous = access();
  let current: Access;
  try {
    const response = await request("/api/session");
    if (!response.ok) throw Error();
    const {id, remember, offlineUntil} = await response.json();
    if (remember && !(offlineUntil > Date.now())) return expire();
    if (previous && (previous.id !== id || !remember)) await clear();
    if (!remember || !id) return true;
    current = {id, offlineUntil};
  } catch (error) {
    if (!(error instanceof Offline) || !previous) throw error;
    if (!(previous.offlineUntil > Date.now())) return expire();
    current = previous;
  }
  let db: IDBDatabase;
  try {
    db = await connect();
    if (!previous && !access()) await run(db, "readwrite", s => s.clear());
    if (localStorage.getItem(pending) || localStorage.getItem(clearing)) return false;
    if (previous?.id === current.id && access()?.id !== current.id) return false;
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
  watchExpiry();
  return !!storage;
}

export function monitor(reconnect: () => Promise<void>) {
  window.addEventListener("pageshow", watchExpiry);
  document.addEventListener("visibilitychange", watchExpiry);
  window.addEventListener("storage", event => {
    if (!event.key || (event.key === accessKey && !event.newValue) || event.key === pending) location.reload();
  });
  window.addEventListener("online", () => {
    if (localStorage.getItem(pending)) void logout().catch(() => {});
    else void reconnect();
  });
}

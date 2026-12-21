import type { View } from "./viewport.ts";

export type Page = {path: string[]; anchor: string[]; expanded: string[][]; view: View};
export type Snapshot = {path: string[]; single: boolean; width: number; pages: Page[]};
export type Visit = {path: string[]};
type Resume = {
  revision: number;
  position: Snapshot | null;
  sameDevice: boolean;
  history: Visit[];
};

export function addVisit(history: Visit[], path: string[]) {
  return history[0]?.path.join("/") === path.join("/") ? history : [{path}, ...history];
}

export type PositionStore = {
  get<T>(key: string): Promise<T | undefined>;
  put(key: string, value: unknown): Promise<void>;
  keys(): Promise<string[]>;
};

type Update = {update: string; position: Snapshot};
type Local = Resume & {queue: Update[]; conflict?: boolean};
const prefix = "position:";
const conflictMessage = "別の操作で位置が変わりました。本を開き直してください。";

async function send(request: typeof fetch, url: string, base: number, update: Update): Promise<number | null> {
  const session = await request("/api/session");
  if (!session.ok) throw Error("ログインしてください");
  const {csrf} = await session.json();
  const result = await request(url, {
    method: "POST", headers: {"x-csrf-token": csrf},
    body: JSON.stringify({base, ...update}),
  });
  if (result.status === 409) return null;
  if (!result.ok) throw Error("読書位置を保存できませんでした");
  return (await result.json()).revision;
}

async function drain(store: PositionStore, url: string, local: Local, request: typeof fetch) {
  while (local.queue.length) {
    const revision = await send(request, url, local.revision, local.queue[0]);
    if (revision === null) local.conflict = true;
    else local.revision = revision;
    local.queue.shift();
    await store.put(prefix + url, local);
  }
  if (local.conflict) throw Error(conflictMessage);
}

export async function flushPositions(store: PositionStore, request = fetch) {
  const keys = (await store.keys()).filter(key =>
    key.startsWith(prefix) && /^\/api\/positions\/[a-z][a-z0-9_-]{0,63}\/[1-9]\d*$/.test(key.slice(prefix.length)));
  await Promise.all(keys.map(key => navigator.locks.request(key, async () => {
    const local = await store.get<Local>(key);
    if (local?.queue.length) await drain(store, key.slice(prefix.length), local, request);
  })));
}

async function read(request: typeof fetch, url: string): Promise<Resume> {
  const response = await request(url);
  if (!response.ok) throw Error("読書位置を取得できませんでした");
  return response.json();
}

async function restore(store: PositionStore, url: string, request: typeof fetch) {
  const key = prefix + url;
  const local = await store.get<Local>(key);
  let remote: Resume;
  try {
    if (local?.queue.length) await drain(store, url, local, request);
    remote = await read(request, url);
  } catch (error) {
    if (local && error instanceof TypeError) return local;
    throw error;
  }
  await store.put(key, {...remote, queue: []});
  return remote;
}

export async function openPosition(id: string, version: number, width: number, request = fetch, store?: PositionStore) {
  const url = `/api/positions/${id}/${version}`;
  const key = prefix + url;
  const {revision, position, history, sameDevice} = store
    ? await navigator.locks.request(key, () => restore(store, url, request))
    : await read(request, url);
  const saved = position && (sameDevice && position.width === width ? position :
    {
      ...position, single: true,
      pages: position.pages.map(page => ({...page, view: {x: 0, y: 0, scale: 1}})),
    });
  let base = revision;
  let pending = Promise.resolve();
  function save(position: Snapshot) {
    const update = {update: crypto.randomUUID(), position};
    if (store) return navigator.locks.request(key, async () => {
      const local = await store.get<Local>(key);
      if (!local || local.conflict) throw Error(conflictMessage);
      local.position = position;
      local.sameDevice = true;
      local.history = addVisit(local.history, position.path).slice(0, 100);
      local.queue.push(update);
      await store.put(key, local);
      try {
        await drain(store, url, local, request);
      } catch (error) {
        if (!(error instanceof TypeError)) throw error;
      }
    });
    pending = pending.catch(() => {}).then(async () => {
      const revision = await send(request, url, base, update);
      if (revision === null) throw Error(conflictMessage);
      base = revision;
    });
    return pending;
  }
  return {saved, history, save};
}

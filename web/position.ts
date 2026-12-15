import type { View } from "./viewport.ts";

export type Page = {path: string[]; anchor: string[]; expanded: string[][]; view: View};
export type Snapshot = {path: string[]; single: boolean; width: number; pages: Page[]};
type Resume = {
  revision: number;
  position: Snapshot | null;
  sameDevice: boolean;
  history: {path: string[]}[];
};

export async function openPosition(id: string, version: number, width: number, request = fetch) {
  const url = `/api/positions/${id}/${version}`;
  const response = await request(url);
  if (!response.ok) throw Error("読書位置を取得できませんでした");
  const {revision, position, history, sameDevice}: Resume = await response.json();
  const saved = position && (sameDevice && position.width === width ? position :
    {
      ...position, single: true,
      pages: position.pages.map(page => ({...page, view: {x: 0, y: 0, scale: 1}})),
    });
  let base = revision;
  let pending = Promise.resolve();
  function save(position: Snapshot) {
    const update = crypto.randomUUID();
    pending = pending.catch(() => {}).then(async () => {
      const session = await request("/api/session");
      if (!session.ok) throw Error("ログインしてください");
      const {csrf} = await session.json();
      const result = await request(url, {
        method: "POST", headers: {"x-csrf-token": csrf},
        body: JSON.stringify({base, update, position}),
      });
      if (result.status === 409) throw Error("別の操作で位置が変わりました。本を開き直してください。");
      if (!result.ok) throw Error("読書位置を保存できませんでした");
      base = (await result.json()).revision;
    });
    return pending;
  }
  return {saved, history, save};
}

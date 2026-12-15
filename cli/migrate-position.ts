type Snapshot = {
  width: number;
  single: boolean;
  path: string[];
  pages: {
    path: string[];
    anchor: string[];
    expanded: string[][];
    view: {x: number; y: number; scale: number};
  }[];
};

export function migratePosition(snapshot: Snapshot, confirmed: ReadonlySet<string>): Snapshot | null {
  function prefix(ids: string[]) {
    const missing = ids.findIndex(id => !confirmed.has(id));
    return missing < 0 ? ids : ids.slice(0, missing);
  }
  const complete = (ids: string[]) => ids.every(id => confirmed.has(id));
  const path = prefix(snapshot.path);
  if (!path.length) return null;

  const pages = snapshot.pages.filter(page => complete(page.path)).map(page => {
    const anchor = prefix(page.anchor);
    const expanded = page.expanded.filter(complete);
    const intact = anchor.length === page.anchor.length && expanded.length === page.expanded.length;
    return {
      path: page.path,
      anchor: anchor.length ? anchor : page.path.length ? page.path : path,
      expanded,
      view: intact ? page.view : {x: 0, y: 0, scale: 1},
    };
  });
  const single = snapshot.single || path.length < snapshot.path.length ||
    !complete(snapshot.pages.at(-1)!.path);
  return {...snapshot, path, pages, single};
}

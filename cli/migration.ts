import { isDeepStrictEqual as equal } from "node:util";
import type { Client } from "pg";
import type { BookDocument } from "./book.d.ts";
import { migratePosition } from "./migrate-position.ts";

function unchanged<T extends {id: string}>(before: T[], after: T[]) {
  const next = new Map(after.map(item => [item.id, item]));
  return new Set(before.filter(item => equal(item, next.get(item.id))).map(item => item.id));
}

function claims(doc: BookDocument) {
  const parents = new Map<string, string[]>();
  for (const node of doc.nodes) {
    for (const child of node.children) {
      if (!parents.has(child)) parents.set(child, []);
      parents.get(child)!.push(node.id);
    }
  }
  const candidates = new Map<string, number>();
  const key = (node: BookDocument["nodes"][number]) => JSON.stringify([node.text, [...node.refs].sort()]);
  for (const node of doc.nodes) {
    candidates.set(key(node), (candidates.get(key(node)) ?? 0) + 1);
  }
  const roots = new Set(doc.roots);
  return doc.nodes.filter(node => candidates.get(key(node)) === 1).map(({children, ...node}) =>
    ({...node, root: roots.has(node.id), parents: parents.get(node.id)?.sort()}));
}

export function confirmedTargets(before: BookDocument, after: BookDocument) {
  const sources = unchanged(before.sources, after.sources);
  const node = unchanged(claims(before), claims(after));
  for (const item of before.nodes) {
    if (!item.refs.every(id => sources.has(id))) node.delete(item.id);
  }
  const edge = unchanged(before.edges, after.edges);
  for (const item of before.edges) {
    if (!item.refs.every(id => sources.has(id)) || !node.has(item.target) ||
        !item.parents.every(id => node.has(id)) || (item.scope !== "root" && !node.has(item.scope))) {
      edge.delete(item.id);
    }
  }
  const term = unchanged(before.terms, after.terms);
  for (const item of before.terms) {
    if (!item.refs.every(id => sources.has(id)) || !item.stages.every(id => node.has(id))) term.delete(item.id);
  }
  return {node, edge, term};
}

type Note = {
  note_id: string;
  version: number;
  target_kind: "book" | "node" | "edge" | "term";
  target_id: string | null;
  pending: boolean;
};

export async function planMigration(db: Pick<Client, "query">, owner: string,
  before: BookDocument, after: BookDocument) {
  const {id, version} = after.book;
  const previous = before.book.version;
  const confirmed = confirmedTargets(before, after);
  const counts = {inherited: 0, oldOnly: 0, pending: 0};
  const {rows} = await db.query<Note>(`
    SELECT n.*, EXISTS (SELECT FROM note_migrations m WHERE m.owner_id=n.owner_id
      AND m.note_id=n.note_id AND m.to_version=$3 AND m.status='pending') AS pending
    FROM notes n WHERE owner_id=$1 AND book_id=$2 FOR UPDATE`, [owner,id,previous]);
  const decisions = rows.map(note => {
    const {target_kind: kind, target_id: target} = note;
    const matches = kind === "book" || (target !== null && confirmed[kind].has(target));
    const status = note.version === previous ? (matches ? "inherited" : "pending")
      : note.pending ? "pending" : "oldOnly";
    counts[status]++;
    return {note, status};
  });

  async function apply() {
    for (const {note, status} of decisions) {
      await db.query("INSERT INTO note_migrations VALUES ($1,$2,$3,$4,$5)",
        [owner,id,version,note.note_id,status]);
      if (status !== "inherited") continue;
      const {target_kind: kind, target_id: target} = note;
      const path = `/api/memos/${id}/${version}/${kind}` + (target ? "/" + target : "");
      await db.query("INSERT INTO notes VALUES ($1,$2,$3,$4,$5,$6)", [owner,path,id,version,kind,target]);
      await db.query(`INSERT INTO note_revisions
        SELECT owner_id,$3,revision,body_md,base_revision,deleted_at,update_id
        FROM note_revisions WHERE owner_id=$1 AND note_id=$2`, [owner,note.note_id,path]);
    }
    type Position = {device_id: string; position: Parameters<typeof migratePosition>[0]};
    const devices = await db.query<Position>(`SELECT device_id,position FROM positions
      WHERE owner_id=$1 AND book_id=$2 AND version=$3 ORDER BY revision`, [owner,id,previous]);
    let base = 0;
    for (const device of devices.rows) {
      const position = migratePosition(device.position, confirmed.node);
      if (!position) continue;
      const {rows: [saved]} = await db.query<{revision: number}>(
        "SELECT save_position($1,$2,$3,$4,gen_random_uuid()::text,$5,$6) AS revision",
        [owner,id,version,device.device_id,base,JSON.stringify(position)]);
      if (!saved.revision) throw Error("新版に読書位置を保存できませんでした。");
      base = saved.revision;
    }
  }
  return {counts, apply};
}

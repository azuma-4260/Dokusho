import { validPositionUpdate } from './position.ts';
import { createHash, randomBytes } from 'node:crypto';
import type { oidc } from './oidc.ts';

interface Database {
  query<T>(sql: string, params: unknown[]): Promise<{ rows: T[] }>;
}

type Attempt = { state: string; nonce: string; verifier: string; remember: boolean };
type Session = { id: string; owner_id: string; remember: boolean; rotated: boolean; remaining: number };

const token = () => randomBytes(32).toString('base64url');
const hash = (value: string) => createHash('sha256').update(value).digest('hex');
const flags = '; Path=/; Secure; HttpOnly; SameSite=Lax';
const sessionName = '__Host-session';
const loginName = '__Host-login';

function cookie(request: Request, name: string) {
  return request.headers.get('cookie')?.split(';').map(s => s.trim())
    .find(s => s.startsWith(name + '='))?.slice(name.length + 1);
}

function reply(status: number, headers: Record<string, string> = {}, body: BodyInit | null = null) {
  return new Response(body, { status, headers: {
    'Cache-Control': 'private, no-store',
    'Referrer-Policy': 'no-referrer',
    'Content-Security-Policy': "default-src 'none'; frame-ancestors 'none'; base-uri 'none'",
    ...headers,
  }});
}

const formHeaders = {
  'Content-Type': 'text/html; charset=utf-8',
  'Referrer-Policy': 'same-origin',
};

type Device = { id: string; remember: boolean; created_at: Date; last_used: Date };

function devicePage(devices: Device[], current: string, csrf: string) {
  const forms = devices.map(device => {
    const here = device.id === current;
    const action = here ? '/api/logout' : '/api/revoke?id=' + device.id;
    return `<li>${here ? 'この端末' : '別の端末'}（${device.remember ? '保持する' : '今回だけ'}）
      ログイン日時 ${new Date(device.created_at).toISOString()}
      最終利用日時 ${new Date(device.last_used).toISOString()}
      <form method="post" action="${action}">
        <input type="hidden" name="csrf" value="${csrf}">
        <button>${here ? 'ログアウト' : 'このログインを失効させる'}</button>
      </form></li>`;
  });
  return reply(200, formHeaders, `<!doctype html>
<html lang="ja"><meta name="viewport" content="width=device-width, initial-scale=1"><title>ログイン中の端末</title>
<h1>ログイン中の端末</h1><p><a href="/">本棚へ戻る</a></p><p>日時は協定世界時（UTC）です。</p>
<ul>${forms.join('')}</ul></html>`);
}

export function auth(db: Database, origin: string, provider: ReturnType<typeof oidc>) {
  return async function handle(request: Request) {
    const url = new URL(request.url);
    const route = request.method + ' ' + url.pathname;
    if (url.origin !== origin || (request.method === 'POST' && request.headers.get('origin') !== origin))
      return reply(403);

    if (route === 'GET /auth/login') {
      return reply(200, formHeaders, `<!doctype html>
<html lang="ja"><meta name="viewport" content="width=device-width, initial-scale=1"><title>読書にログイン</title>
<form method="post">
<button formaction="/auth/login">今回だけログイン</button>
<button formaction="/auth/login?remember=1">この端末でログイン状態を保持</button>
<p>共有端末では「今回だけログイン」を選び、終了時にログアウトしてください。</p>
</form></html>`);
    }
    if (route === 'POST /auth/login') {
      const key = token();
      const {url: location, state, nonce, verifier} = provider.start();
      await db.query('DELETE FROM login_attempts WHERE expires_at <= now()', []);
      await db.query(`INSERT INTO login_attempts (token_hash,state,nonce,verifier,remember)
        VALUES ($1,$2,$3,$4,$5)`, [hash(key), state, nonce, verifier, url.searchParams.get('remember') === '1']);
      return reply(303, {location, 'Set-Cookie': loginName + '=' + key + flags + '; Max-Age=600'});
    }
    if (route === 'GET /auth/callback') {
      const key = cookie(request, loginName);
      if (!key) return reply(401);
      const [attempt] = (await db.query<Attempt>(`DELETE FROM login_attempts
        WHERE token_hash=$1 AND expires_at > now() RETURNING *`, [hash(key)])).rows;
      if (!attempt) return reply(401);
      let subject: string;
      try {
        subject = await provider.finish(url, attempt);
      } catch {
        return reply(401);
      }
      const value = token();
      const created = await db.query(`INSERT INTO sessions (owner_id,token_hash,remember)
        SELECT owner_id,$3,$4 FROM owners WHERE issuer=$1 AND subject=$2 FOR SHARE RETURNING id`,
        [provider.issuer, subject, hash(value), attempt.remember]);
      if (!created.rows.length) return reply(403);
      const prior = cookie(request, sessionName);
      if (prior) await db.query('DELETE FROM sessions WHERE token_hash=$1', [hash(prior)]);
      const response = reply(303, {location:'/auth/devices', 'Set-Cookie': sessionName + '=' + value + flags +
        (attempt.remember ? '; Max-Age=2592000' : '')});
      response.headers.append('Set-Cookie', loginName + '=' + flags + '; Max-Age=0');
      return response;
    }

    const book = /^GET \/api\/books\/([a-z][a-z0-9_-]{0,63})\/versions(?:\/([1-9]\d{0,9})\/(?:manifest|chunks\/(0|[1-9]\d{0,9})))?$/.exec(route);
    const memo = /^\/api\/memos\/([a-z][a-z0-9_-]{0,63})\/([1-9]\d{0,9})\/(book|node|edge|term)(?:\/([a-z][a-z0-9_-]{0,63}))?$/.exec(url.pathname);
    const isMemo = memo && ['GET','POST'].includes(request.method);
    const position = /^(?:GET|POST) \/api\/positions\/([a-z][a-z0-9_-]{0,63})\/([1-9]\d{0,9})$/.exec(route);
    const pending = /^GET \/api\/pending\/([a-z][a-z0-9_-]{0,63})\/([1-9]\d{0,9})$/.exec(route);
    if (!pending && !position && !isMemo && !book && route !== 'GET /api/shelf' && !['GET /auth/devices', 'GET /api/session', 'POST /api/logout', 'POST /api/revoke'].includes(route)) return reply(404);
    const value = cookie(request, sessionName);
    if (!value) return reply(401);
    const form = request.headers.get('content-type') === 'application/x-www-form-urlencoded';
    if (request.method === 'POST') {
      const submitted = form ? new URLSearchParams(await request.text()).get('csrf') : request.headers.get('x-csrf-token');
      if (submitted !== hash('csrf:' + value)) return reply(403);
      if ((isMemo || position) && form) return reply(400);
    }
    if (route === 'POST /api/logout' || route === 'POST /api/revoke') {
      const logout = route === 'POST /api/logout';
      const removed = await db.query(`DELETE FROM sessions target USING active_sessions caller
        WHERE caller.token_hash=$1 AND target.owner_id=caller.owner_id
        AND target.id::text=CASE WHEN $2 THEN caller.id::text ELSE $3 END RETURNING target.id`,
        [hash(value), logout, logout ? null : url.searchParams.get('id')]);
      if (!removed.rows.length) return reply(401);
      const headers: Record<string,string> = {};
      if (logout) headers['Clear-Site-Data'] = '"storage"';
      if (logout) headers['Set-Cookie'] = sessionName + '=' + flags + '; Max-Age=0';
      if (form) headers.location = logout ? '/auth/login' : '/auth/devices';
      return reply(form ? 303 : 204, headers);
    }

    const next = token();
    const [session] = (await db.query<Session>(`UPDATE active_sessions SET last_used=now(),
      token_hash=CASE WHEN rotated_at <= now()-interval '24 hours' THEN $2 ELSE token_hash END,
      rotated_at=CASE WHEN rotated_at <= now()-interval '24 hours' THEN now() ELSE rotated_at END
      WHERE token_hash=$1 RETURNING id, owner_id, remember, token_hash=$2 AS rotated,
      floor(extract(epoch FROM created_at + interval '4320 hours' - now()))::int AS remaining`,
      [hash(value), hash(next)])).rows;
    if (!session) return reply(401);
    let response: Response;
    if (pending) {
      response = await pendingMemos(db, session.owner_id, pending);
    } else if (position) {
      response = await positions(db, session, position, request);
    } else if (isMemo) {
      response = await memos(db, session.owner_id, memo, request);
    } else if (book || route === 'GET /api/shelf') {
      response = await library(db, session.owner_id, book);
    } else {
      const devices = (await db.query<Device>(`SELECT id, remember, created_at, last_used
        FROM active_sessions WHERE owner_id=$1 ORDER BY created_at DESC`, [session.owner_id])).rows;
      const csrf = hash('csrf:' + (session.rotated ? next : value));
      response = route === 'GET /auth/devices'
        ? devicePage(devices, session.id, csrf)
        : reply(200, {'Content-Type':'application/json'}, JSON.stringify({
            id: session.id, ownerId: session.owner_id, remember: session.remember, devices, csrf,
            offlineUntil: session.remember ? Date.now() + Math.min(604800, session.remaining) * 1000 : null,
          }));
    }
    if (session.rotated) {
      response.headers.set('Set-Cookie', sessionName + '=' + next + flags +
        '; Max-Age=' + Math.min(session.remaining, 2592000));
    }
    return response;
  };
}

async function library(db: Database, owner: string, book: RegExpExecArray | null) {
  const json = (data: unknown) => reply(200, {'Content-Type':'application/json'}, JSON.stringify(data));
  if (!book) {
    const {rows} = await db.query<{metadata: unknown}>(
      'SELECT metadata FROM books WHERE owner_id=$1 ORDER BY book_id', [owner]);
    return json(rows.map(row => row.metadata));
  }

  const [, id, version, part] = book;
  if (!version) {
    const {rows} = await db.query<{version: number}>(`SELECT version FROM books JOIN editions USING (book_id)
      WHERE owner_id=$1 AND book_id=$2 ORDER BY version DESC`, [owner, id]);
    return rows.length ? json(rows.map(row => row.version)) : reply(404);
  }
  if (Number(version) > 2147483647 || Number(part) > 2147483647) return reply(404);
  if (part !== undefined) {
    const [chunk] = (await db.query<{payload: Uint8Array}>(`SELECT payload FROM books JOIN edition_chunks USING (book_id)
      WHERE owner_id=$1 AND book_id=$2 AND version=$3 AND part=$4`, [owner, id, version, part])).rows;
    return chunk ? reply(200, {'Content-Type':'application/octet-stream'}, new Uint8Array(chunk.payload)) : reply(404);
  }
  const [edition] = (await db.query<{digest: string; compressedBytes: number; parts: number}>(`
    SELECT digest, compressed_bytes::float8 AS "compressedBytes",
      (SELECT count(*)::int FROM edition_chunks c WHERE c.book_id=e.book_id AND c.version=e.version) AS parts
    FROM books JOIN editions e USING (book_id)
    WHERE owner_id=$1 AND book_id=$2 AND version=$3`, [owner, id, version])).rows;
  return edition ? json(edition) : reply(404);
}

async function pendingMemos(db: Database, owner: string, [, book, version]: RegExpExecArray) {
  if (Number(version) > 2147483647) return reply(404);
  const key = [owner, book, version];
  const edition = await db.query(`SELECT 1 FROM books JOIN editions USING (book_id)
    WHERE owner_id=$1 AND book_id=$2 AND version=$3`, key);
  if (!edition.rows.length) return reply(404);
  const {rows} = await db.query(`SELECT n.version, n.target_kind AS kind, n.target_id AS target
    FROM note_migrations m JOIN notes n USING (owner_id, book_id, note_id)
    WHERE owner_id=$1 AND book_id=$2 AND m.to_version=$3 AND m.status='pending'
    ORDER BY n.version DESC, n.target_kind, n.target_id`, key);
  return reply(200, {'Content-Type':'application/json'}, JSON.stringify(rows));
}

async function memos(db: Database, owner: string, match: RegExpExecArray, request: Request) {
  const [path, book, version, kind, target] = match;
  if ((kind === 'book') !== !target || Number(version) > 2147483647) return reply(404);
  const edition = await db.query(`SELECT 1 FROM books JOIN editions USING (book_id)
    WHERE owner_id=$1 AND book_id=$2 AND version=$3`, [owner, book, version]);
  if (!edition.rows.length) return reply(404);

  if (request.method === 'POST') {
    const data = await request.json().catch(() => null);
    if (typeof data?.body !== 'string' || data.body.includes('\0') ||
        typeof data.update !== 'string' || !/^[\da-f]{8}(-[\da-f]{4}){3}-[\da-f]{12}$/.test(data.update) ||
        !(data.base === null || (Number.isSafeInteger(data.base) && data.base > 0))) return reply(400);
    if (data.base !== null) {
      const base = await db.query(`SELECT 1 FROM note_revisions
        WHERE owner_id=$1 AND note_id=$2 AND revision=$3`, [owner, path, data.base]);
      if (!base.rows.length) return reply(409);
    }
    const [result] = (await db.query<{saved: boolean}>(
      'SELECT append_memo($1,$2,$3,$4,$5,$6,$7,$8,$9) AS saved',
      [owner, path, book, version, kind, target ?? null, data.base, data.body, data.update])).rows;
    if (!result.saved) return reply(409);
  }
  const {rows} = await db.query(`
    SELECT revision::float8 AS revision, body_md AS body, update_id AS "update"
    FROM note_revisions r WHERE owner_id=$1 AND note_id=$2 AND deleted_at IS NULL
      AND NOT EXISTS (SELECT FROM note_revisions child
        WHERE child.owner_id=$1 AND child.note_id=$2 AND child.base_revision=r.revision)
    ORDER BY revision DESC`, [owner, path]);
  return reply(200, {'Content-Type':'application/json'}, JSON.stringify(rows));
}

async function positions(db: Database, session: Session, match: RegExpExecArray, request: Request) {
  const [, book, version] = match;
  if (Number(version) > 2147483647) return reply(404);
  const key = [session.owner_id, book, version];
  const edition = await db.query(`SELECT 1 FROM books JOIN editions USING (book_id)
    WHERE owner_id=$1 AND book_id=$2 AND version=$3`, key);
  if (!edition.rows.length) return reply(404);
  const json = (data: unknown) => reply(200, {'Content-Type':'application/json'}, JSON.stringify(data));
  if (request.method === 'POST') {
    const data = await request.json().catch(() => null);
    if (!validPositionUpdate(data)) return reply(400);
    const [saved] = (await db.query<{revision: number | null}>(
      'SELECT save_position($1,$2,$3,$4,$5,$6,$7) AS revision',
      [...key, session.id, data.update, data.base, JSON.stringify(data.position)])).rows;
    return saved.revision === null ? reply(409) : json(saved);
  }

  const [latest] = (await db.query<{revision: number; position: unknown; sameDevice: boolean}>(`SELECT revision, position, device_id=$4 AS "sameDevice"
    FROM positions WHERE owner_id=$1 AND book_id=$2 AND version=$3
    ORDER BY revision DESC LIMIT 1`, [...key, session.id])).rows;
  const {rows: history} = await db.query(`SELECT path FROM (
      SELECT path, received_order, lag(path) OVER (ORDER BY received_order) AS previous FROM events
      WHERE owner_id=$1 AND book_id=$2 AND version=$3) visits
    WHERE previous IS DISTINCT FROM path ORDER BY received_order DESC LIMIT 100`, key);
  return json({...(latest ?? {revision: 0, position: null, sameDevice: false}), history});
}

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

function reply(status: number, headers: Record<string, string> = {}, body: string | null = null) {
  return new Response(body, { status, headers: {
    'Cache-Control': 'private, no-store',
    'Referrer-Policy': 'no-referrer',
    'Content-Security-Policy': "default-src 'none'; frame-ancestors 'none'; base-uri 'none'",
    ...headers,
  }});
}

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
  return reply(200, {'Content-Type':'text/html; charset=utf-8'}, `<!doctype html>
<html lang="ja"><title>ログイン中の端末</title>
<h1>ログイン中の端末</h1><p>日時は協定世界時（UTC）です。</p>
<ul>${forms.join('')}</ul></html>`);
}

export function auth(db: Database, origin: string, provider: ReturnType<typeof oidc>) {
  return async function handle(request: Request) {
    const url = new URL(request.url);
    const route = request.method + ' ' + url.pathname;
    if (url.origin !== origin || (request.method === 'POST' && request.headers.get('origin') !== origin))
      return reply(403);

    if (route === 'GET /auth/login') {
      return reply(200, {'Content-Type':'text/html; charset=utf-8'}, `<!doctype html>
<html lang="ja"><title>読書にログイン</title>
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

    if (!['GET /auth/devices', 'GET /api/session', 'POST /api/logout', 'POST /api/revoke'].includes(route)) return reply(404);
    const value = cookie(request, sessionName);
    if (!value) return reply(401);
    if (request.method === 'POST') {
      const form = request.headers.get('content-type') === 'application/x-www-form-urlencoded';
      const submitted = form ? new URLSearchParams(await request.text()).get('csrf') : request.headers.get('x-csrf-token');
      if (submitted !== hash('csrf:' + value)) return reply(403);
      const logout = route === 'POST /api/logout';
      const removed = await db.query(`DELETE FROM sessions target USING active_sessions caller
        WHERE caller.token_hash=$1 AND target.owner_id=caller.owner_id
        AND target.id::text=CASE WHEN $2 THEN caller.id::text ELSE $3 END RETURNING target.id`,
        [hash(value), logout, logout ? null : url.searchParams.get('id')]);
      if (!removed.rows.length) return reply(401);
      const headers: Record<string,string> = {};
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
    const devices = (await db.query<Device>(`SELECT id, remember, created_at, last_used
      FROM active_sessions WHERE owner_id=$1 ORDER BY created_at DESC`, [session.owner_id])).rows;
    const csrf = hash('csrf:' + (session.rotated ? next : value));
    const response = route === 'GET /auth/devices'
      ? devicePage(devices, session.id, csrf)
      : reply(200, {'Content-Type':'application/json'}, JSON.stringify({
          id: session.id, ownerId: session.owner_id, remember: session.remember, devices, csrf,
        }));
    if (session.rotated) {
      response.headers.set('Set-Cookie', sessionName + '=' + next + flags +
        '; Max-Age=' + Math.min(session.remaining, 2592000));
    }
    return response;
  };
}

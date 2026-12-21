import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { test } from 'node:test';
import { PGlite } from '@electric-sql/pglite';
import { auth } from './auth.ts';

test('本人確認と端末ごとの期限、更新、失効', async t => {
  const db = new PGlite();
  t.after(() => db.close());
  await db.exec(await readFile(new URL('../db/schema.sql', import.meta.url), 'utf8'));
  await db.exec("INSERT INTO owners VALUES ('reader','https://id.example','me')");
  const origin = 'https://books.example';
  let subject = 'me';
  const handle = auth(db, origin, {
    issuer: 'https://id.example',
    start: () => ({url:'https://id.example/login',state:'s',nonce:'n',verifier:'v'}),
    async finish() { return subject; },
  });
  function request(path, cookie = '', csrf, source = origin) {
    return handle(new Request(origin + path, {
      method: csrf === undefined ? 'GET' : 'POST',
      headers: {cookie, origin: source, 'x-csrf-token': csrf ?? ''},
    }));
  }
  const cookieOf = (r) => r.headers.getSetCookie()[0].split(';')[0];
  async function login(remember) {
    const start = await request('/auth/login' + (remember ? '?remember=1' : ''), '', '');
    assert.equal(start.headers.get('location'), 'https://id.example/login');
    const callback = () => request('/auth/callback?state=s', cookieOf(start));
    const response = await callback();
    assert.equal((await callback()).status, 401);
    return response;
  }
  const session = (cookie = '') => request('/api/session', cookie);
  const loginPage = await request('/auth/login');
  assert.equal(loginPage.headers.get('referrer-policy'), 'same-origin');
  const phoneWidth = /<meta name="viewport" content="width=device-width, initial-scale=1">/;
  assert.match(await loginPage.text(), phoneWidth);
  for (const source of ['null', 'https://other.example'])
    assert.equal((await request('/auth/login', '', '', source)).status, 403);
  assert.equal((await session()).status, 401);
  subject = 'stranger';
  assert.equal((await login(true)).status, 403);
  subject = 'me';
  const trusted = await login(true);
  assert.equal(trusted.status, 303);
  assert.equal(trusted.headers.get('referrer-policy'), 'no-referrer');
  const header = trusted.headers.getSetCookie()[0];
  for (const flag of ['__Host-', 'Secure', 'HttpOnly', 'Path=/', 'SameSite=Lax', 'Max-Age=2592000'])
    assert.ok(header.includes(flag));
  assert.doesNotMatch(header, /Domain/i);
  const first = cookieOf(trusted);
  assert.equal(trusted.headers.get('location'), '/auth/devices');
  const page = await request('/auth/devices', first);
  assert.equal(page.headers.get('referrer-policy'), 'same-origin');
  const devices = await page.text();
  assert.match(devices, /ログアウト/);
  assert.match(devices, phoneWidth);
  assert.match(devices, /<a href="\/">本棚/);
  const shared = await login(false);
  assert.doesNotMatch(shared.headers.getSetCookie()[0], /Expires|Max-Age/i);
  const second = cookieOf(shared);
  assert.equal((await session()).status, 401);
  assert.equal((await session(first + 'x')).status, 401);
  const info = await (await session(second)).json();
  assert.equal(info.remember, false);
  assert.equal(info.offlineUntil, null);
  assert.equal(info.devices.length, 2);
  await db.exec("UPDATE sessions SET created_at=now()-interval '2 days', rotated_at=now()-interval '2 days' WHERE remember");
  const renewed = await session(first);
  const current = cookieOf(renewed);
  assert.equal((await session(first)).status, 401);
  const {csrf, ownerId, offlineUntil} = await renewed.json();
  assert.equal(ownerId, 'reader');
  assert.ok(Math.abs(offlineUntil - Date.now() - 7 * 86400000) < 60000);
  await db.exec("INSERT INTO owners VALUES ('other','https://id.example','other')");
  subject = 'other';
  const other = cookieOf(await login(false));
  const otherInfo = await (await session(other)).json();
  assert.equal(otherInfo.devices.length, 1);
  assert.equal((await request('/api/revoke?id=' + otherInfo.id, current, csrf)).status, 401);
  assert.equal((await session(other)).status, 200);
  subject = 'me';
  assert.equal((await request('/api/revoke?id=invalid', current, csrf)).status, 401);
  const revoke = '/api/revoke?id=' + info.id;
  assert.equal((await request(revoke, current, 'bad')).status, 403);
  assert.equal((await request(revoke, current, csrf, 'https://other.example')).status, 403);
  assert.equal((await session(second)).status, 200);
  assert.equal((await request(revoke, current, csrf)).status, 204);
  assert.equal((await session(second)).status, 401);
  assert.equal((await request('/api/logout', current, csrf)).status, 204);
  assert.equal((await session(current)).status, 401);
  const formCookie = cookieOf(await login(false));
  const html = await (await request('/auth/devices', formCookie)).text();
  const csrfField = html.match(/name="csrf" value="([a-f0-9]+)"/)[1];
  const logout = await handle(new Request(origin + '/api/logout', {
    method:'POST', headers:{origin, cookie:formCookie, 'content-type':'application/x-www-form-urlencoded'},
    body:new URLSearchParams({csrf:csrfField}),
  }));
  assert.equal(logout.headers.get('location'), '/auth/login');
  assert.equal(logout.headers.get("clear-site-data"), '"storage"');
  assert.match(logout.headers.get('set-cookie'), /Max-Age=0/);
  assert.equal((await session(formCookie)).status, 401);
  const changed = cookieOf(await login(false));
  await db.exec("UPDATE owners SET subject='replacement' WHERE owner_id='reader'");
  assert.equal((await session(changed)).status, 401);
  await db.exec("UPDATE owners SET subject='me' WHERE owner_id='reader'");
  for (const [remember, idle, absolute] of [[true,'30 days','180 days'],[false,'30 minutes','8 hours']]) {
    for (const [column, duration] of [['last_used',idle],['created_at',absolute]]) {
      const cookie = cookieOf(await login(remember));
      await db.exec(`UPDATE sessions SET ${column}=now()-interval '${duration}'`);
      const denied = await session(cookie);
      assert.equal(denied.status, 401);
      assert.doesNotMatch(await denied.text(), /reader/);
    }
  }
});

import assert from 'node:assert/strict';
import test from 'node:test';
import { readFile } from 'node:fs/promises';
import { PGlite } from '@electric-sql/pglite';
import { auth } from './auth.ts';
import { deployment } from './deployment.ts';

const origin = 'https://reader.example';

test('deployment keeps routing, same-origin protection, two cookies and private caching', async t => {
  const db = new PGlite();
  t.after(() => db.close());
  await db.exec(await readFile(new URL('../db/schema.sql', import.meta.url), 'utf8'));
  await db.exec("INSERT INTO owners VALUES ('reader','https://accounts.google.com','fixture')");
  const handler = auth(db, origin, {
    issuer: 'https://accounts.google.com',
    start: () => ({ url: 'https://accounts.google.com/test', state:'s', nonce:'n', verifier:'v' }),
    async finish() { return 'fixture'; },
  });
  let initialized = 0;
  const fetch = deployment({ DOKUSHO_ORIGIN: origin }, async () => { initialized++; return handler; });
  assert.equal((await fetch(new Request('https://other.example/api/shelf'))).status, 403);
  assert.equal(initialized, 0);
  const denied = await fetch(new Request(origin + '/api/shelf'));
  assert.equal(denied.status, 401);
  assert.equal(denied.headers.get('cache-control'), 'private, no-store');
  const start = await fetch(new Request(origin + '/auth/login?remember=1', {method:'POST', headers:{origin}}));
  assert.equal(start.status, 303);
  const callback = await fetch(new Request(origin + '/auth/callback?state=s', {headers:{cookie:start.headers.getSetCookie()[0].split(';')[0]}}));
  assert.equal(callback.status, 303);
  assert.equal(callback.headers.getSetCookie().length, 2);
  assert.match(callback.headers.getSetCookie()[1], /__Host-login=.*Max-Age=0/);
  const cookie = callback.headers.getSetCookie()[0].split(';')[0];
  const shelf = await fetch(new Request(origin + '/api/shelf', {headers:{cookie}}));
  assert.equal(shelf.status, 200);
  assert.deepEqual(await shelf.json(), []);
  assert.equal(shelf.headers.get('cache-control'), 'private, no-store');
  assert.equal((await fetch(new Request(origin + '/api/logout', {method:'POST', headers:{cookie,origin}}))).status, 403);
  assert.equal(initialized, 1);
});

test('deployment fails closed without leaking errors or caching a failed initialization', async () => {
  let calls = 0;
  const fetch = deployment({ DOKUSHO_ORIGIN: origin }, async () => {
    if (++calls === 1) throw new Error('sensitive fixture');
    return async () => new Response(null, {status: 401});
  });
  const request = new Request(origin + '/api/shelf');
  const failed = await fetch(request);
  assert.equal(failed.status, 503);
  assert.equal(failed.headers.get('cache-control'), 'private, no-store');
  assert.doesNotMatch(await failed.text(), /sensitive fixture/);
  assert.equal((await fetch(request)).status, 401);
  for (const DOKUSHO_ORIGIN of [undefined, 'http://reader.example', origin + '/path', origin + '/']) {
    const invalid = deployment({ DOKUSHO_ORIGIN }, async () => { throw new Error('must not initialize'); });
    assert.equal((await invalid(request)).status, 503);
  }
});

test('Vercel package includes the TypeScript modules loaded by the function at runtime', async () => {
  const config = JSON.parse(await readFile(new URL('../vercel.json', import.meta.url), 'utf8'));
  assert.equal(config.functions['api/handler.ts'].includeFiles, 'server/{deployment,auth,oidc,position}.ts');
});

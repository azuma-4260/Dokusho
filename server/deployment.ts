import { Client } from 'pg';
import { discovery } from 'openid-client';
import { auth } from './auth.ts';
import { oidc } from './oidc.ts';

type Handler = (request: Request) => Promise<Response>;
type Env = Record<string, string | undefined>;

function closed(status: number) {
  return new Response(null, {status, headers: {'Cache-Control':'private, no-store', 'Referrer-Policy':'no-referrer'}});
}

async function initialize(origin: string, env: Env): Promise<Handler> {
  const {DOKUSHO_WEB_DATABASE_URL, GOOGLE_CLIENT_ID, GOOGLE_CLIENT_SECRET} = env;
  if (!DOKUSHO_WEB_DATABASE_URL || !GOOGLE_CLIENT_ID || !GOOGLE_CLIENT_SECRET) throw new Error('Missing server configuration');
  const database = new URL(DOKUSHO_WEB_DATABASE_URL);
  if (!['postgres:', 'postgresql:'].includes(database.protocol) || database.searchParams.get('sslmode') !== 'verify-full') {
    throw new Error('Verified TLS database connection required');
  }
  const provider = oidc(await discovery(new URL('https://accounts.google.com'), GOOGLE_CLIENT_ID, GOOGLE_CLIENT_SECRET), origin);
  return async request => {
    const db = new Client({connectionString: DOKUSHO_WEB_DATABASE_URL, connectionTimeoutMillis: 10000});
    try {
      await db.connect();
      return await auth({async query<T>(sql: string, params: unknown[]) {
        const result = await db.query(sql, params);
        return {rows: result.rows as T[]};
      }}, origin, provider)(request);
    } finally { await db.end(); }
  };
}

export function deployment(env: Env, connect = initialize): Handler {
  let ready: Promise<Handler> | undefined;
  return async request => {
    try {
      const origin = env.DOKUSHO_ORIGIN;
      if (!origin || new URL(origin).origin !== origin || !origin.startsWith('https://')) return closed(503);
      if (new URL(request.url).origin !== origin) return closed(403);
      ready ??= connect(origin, env).catch(error => { ready = undefined; throw error; });
      return await (await ready)(request);
    } catch { return closed(503); }
  };
}

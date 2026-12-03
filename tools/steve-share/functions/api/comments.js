// Comments for a published snapshot: GET /api/comments?snapshot=ID, POST /api/comments, DELETE /api/comments?id=N.
// Cloudflare Access sits in front of the whole site. The author is taken from the identity Access vouches for, never from
// the request body. With ACCESS_TEAM_DOMAIN and ACCESS_AUD set, the Access JWT is verified here too (defence in depth);
// ALLOW_DEV_USER (local development only) names a stand-in identity when no Access header is present.

const SNAPSHOT = /^[A-Za-z0-9._-]{1,64}$/;
const NODE_ID = /^[a-z0-9][a-z0-9-]{0,80}$/;
const MAX_BODY = 2000;

const json = (data, status = 200) => new Response(JSON.stringify(data), {
  status, headers: { 'content-type': 'application/json', 'cache-control': 'no-store', 'x-content-type-options': 'nosniff' },
});

const b64 = (text) => Uint8Array.from(atob(text.replace(/-/g, '+').replace(/_/g, '/')), (c) => c.charCodeAt(0));

let certCache = { at: 0, keys: null };

async function verifyJwt(token, env) {
  const [h, p, s] = token.split('.');
  if (!h || !p || !s) throw new Error('malformed token');
  const header = JSON.parse(new TextDecoder().decode(b64(h)));
  const claims = JSON.parse(new TextDecoder().decode(b64(p)));
  if (Date.now() - certCache.at > 3600e3 || !certCache.keys) {
    const res = await fetch(`https://${env.ACCESS_TEAM_DOMAIN}/cdn-cgi/access/certs`);
    certCache = { at: Date.now(), keys: (await res.json()).keys };
  }
  const jwk = certCache.keys.find((k) => k.kid === header.kid);
  if (!jwk) throw new Error('unknown key');
  const key = await crypto.subtle.importKey('jwk', jwk, { name: 'RSASSA-PKCS1-v1_5', hash: 'SHA-256' }, false, ['verify']);
  const ok = await crypto.subtle.verify('RSASSA-PKCS1-v1_5', key, b64(s), new TextEncoder().encode(`${h}.${p}`));
  const aud = [].concat(claims.aud || []);
  if (!ok || !aud.includes(env.ACCESS_AUD) || claims.exp * 1000 < Date.now() || claims.iss !== `https://${env.ACCESS_TEAM_DOMAIN}`) throw new Error('invalid token');
  return claims.email;
}

/** The signed-in person's email, or null. */
async function identity(request, env) {
  if (env.ACCESS_TEAM_DOMAIN && env.ACCESS_AUD) {
    const token = request.headers.get('cf-access-jwt-assertion');
    if (!token) return null;
    try { return (await verifyJwt(token, env)) || null; } catch { return null; }
  }
  const header = request.headers.get('cf-access-authenticated-user-email');
  if (header) return header;
  return env.ALLOW_DEV_USER || null;
}

const clean = (row) => ({ id: row.id, snapshot: row.snapshot, node_id: row.node_id, point: row.px == null ? null : [row.px, row.py, row.pz],
  body: row.body, author: row.author, created_at: row.created_at });

export async function onRequest({ request, env }) {
  const who = await identity(request, env);
  if (!who) return json({ error: 'Sign in through Cloudflare Access first.' }, 401);
  const url = new URL(request.url);
  if (request.method === 'GET') {
    const snapshot = url.searchParams.get('snapshot') || '';
    if (!SNAPSHOT.test(snapshot)) return json({ error: 'snapshot is required' }, 400);
    const { results } = await env.DB.prepare('SELECT * FROM comments WHERE snapshot = ? ORDER BY id LIMIT 500').bind(snapshot).all();
    return json({ me: who, comments: results.map(clean) });
  }
  if (request.method === 'POST') {
    let data;
    try { data = await request.json(); } catch { return json({ error: 'JSON body expected' }, 400); }
    const snapshot = String(data.snapshot || '');
    const body = String(data.body || '').trim();
    const node = data.node_id == null ? null : String(data.node_id);
    const point = Array.isArray(data.point) ? data.point.map(Number) : null;
    if (!SNAPSHOT.test(snapshot)) return json({ error: 'snapshot is required' }, 400);
    if (!body || body.length > MAX_BODY) return json({ error: `comment must be 1-${MAX_BODY} characters` }, 400);
    if (!!node === !!point) return json({ error: 'anchor the comment to a doc node or a model point, not both' }, 400);
    if (node && !NODE_ID.test(node)) return json({ error: 'bad node id' }, 400);
    if (point && (point.length !== 3 || point.some((v) => !Number.isFinite(v) || Math.abs(v) > 1e6))) return json({ error: 'bad point' }, 400);
    const row = await env.DB.prepare('INSERT INTO comments (snapshot, node_id, px, py, pz, body, author) VALUES (?, ?, ?, ?, ?, ?, ?) RETURNING *')
      .bind(snapshot, node, point?.[0] ?? null, point?.[1] ?? null, point?.[2] ?? null, body, who).first();
    return json({ comment: clean(row) }, 201);
  }
  if (request.method === 'DELETE') {   // you can remove your own comment
    const id = Number(url.searchParams.get('id'));
    const res = await env.DB.prepare('DELETE FROM comments WHERE id = ? AND author = ?').bind(id, who).run();
    return json({ deleted: res.meta.changes }, res.meta.changes ? 200 : 404);
  }
  return json({ error: 'method not allowed' }, 405);
}

// Chroma Push leaderboard API -> Cloudflare D1
// GET  /scores        -> { docs: [{ id, data }] }
// GET  /scores/:id    -> { id, data } or 404
// PUT  /scores/:id    -> stores that player's document

const MAX_ROWS = 5000;      // stops the table growing forever
const MAX_BODY = 4096;      // bytes per player document
const ID_RE = /^[a-f0-9]{24}$/;
const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;

const CORS = {
  'Access-Control-Allow-Origin': '*',   // change to your game's URL to lock it down
  'Access-Control-Allow-Methods': 'GET, PUT, OPTIONS',
  'Access-Control-Allow-Headers': 'Content-Type',
};
const json = (obj, status = 200) =>
  new Response(JSON.stringify(obj), { status, headers: { 'Content-Type': 'application/json', ...CORS } });

const isInt = v => typeof v === 'number' && Number.isInteger(v);

// Only keep the fields the game actually uses, so junk can't be stored.
function clean(d) {
  if (!d || typeof d !== 'object' || Array.isArray(d)) return null;
  const out = { name: String(d.name || '').slice(0, 10), t: Date.now() };
  if (d.classic && isInt(d.classic.score) && isInt(d.classic.levels)) {
    out.classic = { score: d.classic.score, levels: d.classic.levels, t: Date.now() };
  }
  if (d.days && typeof d.days === 'object' && !Array.isArray(d.days)) {
    out.days = {};
    for (const k of Object.keys(d.days).sort().reverse().slice(0, 30)) {
      const e = d.days[k];
      if (DATE_RE.test(k) && e && isInt(e.score) && isInt(e.moves) && isInt(e.left)) {
        out.days[k] = { score: e.score, moves: e.moves, left: e.left };
      }
    }
  }
  return out;
}

export default {
  async fetch(request, env) {
    if (request.method === 'OPTIONS') return new Response(null, { status: 204, headers: CORS });
    const url = new URL(request.url);
    const parts = url.pathname.split('/').filter(Boolean);
    if (parts[0] !== 'scores') return json({ error: 'not found' }, 404);

    try {
      // List everything
      if (parts.length === 1 && request.method === 'GET') {
        const { results } = await env.DB.prepare('SELECT id, data FROM scores LIMIT ?').bind(MAX_ROWS).all();
        return json({ docs: results.map(r => ({ id: r.id, data: JSON.parse(r.data) })) });
      }

      if (parts.length === 2 && ID_RE.test(parts[1])) {
        const id = parts[1];

        if (request.method === 'GET') {
          const row = await env.DB.prepare('SELECT data FROM scores WHERE id = ?').bind(id).first();
          return row ? json({ id, data: JSON.parse(row.data) }) : json({ error: 'not found' }, 404);
        }

        if (request.method === 'PUT') {
          const text = await request.text();
          if (text.length > MAX_BODY) return json({ error: 'too large' }, 413);
          let body; try { body = JSON.parse(text); } catch { return json({ error: 'bad json' }, 400); }
          const data = clean(body);
          if (!data) return json({ error: 'bad data' }, 400);

          const exists = await env.DB.prepare('SELECT 1 AS x FROM scores WHERE id = ?').bind(id).first();
          if (!exists) {
            const c = await env.DB.prepare('SELECT COUNT(*) AS n FROM scores').first();
            if (c.n >= MAX_ROWS) return json({ error: 'full' }, 507);
          }
          await env.DB.prepare(
            'INSERT INTO scores (id, data, updated) VALUES (?1, ?2, ?3) ' +
            'ON CONFLICT(id) DO UPDATE SET data = ?2, updated = ?3'
          ).bind(id, JSON.stringify(data), Date.now()).run();
          return json({ ok: true });
        }
      }
      return json({ error: 'not found' }, 404);
    } catch (e) {
      return json({ error: 'server error' }, 500);
    }
  },
};

import { collectPopularSnapshot, readPopularFeed } from './popular-snapshot.js';

// Independent, cookie-free per-page visit counter for itigre.com.
// This intentionally does not collect IP addresses or User-Agent values.
const ORIGINS = new Set(['https://itigre.com', 'https://www.itigre.com']);
const KEY = /^[0-9a-f]{32}$/;
const SESSION = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const DEFAULT_TOP_LIMIT = 50;
const MAX_TOP_LIMIT = 100;
const RETENTION_SECONDS = 7 * 86400;

function reply(body, status = 200, origin = '', cacheControl = 'no-store') {
  const headers = {
    'Content-Type': 'application/json; charset=utf-8',
    'Cache-Control': cacheControl,
    'X-Content-Type-Options': 'nosniff',
    'Vary': 'Origin',
  };
  if (ORIGINS.has(origin)) {
    headers['Access-Control-Allow-Origin'] = origin;
    headers['Access-Control-Allow-Methods'] = 'GET, POST, OPTIONS';
    headers['Access-Control-Allow-Headers'] = 'Content-Type';
  }
  return new Response(JSON.stringify(body), { status, headers });
}

export default {
  async fetch(request, env, ctx) {
    const url = new URL(request.url);
    const origin = request.headers.get('Origin') || '';
    if (url.pathname === '/v1/health' && request.method === 'GET') {
      try {
        const schema = await env.DB.prepare(
          "SELECT COUNT(*) AS tables FROM sqlite_master WHERE type = 'table' AND name IN ('page_counts', 'page_sessions')"
        ).first();
        const ok = schema?.tables === 2;
        return reply({ ok }, ok ? 200 : 503, origin);
      } catch {
        return reply({ ok: false }, 503, origin);
      }
    }

    if (url.pathname === '/v1/popular') {
      if (request.method !== 'GET') return reply({ error: 'method_not_allowed' }, 405, origin);
      if (url.search) return reply({ error: 'invalid_query' }, 400, origin);
      const cache = globalThis.caches?.default;
      const cacheKey = new Request(url.origin + '/v1/popular');
      const ttl = 'public, max-age=3600';
      try {
        // Cache a common representation; apply Origin-specific CORS only on return.
        let shared = cache ? await cache.match(cacheKey).catch(() => undefined) : null;
        if (!shared) {
          const json = await readPopularFeed(env.POPULAR_SNAPSHOTS);
          if (!json) return reply({ error: 'not_ready' }, 503, origin);
          shared = new Response(json, { headers: { 'Cache-Control': ttl, 'Content-Type': 'application/json; charset=utf-8' } });
          if (cache && ctx?.waitUntil) ctx.waitUntil(cache.put(cacheKey, shared.clone()).catch(() => {}));
        }
        return new Response(shared.body, { headers: reply({}, 200, origin, ttl).headers });
      } catch {
        return reply({ error: 'unavailable' }, 503, origin);
      }
    }

    if (url.pathname === '/v1/top') {
      if (request.method !== 'GET') return reply({ error: 'method_not_allowed' }, 405, origin);

      const requested = url.searchParams.getAll('limit');
      const raw = requested[0];
      if (requested.length > 1 || (raw !== undefined && (!/^\d+$/.test(raw) || Number(raw) === 0))) {
        return reply({ error: 'invalid_limit' }, 400, origin);
      }
      const limit = raw === undefined ? DEFAULT_TOP_LIMIT : Math.min(Number(raw), MAX_TOP_LIMIT);

      try {
        const { results } = await env.DB.prepare(
          'SELECT page_key, view_count, updated_at FROM page_counts ORDER BY view_count DESC LIMIT ?'
        ).bind(limit).all();
        const items = results
          .filter(row => typeof row.page_key === 'string' && KEY.test(row.page_key))
          .map(({ page_key, view_count, updated_at }) => ({ page_key, view_count, updated_at }));
        return reply({ generated_at: new Date().toISOString(), items }, 200, origin, 'public, max-age=3600');
      } catch {
        return reply({ error: 'unavailable' }, 503, origin);
      }
    }

    if (url.pathname !== '/v1/count') return reply({ error: 'not_found' }, 404, origin);

    if (request.method === 'OPTIONS') {
      if (!ORIGINS.has(origin)) return reply({ error: 'forbidden' }, 403);
      return new Response(null, {
        status: 204,
        headers: {
          'Access-Control-Allow-Origin': origin,
          'Access-Control-Allow-Methods': 'GET, POST, OPTIONS',
          'Access-Control-Allow-Headers': 'Content-Type',
          'Access-Control-Max-Age': '86400',
          'Vary': 'Origin',
        },
      });
    }

    if (request.method === 'GET') {
      const key = url.searchParams.get('key');
      if (!key || !KEY.test(key)) return reply({ error: 'invalid_key' }, 400, origin);
      try {
        const row = await env.DB.prepare(
          'SELECT view_count FROM page_counts WHERE page_key = ?'
        ).bind(key).first();
        return reply({ num: row?.view_count || 0 }, 200, origin);
      } catch {
        return reply({ error: 'unavailable' }, 503, origin);
      }
    }

    if (request.method !== 'POST') return reply({ error: 'method_not_allowed' }, 405, origin);
    // CORS is a browser guard, not authentication; counters remain approximate.
    if (!ORIGINS.has(origin)) return reply({ error: 'forbidden' }, 403);

    let data;
    try {
      const raw = await request.text();
      if (raw.length > 512) return reply({ error: 'invalid_body' }, 400, origin);
      data = JSON.parse(raw);
    } catch {
      return reply({ error: 'invalid_body' }, 400, origin);
    }

    const { pageKey, sessionId } = data || {};
    if (!KEY.test(pageKey || '') || !SESSION.test(sessionId || '')) {
      return reply({ error: 'invalid_body' }, 400, origin);
    }

    try {
      const now = Math.floor(Date.now() / 1000);
      // D1 executes the batch in one transaction. changes() refers to the
      // preceding session insert and is zero for an already counted session.
      const [, , , result] = await env.DB.batch([
        env.DB.prepare(
          'INSERT OR IGNORE INTO page_counts (page_key, view_count) VALUES (?, 0)'
        ).bind(pageKey),
        env.DB.prepare(
          'INSERT OR IGNORE INTO page_sessions (page_key, session_id, seen_at) VALUES (?, ?, ?)'
        ).bind(pageKey, sessionId, now),
        env.DB.prepare(
          'UPDATE page_counts SET view_count = view_count + 1, updated_at = CURRENT_TIMESTAMP WHERE page_key = ? AND changes() = 1'
        ).bind(pageKey),
        env.DB.prepare('SELECT view_count FROM page_counts WHERE page_key = ?').bind(pageKey),
      ]);
      const [row] = result.results;
      return reply({ num: row?.view_count || 0 }, 200, origin);
    } catch {
      return reply({ error: 'unavailable' }, 503, origin);
    }
  },

  async scheduled(_event, env) {
    // Keep old-session cleanup independent from snapshot publication failure.
    const snapshot = env.POPULAR_NATIVE_COLLECTION === 'enabled' ? collectPopularSnapshot(env).catch(() => {
      console.warn('popular_snapshot_not_published');
    }) : Promise.resolve();
    try {
      await env.DB.prepare(
        'DELETE FROM page_sessions WHERE seen_at < ?'
      ).bind(Math.floor(Date.now() / 1000) - RETENTION_SECONDS).run();
    } finally {
      await snapshot;
    }
  },
};

const DAY_MS = 86_400_000;
const TAIPEI_MS = 8 * 3_600_000;
const WINDOW_DAYS = 7;
const MAX_CAPTURE_DRIFT_MS = 15 * 60_000;
const MAX_PUBLIC_AGE_MS = 36 * 3_600_000;
const SNAPSHOT_TTL_SECONDS = 16 * 86400;
const MAX_PUBLIC_ITEMS = 50;
const PREFIX = 'popular:v1:snapshot:';
const PUBLIC_KEY = 'popular:v1:public';
const ARTICLE_INDEX = 'https://itigre.com/popular/article-key-index.json';
const MAX_INDEX_BYTES = 2_000_000;
const KEY = /^[0-9a-f]{32}$/;
const SNAPSHOT_SQL = 'SELECT COUNT(*) AS row_count, json_group_array(json_array(page_key,view_count,updated_at)) AS rows_json FROM page_counts';

export function dayAt(ms) {
  return new Date(ms + TAIPEI_MS).toISOString().slice(0, 10);
}

export function snapshotFrom(rows, count, capturedAt) {
  const now = Date.parse(capturedAt);
  if (!Number.isFinite(now) || !Number.isSafeInteger(count) || !Array.isArray(rows) || count < 1 || rows.length !== count) {
    throw new Error('incomplete_snapshot');
  }
  const seen = new Set();
  for (const row of rows) {
    if (!Array.isArray(row) || row.length !== 3 || typeof row[0] !== 'string' || !KEY.test(row[0])
       || !Number.isSafeInteger(row[1]) || row[1] < 0 || typeof row[2] !== 'string' || !row[2].length || seen.has(row[0])) {
      throw new Error('invalid_snapshot');
    }
    seen.add(row[0]);
  }
  return { version: 1, complete: true, day: dayAt(now), captured_at: capturedAt, row_count: count, rows };
}

export function verifyPopularSnapshot(snapshot) {
  if (snapshot?.version !== 1 || snapshot.complete !== true) throw new Error('incomplete_snapshot');
  const copy = snapshotFrom(snapshot.rows, snapshot.row_count, snapshot.captured_at);
  if (copy.day !== snapshot.day) throw new Error('wrong_snapshot_day');
  return copy;
}

function articleEntry(map, key) {
  if (!Object.hasOwn(map, key)) return null;
  const item = map[key];
  if (!Array.isArray(item) || item.length !== 2) return null;
  const [path, title] = item;
  if (typeof path !== 'string' || typeof title !== 'string' || !title.trim() || title.length > 1_024
     || path.length > 2048 || !path.startsWith('/') || path.startsWith('//') || !path.endsWith('/')
     || /[\\?#\u0000-\u001f\u007f]/u.test(path) || /%2f|%5c|%00/i.test(path)) return null;
  let decoded;
  try { decoded = decodeURIComponent(path); } catch { return null; }
  if (/[\\?#\u0000-\u001f\u007f]/u.test(decoded) || decoded.split('/').some(part => part === '.' || part === '..')
     || /^\/(?:admin|popular|search|pagefind|preview|drafts?)(?:\/|$)/i.test(decoded) || decoded === '/') return null;
  return [path, title];
}

function percentileRanks(counts, totalCount) {
  if (totalCount <= 1) return new Map(counts.filter(n => n > 0).map(n => [n, 100]));
  const freq = new Map();
  for (const n of counts) if (n > 0) freq.set(n, (freq.get(n) || 0) + 1);
  const positives = [...freq.values()].reduce((a, b) => a + b, 0);
  let below = totalCount - positives;
  for (const n of [...freq.keys()].sort((a, b) => a - b)) {
    const tied = freq.get(n);
    freq.set(n, 100 * (below + (tied - 1) / 2) / (totalCount - 1));
    below += tied;
  }
  return freq;
}

export function buildPopularFeed(current, baseline, coveredDays, index) {
  current = verifyPopularSnapshot(current);
  if (!index || typeof index !== 'object' || Array.isArray(index)) throw new Error('invalid_article_index');
  let eligibleCount = 0;
  for (const k in index) if (KEY.test(k) && articleEntry(index, k)) eligibleCount++;
  if (!eligibleCount) throw new Error('empty_article_index');
  const currentAt = Date.parse(current.captured_at);
  const requiredDays = Array.from({ length: WINDOW_DAYS }, (_, i) => dayAt(currentAt - (i + 1) * DAY_MS));
  let baselineMap = null;
  let baselineAt = null;
  if (baseline && requiredDays.every(d => coveredDays.has(d))) {
    try {
      baseline = verifyPopularSnapshot(baseline);
      const elapsed = currentAt - Date.parse(baseline.captured_at);
      if (baseline.day === requiredDays.at(-1) && elapsed >= WINDOW_DAYS * DAY_MS
        && elapsed - WINDOW_DAYS * DAY_MS <= MAX_CAPTURE_DRIFT_MS) {
        baselineMap = new Map(baseline.rows.map(([key, count]) => [key, count]));
        baselineAt = baseline.captured_at;
      }
    } catch { /* malformed historical snapshot cannot activate the hybrid view */ }
  }

  const entries = [];
  for (const [page_key, view_count, updated_at] of current.rows) {
    const publicEntry = articleEntry(index, page_key);
    if (!publicEntry) continue;
    const [path, title] = publicEntry;
    if (view_count > 0) entries.push({ page_key, path, title, view_count, updated_at });
    if (baselineMap) {
      const previous = baselineMap.get(page_key) ?? 0;
      if (view_count < previous) baselineAt = null;
      else if (view_count > 0) entries.at(-1).views_7d = view_count - previous;
      baselineMap.delete(page_key);
    }
  }
  if (!entries.length) throw new Error('no_matching_articles');
  // Also reject a previously nonzero, still-eligible row that disappeared altogether.
  if (baselineAt && [...baselineMap].some(([key, count]) => count > 0 && articleEntry(index, key))) baselineAt = null;
  const tieByKey = (a, b) => a.page_key < b.page_key ? -1 : a.page_key > b.page_key ? 1 : 0;
  if (!baselineAt) {
    for (const item of entries) delete item.views_7d;
    entries.sort((a, b) => b.view_count - a.view_count || tieByKey(a, b));
    return { mode: 'cumulative', generated_at: current.captured_at, items: entries.slice(0, MAX_PUBLIC_ITEMS) };
  }
  const sample = Math.max(eligibleCount, entries.length);
  const totalRanks = percentileRanks(entries.map(x => x.view_count), sample);
  const weekRanks = percentileRanks(entries.map(x => x.views_7d), sample);
  for (const x of entries) {
    x.score = Math.round(100 * (0.6 * (weekRanks.get(x.views_7d) ?? 0) + 0.4 * totalRanks.get(x.view_count))) / 100;
  }
  entries.sort((a, b) => b.score - a.score || b.views_7d - a.views_7d || b.view_count - a.view_count || tieByKey(a, b));
  return { mode: 'hybrid_7d', generated_at: current.captured_at, baseline_at: baselineAt, items: entries.slice(0, MAX_PUBLIC_ITEMS) };
}

// No HTTP entry point calls D1 here. Enabling the optional namespace binding activates
// collection on the existing scheduled trigger (one complete SELECT per new Taipei date).
export async function collectPopularSnapshot(env, now = Date.now(), fetchIndex = fetch) {
  const kv = env.POPULAR_SNAPSHOTS;
  if (!kv) return;
  const day = dayAt(now);
  let current = await kv.get(PREFIX + day, 'json');
  if (!current) {
    const capturedAt = new Date(now).toISOString();
    const result = await env.DB.prepare(SNAPSHOT_SQL).first();
    current = snapshotFrom(JSON.parse(result.rows_json), result.row_count, capturedAt);
    await kv.put(PREFIX + day, JSON.stringify(current), { expirationTtl: SNAPSHOT_TTL_SECONDS });
  }
  const [history, response] = await Promise.all([kv.list({ prefix: PREFIX, limit: 20 }), fetchIndex(ARTICLE_INDEX, { redirect: 'error' })]);
  if (!history.list_complete || !response.ok) throw new Error('popular_index_or_history_unavailable');
  const knownSize = Number(response.headers.get('Content-Length'));
  if (knownSize > MAX_INDEX_BYTES) throw new Error('article_index_too_large');
  const body = await response.text();
  if (body.length > MAX_INDEX_BYTES) throw new Error('article_index_too_large');
  const index = JSON.parse(body);
  const priorDay = dayAt(now - WINDOW_DAYS * DAY_MS);
  const days = new Set(history.keys.map(x => x.name.slice(PREFIX.length)));
  const baseline = days.has(priorDay) ? await kv.get(PREFIX + priorDay, 'json') : null;
  const feed = buildPopularFeed(current, baseline, days, index);
  await kv.put(PUBLIC_KEY, JSON.stringify(feed));
}

export async function readPopularFeed(kv, now = Date.now()) {
  const text = kv ? await kv.get(PUBLIC_KEY, { cacheTtl: 300 }) : null;
  if (!text) return null;
  const data = JSON.parse(text);
  const dated = Date.parse(data.generated_at);
  if (!Number.isFinite(dated) || dated > now + MAX_CAPTURE_DRIFT_MS || now - dated > MAX_PUBLIC_AGE_MS
     || !['cumulative', 'hybrid_7d'].includes(data.mode) || !Array.isArray(data.items) || !data.items.length
     || data.items.length > MAX_PUBLIC_ITEMS) return null;
  const hybrid = data.mode === 'hybrid_7d';
  const elapsed = dated - Date.parse(data.baseline_at);
  if (hybrid && (!Number.isFinite(elapsed) || elapsed < WINDOW_DAYS * DAY_MS
    || elapsed - WINDOW_DAYS * DAY_MS > MAX_CAPTURE_DRIFT_MS)) return null;
  const items = [];
  for (const item of data.items) {
    if (typeof item?.page_key !== 'string' || !KEY.test(item.page_key)
       || !Number.isSafeInteger(item.view_count) || item.view_count < 1 || typeof item.updated_at !== 'string'
       || !articleEntry({[item.page_key]: [item.path, item.title]}, item.page_key)) return null;
    const {page_key, view_count, updated_at, path, title} = item;
    const out = {page_key, view_count, updated_at, path, title};
    if (hybrid) {
      if (!Number.isSafeInteger(item.views_7d) || item.views_7d < 0 || item.views_7d > view_count
        || !Number.isFinite(item.score) || item.score < 0 || item.score > 100) return null;
      Object.assign(out, {views_7d: item.views_7d, score: item.score});
    }
    items.push(out);
  }
  return JSON.stringify({mode: data.mode, generated_at: data.generated_at, ...(hybrid ? {baseline_at: data.baseline_at} : {}), items});
}

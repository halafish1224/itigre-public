import test from 'node:test';
import assert from 'node:assert/strict';
import worker from '../src/index.js';
import { snapshotFrom, buildPopularFeed, collectPopularSnapshot } from '../src/popular-snapshot.js';

const key = n => n.toString(16).padStart(32, '0');
const D = 86_400_000;
const t0 = Date.parse('2026-12-07T02:50:12.190Z');
const t7 = Date.parse('2026-12-14T03:00:10.000Z');
const days = new Set(Array.from({length: 7}, (_, i) => '2026-12-' + String(7 + i).padStart(2, '0')));
const row = (n, count) => [key(n), count, '2026-12-14 03:00:00'];
const snap = (at, rows) => snapshotFrom(rows, rows.length, new Date(at).toISOString());
const index = {
  [key(1)]: ['/post/existing/', '舊文'],
  [key(2)]: ['/post/growing/', '新熱門文'],
  [key(3)]: ['/post/steady/', '穩定文'],
  [key(4)]: ['/admin/settings/', 'Never publish'],
  [key(5)]: ['//outside.invalid/post/', 'Never publish'],
};

test('hybrid weights weekly movement 60/40; no raw nonarticle keys in feed', () => {
  const current = snap(t7, [row(1, 200), row(2, 12), row(3, 45), row(4, 9999), row(5, 9998), row(6, 9997)]);
  const past = snap(t0, [row(1, 200), row(3, 40), row(4, 4)]);
  const feed = buildPopularFeed(current, past, days, index);
  assert.equal(feed.mode, 'hybrid_7d');
  assert.equal(feed.baseline_at, past.captured_at);
  assert.deepEqual(feed.items.map(x => [x.page_key, x.views_7d]), [[key(2), 12], [key(3), 5], [key(1), 0]]);
  assert.equal(feed.items.at(-1).score, 40);
  assert.equal(feed.items[0].path, '/post/growing/');
});

test('missing precise baseline/day or incomplete snapshot cannot activate weekly score', () => {
  const past = snap(t0, [row(1, 10)]);
  const current = snap(t7, [row(1, 15)]);
  const gap = new Set(days);
  gap.delete('2026-12-10');
  for (const [c, b, d] of [[current, null, days], [current, past, gap],
    [current, {...past, row_count: 999}, days], [snap(t0 + 7*D - 1, current.rows), past, days],
    [snap(t0 + 7*D + 16*60_000, current.rows), past, days]]) {
    const result = buildPopularFeed(c, b, d, index);
    assert.equal(result.mode, 'cumulative');
    assert.equal(result.baseline_at, undefined);
    assert.equal(result.items[0].views_7d, undefined);
  }
  assert.throws(() => buildPopularFeed({...current, complete: false}, past, days, index), /incomplete_snapshot/);
});

test('known resets or disappearing eligible totals fall back rather than fake growth', () => {
  const past = snap(t0, [row(1, 20), row(2, 10)]);
  for (const latest of [[row(1, 19), row(2, 30)], [row(2, 30)]]) {
    const feed = buildPopularFeed(snap(t7, latest), past, days, index);
    assert.equal(feed.mode, 'cumulative');
    assert.equal(feed.items[0].views_7d, undefined);
  }
});

test('ties use equal component scores and deterministic page-key tie break', () => {
  const current = snap(t7, [row(2, 11), row(1, 11), row(3, 0)]);
  const past = snap(t0, [row(1, 2), row(2, 2), row(3, 0)]);
  const feed = buildPopularFeed(current, past, days, index);
  assert.deepEqual(feed.items.map(x => x.page_key), [key(1), key(2)]);
  assert.equal(feed.items[0].score, feed.items[1].score);
});

test('duplicate, short or invalid observations cannot be stored', () => {
  assert.throws(() => snapshotFrom([row(1, 3)], 2, new Date(t0).toISOString()), /incomplete_snapshot/);
  assert.throws(() => snap(t0, [row(1, 1), row(1, 3)]), /invalid_snapshot/);
  assert.throws(() => snap(t0, [row(1, -1)]), /invalid_snapshot/);
});

test('eligible population precedes limit and max 50 rows are published', () => {
  const rows = Array.from({ length: 80 }, (_, i) => row(i + 100, i + 1));
  const map = Object.fromEntries(rows.map(([k]) => [k, ['/post/' + k + '/', 'Article']]));
  const feed = buildPopularFeed(snap(t7, rows), null, new Set(), map);
  assert.equal(feed.items.length, 50);
  assert.equal(feed.items[0].view_count, 80);
  assert.equal(feed.items.at(-1).view_count, 31);
});

test('collector reads D1 once per day, keeps complete private data separate from top feed', async () => {
  const values = new Map();
  let scans = 0;
  const env = {
    DB: { prepare(sql) { assert.match(sql, /^SELECT COUNT\(\*\)/); scans++;
      return { first: async () => ({ row_count: 2, rows_json: JSON.stringify([row(1, 30), row(650, 999)]) }) }; } },
    POPULAR_SNAPSHOTS: {
      async get(k, type) { return type === 'json' ? JSON.parse(values.get(k) || 'null') : values.get(k); },
      async put(k, value) { values.set(k, value); },
      async list({ prefix }) { return { list_complete: true, keys: [...values.keys()].filter(k => k.startsWith(prefix)).map(name => ({ name })) }; },
    },
  };
  const fetcher = async url => { assert.equal(url, 'https://itigre.com/popular/article-key-index.json'); return Response.json(index); };
  await collectPopularSnapshot(env, t7, fetcher);
  const previous = values.get('popular:v1:public');
  assert.equal(JSON.parse(previous).items.length, 1);
  assert.equal(JSON.parse(values.get('popular:v1:snapshot:2026-12-14')).row_count, 2);
  await assert.rejects(collectPopularSnapshot(env, t7, async () => new Response('', {status: 404})), /history_unavailable/);
  assert.equal(values.get('popular:v1:public'), previous);
  await collectPopularSnapshot(env, t7 + 1000, fetcher);
  assert.equal(scans, 1);
});

test('public HTTP uses only published KV feed and never touches D1', async () => {
  const output = JSON.stringify({ mode: 'cumulative', generated_at: new Date().toISOString(), items: [{page_key:key(1),view_count:3,updated_at:new Date().toISOString(),path:'/post/existing/',title:'舊文',private_data:'must not leak'}] });
  const env = { DB: { prepare() { throw new Error('unexpected D1 query'); } },
    POPULAR_SNAPSHOTS: { async get(key) { assert.equal(key, 'popular:v1:public'); return output; } } };
  const url = 'https://example.workers.dev/v1/popular';
  const ok = await worker.fetch(new Request(url, { headers: { Origin: 'https://itigre.com' } }), env);
  assert.equal(ok.status, 200);
  assert.equal((await ok.json()).items[0].private_data, undefined);
  assert.equal(ok.headers.get('Access-Control-Allow-Origin'), 'https://itigre.com');
  assert.equal(ok.headers.get('Cache-Control'), 'public, max-age=3600');
  const outside = await worker.fetch(new Request(url, { headers: { Origin: 'https://not-itigre.invalid' } }), env);
  assert.equal(outside.headers.get('Access-Control-Allow-Origin'), null);
  const absent = await worker.fetch(new Request(url), {});
  assert.equal(absent.status, 503);
  assert.equal(absent.headers.get('Cache-Control'), 'no-store');
  assert.equal((await worker.fetch(new Request(url, { method: 'POST' }), env)).status, 405);
});

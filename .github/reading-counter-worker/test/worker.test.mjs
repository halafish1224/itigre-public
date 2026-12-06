import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import worker from '../src/index.js';
import { addReadingCounter } from '../../scripts/inject-reading-counter.mjs';

const migration = readFileSync(new URL('../migrations/0001_initial.sql', import.meta.url), 'utf8');

class MemoryD1 {
  constructor() {
    this.sqlite = new DatabaseSync(':memory:');
    this.sqlite.exec(migration);
  }

  prepare(sql) {
    const statement = this.sqlite.prepare(sql);
    const bind = (...params) => ({
      first: () => statement.get(...params),
      run: () => statement.run(...params),
      all: () => ({ results: statement.all(...params) }),
      reads: statement.columns().length > 0,
    });
    return { first: () => bind().first(), bind };
  }

  async batch(statements) {
    this.sqlite.exec('BEGIN');
    try {
      const results = statements.map(statement => {
        if (statement.reads) return statement.all();
        statement.run();
        return { results: [] };
      });
      this.sqlite.exec('COMMIT');
      return results;
    } catch (error) {
      this.sqlite.exec('ROLLBACK');
      throw error;
    }
  }
}

const pageKey = '0123456789abcdef0123456789abcdef';
const sessionA = '00000000-0000-4000-8000-000000000001';
const sessionB = '00000000-0000-4000-8000-000000000002';
function makePost(sessionId, origin = 'https://itigre.com', key = pageKey) {
  return new Request('https://counter.example/v1/count', {
    method: 'POST',
    headers: { Origin: origin, 'Content-Type': 'text/plain' },
    body: JSON.stringify({ pageKey: key, sessionId }),
  });
}
async function count(response) {
  assert.equal(response.status, 200);
  return (await response.json()).num;
}

test('one visit per session, independent sessions increment', async () => {
  const env = { DB: new MemoryD1() };
  assert.equal(await count(await worker.fetch(makePost(sessionA), env)), 1);
  assert.equal(await count(await worker.fetch(makePost(sessionA), env)), 1);
  assert.equal(await count(await worker.fetch(makePost(sessionB), env)), 2);
  const response = await worker.fetch(new Request('https://counter.example/v1/count?key=' + pageKey), env);
  assert.equal(await count(response), 2);
});

test('separate pages use independent counters', async () => {
  const env = { DB: new MemoryD1() };
  const keyB = 'ffffffffffffffffffffffffffffffff';
  assert.equal(await count(await worker.fetch(makePost(sessionA), env)), 1);
  assert.equal(await count(await worker.fetch(makePost(sessionA, 'https://itigre.com', keyB), env)), 1);
});

test('invalid or foreign-origin POST is rejected', async () => {
  const env = { DB: new MemoryD1() };
  assert.equal((await worker.fetch(makePost(sessionA, 'https://untrusted.invalid'), env)).status, 403);
  assert.equal((await worker.fetch(makePost(sessionA, 'https://itigre.com', 'unsafe'), env)).status, 400);
  assert.equal((await worker.fetch(makePost('bad-session'), env)).status, 400);
  assert.equal(env.DB.sqlite.prepare('SELECT COUNT(*) AS n FROM page_counts').get().n, 0);
});

test('health checks schema and expired tokens can be cleaned', async () => {
  const env = { DB: new MemoryD1() };
  assert.equal((await worker.fetch(new Request('https://counter.example/v1/health'), env)).status, 200);
  await worker.fetch(makePost(sessionA), env);
  env.DB.sqlite.exec('UPDATE page_sessions SET seen_at = 1');
  await worker.scheduled({}, env);
  assert.equal(env.DB.sqlite.prepare('SELECT COUNT(*) AS n FROM page_sessions').get().n, 0);
  assert.equal(env.DB.sqlite.prepare('SELECT view_count FROM page_counts').get().view_count, 1);
  env.DB.sqlite.exec('DROP TABLE page_sessions');
  assert.equal((await worker.fetch(new Request('https://counter.example/v1/health'), env)).status, 503);
});

test('a failed increment rolls back the session and a concurrent retry counts once', async () => {
  const env = { DB: new MemoryD1() };
  env.DB.sqlite.exec(`
    CREATE TRIGGER reject_increment BEFORE UPDATE ON page_counts
    BEGIN SELECT RAISE(ABORT, 'temporary write failure'); END;
  `);
  assert.equal((await worker.fetch(makePost(sessionA), env)).status, 503);
  assert.equal(env.DB.sqlite.prepare('SELECT COUNT(*) AS n FROM page_sessions').get().n, 0);
  env.DB.sqlite.exec('DROP TRIGGER reject_increment');

  const retries = await Promise.all([
    worker.fetch(makePost(sessionA), env),
    worker.fetch(makePost(sessionA), env),
  ]);
  assert.deepEqual(await Promise.all(retries.map(count)), [1, 1]);
});

test('injector defaults to legacy but supports explicit opt-in', () => {
  const html = '<html><head></head><body>Story</body></html>';
  const fallback = addReadingCounter(html, 'https://count.getloli.com/record/@itigre-', '');
  assert.match(fallback, /data-reading-counter-endpoint="https:\/\/count.getloli.com\/record\/@itigre-"/);
  assert.doesNotMatch(fallback, /data-reading-counter-mode="d1"/);
  const upgraded = addReadingCounter(html, 'https://count.getloli.com/record/@itigre-', 'https://counter.example/v1/count');
  assert.match(upgraded, /data-reading-counter-mode="d1"/);
  assert.match(upgraded, /data-reading-counter-endpoint="https:\/\/counter.example\/v1\/count"/);
  assert.equal(addReadingCounter(upgraded, '', ''), upgraded);
});

const topURL = 'https://counter.example/v1/top';

test('top returns sorted public aggregates, using the default limit and one-hour cache header', async () => {
  const db = new MemoryD1();
  const insert = db.sqlite.prepare('INSERT INTO page_counts (page_key, view_count) VALUES (?, ?)');
  for (let count = 0; count < 110; count++) insert.run(count.toString(16).padStart(32, '0'), count);
  // Historical/manual data outside the permitted public hash shape is never returned.
  insert.run('not-a-public-page-hash', 200);
  db.sqlite.prepare('INSERT INTO page_sessions (page_key, session_id, seen_at) VALUES (?, ?, ?)')
    .run('0'.repeat(32), sessionA, 1);

  const response = await worker.fetch(new Request(topURL, { headers: { Origin: 'https://itigre.com' } }), { DB: db });
  assert.equal(response.status, 200);
  assert.equal(response.headers.get('Content-Type'), 'application/json; charset=utf-8');
  assert.equal(response.headers.get('Cache-Control'), 'public, max-age=3600');
  assert.equal(response.headers.get('X-Content-Type-Options'), 'nosniff');
  assert.equal(response.headers.get('Vary'), 'Origin');
  assert.equal(response.headers.get('Access-Control-Allow-Origin'), 'https://itigre.com');
  assert.equal(response.headers.get('Set-Cookie'), null);
  const data = await response.json();
  assert.deepEqual(Object.keys(data), ['generated_at', 'items']);
  assert.equal(new Date(data.generated_at).toISOString(), data.generated_at);
  assert.equal(data.items.length, 49);
  assert.deepEqual(data.items.map(item => item.view_count), Array.from({ length: 49 }, (_, i) => 109 - i));
  assert.deepEqual(Object.keys(data.items[0]), ['page_key', 'view_count', 'updated_at']);
  assert.equal(JSON.stringify(data).includes(sessionA), false);
  assert.equal(db.sqlite.prepare('SELECT COUNT(*) AS n FROM page_counts').get().n, 111);
});

test('top honors positive limits, default 50, and caps at 100', async () => {
  const db = new MemoryD1();
  const insert = db.sqlite.prepare('INSERT INTO page_counts (page_key, view_count) VALUES (?, ?)');
  for (let count = 0; count < 110; count++) insert.run(count.toString(16).padStart(32, '0'), count);
  for (const [query, count] of [['', 50], ['?limit=1', 1], ['?limit=100', 100], ['?limit=101', 100], ['?limit=99999999999999999999999', 100]]) {
    const response = await worker.fetch(new Request(topURL + query), { DB: db });
    assert.equal(response.status, 200);
    assert.equal((await response.json()).items.length, count);
  }
});

test('top rejects invalid limits and write methods without querying D1', async () => {
  const unreachable = { DB: { prepare: () => assert.fail('unexpected query') } };
  for (const limit of ['', '0', '-1', '1.5', '1e2', '50x', '50;SELECT 1']) {
    const response = await worker.fetch(new Request(topURL + '?limit=' + encodeURIComponent(limit)), unreachable);
    assert.equal(response.status, 400);
    assert.equal(response.headers.get('Cache-Control'), 'no-store');
  }
  assert.equal((await worker.fetch(new Request(topURL + '?limit=1&limit=2'), unreachable)).status, 400);
  assert.equal((await worker.fetch(new Request(topURL, { method: 'POST' }), unreachable)).status, 405);
});

test('top database errors stay uncached and retain the existing CORS allowlist', async () => {
  const unavailable = { DB: { prepare: () => { throw new Error('do not expose D1 internals'); } } };
  const response = await worker.fetch(new Request(topURL, { headers: { Origin: 'https://untrusted.invalid' } }), unavailable);
  assert.equal(response.status, 503);
  assert.equal(response.headers.get('Cache-Control'), 'no-store');
  assert.equal(response.headers.get('Access-Control-Allow-Origin'), null);
  assert.deepEqual(await response.json(), { error: 'unavailable' });
});

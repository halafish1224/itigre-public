import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { snapshotFrom } from '../src/popular-snapshot.js';
import { articleIndexFromSitemap, buildLivePopularFeed } from '../scripts/public-article-index.mjs';

const site = 'https://itigre.com';
const old = '/post/123/example/';
const fresh = '/post/new/test/';
const hidden = '/post/new/draft/';
const key = p => createHash('sha256').update('itigre.com' + p.replace(/\/$/, ''), 'utf8').digest('hex').slice(0, 32);
const sitemap = (...entries) => '<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">' + entries.map(x => '<url><loc>' + x + '</loc></url>').join('') + '</urlset>';
const validPage = (path, title) => new Response('<head><link href="' + site + path + '" rel="canonical"><title>' + title + '</title></head>', { headers: { 'Content-Type': 'text/html' } });
const now = '2026-12-14T03:00:40.000Z';
const current = snapshotFrom([[key(old), 7, now], [key(fresh), 15, now], [key(hidden), 999, now]], 3, now);

test('canonical sitemap allowlist hashes eligible routes with deployed normalization only', () => {
  const map = articleIndexFromSitemap(sitemap(site + old, site + fresh, 'https://blog.tumblr.com/post/123/test/', site + '/admin/', site + '/post/123/test/amp/', site + '/post/new/not/?scope=test'));
  assert.deepEqual(Object.keys(map).sort(), [key(old), key(fresh)].sort());
  assert.throws(() => articleIndexFromSitemap('<html>surprise</html>'), /invalid_public_sitemap/);
});

test('fresh sitemap articles enter rank; noindex, redirects and external canonical are excluded', async () => {
  const sends = new Map();
  const feed = await buildLivePopularFeed(current, null, new Set(), async url => {
    sends.set(url, (sends.get(url) || 0) + 1);
    if (url.endsWith('/sitemap.xml')) return new Response(sitemap(site + old, site + fresh, site + hidden));
    if (url.endsWith(hidden)) return new Response('<head><meta name="robots" content="noindex"></head>', {headers: {'content-type': 'text/html'}});
    if (url.endsWith(fresh)) return validPage(fresh, '本日新文 &amp; 延伸');
    if (url.endsWith(old)) return validPage(old, '舊文');
    throw new Error('Unexpected fetch');
  });
  assert.equal(feed.mode, 'cumulative');
  assert.deepEqual(feed.items.map(x => [x.path,x.title]), [[fresh,'本日新文 & 延伸'],[old,'舊文']]);
  assert.equal(sends.size, 4);
  assert.ok([...sends.values()].every(x => x === 1));
});

test('sitemap finalist with no self-canonical is withheld; transient errors abort update', async () => {
  const feed = await buildLivePopularFeed(current, null, new Set(), async url => {
    if (url.endsWith('/sitemap.xml')) return new Response(sitemap(site + old, site + fresh));
    return validPage(old, '舊文');
  });
  assert.deepEqual(feed.items.map(x => x.path), [old]);
  await assert.rejects(buildLivePopularFeed(current, null, new Set(), async url => {
    if (url.endsWith('/sitemap.xml')) return new Response(sitemap(site + old, site + fresh));
    return new Response(null, {status: 503});
  }), /public_article_unavailable/);
});

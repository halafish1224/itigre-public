import { createHash } from 'node:crypto';
import { buildPopularFeed } from '../src/popular-snapshot.js';

const origin = 'https://itigre.com';
const sitemapURL = origin + '/sitemap.xml';
const ARTICLE = /^\/(?:(?:post\/(?:new|\d+)\/)|journal\/)[^/]+\/$/u;
const MAX_SITEMAP_BYTES = 1_500_000;
const MAX_HEAD_BYTES = 96_000;
const MAX_ARTICLE_CHECKS = 60;
const CHECK_BATCH = 5;

const entities = {amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' '};
function decode(text) {
  return text.replace(/&(#x[\da-f]+|#\d+|amp|lt|gt|quot|apos|nbsp);/gi, (raw, code) => {
    if (code[0] !== '#') return entities[code.toLowerCase()] ?? raw;
    const scalar = code[1].toLowerCase() === 'x' ? Number.parseInt(code.slice(2), 16) : Number.parseInt(code.slice(1), 10);
    return scalar > 0 && scalar <= 0x10ffff && !(scalar >= 0xd800 && scalar <= 0xdfff) ? String.fromCodePoint(scalar) : raw;
  });
}

function normalizedPath(input) {
  let text = input.replace(/\/index\.html$/i, '');
  try { text = decodeURIComponent(text); } catch { /* match deployed counter */ }
  return ('/' + text.split('/').filter(Boolean).join('/')).normalize('NFC');
}

export function articleIndexFromSitemap(bytes) {
  if (typeof bytes !== 'string' || !/<(?:[\w-]+:)?urlset[\s>]/i.test(bytes)) throw new Error('invalid_public_sitemap');
  const map = Object.create(null);
  for (const match of bytes.matchAll(/<(?:[\w-]+:)?loc\b[^>]*>\s*([^<]+?)\s*<\/(?:[\w-]+:)?loc>/gi)) {
    const raw = decode(match[1]);
    let url;
    try { url = new URL(raw); } catch { continue; }
    if (url.origin !== origin || url.username || url.password || url.search || url.hash || !ARTICLE.test(url.pathname)
       || /%2f|%5c|%00/i.test(url.pathname)) continue;
    const key = createHash('sha256').update('itigre.com' + normalizedPath(url.pathname), 'utf8').digest('hex').slice(0, 32);
    if (map[key] && map[key][0] !== url.pathname) throw new Error('ambiguous_canonical_path');
    map[key] = [url.pathname, '待驗證'];
  }
  if (!Object.keys(map).length) throw new Error('empty_public_sitemap');
  return map;
}
function attributes(markup) {
  const matches = markup.matchAll(/([\w:-]+)\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'=<>]+))/g);
  return Object.fromEntries(Array.from(matches, x => [x[1].toLowerCase(), decode(x[2] ?? x[3] ?? x[4])]));
}

function htmlTitle(head, checkedURL) {
  let canonicals = [];
  let ogTitle = '';
  for (const tag of head.matchAll(/<(link|meta)\s+(?:"[^"]*"|'[^']*'|[^'"<>])*>/gi)) {
    const a = attributes(tag[0]);
    if (tag[1].toLowerCase() === 'link' && a.rel?.toLowerCase().split(/\s+/).includes('canonical')) canonicals.push(a.href);
    if (tag[1].toLowerCase() === 'meta') {
      if (/^(?:robots|googlebot)$/i.test(a.name || '') && /\b(?:noindex|none)\b/i.test(a.content || '')) return null;
      if (a.property?.toLowerCase() === 'og:title') ogTitle = a.content || '';
    }
  }
  if (canonicals.length !== 1 || !canonicals[0]) return null;
  let canonical;
  try { canonical = new URL(canonicals[0], checkedURL); } catch { return null; }
  const expected = new URL(checkedURL);
  if (canonical.origin !== expected.origin || canonical.username || canonical.password || canonical.search || canonical.hash
    || !canonical.pathname.endsWith('/') || normalizedPath(canonical.pathname) !== normalizedPath(expected.pathname)) return null;
  return (ogTitle || decode(head.match(/<title\b[^>]*>([\s\S]*?)<\/title>/i)?.[1] || '')).replace(/\s+/g, ' ').trim().slice(0, 1024) || null;
}

async function readAtMost(response, limit, end = null) {
  if (!response.body) throw new Error('empty_response');
  const reader = response.body.getReader();
  const decoder = new TextDecoder();
  let bytes = 0;
  let decoded = '';
  try {
    while (true) {
      const {value,done} = await reader.read();
      if (done) return decoded + decoder.decode();
      bytes += value.byteLength;
      if (bytes > limit) throw new Error('response_too_large');
      decoded += decoder.decode(value, {stream: true});
      if (end?.test(decoded)) return decoded;
    }
  } finally { await reader.cancel().catch(() => {}); }
}
async function articleTitle(path, send) {
  const url = origin + path;
  const response = await send(url, {redirect: 'manual', signal: AbortSignal.timeout(12_000)});
  if ([301, 302, 307, 308, 404, 410].includes(response.status)) {
    await response.body?.cancel();
    return null;
  }
  if (!response.ok || !/^text\/html\b/i.test(response.headers.get('content-type') || '')) {
    await response.body?.cancel();
    throw new Error('public_article_unavailable');
  }
  if (/\b(?:noindex|none)\b/i.test(response.headers.get('x-robots-tag') || '')) {
    await response.body?.cancel();
    return null;
  }
  const head = await readAtMost(response, MAX_HEAD_BYTES, /<\/head>/i);
  return htmlTitle(head.split(/<\/head>/i, 1)[0].replace(/<!--[\s\S]*?-->/g, ''), url);
}

// Production sitemap includes new CMS pages independently of the optional build-time catalogue.
// The exact current top cohort is validated in bounded batches; unmapped or hidden data is never emitted.
export async function buildLivePopularFeed(current, baseline, coveredDays, send = fetch) {
  const response = await send(sitemapURL, {redirect: 'error', signal: AbortSignal.timeout(15_000)});
  if (!response.ok) throw new Error('public_sitemap_unavailable');
  const map = articleIndexFromSitemap(await readAtMost(response, MAX_SITEMAP_BYTES));
  const checked = new Set();
  let totalChecks = 0;
  while (true) {
    const feed = buildPopularFeed(current, baseline, coveredDays, map);
    const unknown = feed.items.filter(x => !checked.has(x.page_key));
    if (!unknown.length) return feed;
    if (totalChecks + unknown.length > MAX_ARTICLE_CHECKS) throw new Error('too_many_invalid_article_candidates');
    totalChecks += unknown.length;
    for (let i = 0; i < unknown.length; i += CHECK_BATCH) {
      await Promise.all(unknown.slice(i, i + CHECK_BATCH).map(async ({page_key, path}) => {
        const title = await articleTitle(path, send);
        if (title) {
          map[page_key] = [path, title];
          checked.add(page_key);
        } else delete map[page_key];
      }));
    }
  }
}

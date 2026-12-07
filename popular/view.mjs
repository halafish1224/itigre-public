const origin = 'https://itigre.com';
const supportedFeeds = new Set(['/popular/rankings.json', 'https://itigre-reading-counter.halafish.workers.dev/v1/popular']);
const sevenDays = 7 * 24 * 60 * 60 * 1000;
const formatNumber = new Intl.NumberFormat('zh-TW');
const formatTime = new Intl.DateTimeFormat('sv-SE', {
  timeZone: 'Asia/Taipei', year: 'numeric', month: '2-digit', day: '2-digit',
  hour: '2-digit', minute: '2-digit', hourCycle: 'h23'
});

export function popularArticleHref(input) {
  if (typeof input !== 'string' || !/^\/(?:post\/(?:new|\d+)\/[^/]+|journal\/[^/]+|tigers\/records)\/$/u.test(input)) return null;
  try {
    const clean = input.split('/').map(part => {
      const decoded = decodeURIComponent(part).normalize('NFC');
      if (decoded === '.' || decoded === '..' || /[\/\\?#\x00-\x1f\x7f]/u.test(decoded)) throw new Error('Unsafe path');
      return encodeURIComponent(decoded);
    }).join('/');
    const resolved = new URL(clean, origin);
    return resolved.origin === origin && resolved.pathname === clean ? clean : null;
  } catch { return null; }
}

export function readPopularSnapshot(feed, { minTime = -Infinity, now = Date.now() } = {}) {
  if (!feed || !['cumulative', 'hybrid_7d'].includes(feed.mode) || !Array.isArray(feed.items) ||
      !feed.items.length || feed.items.length > 50) return null;
  if (typeof feed.generated_at !== 'string') return null;
  const time = Date.parse(feed.generated_at);
  if (!Number.isFinite(time) || time < minTime || time > now + 5 * 60 * 1000) return null;
  const hybrid = feed.mode === 'hybrid_7d';
  const baseline = hybrid && typeof feed.baseline_at === 'string' ? Date.parse(feed.baseline_at) : NaN;
  if (hybrid && (!Number.isFinite(baseline) || time - baseline < sevenDays || time - baseline >= 8 * 24 * 60 * 60 * 1000)) return null;

  const rows = [];
  const seen = new Set();
  for (const row of feed.items) {
    const href = popularArticleHref(row?.path);
    const title = typeof row?.title === 'string' ? row.title.trim() : '';
    if (!href || !title || seen.has(href) || !Number.isSafeInteger(row.view_count) || row.view_count < 0) continue;
    if (hybrid && (!Number.isSafeInteger(row.views_7d) || row.views_7d < 0 ||
        !Number.isFinite(row.score) || row.score < 0 || row.score > 100)) continue;
    seen.add(href);
    rows.push({ href, title, views: row.view_count, week: row.views_7d, score: row.score });
  }
  if (!rows.length) return null;
  return { time, hybrid, rows };
}

export async function enhancePopularBoard(doc = document, request = fetch) {
  const board = doc.querySelector('[data-popular-board]');
  // Enable the versioned same-origin file or cached Worker route only after verification.
  const feed = board?.dataset.feed;
  if (!supportedFeeds.has(feed)) return false;
  try {
    const response = await request(feed, {
      credentials: 'omit', referrerPolicy: 'no-referrer', redirect: 'error',
      signal: AbortSignal.timeout(5000)
    });
    if (!response.ok || !/^application\/json\b/iu.test(response.headers.get('content-type') || '')) return false;
    const snapshot = readPopularSnapshot(await response.json(), { minTime: Date.parse(board.dataset.generatedAt) });
    if (!snapshot) return false;
    const list = doc.getElementById('popular-items');
    const mode = doc.getElementById('popular-mode');
    const description = doc.getElementById('popular-description');
    const stamp = doc.getElementById('popular-asof');
    if (!list || !mode || !description || !stamp) return false;
    const next = doc.createDocumentFragment();
    for (const row of snapshot.rows) {
      const item = doc.createElement('li');
      const link = doc.createElement('a');
      link.href = row.href;
      link.textContent = row.title;
      const count = doc.createElement('span');
      count.className = 'popular-count';
      count.textContent = snapshot.hybrid
        ? '近 7 天 ' + formatNumber.format(row.week) + ' 次 · 累積 ' + formatNumber.format(row.views) + ' 次瀏覽'
        : '累積 ' + formatNumber.format(row.views) + ' 次瀏覽';
      item.append(link, count);
      next.append(item);
    }
    mode.textContent = snapshot.hybrid ? '綜合熱門榜' : '累積人氣榜';
    description.textContent = snapshot.hybrid
      ? '近 7 天人氣占 60%，累積人氣占 40%，以完整快照每天更新。'
      : '依站內閱讀計數器的累積瀏覽數排序，不含首頁或分類頁。';
    stamp.dateTime = new Date(snapshot.time).toISOString();
    stamp.textContent = formatTime.format(snapshot.time).replaceAll('-', '/');
    list.replaceChildren(next);
    return true;
  } catch { return false; } // Keep the dated HTML snapshot readable offline or when the feed is unavailable.
}
if (typeof document !== 'undefined') void enhancePopularBoard();

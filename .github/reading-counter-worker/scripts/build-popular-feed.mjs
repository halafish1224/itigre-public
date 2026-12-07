#!/usr/bin/env node
import { readFile, writeFile, rename } from 'node:fs/promises';
import { resolve, dirname, basename } from 'node:path';
import { buildPopularFeed, verifyPopularSnapshot } from '../src/popular-snapshot.js';
import { buildLivePopularFeed } from './public-article-index.mjs';

const [snapshotDirectory, isoDay, articleIndexFile, outputFile, ...extra] = process.argv.slice(2);
if (!snapshotDirectory || !/^\d{4}-\d{2}-\d{2}$/.test(isoDay || '') || !articleIndexFile || !outputFile || extra.length) {
  console.error('Usage: node scripts/build-popular-feed.mjs <private-snapshot-dir> <Taipei-YYYY-MM-DD> <article-key-index.json|--live-sitemap> <output.json>');
  process.exit(2);
}
try {
  const anchor = Date.parse(isoDay + 'T00:00:00Z');
  if (!Number.isFinite(anchor) || new Date(anchor).toISOString().slice(0, 10) !== isoDay) throw new Error('invalid_day');
  const readJson = async file => JSON.parse(await readFile(file, 'utf8'));
  const days = Array.from({ length: 8 }, (_, n) => new Date(anchor - n * 86400000).toISOString().slice(0, 10));
  const history = new Map();
  for (const day of days) {
    let snapshot;
    try {
      snapshot = await readJson(resolve(snapshotDirectory, day + '.json'));
    } catch (error) {
      if (day === isoDay || error.code !== 'ENOENT') throw error;
      continue;
    }
    if (snapshot?.day !== day || snapshot?.version !== 1 || snapshot?.complete !== true) throw new Error('invalid_snapshot_day');
    history.set(day, verifyPopularSnapshot(snapshot));
  }
  const inputs = [history.get(isoDay), history.get(days.at(-1)), new Set(history.keys())];
  const feed = articleIndexFile === '--live-sitemap'
    ? await buildLivePopularFeed(...inputs)
    : buildPopularFeed(...inputs, await readJson(articleIndexFile));
  // Never replace a previously usable feed if building or writing this file fails.
  const target = resolve(outputFile);
  const temp = resolve(dirname(target), '.' + basename(target) + '.' + process.pid + '.tmp');
  await writeFile(temp, JSON.stringify(feed) + '\n', { flag: 'wx', mode: 0o644 });
  await rename(temp, target);
  console.log(JSON.stringify({ mode: feed.mode, generated_at: feed.generated_at, items: feed.items.length }));
} catch (error) {
  // Keep underlying snapshot data and filenames out of logs.
  console.error('Popular feed not generated:', error.code || (['invalid_snapshot_day', 'invalid_day'].includes(error.message) ? error.message : 'invalid_input_or_output'));
  process.exitCode = 1;
}

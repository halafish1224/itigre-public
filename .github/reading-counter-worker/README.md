# ITIGRE reading counter (Cloudflare Worker + D1)

GitHub Pages uses the production Cloudflare D1 counter by default. The owner approved starting a new count at cutover because the legacy service rejected the site's identifier and no historical values could be verified.

## Privacy and counting

- One counted visit per tab's `sessionStorage` ID per page while the Worker retains that ID.
- No cookies, IP addresses, user agents, or identifiable browser fingerprints are stored in D1.
- Counter values are approximate visits, **not unique people**, and can be manipulated by automated clients. The Origin check is not authentication.
- Anonymous visit IDs are deleted daily after seven days. Page totals stay indefinitely.
- The page URL is normalized and hashed (SHA-256, first 16 bytes) by the existing site script before sending the request. Different articles use different keys.
- The existing 6pt handwritten front-end and per-page accent-line placement are unchanged.

## Deploy: Cloudflare account owner action required

1. In the Cloudflare account that hosts the existing Workers, create a **new** D1 database named `itigre-reading-counter`. Do not modify the CMS authentication Worker.
2. Use Wrangler with Cloudflare authorization: `npx wrangler d1 create itigre-reading-counter` if it does not already exist. Record the returned database UUID.
3. In this directory, copy `wrangler.toml.example` to `wrangler.toml`, substitute the real D1 database UUID for `REPLACE_WITH_D1_DATABASE_ID` (never paste an API token in the repository).
4. Run `npx wrangler d1 migrations apply itigre-reading-counter --remote`.
5. Deploy with `npx wrangler deploy` from this directory, or connect this directory as a Worker project to Cloudflare Builds. Verify `https://<actual-worker-host>/v1/health` returns `{"ok":true}`.
6. If using a different verified Worker, set the GitHub Actions variable `ITIGRE_READING_COUNTER_D1_ENDPOINT` to its HTTPS `/v1/count` URL without a query or fragment.
7. Trigger the `Deploy ITIGRE to GitHub Pages` workflow. With no override, it injects the production D1 endpoint.
8. Confirm the number appears on the homepage and at least two articles, each has its own total, and refreshing within the same tab does not increase the count. Verify mobile layout.

### Rollback

Set the GitHub Actions repository variable `ITIGRE_READING_COUNTER_MODE` to `legacy` and rerun the GitHub Pages deployment to use the legacy transport. Keep the D1 database and its counts. To resume D1, clear the mode variable and rerun the workflow.

### Historical counts

The D1 database starts at zero unless previous values are *verified* and seeded. The page-key derivation is intentionally compatible with the current Moe Counter: SHA-256 of `itigre.com` + canonical path, first 16 bytes in hex. Verify each old value first; to seed a page, use a D1 upsert to set its `view_count`. **Do not assume historical counts automatically migrate**, and do not run both providers for the same view.

### Notes

- The deployment variable contains a public API URL, not a secret.
- If the database or network is unavailable, the script hides the number and leaves the article readable.
- Cloudflare D1 and Worker usage is subject to account-level limits and charges outside free quotas.

## Reader-facing popular articles (optional; D1 is read-only)

- The legacy `/v1/top` remains unchanged. `GET /v1/popular` reads only the **published** top-50 JSON from optional `POPULAR_SNAPSHOTS` KV, never D1. It uses the Workers Cache API for a common successful representation and returns CORS only to the existing iTigre allowlist. Unready/stale or malformed output is uncached and lets the site show its cumulative fallback.
- The public site's trusted build-time index at `https://itigre.com/popular/article-key-index.json` maps each canonical public article's reading-counter hash to `[path, title]`. The job fetches it once, before ranking, without redirects. Never use an article count or a raw D1 dump as an eligibility index. Index errors leave the last successful public result untouched.
- If enabled, the **existing** daily 03:00 UTC cron collects one aggregate D1 SELECT on a new Taipei date. It stores a complete private snapshot and a separate public-only result. Full snapshots expire in 16 days. The public endpoint will not return individual snapshots, arbitrary KV keys, or raw counter data outside the 50 eligible rows.
- Hybrid requires 8 complete daily observations (today, 7 days ago and every date in between) and an actual elapsed duration of 7 days to 7 days + 15 minutes. Incomplete histories, or a detected reset/missing previously counted eligible row, fall back to cumulative. A hash missing from a genuinely complete baseline may start at zero. Lifetime and 7-day counts are converted to 0–100 midrank percentiles across eligible articles; zero weekly reads score zero. Hybrid is `0.60 × weekly + 0.40 × lifetime`. Ties are stable.
- Native collection is **off** unless the KV binding is configured and `POPULAR_NATIVE_COLLECTION = "enabled"` is explicitly enabled. Configure only the KV binding for offline publishing; leave native collection off. If changing from an independent private collector, stop that writer before activating this binding; do not run both. Import only verified snapshots using date-key `popular:v1:snapshot:YYYY-MM-DD` and their original, not reconstructed, timestamps. Confirm the production allowlist and Worker CPU/billing before rollout (Free Workers have a 10 ms CPU budget; use the offline tool if native validation is over budget). No DNS, D1 migration or pricing-plan change is required by these code changes.
- If collecting independently, generate a public-only result with
  `node scripts/build-popular-feed.mjs <private-snapshot-dir> <Taipei-YYYY-MM-DD> <article-key-index.json|--live-sitemap> <output.json>`.
  The optional `--live-sitemap` mode includes new public CMS posts without waiting for an Astro rebuild: it uses current same-site article paths from the sitemap, then verifies the exact finalists are live HTTP 200, indexable and self-canonical and pulls their titles. It uses no additional D1 queries. Keep the source snapshots private. Verify mode and timestamp and publish only the output intentionally. Place it at `/popular/rankings.json` if using the reader's same-origin static delivery. Do not overwrite a live result with any full snapshot.
- Rollback: remove the optional namespace binding or revert this Worker release; keep old counter routes, D1 and private snapshots. The site can use its bundled cumulative fallback without hitting D1 per page view.

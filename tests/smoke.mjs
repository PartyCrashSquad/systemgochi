// Smoke test: serves the app locally, mocks a Mastodon API server, and walks
// through the main views. Run with: node tests/smoke.mjs  (needs Playwright)
import http from 'node:http';
import { readFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import path from 'node:path';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const { chromium } = require('playwright');

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const types = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css' };
const server = http.createServer(async (req, res) => {
  const file = path.join(root, req.url === '/' ? 'index.html' : req.url.split('?')[0]);
  try {
    res.writeHead(200, { 'Content-Type': types[path.extname(file)] || 'text/plain' });
    res.end(await readFile(file));
  } catch { res.writeHead(404); res.end(); }
});
await new Promise((r) => server.listen(0, r));
const base = `http://localhost:${server.address().port}/`;

const PIXEL = 'https://media.example.social/pixel.png';
const PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==', 'base64');
const account = (n, extra = {}) => ({
  id: String(n), username: `user${n}`, acct: `user${n}`, display_name: `User ${n} :blob:`,
  avatar: PIXEL, header: PIXEL, note: '<p>Hello, I post things.</p>', url: `https://example.social/@user${n}`,
  followers_count: 1200, following_count: 30, statuses_count: 999, created_at: '2022-01-01T00:00:00Z',
  emojis: [{ shortcode: 'blob', url: PIXEL }], fields: [{ name: 'Site', value: '<a href="https://x.y">x.y</a>', verified_at: '2023-01-01' }],
  ...extra,
});
const status = (n, extra = {}) => ({
  id: String(n), created_at: new Date(Date.now() - n * 60000).toISOString(),
  account: account(n % 3), content:
    `<p>Post ${n} with <a href="https://example.social/tags/cats" class="mention hashtag">#<span>cats</span></a> ` +
    `and <span class="h-card"><a href="https://example.social/@user1" class="u-url mention">@<span>user1</span></a></span>` +
    `<script>window.__pwned = 1</script><img src=x onerror="window.__pwned=1"></p>`,
  mentions: [{ id: '1', acct: 'user1', url: 'https://example.social/@user1', username: 'user1' }],
  tags: [{ name: 'cats', url: 'https://example.social/tags/cats' }], emojis: [],
  replies_count: 2, reblogs_count: 3, favourites_count: 4, url: `https://example.social/@user0/${n}`,
  media_attachments: [], spoiler_text: '', sensitive: false, ...extra,
});

const routes = {
  '/api/v1/timelines/public': (q) => {
    const start = q.get('max_id') ? Number(q.get('max_id')) + 1 : 1;
    if (start > 40) return [];
    return Array.from({ length: 20 }, (_, i) => status(start + i, i === 1 ? {
      spoiler_text: 'spoilers', sensitive: true,
      media_attachments: [{ id: 'm', type: 'image', url: PIXEL, preview_url: PIXEL, description: 'a cat' }],
    } : i === 2 ? { poll: { options: [{ title: 'Yes', votes_count: 3 }, { title: 'No', votes_count: 1 }], votes_count: 4, voters_count: 4, expired: true } } : {}));
  },
  '/api/v1/timelines/tag/cats': () => [status(100)],
  '/api/v1/trends/tags': () => [{ name: 'caturday', history: [{ uses: 5, accounts: 4 }, { uses: 2, accounts: 2 }, { uses: 9, accounts: 8 }] }],
  '/api/v1/trends/statuses': () => [status(7)],
  '/api/v1/trends/links': () => [],
  '/api/v1/accounts/lookup': () => account(1),
  '/api/v1/accounts/1/statuses': (q) => (q.get('pinned') ? [status(200)] : q.get('max_id') ? [] : [status(201), status(202)]),
  '/api/v1/statuses/5': () => status(5),
  '/api/v1/statuses/5/context': () => ({ ancestors: [status(4)], descendants: [status(6, { in_reply_to_id: '5' }), status(8, { in_reply_to_id: '6' })] }),
  '/api/v2/search': () => ({ accounts: [account(2)], hashtags: [{ name: 'cats' }], statuses: [] }),
  '/api/v2/instance': () => ({ title: 'Example Social', domain: 'example.social', version: '4.3.0', description: 'A test server', usage: { users: { active_month: 4321 } }, rules: [{ id: '1', text: 'Be nice' }], languages: ['en'] }),
  '/api/v1/directory': () => [account(1)],
};

const browser = await chromium.launch();
const page = await browser.newPage();
const errors = [];
page.on('pageerror', (e) => errors.push(e.message));
await page.route('https://**/*', async (r) => {
  const url = new URL(r.request().url());
  if (url.host === 'media.example.social') return r.fulfill({ status: 200, contentType: 'image/png', body: PNG });
  if (url.host === 'locked.social') return r.fulfill({ status: 422, contentType: 'application/json', body: '{"error":"This method requires an authenticated user"}' });
  const fn = routes[url.pathname];
  if (!fn) return r.fulfill({ status: 404, contentType: 'application/json', body: '{"error":"Record not found"}' });
  return r.fulfill({ status: 200, contentType: 'application/json', headers: { 'Access-Control-Allow-Origin': '*' }, body: JSON.stringify(fn(url.searchParams)) });
});

let failures = 0;
const check = (cond, label) => { console.log(`${cond ? 'ok  ' : 'FAIL'} ${label}`); if (!cond) failures++; };

await page.goto(base);
check(await page.locator('.server-card').count() >= 8, 'home lists servers');
await page.fill('.go-form input', 'https://Example.Social/');
await page.press('.go-form input', 'Enter');
await page.waitForSelector('.status');
check(page.url().endsWith('#/example.social/local'), 'URL input navigates to local timeline');
check(await page.locator('.status').count() === 20, 'first page has 20 posts');
check(await page.locator('.tabs a.active').textContent() === 'Local', 'local tab is active');
check(!(await page.evaluate(() => window.__pwned)), 'remote HTML is sanitised (no script/onerror ran)');
check(await page.locator('.content script, .content img:not(.emoji)').count() === 0, 'no script or stray img in content');
check(await page.locator('.content a[href="#/example.social/tags/cats"]').count() > 0, 'hashtag links stay in-app');
check(await page.locator('.content a[href="#/example.social/@user1@example.social"]').count() > 0, 'mention links stay in-app');
check(await page.locator('.cw-toggle').first().textContent() === 'Show more', 'content warning collapsed');
await page.locator('.cw-toggle').first().click();
check(await page.locator('.sensitive-cover').count() === 1, 'sensitive media covered');
await page.locator('.sensitive-cover').click();
await page.locator('.media img').first().click();
check(await page.locator('#lightbox').isVisible(), 'lightbox opens');
await page.keyboard.press('Escape');
check(await page.locator('.poll-option').count() === 2, 'poll rendered');
await page.locator('.load-more').scrollIntoViewIfNeeded();
await page.waitForFunction(() => document.querySelectorAll('.status').length === 40);
check(true, 'infinite scroll loads page 2');
await page.locator('.load-more').scrollIntoViewIfNeeded();
await page.waitForSelector('text=You\'ve reached the end.');
check(true, 'end of feed shown');
await page.screenshot({ path: process.env.SHOT_DIR ? `${process.env.SHOT_DIR}/timeline.png` : '/dev/null' });

await page.goto(base + '#/example.social/tags/cats');
await page.waitForSelector('.status');
check(await page.locator('.page-title').textContent() === '#cats', 'tag view');

await page.goto(base + '#/example.social/trending/tags');
await page.waitForSelector('.tag-row');
check(await page.locator('.tag-row svg.spark').count() === 1, 'trending tags with sparkline');

await page.goto(base + '#/example.social/@user1@example.social');
await page.waitForSelector('.profile');
await page.waitForSelector('text=📌 Pinned');
check(await page.locator('.status').count() === 3, 'profile shows pinned + posts');
check(await page.locator('.fields .verified').count() === 1, 'verified profile field');
await page.screenshot({ path: process.env.SHOT_DIR ? `${process.env.SHOT_DIR}/profile.png` : '/dev/null' });

await page.goto(base + '#/example.social/statuses/5');
await page.waitForSelector('.status.focused');
const depths = await page.locator('.status').evaluateAll((els) => els.map((e) => e.style.getPropertyValue('--depth') || '0'));
check(JSON.stringify(depths) === '["0","0","1","2"]', `thread nesting ${JSON.stringify(depths)}`);

await page.fill('#search-input', 'cats people');
await page.press('#search-input', 'Enter');
await page.waitForSelector('.account-row');
check(await page.locator('.tag-row').count() === 1, 'search shows people and tags');

await page.goto(base + '#/example.social/about');
await page.waitForSelector('.about');
check((await page.locator('.about').textContent()).includes('Be nice'), 'about shows rules');

await page.goto(base + '#/locked.social/federated');
await page.waitForSelector('.notice.error');
check((await page.locator('.notice.error').textContent()).includes('signed-in users'), 'auth-required server explained');

check(errors.length === 0, `no page errors ${errors.join('; ')}`);
await browser.close();
server.close();
process.exit(failures ? 1 : 0);

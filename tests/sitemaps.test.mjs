import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, writeFileSync, readFileSync, readdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { newsEntries, renderNewsSitemap, publishedTime, lastModifiedTime, toW3C } from '../src/lib/sitemaps.js';
import { indexNowKey, publishedArticleUrls, recentArticleUrls } from '../scripts/lib/indexnow.mjs';

const publicDir = fileURLToPath(new URL('../public/', import.meta.url));
const now = new Date('2026-12-31T12:00:00Z');
const article = (over = {}) => ({
  slug: 'a-story', title: 'A story', date: '2026-12-31', publishedAt: '2026-12-31T09:00:00Z', ...over,
});

test('a story is dated from the commit that published it, and a bare date reads as midnight UTC', () => {
  assert.equal(toW3C(publishedTime(article())), '2026-12-31T09:00:00Z');
  assert.equal(toW3C(publishedTime({ date: '2026-11-02' })), '2026-11-02T00:00:00Z');
  assert.equal(publishedTime({}), null);
  assert.equal(toW3C(publishedTime({ date: 'not a date' })), '');
});

test('lastmod prefers an explicit update, then the publication instant', () => {
  assert.equal(toW3C(lastModifiedTime(article({ updated: '2026-12-31' }))), '2026-12-31T00:00:00Z');
  assert.equal(toW3C(lastModifiedTime(article())), '2026-12-31T09:00:00Z');
});

test('the news sitemap carries only the last 48 hours, newest first, capped', () => {
  const entries = newsEntries([
    article({ slug: 'older', publishedAt: '2026-12-29T10:00:00Z' }),
    article({ slug: 'newest', publishedAt: '2026-12-31T11:00:00Z' }),
    article({ slug: 'middle', publishedAt: '2026-12-30T08:00:00Z' }),
    article({ slug: 'stale', publishedAt: '2026-12-20T08:00:00Z' }),
  ], { now });
  assert.deepEqual(entries.map((e) => e.loc), ['/article/newest', '/article/middle']);
  assert.deepEqual(entries[0], { loc: '/article/newest', publicationDate: '2026-12-31T11:00:00Z', title: 'A story' });
  assert.equal(newsEntries([article({ slug: 'a' }), article({ slug: 'b', publishedAt: '2026-12-31T10:00:00Z' })], { now, limit: 1 }).length, 1);
});

test('the news sitemap document has the fields Google requires and escapes the title', () => {
  const xml = renderNewsSitemap('https://www.nuvellum.news/', newsEntries([
    article({ slug: 'oil-and-gas', title: 'Oil & gas: "the deal" <signed>' }),
  ], { now }));
  assert.match(xml, /^<\?xml version="1.0" encoding="UTF-8"\?>/);
  assert.match(xml, /xmlns:news="http:\/\/www\.google\.com\/schemas\/sitemap-news\/0\.9"/);
  assert.match(xml, /<loc>https:\/\/www\.nuvellum\.news\/article\/oil-and-gas<\/loc>/);
  assert.match(xml, /<news:name>Nuvellum<\/news:name>/);
  assert.match(xml, /<news:language>en<\/news:language>/);
  assert.match(xml, /<news:publication_date>2026-12-31T09:00:00Z<\/news:publication_date>/);
  assert.match(xml, /<news:title>Oil &amp; gas: &quot;the deal&quot; &lt;signed&gt;<\/news:title>/);
  assert.doesNotMatch(xml, /<news:title>[^<]*<[a-z]/);
  assert.match(xml, /&amp; gas/);
});

test('robots.txt declares the news sitemap as well as the full archive', () => {
  const robots = readFileSync('src/pages/robots.txt.ts', 'utf8');
  assert.match(robots, /Sitemap: \$\{root\}\/sitemap\.xml/);
  assert.match(robots, /Sitemap: \$\{root\}\/news-sitemap\.xml/);
  const route = readFileSync('src/pages/news-sitemap.xml.ts', 'utf8');
  assert.match(route, /renderNewsSitemap\(root,newsEntries\(articles\)\)/);
});

test('the hosted IndexNow key file matches its own name', () => {
  const key = indexNowKey(publicDir);
  assert.match(key, /^[0-9a-f]{8,128}$/);
  assert.equal(readFileSync(join(publicDir, `${key}.txt`), 'utf8').trim(), key);
  assert.equal(readdirSync(publicDir).filter((name) => /^[0-9a-f]{8,128}\.txt$/.test(name)).length, 1);
  assert.throws(() => indexNowKey(join(publicDir, 'does-not-exist')), /No IndexNow key file/);
});

test('IndexNow submits the stories a push published, and nothing that is not live', () => {
  const dir = mkdtempSync(join(tmpdir(), 'nuvellum-indexnow-'));
  const write = (slug, status, publishedAt) => writeFileSync(join(dir, `${slug}.md`),
    `---\ntitle: "${slug}"\nstatus: "${status}"\npublishedAt: "${publishedAt}"\n---\n\nbody\n`);
  write('published-one', 'published', '2026-12-31T08:00:00Z');
  write('still-a-draft', 'draft', '2026-12-31T09:00:00Z');
  const files = [
    'src/content/articles/published-one.md',
    'src/content/articles/still-a-draft.md',
    'src/content/articles/deleted-since.md',
    'src/lib/sitemaps.js',
  ];
  assert.deepEqual(publishedArticleUrls(files, dir), ['/article/published-one']);
  assert.deepEqual(recentArticleUrls(dir, { now, hours: 48 }), ['/article/published-one']);
  assert.deepEqual(recentArticleUrls(dir, { now, hours: 1 }), []);
});

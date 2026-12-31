// Post-build checks on the files that actually deploy (dist/), not on source files.
// PR #46 passed its tests but never shipped because the tests read a file the build
// replaces; this script closes that gap. Run after `npm run build`.
import { readFileSync, readdirSync, existsSync } from 'node:fs';
import { join } from 'node:path';
import { root, articlesDir } from './lib/paths.mjs';
import { parseFrontmatter } from './lib/editorial.mjs';
import { COUNTRIES, countrySlug } from '../src/lib/countries.js';
import { selectHome, loadPublished } from './lib/home-selection.mjs';
import { decodePng } from './lib/app-icons.mjs';

const dist = join(root, 'dist');
const site = (process.env.SITE_URL || 'https://nuvellum.vercel.app').replace(/\/$/, '');
const sitePattern = site.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
const errors = [];
const read = (p) => readFileSync(join(dist, p), 'utf8');
if (!existsSync(dist)) { console.error('dist/ is missing; run npm run build first.'); process.exit(1); }

// Homepage: editorial v6 must render from live published content and include the World Desk.
const home = read('index.html');
// Installable app: the homepage links the manifest, and every icon it lists ships complete at its stated size.
if (!home.includes('<link rel="manifest" href="/manifest.webmanifest">')) errors.push('index.html: web app manifest link missing');
if (!home.includes('<link rel="apple-touch-icon" href="/icons/nuvellum-apple-180.png"')) errors.push('index.html: Apple touch icon missing');
try {
  const manifest = JSON.parse(read('manifest.webmanifest'));
  for (const i of manifest.icons || []) {
    const p = join(dist, i.src.split('?')[0].slice(1));
    if (!existsSync(p)) { errors.push(`manifest icon ${i.src} missing from dist`); continue; }
    try { const png = decodePng(readFileSync(p)); if (`${png.width}x${png.height}` !== i.sizes) errors.push(`manifest icon ${i.src} is ${png.width}x${png.height}, not ${i.sizes}`); }
    catch (e) { errors.push(`manifest icon ${i.src} is broken: ${e.message}`); }
  }
  if (!(manifest.icons || []).some((i) => i.purpose === 'maskable')) errors.push('manifest: no maskable icon');
} catch (e) { errors.push(`manifest.webmanifest unreadable: ${e.message}`); }
if (!home.includes('data-home-version="nuvellum-editorial-home-v6"')) errors.push('index.html: editorial homepage v6 marker missing');
if (!home.includes('id="world-desk"')) errors.push('index.html: World Desk missing');
if (!home.includes('id="nuvellum-editorial-home-v6"')) errors.push('index.html: homepage interaction script missing');
if (!home.includes('/article/')) errors.push('index.html: live article routes missing');
// Text-led stories (manual or automated, no image) must not leave an image without a source.
if (/<img\b[^>]*\ssrc="(?:|undefined|null)"/.test(home)) errors.push('index.html: an image has an empty or undefined src');
// Every published story, whatever its origin, is eligible: the newest story of each origin among the four
// newest must be on the homepage (hero, the row under it, or Latest).
{
  const { articles } = selectHome(loadPublished(articlesDir));
  for (const origin of new Set(articles.slice(0, 4).map((a) => a.origin || 'legacy'))) {
    const newest = articles.find((a) => (a.origin || 'legacy') === origin);
    if (!home.includes(`/article/${newest.slug}"`)) errors.push(`index.html: newest ${origin} story (${newest.slug}) is not on the homepage`);
  }
}
if (!home.includes('id="brandZone"')) errors.push('index.html: interactive Nuvellum brand mark missing');
if (!home.includes('/headlines/n')) errors.push('index.html: headline-letter discovery links missing');
if (!home.includes('id="newsletter"')) errors.push('index.html: newsletter section missing');
if (!home.includes('class="footer-cols"')) errors.push('index.html: full footer navigation missing');
// Latest: filters exist, and at most five rows are ever rendered. Candidate sets must stay in
// inert <template>s; rendering them (PR #70) stretched both homepage columns.
for (const key of ['all', 'world', 'business', 'tech', 'culture', 'screen', 'sports']) {
  if (!home.includes(`data-latest-tab="${key}"`)) errors.push(`index.html: Latest filter "${key}" missing`);
}
const renderedLatestRows = (home.replace(/<template[\s\S]*?<\/template>/g, '').match(/class="latest-row(?: is-text)?"/g) || []).length;
if (renderedLatestRows !== 5) errors.push(`index.html: ${renderedLatestRows} Latest rows rendered outside templates (expected exactly 5)`);
if (!/\.latest-list\{--latest-slot:\d+px;display:grid;grid-template-rows:repeat\(5,var\(--latest-slot\)\)/.test(home)) errors.push('index.html: Latest list no longer reserves a fixed five-row height');
// Generic section art never stands in for a story: stories without an acceptable image are set text-led.
const GENERIC_ART_RE = /<img[^>]+src="(?:\/images\/[a-z-]+\.svg|\/uploads\/house\/[^"]*|\/generated\/(?!ai\/)[^"/]+\.svg)"/;
if (GENERIC_ART_RE.test(home)) errors.push('index.html: generic section art is rendered as a story image');
const popularBlock = home.slice(home.indexOf('id="popular-heading"'), home.indexOf('In Focus</h2>'));
if (/\b\d+(\.\d)?K\b/.test(popularBlock.replace(/<[^>]+>/g, ' '))) errors.push('index.html: view-count style metric in Popular Reads (no analytics are connected)');

for (const letter of ['n','u','v','e','l','m']) {
  const file = join('headlines', letter, 'index.html');
  if (!existsSync(join(dist, file))) errors.push(`${file}: missing headline archive route`);
}

if (!existsSync(join(dist, 'world-explorer', 'index.html'))) errors.push('world-explorer/index.html: missing interactive globe route');
else {
  const explorer = read(join('world-explorer', 'index.html'));
  if (!explorer.includes('id="globeCanvas"')) errors.push('world-explorer/index.html: globe canvas missing');
  if (!explorer.includes('world-explorer-data')) errors.push('world-explorer/index.html: country data payload missing');
}
if (!home.includes('href="/world-explorer"')) errors.push('index.html: World Desk CTA does not link to World Explorer');
for (const country of COUNTRIES) {
  const file = join('country', countrySlug(country.name), 'index.html');
  if (!existsSync(join(dist, file))) errors.push(`${file}: country desk route missing for ${country.name}`);
}

// Every published article page.
const published = readdirSync(articlesDir).filter((f) => f.endsWith('.md')).map((f) => {
  const src = readFileSync(join(articlesDir, f), 'utf8');
  return { slug: f.replace(/\.md$/, ''), data: parseFrontmatter(src) || {} };
}).filter((a) => a.data.status === 'published');

for (const { slug, data } of published) {
  const file = join('article', slug, 'index.html');
  if (!existsSync(join(dist, file))) { errors.push(`${file}: missing`); continue; }
  const h = read(file);
  if (!h.includes(`<link rel="canonical" href="${site}/article/${slug}"`)) errors.push(`${slug}: canonical URL`);
  if (!/<time datetime="\d{4}-\d{2}-\d{2}T[^"]+">/.test(h)) errors.push(`${slug}: <time datetime> missing`);
  if (!/"@type":"(News)?Article"/.test(h)) errors.push(`${slug}: Article JSON-LD missing`);
  if (GENERIC_ART_RE.test(h)) errors.push(`${slug}: generic section art is rendered as a story image`);
  // The sources line is the page's proof that it reports rather than rewrites: every story that carries
  // source URLs must link them from the block at the foot of the article. The internal sourceNote and any
  // other metadata stay private.
  const bodyStart = h.indexOf('id="articleBody"');
  const bodyEnd = h.indexOf('class="story-end"', bodyStart);
  const articleBody = bodyStart >= 0 && bodyEnd > bodyStart ? h.slice(bodyStart, bodyEnd) : '';
  const sources = Array.isArray(data.sourceUrls) ? data.sourceUrls : [];
  const sourcesStart = h.indexOf('class="story-sources"');
  const sourcesEnd = h.indexOf('class="story-end"', Math.max(sourcesStart, 0));
  const sourcesBlock = sourcesStart >= 0 && sourcesEnd > sourcesStart ? h.slice(sourcesStart, sourcesEnd) : '';
  if (sources.length && !sourcesBlock) errors.push(`${slug}: sources block missing`);
  for (const u of sources) {
    const escaped = String(u).replace(/&/g, '&amp;');
    if (sourcesBlock && !sourcesBlock.includes('href="' + escaped + '"')) errors.push(`${slug}: source ${u} is not linked from the sources block`);
    // A source URL anywhere else on the page (JSON-LD, a data attribute, the source note) is still a leak.
    const outside = sourcesBlock ? h.split(sourcesBlock).join('') : h;
    if (outside.includes(escaped) && !articleBody.includes('href="' + escaped + '"')) {
      errors.push(`${slug}: ingestion source ${u} is exposed outside the sources block or an in-text attribution`);
    }
  }
  if (h.includes('class="context sources"') || h.includes('"isBasedOn"')) errors.push(`${slug}: legacy sources block or isBasedOn present`);
  if (data.sourceNote && h.includes(String(data.sourceNote).replace(/&/g, '&amp;'))) errors.push(`${slug}: internal sourceNote is exposed on the page`);
}

// Sitemap: every published article, each with lastmod.
const sitemap = read('sitemap.xml');
for (const { slug } of published) {
  if (!new RegExp(`<loc>${sitePattern}/article/${slug}</loc><lastmod>\\d{4}-\\d{2}-\\d{2}T\\d{2}:\\d{2}:\\d{2}Z</lastmod>`).test(sitemap)) errors.push(`sitemap: ${slug} missing or without a full lastmod datetime`);
}

// Private admin shell: present, never indexed or listed, no third-party scripts, and nothing secret-shaped in it.
// (Its protection is the authenticated /api/admin; this only checks discoverability hygiene.)
if (!existsSync(join(dist, 'admin', 'index.html'))) errors.push('admin/index.html: missing');
else {
  const admin = read(join('admin', 'index.html'));
  if (!/<meta name="robots" content="noindex, nofollow/.test(admin)) errors.push('admin: missing noindex, nofollow');
  if (/googletagmanager|google-analytics/.test(admin)) errors.push('admin: analytics must not load on the admin page');
  if (/github_pat_|ghp_[A-Za-z0-9]{20}|NUVELLUM_ADMIN_PASSWORD|NUVELLUM_ADMIN_SESSION_SECRET|NUVELLUM_GITHUB_TOKEN/.test(admin)) errors.push('admin: credential-like content in the static page');
  if (/<header[^>]*class="[^"]*site-header|<[a-z]+[^>]*class="footer-cols"/.test(admin)) errors.push('admin: must not reuse the public header/footer');
}
if (/\/admin/.test(sitemap)) errors.push('sitemap: /admin must not be listed');
const robots = read('robots.txt');
if (!/^Disallow: \/admin$/m.test(robots) || !/^Disallow: \/api\/$/m.test(robots)) errors.push('robots.txt: /admin and /api/ must be disallowed');
if (/href="\/admin"/.test(home)) errors.push('index.html: the admin must not be linked from the public site');

// News sitemap: the last 48 hours in the Google News format, declared in robots.txt.
// Google treats a news sitemap that is really the whole archive as a mistake, so the
// window, the required fields and the publication name are checked here.
if (!existsSync(join(dist, 'news-sitemap.xml'))) errors.push('news-sitemap.xml: missing');
else {
  const news = read('news-sitemap.xml');
  if (!news.includes('xmlns:news="http://www.google.com/schemas/sitemap-news/0.9"')) errors.push('news-sitemap.xml: news namespace missing');
  const entries = news.split('<url>').slice(1);
  if (entries.length > 1000) errors.push(`news-sitemap.xml: ${entries.length} URLs, over the 1000 Google allows`);
  for (const entry of entries) {
    if (!/<news:publication_date>\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}Z<\/news:publication_date>/.test(entry)) errors.push('news-sitemap.xml: an entry has no W3C publication date');
    if (!entry.includes('<news:name>Nuvellum</news:name>')) errors.push('news-sitemap.xml: an entry has the wrong publication name');
    if (!entry.includes('<news:language>en</news:language>')) errors.push('news-sitemap.xml: an entry has the wrong language');
    if (!/<news:title>[^<]+<\/news:title>/.test(entry)) errors.push('news-sitemap.xml: an entry has no title');
  }
  const cutoff = Date.now() - 49 * 3600 * 1000;
  for (const m of news.matchAll(/<news:publication_date>([^<]+)<\/news:publication_date>/g)) {
    if (new Date(m[1]).getTime() < cutoff) errors.push(`news-sitemap.xml: ${m[1]} is outside the 48-hour window`);
  }
  for (const m of news.matchAll(/<loc>([^<]+)<\/loc>/g)) {
    if (!m[1].startsWith(`${site}/article/`)) { errors.push(`news-sitemap.xml: ${m[1]} is not an article URL`); continue; }
    const slug = m[1].slice(`${site}/article/`.length);
    if (!published.some((article) => article.slug === slug)) errors.push(`news-sitemap.xml: ${slug} is not a published article`);
  }
}
if (!/^Sitemap: \S+\/news-sitemap\.xml$/m.test(robots)) errors.push('robots.txt: news-sitemap.xml must be declared');

// The Nuvellum Brief: the front-page form asks for explicit consent and posts to /api/brief; the unsubscribe
// page ships, is never indexed and is not listed.
if (!home.includes('id="signupConsent"') || !home.includes("fetch('/api/brief?action=subscribe'")) errors.push('index.html: Brief sign-up form must ask for consent and post to /api/brief');
if (!home.includes('name="website" tabindex="-1"')) errors.push('index.html: Brief honeypot field missing');
if (!existsSync(join(dist, 'brief', 'unsubscribe', 'index.html'))) errors.push('brief/unsubscribe/index.html: missing');
else {
  const unsub = read(join('brief', 'unsubscribe', 'index.html'));
  if (!unsub.includes('<meta name="robots" content="noindex, nofollow"')) errors.push('brief/unsubscribe: missing noindex');
  if (unsub.includes('rel="canonical"')) errors.push('brief/unsubscribe: must not declare a canonical URL');
}
if (sitemap.includes('/brief/')) errors.push('sitemap: /brief/ pages must not be listed');

// Saved stories: the masthead bookmark on every page opens /saved (never /latest), and /saved actually ships.
// A merged route once 404'd because the deploy that should have carried it never ran; this check at least
// guarantees any build that does deploy contains the page. It is private reading state: noindex, unlisted.
if (!existsSync(join(dist, 'saved', 'index.html'))) errors.push('saved/index.html: missing reading-list route');
else {
  const saved = read(join('saved', 'index.html'));
  if (!saved.includes('<meta name="robots" content="noindex')) errors.push('saved: missing noindex');
  if (!saved.includes('id="savedList"')) errors.push('saved: reading list markup missing');
}
if (/<loc>[^<]*\/saved<\/loc>/.test(sitemap)) errors.push('sitemap: /saved must not be listed');
{
  const bookmarks = [['index.html', home], ['latest/index.html', read(join('latest', 'index.html'))]];
  const anArticle = readdirSync(join(dist, 'article')).find((d) => existsSync(join(dist, 'article', d, 'index.html')));
  if (anArticle) bookmarks.push([`article/${anArticle}/index.html`, read(join('article', anArticle, 'index.html'))]);
  for (const [file, html] of bookmarks) {
    const tag = html.match(/<[a-z]+[^>]*id="savedOpen"[^>]*>/)?.[0] || '';
    if (!/href="\/saved"/.test(tag)) errors.push(`${file}: masthead bookmark must link to /saved`);
    if (/\/latest/.test(tag) || /savedOpen[^;]{0,80}location\.href\s*=\s*['"]\/latest/.test(html)) errors.push(`${file}: masthead bookmark must never go to /latest`);
  }
}

// Search: World Explorer is listed; a World Desk page is in the sitemap exactly when it is indexable
// (empty region/country desks are noindex and left out).
if (!/<loc>[^<]*\/world-explorer<\/loc>/.test(sitemap)) errors.push('sitemap: /world-explorer missing');
for (const kind of ['world', 'country', 'section']) {
  for (const name of readdirSync(join(dist, kind))) {
    const page = read(join(kind, name, 'index.html'));
    const noindex = page.includes('<meta name="robots" content="noindex');
    const listed = sitemap.includes(`/${kind}/${name}</loc>`);
    if (noindex === listed) errors.push(`/${kind}/${name}: ${noindex ? 'noindex but listed in the sitemap' : 'indexable but missing from the sitemap'}`);
  }
}

// No broken story links anywhere: every /article/<slug> linked from a built page exists (unpublished stories
// must not linger in cards, rails, tickers or archives). The v5.1 demo page article.html is redirected in
// vercel.json and not checked.
{
  const pages = [];
  const walkHtml = (dir) => { for (const name of readdirSync(dir, { withFileTypes: true })) { const p = join(dir, name.name); if (name.isDirectory()) walkHtml(p); else if (name.name.endsWith('.html')) pages.push(p); } };
  walkHtml(dist);
  const missing = new Map();
  for (const p of pages) {
    if (p.endsWith(join(dist, 'article.html'))) continue;
    for (const m of readFileSync(p, 'utf8').matchAll(/href="\/article\/([a-z0-9-]+)\/?"/g)) {
      if (!existsSync(join(dist, 'article', m[1], 'index.html'))) missing.set(m[1], p.slice(dist.length + 1));
    }
  }
  for (const [slug, from] of missing) errors.push(`broken story link /article/${slug} (e.g. in ${from})`);
  const vercel = JSON.parse(readFileSync(join(root, 'vercel.json'), 'utf8'));
  if (!(vercel.redirects || []).some((r) => r.source === '/article.html')) errors.push('vercel.json: /article.html (v5.1 demo) must redirect');
}

// ads.txt exists only for a configured AdSense publisher ID, and then says exactly that (scripts/write-ads-txt.mjs).
if (process.env.NUVELLUM_ADSENSE_PUB_ID) {
  if (!existsSync(join(dist, 'ads.txt')) || read('ads.txt') !== `google.com, ${process.env.NUVELLUM_ADSENSE_PUB_ID.trim()}, DIRECT, f08c47fec0942fa0\n`) errors.push('ads.txt: missing or wrong for the configured publisher ID');
} else if (existsSync(join(dist, 'ads.txt'))) errors.push('ads.txt: must not ship without an AdSense publisher ID');

// Reader analytics (only when a measurement ID was configured for this build): once per public page, never on
// the admin desk or the Brief pages.
if (process.env.NUVELLUM_GA4_ID) {
  const count = (h) => (h.match(/id="nuvellum-analytics"/g) || []).length;
  for (const p of ['index.html', 'latest/index.html', 'world-explorer/index.html']) if (count(read(p)) !== 1) errors.push(`${p}: analytics must be present exactly once`);
  for (const p of ['admin/index.html', 'brief/unsubscribe/index.html']) if (count(read(p)) !== 0) errors.push(`${p}: analytics must not load here`);
}

if (errors.length) {
  console.error('\nBuild output check failed:\n');
  for (const e of errors) console.error(' - ' + e);
  process.exit(1);
}
console.log(`Build output check passed (${published.length} articles).`);

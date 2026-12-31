#!/usr/bin/env node
// Submit newly published stories to IndexNow so Bing, Yandex, Naver and Seznam pick
// them up in minutes instead of waiting for a recrawl. Google ignores IndexNow: it
// reads /news-sitemap.xml and /sitemap.xml.
//
// Run by .github/workflows/indexnow.yml on every push to main that touches an
// article. By hand: `node scripts/indexnow.mjs --recent`, or `--url /article/<slug>`,
// with `--dry-run` to see what would go without sending it.
import { execFileSync } from 'node:child_process';
import { articlesDir, root, sourcePublicDir } from './lib/paths.mjs';
import { INDEXNOW_ENDPOINT, indexNowKey, publishedArticleUrls, recentArticleUrls } from './lib/indexnow.mjs';

const argv = process.argv.slice(2);
const has = (name) => argv.includes(name);
const value = (name, fallback) => {
  const i = argv.indexOf(name);
  return i >= 0 && argv[i + 1] ? argv[i + 1] : fallback;
};
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

const origin = value('--origin', process.env.INDEXNOW_ORIGIN || 'https://www.nuvellum.news').replace(/\/+$/, '');
const host = new URL(origin).host;
const waitSeconds = Number(value('--wait-seconds', '240'));

function changedArticleFiles() {
  const base = process.env.INDEXNOW_BASE_SHA || 'HEAD^';
  try {
    return execFileSync('git', ['diff', '--name-only', '--diff-filter=AM', base, 'HEAD'], { cwd: root, encoding: 'utf8' })
      .split('\n').map((line) => line.trim()).filter(Boolean);
  } catch (error) {
    const reason = String(error?.message || error).split('\n')[0];
    console.warn(`indexnow: cannot diff against ${base} (${reason}); using the last 48 hours instead`);
    return [];
  }
}

function targets() {
  const explicit = [];
  for (let i = 0; i < argv.length; i += 1) if (argv[i] === '--url' && argv[i + 1]) explicit.push(argv[i + 1]);
  if (explicit.length) {
    return explicit.map((url) => (url.startsWith('/') ? url : new URL(url).pathname));
  }
  if (has('--recent')) return recentArticleUrls(articlesDir, { hours: Number(value('--hours', '48')) });
  const fromPush = publishedArticleUrls(changedArticleFiles(), articlesDir);
  // A squash merge of one story, a workflow dispatch or a shallow clone can leave
  // no diff to read; the last two days are then the honest answer.
  return fromPush.length ? fromPush : recentArticleUrls(articlesDir, { hours: Number(value('--hours', '48')), limit: 20 });
}

async function isLive(pathname) {
  try {
    const res = await fetch(origin + pathname, { method: 'HEAD', redirect: 'follow' });
    return res.status === 200;
  } catch {
    return false;
  }
}

// A push reaches GitHub before Vercel has finished deploying, so a submission made
// on the push event can point at a 404. Wait for the new pages to answer first.
async function waitForLive(paths, seconds) {
  if (!seconds) return paths.filter(() => true);
  const deadline = Date.now() + seconds * 1000;
  let pending = [...paths];
  let first = true;
  while (pending.length) {
    if (!first) await sleep(15000);
    first = false;
    const still = [];
    for (const pathname of pending) if (!(await isLive(pathname))) still.push(pathname);
    pending = still;
    if (pending.length && Date.now() >= deadline) break;
  }
  return paths.filter((pathname) => !pending.includes(pathname));
}

const key = indexNowKey(sourcePublicDir);
const paths = [...new Set(targets())];
if (!paths.length) {
  console.log('indexnow: no published stories to submit');
  process.exit(0);
}
const keyLocation = `${origin}/${key}.txt`;
console.log(`indexnow: ${paths.length} URL(s) for ${host}; key file ${keyLocation}`);
if (has('--dry-run')) {
  for (const pathname of paths) console.log(`  ${origin}${pathname}`);
  process.exit(0);
}

const live = await waitForLive(paths, waitSeconds);
for (const pathname of paths) {
  if (!live.includes(pathname)) console.warn(`indexnow: skipped ${origin}${pathname} — not answering 200 yet`);
}
if (!live.length) {
  console.log('indexnow: nothing live to submit yet');
  process.exit(0);
}

const body = { host, key, keyLocation, urlList: live.map((pathname) => origin + pathname) };
let res;
for (let attempt = 1; attempt <= 2; attempt += 1) {
  res = await fetch(INDEXNOW_ENDPOINT, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json; charset=utf-8' },
    body: JSON.stringify(body),
  });
  if (res.status < 500 && res.status !== 429) break;
  await sleep(5000);
}
const detail = (await res.text().catch(() => '')).trim();
console.log(`indexnow: ${res.status} ${res.statusText}${detail ? ` — ${detail.slice(0, 300)}` : ''} for ${body.urlList.length} URL(s)`);
if (res.status === 403 || res.status === 422) {
  console.error(`indexnow: the key or the URLs were rejected; check ${keyLocation} serves the key`);
  process.exit(1);
}

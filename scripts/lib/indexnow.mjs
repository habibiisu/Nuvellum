// IndexNow helpers: the key file the site hosts, and which story URLs a push published.
// IndexNow is a shared protocol: one submission reaches Bing, Yandex, Naver and Seznam.
// Google does not use it; Google reads /news-sitemap.xml and /sitemap.xml instead.
import { readFileSync, readdirSync, existsSync } from 'node:fs';
import { join } from 'node:path';
import { parseFrontmatter } from './editorial.mjs';

export const INDEXNOW_ENDPOINT = 'https://api.indexnow.org/indexnow';
const KEY_FILE = /^([0-9a-f]{8,128})\.txt$/i;
const ARTICLE_PATH = /(?:^|\/)src\/content\/articles\/([^/]+)\.md$/;

/** The IndexNow key. The hosted file's name and its body must be the same string. */
export function indexNowKey(publicDir) {
  const files = existsSync(publicDir) ? readdirSync(publicDir).filter((name) => KEY_FILE.test(name)) : [];
  for (const name of files) {
    const key = name.replace(/\.txt$/i, '');
    const body = readFileSync(join(publicDir, name), 'utf8').trim();
    if (body !== key) {
      throw new Error(`IndexNow key file public/${name} must contain exactly "${key}", not "${body.slice(0, 40)}"`);
    }
    return key;
  }
  throw new Error(`No IndexNow key file in ${publicDir}: add <key>.txt whose name and content are the same 8-128 character hex key`);
}

/** Story URLs for the article files a push added or changed; unpublished and deleted files are skipped. */
export function publishedArticleUrls(files, articlesDir) {
  const urls = [];
  for (const file of files || []) {
    const match = String(file).replace(/\\/g, '/').match(ARTICLE_PATH);
    if (!match) continue;
    const slug = match[1];
    const path = join(articlesDir, `${slug}.md`);
    if (!existsSync(path)) continue;
    const data = parseFrontmatter(readFileSync(path, 'utf8'));
    if (!data || data.status !== 'published') continue;
    urls.push(`/article/${slug}`);
  }
  return [...new Set(urls)];
}

/** Story URLs published within the last `hours`, newest first: the bootstrap and the fallback. */
export function recentArticleUrls(articlesDir, { hours = 48, limit = 100, now = new Date() } = {}) {
  const cutoff = now.getTime() - hours * 3600 * 1000;
  const found = [];
  const files = existsSync(articlesDir) ? readdirSync(articlesDir).filter((name) => name.endsWith('.md')) : [];
  for (const file of files) {
    const data = parseFrontmatter(readFileSync(join(articlesDir, file), 'utf8'));
    if (!data || data.status !== 'published') continue;
    const when = new Date(data.publishedAt || data.date || '');
    if (Number.isNaN(when.getTime()) || when.getTime() < cutoff) continue;
    found.push({ url: `/article/${file.replace(/\.md$/, '')}`, at: when.getTime() });
  }
  return found.sort((a, b) => b.at - a.at).slice(0, limit).map((entry) => entry.url);
}

// Sitemap helpers shared by /sitemap.xml and /news-sitemap.xml.
//
// Both files are generated at build time, so what a crawler reads is exactly what
// the deployed site contains. Keeping the date logic in one place means the two
// sitemaps cannot disagree about when a story was published, and the tests can
// check it without running a build.

export const NEWS_WINDOW_HOURS = 48;
export const NEWS_SITEMAP_LIMIT = 1000;
export const PUBLICATION_NAME = 'Nuvellum';
export const PUBLICATION_LANGUAGE = 'en';

const BARE_DATE = /^\d{4}-\d{2}-\d{2}$/;

function parseInstant(value) {
  const text = String(value ?? '').trim();
  if (!text) return null;
  // A bare frontmatter date carries no time of day; midnight UTC is the only
  // honest reading of it. publishedAt, when the build has it, is the real one.
  const date = BARE_DATE.test(text) ? new Date(`${text}T00:00:00Z`) : new Date(text);
  return Number.isNaN(date.getTime()) ? null : date;
}

/** When a story became public: the commit that published it when the build knows it, else its frontmatter date. */
export function publishedTime(article) {
  return parseInstant(article?.publishedAt) || parseInstant(article?.date);
}

/** When a story last changed: an explicit update, else the moment it was published. */
export function lastModifiedTime(article) {
  return parseInstant(article?.updated) || publishedTime(article);
}

/** W3C datetime in UTC, the form both sitemaps use. Seconds precision, no milliseconds. */
export function toW3C(date) {
  if (!(date instanceof Date) || Number.isNaN(date.getTime())) return '';
  return date.toISOString().replace(/\.\d{3}Z$/, 'Z');
}

export function escapeXml(value) {
  return String(value ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&apos;');
}

/**
 * The stories a Google News sitemap may list: published in the last `hours`,
 * newest first, capped at `limit`. Google rejects a news sitemap that is really
 * the whole archive, so the window is the point of this file.
 */
export function newsEntries(articles, { now = new Date(), hours = NEWS_WINDOW_HOURS, limit = NEWS_SITEMAP_LIMIT } = {}) {
  const until = now.getTime();
  const cutoff = until - hours * 3600 * 1000;
  const entries = [];
  for (const article of articles || []) {
    if (!article || !article.slug) continue;
    const published = publishedTime(article);
    if (!published) continue;
    // An hour of slack covers a build clock slightly behind the commit that
    // stamped the story; anything further ahead is a scheduling mistake.
    if (published.getTime() < cutoff || published.getTime() > until + 3600 * 1000) continue;
    entries.push({
      loc: `/article/${article.slug}`,
      publicationDate: toW3C(published),
      title: String(article.title ?? '').trim() || article.slug,
      at: published.getTime(),
    });
  }
  return entries.sort((a, b) => b.at - a.at).slice(0, limit).map(({ at, ...entry }) => entry);
}

/** The Google News sitemap document: sitemaps.org urlset plus the news namespace. */
export function renderNewsSitemap(root, entries, { name = PUBLICATION_NAME, language = PUBLICATION_LANGUAGE } = {}) {
  const base = String(root ?? '').replace(/\/+$/, '');
  const urls = (entries || []).map((entry) => [
    '<url>',
    `<loc>${escapeXml(base + entry.loc)}</loc>`,
    '<news:news>',
    '<news:publication>',
    `<news:name>${escapeXml(name)}</news:name>`,
    `<news:language>${escapeXml(language)}</news:language>`,
    '</news:publication>',
    `<news:publication_date>${escapeXml(entry.publicationDate)}</news:publication_date>`,
    `<news:title>${escapeXml(entry.title)}</news:title>`,
    '</news:news>',
    '</url>',
  ].join('')).join('');
  return `<?xml version="1.0" encoding="UTF-8"?><urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9" xmlns:news="http://www.google.com/schemas/sitemap-news/0.9">${urls}</urlset>`;
}

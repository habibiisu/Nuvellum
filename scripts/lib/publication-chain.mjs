// What happens around an automatic publication, kept pure so it can be tested:
//  - the daily publication cap that keeps unattended publishing to a volume the reporting can support
//    (it used to track the Vercel Hobby deployment budget; the ceiling is now set by content quality), and
//  - which stories still need branded social cards on the social-assets branch.

// Publishing volume is a content decision, not a hosting one. The site's problem is that search engines
// treat its stories as commodity rewrites: Google has indexed the homepage and none of the stories. Four
// a day is the ceiling while the newsroom proves it can produce reporting worth indexing; raise it once
// stories are indexed again. The deployment budget is no longer the limit that binds.
export const MAX_DAILY_CAP = 4;
export const DEFAULT_DAILY_CAP = MAX_DAILY_CAP;
// Stories are spaced across the day, not burst. The newsroom's runs are unpredictable (GitHub delivers
// two or three a day whatever the cron asks for), so a run that clears three stories used to publish all
// three within half an hour and leave the front page untouched for eight. One story every three hours
// spreads the same daily allowance across the day.
//
// The gap has to stay well inside the stale window (STALE_HOURS, 6): a story that waits a full gap must
// still be fresher than the point at which the sweep would close it, and 3 < 6 leaves room for the sweep's
// own 20-minute cadence and the usual Actions drift. Breaking/developing stories skip the gap entirely —
// they are the ones a queue must never hold (see `urgent` below) — and only the daily cap binds them.
export const HOURLY_CAP = 1;
export const MIN_GAP_MINUTES = 180;
export const MIN_GAP_MS = MIN_GAP_MINUTES * 60000;
const GAP = MIN_GAP_MINUTES * 60000;
const HOUR = 3600000;
const DAY = 86400000;

/** The cap from the repository variable; anything unusable falls back to the default, never "unlimited". */
export function dailyCap(value) {
  const n = Number.parseInt(String(value ?? '').trim(), 10);
  return Number.isFinite(n) && n >= 0 && n <= MAX_DAILY_CAP ? n : DEFAULT_DAILY_CAP;
}

/** Automatic publications (merged incoming/** PRs) in the 24 hours before `now`. */
export function publishedInLastDay(pulls = [], now = Date.now()) {
  return pulls.filter((pr) => String(pr?.head?.ref || '').startsWith('incoming/') && pr.merged_at && now - Date.parse(pr.merged_at) < DAY).length;
}

/** How many more stories may be merged within the daily cap (0 = hold until the window frees up). */
export function remainingToday(pulls, cap, now = Date.now()) {
  return Math.max(0, cap - publishedInLastDay(pulls, now));
}

/** Automatic publications (merged incoming/** PRs) within the configured minimum gap before `now`. */
export function publishedInGap(pulls = [], now = Date.now()) {
  return pulls.filter((pr) => String(pr?.head?.ref || '').startsWith('incoming/') && pr.merged_at && now - Date.parse(pr.merged_at) < GAP).length;
}

/** Older name for the same count, kept because the ticker's contract test reads it. */
export const publishedInLastHour = publishedInGap;

/**
 * How many stories may be merged now.
 * `urgent` (a breaking or developing story) skips the spacing gap; the rolling daily cap always applies.
 */
export function remainingNow(pulls, cap, now = Date.now(), urgent = false) {
  return Math.min(remainingToday(pulls, cap, now), urgent ? HOURLY_CAP : Math.max(0, HOURLY_CAP - publishedInGap(pulls, now)));
}

/**
 * Retrieve closed PRs whose last GitHub update falls within the rolling day.
 * The caller must request state=closed, sort=updated, direction=desc, per_page=100.
 * A merged PR is updated at merge time, so any PR older than the cutoff
 * cannot have merged in the window. Never silently use a truncated result.
 */
export async function recentClosedPulls(fetchPage, now = Date.now(), maxPages = 50) {
  const cutoff = now - DAY;
  const recent = [];
  for (let page = 1; page <= maxPages; page++) {
    const batch = await fetchPage(page);
    if (!Array.isArray(batch) || batch.length > 100) throw new Error('Unexpected closed-PR response');
    for (const pr of batch) {
      const updated = Date.parse(pr?.updated_at || '');
      if (!Number.isFinite(updated)) throw new Error('Closed PR is missing a valid updated_at');
      if (updated < cutoff) return recent;
      recent.push(pr);
    }
    if (batch.length < 100) return recent;
  }
  throw new Error(`Closed-PR activity exceeds ${maxPages * 100} entries in 24 hours; refusing to publish without full count`);
}

// Freshness: Nuvellum publishes the newest approved story first, so an ordinary news candidate that waits
// too long would never publish and only grow the queue. Time-sensitive candidates (News, or anything flagged
// breaking/developing) that have waited more than STALE_HOURS are closed as stale; their branch and article are
// kept. Long-life formats (Explainer, Analysis, Review, Essay, Opinion, Ideas) do not expire this way.
export const STALE_HOURS = 6;
// A gap longer than the stale window would close stories while they queued, so the two constants are
// checked against each other rather than left to drift.
if (MIN_GAP_MINUTES * 2 > STALE_HOURS * 60) throw new Error('MIN_GAP_MINUTES must stay well inside STALE_HOURS');
const TIME_SENSITIVE_TYPES = new Set(['news', 'breaking', 'developing']);

/**
 * A story the queue must never hold: explicitly flagged breaking or developing.
 * Plain News does not qualify — nearly every automated story is News, so treating that as urgent would
 * make the spacing gap meaningless.
 */
export function isBreaking(data = {}) {
  const tags = (Array.isArray(data.tags) ? data.tags : []).map((t) => String(t).toLowerCase());
  return data.breaking === true || data.developing === true
    || tags.includes('breaking') || tags.includes('developing')
    || /^(breaking|developing)$/i.test(String(data.status_label || ''));
}

/** Whether a candidate's article is time-sensitive news (from its frontmatter). */
export function isTimeSensitive(data = {}) {
  const tags = (Array.isArray(data.tags) ? data.tags : []).map((t) => String(t).toLowerCase());
  return TIME_SENSITIVE_TYPES.has(String(data.type || '').trim().toLowerCase())
    || data.breaking === true || data.developing === true
    || tags.includes('breaking') || tags.includes('developing')
    || /^(breaking|developing)$/i.test(String(data.status_label || ''));
}

/** The stale reason for an open candidate, or null if it may still publish. */
export function staleReason({ createdAt, data, now = Date.now() }) {
  const hours = (now - Date.parse(createdAt || '')) / HOUR;
  if (!Number.isFinite(hours) || hours <= STALE_HOURS || !isTimeSensitive(data)) return null;
  return `stale: ${String(data.type || 'News')} candidate waited ${Math.floor(hours)}h without publication (limit ${STALE_HOURS}h); newer news took priority`;
}

const SLUG = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;

/**
 * Slugs the card workflow should render: those requested explicitly, plus any story published in the last
 * `hours` that has no card set on social-assets yet. The sweep makes the workflow self-healing: a dispatch
 * GitHub dropped (a newer pending run replaces an older one in the same concurrency group) is picked up by
 * the next run instead of leaving a story without cards.
 * @param {object} o
 * @param {string[]} o.requested       slugs from the dispatch input / request file
 * @param {{slug, data}[]} o.articles  published articles on main
 * @param {Set<string>} o.haveCards    slugs that already have cards/<slug>/manifest.json on social-assets
 * @returns {string[]}
 */
export function cardSlugs({ requested = [], articles = [], haveCards = new Set(), now = Date.now(), hours = 48, max = 6 }) {
  const out = [];
  // Only published stories can be rendered: the card engine refuses a draft ("not published") and a body
  // shared between articles. A push that only touches drafts (frontmatter edits, byline fixes) must not
  // request cards for them, or the render step dies before the sweep reaches the stories that do need cards.
  const renderable = new Set(articles.filter((a) => a.data?.status === 'published').map((a) => a.slug));
  for (const s of requested) if (SLUG.test(s) && renderable.has(s) && !out.includes(s)) out.push(s);
  const recent = articles
    .filter((a) => a.data?.status === 'published' && !haveCards.has(a.slug) && !out.includes(a.slug))
    .map((a) => ({ slug: a.slug, at: Date.parse(a.data.publishedAt || `${a.data.date}T12:00:00Z`) }))
    .filter((a) => Number.isFinite(a.at) && now - a.at < hours * 3600000)
    .sort((a, b) => b.at - a.at);
  for (const a of recent) { if (out.length >= max) break; out.push(a.slug); }
  return out;
}

// What the newsroom is waiting on a person to decide.
//
// Parked editorial PRs used to disappear: a held PR is never merged and never closed,
// so it just ages. This module turns the open incoming/** PRs into one short, stable
// list with a recommendation for each, so nothing rots silently. Pure functions: the
// caller (scripts/newsroom-holds.mjs) fetches the PRs and posts the result.
import { parseFrontmatter, legalRiskReasons, HOLD_LABELS } from './editorial.mjs';
import { STALE_HOURS } from './publication-chain.mjs';

export const HOLD_MARKER = '<!-- nuvellum-holds -->';
export const HOLD_ISSUE_TITLE = 'Newsroom: waiting on a human';

// Buckets, in the order a person should read them. `advice` is what the list suggests
// doing; it is a recommendation, never an action taken automatically.
export const BUCKETS = [
  { key: 'held', label: 'Held by you', advice: 'You marked it hold or do-not-publish; remove the label to reconsider it.' },
  { key: 'legal-risk', label: 'Legal risk', advice: 'Read it. Publish, edit or drop it yourself.' },
  { key: 'unverified', label: 'Verification did not clear', advice: 'Drop it, or rewrite it from the source.' },
  { key: 'not-cleared', label: 'Not cleared for publication', advice: 'Fix the recorded reason or drop it.' },
  { key: 'needs-repair', label: 'CI or quality repair', advice: 'Repair the failing check, then it can publish.' },
  { key: 'ready', label: 'Would publish now', advice: 'Publish once the pipeline fix is on main.' },
  { key: 'stale', label: 'Too old to publish', advice: 'Drop it: the news has moved on.' }
];

const bucket = (key) => BUCKETS.find((b) => b.key === key);

/**
 * Classify one open incoming PR.
 * @param {object} input
 * @param {object} input.pr     GitHub pull request
 * @param {string} input.article Article markdown at the PR head ('' when unreadable)
 * @param {number} [input.now]
 * @returns {{number:number,title:string,summary:string,ageHours:number,bucket:string,label:string,advice:string,why:string}}
 */
export function classifyHold({ pr, article, now = Date.now() }) {
  const data = parseFrontmatter(article) || {};
  const text = String(article || '');
  const body = text.slice(text.indexOf('\n---', 3) + 4);
  const ageHours = Math.max(0, (now - Date.parse(pr?.created_at || '')) / 3600000);
  const labels = (pr?.labels || []).map((l) => String(l.name || l).toLowerCase());
  const flagged = labels.some((l) => HOLD_LABELS.has(l));

  const legal = legalRiskReasons(data, body);
  const human = String(data.humanReview || '').trim();
  let key = 'not-cleared';
  let why = '';
  if (labels.includes('hold') || labels.includes('do-not-publish')) {
    key = 'held';
    why = `labelled ${labels.find((l) => l === 'hold' || l === 'do-not-publish')}`;
  } else if (legal.length || human) {
    key = 'legal-risk';
    why = legal[0] || human;
  } else if (data.risk === 'sensitive' && data.verification !== 'cleared') {
    key = 'unverified';
    why = `verification: ${data.verification || 'missing'}`;
  } else if (data.risk === 'sensitive' && data.verification === 'cleared') {
    key = 'ready';
    why = 'verified and cleared by the pipeline';
  } else if (data.status !== 'published') {
    key = 'not-cleared';
    why = `status: ${data.status || 'missing'}`;
  } else if (flagged) {
    key = 'needs-repair';
    why = 'a required check or rule failed';
  } else {
    key = 'ready';
    why = 'all recorded rules pass';
  }

  // Time-sensitive candidates stop being worth publishing long before an explainer does.
  const evergreen = ['Explainer', 'Analysis', 'Review', 'Essay', 'Opinion', 'Ideas'].includes(String(data.type || ''));
  if (!['legal-risk', 'held'].includes(key) && !evergreen && ageHours > STALE_HOURS) {
    // The news has moved on, which is the more useful fact; keep the other reason too.
    why = `${Math.round(ageHours)}h old; ${why}`;
    key = 'stale';
  }

  const title = String(data.title || pr?.title || pr?.head?.ref || `#${pr?.number}`);
  const dek = String(data.dek || '').trim();
  return {
    number: Number(pr?.number || 0),
    title,
    summary: dek.length > 150 ? dek.slice(0, 147).trimEnd() + '...' : dek,
    ageHours: Math.round(ageHours),
    bucket: key,
    label: bucket(key).label,
    advice: bucket(key).advice,
    why
  };
}

/**
 * Build the digest that is posted as one issue and refreshed in place.
 * @param {object[]} rows       classifyHold results
 * @param {object}   [options]
 * @param {number}   [options.now]
 * @param {number}   [options.scheduledRuns24h] newsroom scheduled runs seen in the last 24h
 * @param {number}   [options.configuredRuns24h] fires the cron asks for
 * @param {string}   [options.owner] GitHub login to notify
 * @returns {string} markdown
 */
export function buildHoldsDigest(rows, { now = Date.now(), scheduledRuns24h = null, configuredRuns24h = 96, owner = '' } = {}) {
  const day = new Date(now).toISOString().slice(0, 10);
  const sorted = [...rows].sort((a, b) => BUCKETS.findIndex((x) => x.key === a.bucket) - BUCKETS.findIndex((x) => x.key === b.bucket) || b.ageHours - a.ageHours);
  const counts = BUCKETS.map((b) => [b, sorted.filter((r) => r.bucket === b.key).length]).filter(([, n]) => n);
  const lines = [
    HOLD_MARKER,
    `<!-- nuvellum-holds:generated=${day} -->`,
    `# ${HOLD_ISSUE_TITLE}`,
    '',
    owner ? `@${owner} ` : '',
    sorted.length
      ? `${sorted.length} editorial PR(s) are parked and waiting on a person. Nothing here publishes or closes by itself.`
      : 'Nothing is parked. Every open editorial PR is either publishing or queued normally.',
    '',
    counts.map(([b, n]) => `- ${b.label}: ${n}`).join('\n'),
    '',
    sorted.length ? '| PR | Age | What it needs | Story |' : '',
    sorted.length ? '| --- | --- | --- | --- |' : '',
    ...sorted.map((r) => `| #${r.number} | ${r.ageHours}h | ${r.label} (${r.why}) | ${r.title}${r.summary ? ' - ' + r.summary : ''} |`),
    '',
    ...BUCKETS.filter((b) => sorted.some((r) => r.bucket === b.key)).map((b) => `**${b.label}.** ${b.advice}`),
    '',
    scheduledRuns24h === null
      ? ''
      : `Newsroom schedule: ${scheduledRuns24h} run(s) in the last 24h against ${configuredRuns24h} the cron asks for. GitHub drops scheduled runs it cannot start on time, so one run now submits several stories.`,
    '',
    `_Refreshed ${new Date(now).toISOString().replace(/\.\d+Z$/, 'Z')} by the observability workflow._`
  ];
  return lines.filter((l) => l !== '').join('\n').replace(/\n{3,}/g, '\n\n') + '\n';
}

/** True when this refresh is the first of the UTC day, so the owner is pinged once a day. */
export function shouldNotify(existingBody, now = Date.now()) {
  const day = new Date(now).toISOString().slice(0, 10);
  const seen = (String(existingBody || '').match(/<!-- nuvellum-holds:generated=(\d{4}-\d{2}-\d{2}) -->/) || [])[1];
  return seen !== day;
}

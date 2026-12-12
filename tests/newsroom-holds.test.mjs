import { test } from 'node:test';
import assert from 'node:assert/strict';
import { classifyHold, buildHoldsDigest, shouldNotify, HOLD_MARKER, BUCKETS } from '../scripts/lib/holds.mjs';
import { VERIFICATION_REVIEWER } from '../scripts/lib/editorial.mjs';

const NOW = Date.parse('2026-12-13T09:00:00Z');
const hoursAgo = (h) => new Date(NOW - h * 3600000).toISOString();

function article(fields = {}, body = 'A measured, sourced paragraph of reporting with names and figures. '.repeat(12)) {
  const base = {
    title: 'A story', dek: 'A standfirst for the story.', section: 'World', type: 'News',
    status: 'published', origin: 'automation', risk: 'low', editorialReview: 'passed',
    sourceUrls: ['https://example.com/a'], sourceNote: 'Prepared from Example reporting.', ...fields
  };
  const fm = Object.entries(base).filter(([, v]) => v !== undefined)
    .map(([k, v]) => `${k}: ${Array.isArray(v) ? JSON.stringify(v) : JSON.stringify(String(v))}`).join('\n');
  return `---\n${fm}\n---\n\n${body}\n`;
}

const pr = (number, hours, labels = []) => ({
  number, created_at: hoursAgo(hours), labels: labels.map((name) => ({ name })),
  title: `Editorial: story ${number}`, head: { ref: `incoming/story-${number}-1a2b3c4d`, sha: 's' }
});

test('a verified sensitive story is ready, not parked', () => {
  const row = classifyHold({
    pr: pr(1, 2, ['needs-human']),
    article: article({ risk: 'sensitive', verification: 'cleared', reviewedBy: VERIFICATION_REVIEWER }),
    now: NOW
  });
  assert.equal(row.bucket, 'ready');
  assert.match(row.advice, /pipeline fix/);
});

test('the legal-risk set is always parked, whatever the verification says', () => {
  const row = classifyHold({
    pr: pr(2, 30),
    article: article({ title: 'Suspect died after arrest, police say', risk: 'sensitive', verification: 'cleared', reviewedBy: VERIFICATION_REVIEWER }),
    now: NOW
  });
  assert.equal(row.bucket, 'legal-risk');
  assert.match(row.why, /reports a death/);
});

test('uncertain verification and unreadable articles are parked, never dropped', () => {
  const uncertain = classifyHold({ pr: pr(3, 5), article: article({ risk: 'sensitive', verification: 'uncertain', status: 'review' }), now: NOW });
  assert.equal(uncertain.bucket, 'unverified');
  const unreadable = classifyHold({ pr: pr(4, 5), article: '', now: NOW });
  assert.equal(unreadable.bucket, 'not-cleared');
  assert.equal(unreadable.number, 4);
});

test('time-sensitive news ages out; evergreen formats do not', () => {
  const news = classifyHold({ pr: pr(5, 40), article: article({ status: 'review' }), now: NOW });
  assert.equal(news.bucket, 'stale');
  const explainer = classifyHold({ pr: pr(6, 40), article: article({ status: 'review', type: 'Explainer' }), now: NOW });
  assert.equal(explainer.bucket, 'not-cleared');
});

test('the digest lists every parked PR with one line each and a recommendation', () => {
  const rows = [
    classifyHold({ pr: pr(11, 3), article: article({ risk: 'sensitive', verification: 'cleared', reviewedBy: VERIFICATION_REVIEWER }), now: NOW }),
    classifyHold({ pr: pr(12, 30), article: article({ title: 'Driver died at the scene, police say', risk: 'sensitive', verification: 'cleared', reviewedBy: VERIFICATION_REVIEWER }), now: NOW }),
    classifyHold({ pr: pr(13, 6), article: article({ risk: 'sensitive', verification: 'uncertain', status: 'review' }), now: NOW })
  ];
  const digest = buildHoldsDigest(rows, { now: NOW, scheduledRuns24h: 2, configuredRuns24h: 96, owner: 'Sh-010' });
  assert.ok(digest.startsWith(HOLD_MARKER), 'the marker keeps the report a single issue');
  assert.match(digest, /@Sh-010/);
  assert.match(digest, /\| #12 \| 30h \| Legal risk/);
  assert.match(digest, /A standfirst for the story\./);
  assert.match(digest, /\*\*Legal risk\.\*\* Read it\./);
  assert.match(digest, /2 run\(s\) in the last 24h against 96/);
  assert.equal(BUCKETS.filter((b) => digest.includes(`**${b.label}.`)).length, 3, 'only the buckets in use are explained');
});

test('the owner is pinged at most once a day', () => {
  const first = buildHoldsDigest([], { now: NOW });
  assert.equal(shouldNotify('', NOW), true);
  assert.equal(shouldNotify(first, NOW + 3600000), false);
  assert.equal(shouldNotify(first, NOW + 24 * 3600000), true);
});

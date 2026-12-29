import test from 'node:test';
import assert from 'node:assert/strict';
import {
  DEFAULT_DAILY_CAP, HOURLY_CAP, MIN_GAP_MINUTES, dailyCap,
  publishedInLastHour, remainingNow
} from '../scripts/lib/publication-chain.mjs';

const NOW = Date.parse('2026-10-20T16:00:00Z');
function recent(minutesAgo) {
  return { head: { ref: 'incoming/editorial-story-abc12345' }, merged_at: new Date(NOW - minutesAgo * 60_000).toISOString() };
}

test('15-minute newsroom schedule uses one story per cadence slot and safe daily cap', () => {
  assert.equal(DEFAULT_DAILY_CAP, 4);
  assert.equal(HOURLY_CAP, 1);
  assert.equal(MIN_GAP_MINUTES, 12);
  assert.equal(dailyCap(''), 4);
  assert.equal(dailyCap('2'), 2);
  assert.equal(dailyCap('100'), 4, 'a configured cap cannot raise the ceiling above four a day');
  assert.equal(dailyCap('0'), 0, 'allow an emergency zero cap');
});

test('automated merge blocked during 12-minute gap, then allowed', () => {
  assert.equal(publishedInLastHour([recent(11)], NOW), 1);
  assert.equal(remainingNow([recent(11)], 72, NOW), 0);
  assert.equal(publishedInLastHour([recent(13)], NOW), 0);
  assert.equal(remainingNow([recent(13)], 72, NOW), 1);
});

test('rolling daily cap blocks a fifth publication regardless of time gap', () => {
  const publications = Array.from({ length: 4 }, (_, i) => recent(15 + i * 15));
  assert.equal(remainingNow(publications, 4, NOW), 0);
  assert.equal(remainingNow(publications.slice(0, 3), 4, NOW), 1);
});

test('irrelevant closed PRs and old publications do not count', () => {
  const old = recent(25 * 60);
  const ordinary = { head: { ref: 'fix/typo' }, merged_at: new Date(NOW - 2 * 60_000).toISOString() };
  assert.equal(remainingNow([old, ordinary], 72, NOW), 1);
});

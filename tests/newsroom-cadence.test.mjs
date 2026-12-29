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

test('the newsroom publishes one story per three-hour slot, inside a safe daily cap', () => {
  assert.equal(DEFAULT_DAILY_CAP, 4);
  assert.equal(HOURLY_CAP, 1);
  assert.equal(MIN_GAP_MINUTES, 180);
  assert.equal(dailyCap(''), 4);
  assert.equal(dailyCap('2'), 2);
  assert.equal(dailyCap('100'), 4, 'a configured cap cannot raise the ceiling above four a day');
  assert.equal(dailyCap('0'), 0, 'allow an emergency zero cap');
});

test('automated merge blocked during the three-hour gap, then allowed', () => {
  assert.equal(publishedInLastHour([recent(179)], NOW), 1);
  assert.equal(remainingNow([recent(179)], 4, NOW), 0);
  assert.equal(publishedInLastHour([recent(181)], NOW), 0);
  assert.equal(remainingNow([recent(181)], 4, NOW), 1);
});

test('a breaking story skips the spacing gap but not the daily cap', () => {
  assert.equal(remainingNow([recent(30)], 4, NOW, true), 1, 'breaking news is never queued behind a feature');
  assert.equal(remainingNow([recent(30)], 4, NOW, false), 0);
  const fourToday = [recent(30), recent(200), recent(400), recent(600)];
  assert.equal(remainingNow(fourToday, 4, NOW, true), 0, 'the daily cap still binds a breaking story');
});

test('rolling daily cap blocks a fifth publication regardless of time gap', () => {
  const publications = Array.from({ length: 4 }, (_, i) => recent(200 + i * 200));
  assert.equal(remainingNow(publications, 4, NOW), 0);
  assert.equal(remainingNow(publications.slice(0, 3), 4, NOW), 1);
});

test('irrelevant closed PRs and old publications do not count', () => {
  const old = recent(25 * 60);
  const ordinary = { head: { ref: 'fix/typo' }, merged_at: new Date(NOW - 2 * 60_000).toISOString() };
  assert.equal(remainingNow([old, ordinary], 72, NOW), 1);
});

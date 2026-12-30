import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  ARTICLES_DIR, MAX_LAG_HOURS, parseAdditions, publicationTimes, readPublicationTimes,
  trustedTime, withPublicationTimes
} from '../scripts/lib/publication-times.mjs';

// Real case from 2026-12-30: drafted 23:53 on the 29th, merged 05:31 on the 30th. The site showed the
// draft time, so the story was 5h38m old the moment it appeared.
const DRAFT = '2026-12-29T23:53:37Z';
const MERGED = '2026-12-30T05:31:13Z';

test('the first commit that added a story wins, not a later edit', () => {
  const log = [
    'b'.repeat(40) + '\t2026-12-30T09:00:00+00:00',
    '',
    `${ARTICLES_DIR}/edited-later.md`,
    '',
    'a'.repeat(40) + '\t' + MERGED,
    '',
    `${ARTICLES_DIR}/edited-later.md`,
    `${ARTICLES_DIR}/only-once.md`,
    '',
    'c'.repeat(40) + '\t2026-12-30T10:00:00+00:00',
    '',
    'src/pages/other.md',
    ''
  ].join('\n');
  const first = parseAdditions(log);
  assert.equal(first.get('edited-later').iso, MERGED);
  assert.equal(first.get('edited-later').sha, 'a'.repeat(40));
  assert.equal(first.get('only-once').iso, MERGED);
  assert.equal(first.size, 2, 'paths outside the article folder are ignored');
});

test('a merge hours after the draft is the publication time', () => {
  assert.equal(trustedTime({ derived: MERGED, publishedAt: DRAFT }), MERGED);
});

test('times that cannot be this story going public are refused', () => {
  // Before the draft was even written.
  assert.equal(trustedTime({ derived: '2026-12-29T22:00:00Z', publishedAt: DRAFT }), null);
  // Too far after the draft: a migration or backfill commit re-adding an old file.
  const late = new Date(Date.parse(DRAFT) + (MAX_LAG_HOURS + 1) * 3600e3).toISOString();
  assert.equal(trustedTime({ derived: late, publishedAt: DRAFT }), null);
  // In the future.
  assert.equal(trustedTime({ derived: '2027-01-01T00:00:00Z', publishedAt: DRAFT, now: Date.parse(MERGED) }), null);
  // Not a timestamp at all.
  assert.equal(trustedTime({ derived: '', publishedAt: DRAFT }), null);
  // A story with no draft stamp is never re-dated: an old, date-only article may have been re-added by a
  // migration, and its merge commit would then claim it was published that day.
  assert.equal(trustedTime({ derived: MERGED, publishedAt: null }), null);
});

test('only known stories are re-dated', () => {
  const articles = [{ slug: 'known', publishedAt: DRAFT }, { slug: 'unknown', publishedAt: DRAFT }];
  const out = withPublicationTimes(articles, { known: MERGED });
  assert.equal(out[0].publishedAt, MERGED);
  assert.equal(out[1].publishedAt, DRAFT);
  assert.equal(articles[0].publishedAt, DRAFT, 'the input is not mutated');
});

test('a missing or unreadable map is empty, never a throw', () => {
  assert.deepEqual(readPublicationTimes(join(tmpdir(), 'nuvellum-missing-times.json')), {});
  const dir = mkdtempSync(join(tmpdir(), 'nuvellum-times-'));
  const bad = join(dir, 'bad.json');
  writeFileSync(bad, 'not json');
  assert.deepEqual(readPublicationTimes(bad), {});
});

test('no git history means no derived times, so display keeps the frontmatter time', () => {
  const dir = mkdtempSync(join(tmpdir(), 'nuvellum-nogit-'));
  assert.deepEqual(publicationTimes({ cwd: dir }), {});
});

test('the merge commit that added the file is used, from a real repository', () => {
  const dir = mkdtempSync(join(tmpdir(), 'nuvellum-git-'));
  const git = (...args) => execFileSync('git', args, {
    cwd: dir, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'],
    env: { ...process.env, GIT_AUTHOR_NAME: 't', GIT_AUTHOR_EMAIL: 't@example.com', GIT_COMMITTER_NAME: 't', GIT_COMMITTER_EMAIL: 't@example.com', GIT_CONFIG_GLOBAL: '/dev/null', GIT_CONFIG_SYSTEM: '/dev/null' }
  });
  git('init', '--quiet', '--initial-branch=main');
  mkdirSync(join(dir, ARTICLES_DIR), { recursive: true });
  writeFileSync(join(dir, 'README.md'), 'x\n');
  git('add', '.');
  git('commit', '--quiet', '-m', 'init');

  // The story lands as one squash-merge commit, as the publication gate merges it.
  writeFileSync(join(dir, ARTICLES_DIR, 'a-story.md'),
    `---\ntitle: "A story"\ndate: 2026-12-29\npublishedAt: "${DRAFT}"\nstatus: published\n---\n\nBody.\n`);
  git('add', '.');
  git('commit', '--quiet', '-m', 'publish: a story');
  const merge = git('log', '-1', '--format=%cI', '--', `${ARTICLES_DIR}/a-story.md`).trim();

  const times = publicationTimes({ cwd: dir });
  assert.equal(times['a-story'], new Date(Date.parse(merge)).toISOString().replace(/\.\d{3}Z$/, 'Z'));

  // A later edit does not move the publication time.
  writeFileSync(join(dir, ARTICLES_DIR, 'a-story.md'), `---\ntitle: "A story"\ndate: 2026-12-29\npublishedAt: "${DRAFT}"\nstatus: published\n---\n\nBody, corrected.\n`);
  git('add', '.');
  git('commit', '--quiet', '-m', 'fix a typo');
  assert.equal(publicationTimes({ cwd: dir })['a-story'], times['a-story']);
});

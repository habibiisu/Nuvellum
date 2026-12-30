// When a story actually went live, derived from git history at build time.
//
// The newsroom stamps `publishedAt` when it drafts a file, but the story only becomes public when the
// publication gate squash-merges its PR, and the gate deliberately spaces stories out (three hours
// apart since 2026-12-29). A story merged at 08:31 therefore carried publishedAt 02:53, and the front
// page aged it by six hours the moment it appeared. The commit that first adds the file to `main` is
// the moment the story became public, so display uses that instead.
//
// Display only. The frontmatter is never rewritten, and the gate keeps merging exactly the file it
// validated (a merge-time stamp would change the pinned head SHA the gate merges on).
import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { root } from './paths.mjs';

export const ARTICLES_DIR = 'src/content/articles';
export const PUBLICATION_TIMES_FILE = join(root, '.build', 'publication-times.json');

// A merge may lag the draft by hours (the gate's spacing, a sweep that missed, a held story released
// later). Beyond this the history is not telling us about this story's publication: a migration or a
// backfill commit re-adds old files, and dating those to the backfill would make an old story look new.
export const MAX_LAG_HOURS = 72;
const CLOCK_SKEW_MS = 60_000;

export function git(args, cwd = root) {
  return execFileSync('git', args, {
    cwd,
    encoding: 'utf8',
    stdio: ['ignore', 'pipe', 'ignore'],
    timeout: 60_000,
    maxBuffer: 64 * 1024 * 1024
  });
}

/**
 * Reduce `git log --first-parent --diff-filter=A --format=%H%x09%cI --name-only -- <articles>` output
 * to the first commit that added each article. Git prints newest first, so the last header seen for a
 * slug is its first addition.
 */
export function parseAdditions(stdout) {
  const first = new Map();
  let current = null;
  for (const line of String(stdout || '').split('\n')) {
    const header = /^([0-9a-f]{7,40})\t(\S+)$/.exec(line);
    if (header) { current = { sha: header[1], iso: header[2] }; continue; }
    const path = line.trim();
    if (!current || !path.startsWith(`${ARTICLES_DIR}/`) || !path.endsWith('.md')) continue;
    first.set(path.slice(ARTICLES_DIR.length + 1, -3), current);
  }
  return first;
}

/**
 * The derived time, or null when it should not be displayed. A commit date is only accepted for a story
 * that carries a draft stamp, when it cannot precede that draft, is not in the future, and is close
 * enough to it to be the same publication rather than unrelated history.
 */
export function trustedTime({ derived, publishedAt, now = Date.now() }) {
  const at = Date.parse(derived || '');
  if (!Number.isFinite(at)) return null;
  if (at > now + CLOCK_SKEW_MS) return null;
  const draft = Date.parse(publishedAt || '');
  if (!Number.isFinite(draft)) return null;
  const lag = at - draft;
  if (lag < -CLOCK_SKEW_MS || lag > MAX_LAG_HOURS * 3600e3) return null;
  return new Date(at).toISOString().replace(/\.\d{3}Z$/, 'Z');
}

/** Commits whose parents are missing because the clone is shallow: their "additions" are an artifact. */
export function shallowBoundary(cwd = root) {
  try {
    const path = git(['rev-parse', '--git-path', 'shallow'], cwd).trim();
    return new Set(readFileSync(join(cwd, path), 'utf8').split('\n').map((s) => s.trim()).filter(Boolean));
  } catch { return new Set(); }
}

/** The frontmatter publish time, read without a full parser (only this one field is needed). */
export function draftTimeOf(slug, cwd = root) {
  try {
    const src = readFileSync(join(cwd, ARTICLES_DIR, `${slug}.md`), 'utf8');
    const m = /^publishedAt:\s*"?([^"\n]+?)"?\s*$/m.exec(src);
    return m ? m[1].trim() : null;
  } catch { return null; }
}

/**
 * slug -> ISO timestamp of the merge that published it. Empty when git history is unavailable, so a
 * build without a repository (or with a shallow one) keeps showing the frontmatter time.
 */
export function publicationTimes({ cwd = root, now = Date.now(), deepen = false } = {}) {
  try {
    if (git(['rev-parse', '--is-inside-work-tree'], cwd).trim() !== 'true') return {};
    if (deepen && git(['rev-parse', '--is-shallow-repository'], cwd).trim() === 'true') {
      // Best effort: a deeper history makes more stories exact. A failure just leaves the clone as it is.
      try { git(['fetch', '--unshallow', '--quiet'], cwd); } catch { /* keep the depth we have */ }
    }
    const out = git(['log', '--first-parent', '--diff-filter=A', '--format=%H%x09%cI', '--name-only', '--', ARTICLES_DIR], cwd);
    const boundary = shallowBoundary(cwd);
    const times = {};
    for (const [slug, addition] of parseAdditions(out)) {
      if (boundary.has(addition.sha)) continue;
      // Only stories the newsroom stamped at draft time are re-dated. An older, date-only article may
      // have been re-added by a migration or a backfill, and its "merge" commit says nothing about when
      // it was published, so those keep their date instead of gaining an invented time of day.
      const draft = draftTimeOf(slug, cwd);
      if (!draft) continue;
      const time = trustedTime({ derived: addition.iso, publishedAt: draft, now });
      if (time) times[slug] = time;
    }
    return times;
  } catch { return {}; }
}

/** Read the map a build step wrote; {} when the build never ran it. */
export function readPublicationTimes(file = PUBLICATION_TIMES_FILE) {
  try {
    const data = JSON.parse(readFileSync(file, 'utf8'));
    return data && typeof data === 'object' && !Array.isArray(data) ? data : {};
  } catch { return {}; }
}

/** Same articles, with the displayed publication time replaced where git knows better. */
export function withPublicationTimes(articles, times = {}) {
  return articles.map((article) => (times[article.slug] ? { ...article, publishedAt: times[article.slug] } : article));
}

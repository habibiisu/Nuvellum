// Automated publication gate for incoming editorial PRs.
//
// Runs from the default branch (never from PR code). For each open
// incoming/** PR — or a single PR when PR_NUMBER / HEAD_BRANCH is set — it
// evaluates the publication policy in scripts/lib/editorial.mjs and, only if
// every rule passes, squash-merges the PR pinned to the evaluated head SHA.
//
// Safety switches:
// - Nothing is merged unless the repository variable NUVELLUM_AUTOPUBLISH is "on".
// - DRY_RUN=1 evaluates and reports without merging.
// - A PR labelled hold / do-not-publish / needs-human is never merged.
// - Spaced publication: at most one story per MIN_GAP_MINUTES (180, three hours) and at most
//   NUVELLUM_PUBLISH_DAILY_CAP (default and maximum 4) in any rolling 24 hours. A breaking or
//   developing story skips the spacing gap — only the daily cap binds it.
//   The ceiling is a content decision: a handful of stories worth indexing beats a stream of
//   single-source rewrites, which is what search engines stopped indexing. Further approved
//   stories remain open and wait.
// - Freshness: newest first. Time-sensitive candidates (News, breaking/developing) that have waited more than
//   STALE_HOURS (6) are closed as stale with a "stale" label and a comment; the branch and article are kept.
//   Long-life formats (Explainer, Analysis, Review, Essay, Opinion, Ideas) do not expire this way.
//
// After a merge it dispatches the social-card workflow for the published slugs: a GITHUB_TOKEN merge fires
// no push workflows, so nothing downstream would otherwise notice the new story.

import { evaluatePublication, parseFrontmatter, HOLD_LABELS } from './lib/editorial.mjs';
import { dailyCap, remainingToday, publishedInGap, recentClosedPulls, MIN_GAP_MINUTES, STALE_HOURS, staleReason, isBreaking } from './lib/publication-chain.mjs';

const token = process.env.GITHUB_TOKEN;
const repo = process.env.GITHUB_REPOSITORY;
const enabled = String(process.env.NUVELLUM_AUTOPUBLISH || '').toLowerCase() === 'on';
const dryRun = process.env.DRY_RUN === '1' || !enabled;
const onlyPr = Number(process.env.PR_NUMBER || 0);
const onlyBranch = process.env.HEAD_BRANCH || '';
const deleteBranch = process.env.DELETE_BRANCH_AFTER_MERGE !== '0';
const cap = dailyCap(process.env.NUVELLUM_PUBLISH_DAILY_CAP);
const CARD_WORKFLOW = 'social-card-assets.yml';

if (!repo || (!token && enabled && process.env.DRY_RUN !== '1')) {
  console.error('Missing GITHUB_REPOSITORY, or GITHUB_TOKEN when merging is enabled.');
  process.exit(1);
}

const api = (process.env.GITHUB_API_URL || 'https://api.github.com').replace(/\/$/, '');
const headers = {
  Accept: 'application/vnd.github+json',
  ...(token ? { Authorization: `Bearer ${token}` } : {}),
  'X-GitHub-Api-Version': '2022-11-28'
};

async function gh(path, init = {}) {
  const res = await fetch(api + path, { ...init, headers: { ...headers, ...(init.headers || {}) } });
  const body = res.status === 204 ? null : await res.json().catch(() => null);
  if (!res.ok) {
    const err = new Error(`GitHub API ${res.status} for ${init.method || 'GET'} ${path}: ${body?.message || ''}`);
    err.status = res.status;
    throw err;
  }
  return body;
}

const enc = (p) => p.split('/').map(encodeURIComponent).join('/');

async function candidatePrs() {
  if (onlyPr) return [await gh(`/repos/${repo}/pulls/${onlyPr}`)];
  const prs = [];
  for (let page = 1; page <= 3; page++) {
    const batch = await gh(`/repos/${repo}/pulls?state=open&base=main&sort=created&direction=desc&per_page=100&page=${page}`);
    prs.push(...batch);
    if (batch.length < 100) break;
  }
  return prs.filter(pr => String(pr.head?.ref || '').startsWith('incoming/') && (!onlyBranch || pr.head.ref === onlyBranch));
}

// The PR's files and article Markdown at its head (fetched once per run).
const fetched = new Map();
async function articleOf(pr) {
  if (fetched.has(pr.number)) return fetched.get(pr.number);
  const files = await gh(`/repos/${repo}/pulls/${pr.number}/files?per_page=100`);
  const articleFile = files.find(f => /^src\/content\/articles\/.+\.md$/.test(f.filename));
  let article = '';
  if (articleFile) {
    const payload = await gh(`/repos/${repo}/contents/${enc(articleFile.filename)}?ref=${pr.head.sha}`);
    article = Buffer.from(payload.content || '', 'base64').toString('utf8');
  }
  fetched.set(pr.number, { files, article });
  return { files, article };
}

async function evaluate(pr) {
  const sha = pr.head.sha;
  const { files, article } = await articleOf(pr);
  const runs = (await gh(`/repos/${repo}/actions/runs?head_sha=${sha}&per_page=100`)).workflow_runs || [];
  return evaluatePublication({ pr, repo, files, article, runs });
}

const summary = [];
const merged = [];
if (!enabled) console.log('NUVELLUM_AUTOPUBLISH is not "on": evaluating only, nothing will be merged.');

// Publications already made count against the spacing gap and the daily cap. If they cannot be
// counted, nothing is merged this run (fail closed; the next sweep tries again).
let publications = [];
let countingFailed = false;
try {
  // GitHub sorts closed PRs by updated_at descending, and a PR cannot be
  // merged after its last update. Stop once an older PR is encountered: none
  // after it can have merged during the rolling 24-hour publication window.
  // This avoids the original 500-PR lifetime limit while still failing closed
  // on incomplete/invalid pagination.
  const closed = await recentClosedPulls(
    (page) => gh(`/repos/${repo}/pulls?state=closed&sort=updated&direction=desc&per_page=100&page=${page}`)
  );
  publications = closed;
}
catch (err) { countingFailed = true; console.warn(`Could not count recent publications (${err.message}); merging nothing this run.`); }

// Freshness sweep: close time-sensitive candidates that have waited too long. Only PRs older than STALE_HOURS
// are inspected, and held PRs are a person's decision, so they are left alone. Nothing is deleted.
const candidates = [];
for (const pr of await candidatePrs()) { // newest first: the freshest approved story is published first
  const held = (pr.labels || []).some(l => HOLD_LABELS.has(String(l.name || l).toLowerCase()));
  const ageHours = (Date.now() - Date.parse(pr.created_at || '')) / 3600000;
  if (held || !(ageHours > STALE_HOURS)) { candidates.push(pr); continue; }
  const { article } = await articleOf(pr);
  const reason = staleReason({ createdAt: pr.created_at, data: parseFrontmatter(article) || {}, now: Date.now() });
  if (!reason) { candidates.push(pr); continue; }
  if (dryRun) {
    console.log(`STALE PR #${pr.number} ${pr.head.ref} (dry run, not closed)\n      - ${reason}`);
    summary.push(`| #${pr.number} | stale (dry run) | ${reason} |`);
    continue;
  }
  try {
    try {
      await gh(`/repos/${repo}/labels`, { method: 'POST', body: JSON.stringify({ name: 'stale', color: 'bfbfbf', description: 'Time-sensitive candidate closed unpublished: newer news took priority' }) });
    } catch { /* the label already exists */ }
    await gh(`/repos/${repo}/issues/${pr.number}/labels`, { method: 'POST', body: JSON.stringify({ labels: ['stale'] }) });
    await gh(`/repos/${repo}/issues/${pr.number}/comments`, { method: 'POST', body: JSON.stringify({ body: `Closed by the Nuvellum publication gate as **stale**: ${reason}.\n\nNothing was deleted: the branch \`${pr.head.ref}\` and its article are kept. Reopen this PR to reconsider it.` }) });
    await gh(`/repos/${repo}/pulls/${pr.number}`, { method: 'PATCH', body: JSON.stringify({ state: 'closed' }) });
    console.log(`STALE PR #${pr.number} ${pr.head.ref} closed\n      - ${reason}`);
    summary.push(`| #${pr.number} | closed: stale | ${reason} |`);
  } catch (err) {
    // A stale story is never merged, even if closing it failed.
    console.warn(`::warning::PR #${pr.number} is stale but could not be closed: ${err.message}`);
    summary.push(`| #${pr.number} | stale (close failed) | ${reason} |`);
  }
}

for (const [i, pr] of candidates.entries()) {
  // Limit reached: everything still open stays queued for the next sweep. Stop here instead of evaluating
  // the rest, so a growing queue cannot exhaust the GITHUB_TOKEN API budget.
  if (!dryRun && (countingFailed || remainingToday(publications, cap) <= 0)) {
    const queued = candidates.length - i;
    console.log(`WAIT  ${queued} open incoming PR(s): daily limit reached (${cap} per 24h); queued for the next sweep`);
    summary.push(`| ${queued} open | queued | ${cap}/24h limit reached |`);
    break;
  }
  const result = await evaluate(pr);
  const label = `PR #${pr.number} ${pr.head.ref} @ ${pr.head.sha.slice(0, 7)}`;
  // A required check that has not finished yet is not a reason to involve a person. The gate used to
  // evaluate a candidate as soon as its first check completed, which reported "required check ... has not
  // run" for the rest, matched the human-review list below, and labelled the PR needs-human at birth. That
  // label is a permanent hold, so from 22 Dec 2026 nothing published. Wait for the checks instead: the
  // workflow_run that fires when the last one finishes, or the next 20-minute sweep, sees them green.
  // Gated on !dryRun because only a real run can label: a dry run keeps reporting the pending check as a
  // hold, which is what a diagnostic should show.
  // A check that has not finished, or one that finished badly, is a CI matter, not an editorial one. CI is
  // re-run; a "needs-human" label is permanent, and turning a transient failure into one is how the site went
  // quiet on 26 Dec 2026 (a GitHub API rate limit failed CodeQL, the story was labelled for a person who does
  // not exist, and it would never have published again). Wait and let the next check run or the sweep re-judge it.
  const checksNotGreen = result.reasons.length > 0
    && result.reasons.every(reason => /^required check "[^"]+" (?:has not run|is (?:queued|in_progress|waiting|pending|requested)|concluded (?:failure|cancelled|timed_out|action_required|stale))$/.test(reason));
  if (!result.publish && !dryRun && checksNotGreen) {
    console.log(`WAIT  ${label}\n      - ${result.reasons.join('\n      - ')}`);
    summary.push(`| #${pr.number} | waiting on checks | ${result.reasons.join('<br>')} |`);
    continue;
  }
  if (!result.publish) {
    // Explicit editorial/safety blocks need a person, not repeated automatic
    // retries. Mark them so observability excludes them from the stuck queue.
    // Only editorial and safety blocks deserve a person. A failed check never lands here (see checksNotGreen
    // above): it waits for the check to be re-run instead of becoming a hold nobody will clear.
    const humanReviewRequired = result.reasons.some(reason =>
      /legal-risk hold|parked for human review|sensitive story verification|reviewedBy is not|status is "review"|editorialReview is|human-led formats|reclassification required/i.test(reason)
    );
    if (!dryRun && humanReviewRequired && !(pr.labels || []).some(l => HOLD_LABELS.has(String(l.name || l).toLowerCase()))) {
      try {
        try {
          await gh(`/repos/${repo}/labels`, { method: 'POST', body: JSON.stringify({
            name: 'needs-human', color: 'd4c5f9',
            description: 'Requires human editorial review or correction before automatic publication'
          }) });
        } catch (err) {
          if (err.status !== 422) throw err; // The label already exists.
        }
        await gh(`/repos/${repo}/issues/${pr.number}/labels`, {
          method: 'POST', body: JSON.stringify({ labels: ['needs-human'] })
        });
        console.log(`FLAGGED ${label} for human review or CI repair`);
      } catch (err) {
        console.warn(`::warning::Could not mark PR #${pr.number} needs-human: ${err.message}`);
      }
    }
    console.log(`HOLD  ${label}\n      - ${result.reasons.join('\n      - ')}`);
    summary.push(`| #${pr.number} | hold | ${result.reasons.join('<br>')} |`);
    continue;
  }
  if (dryRun) {
    console.log(`READY ${label} (dry run, not merged)`);
    summary.push(`| #${pr.number} | ready (dry run) | all rules passed |`);
    continue;
  }
  // Spacing: a routine story waits for the next slot rather than following the previous one by minutes.
  // Breaking and developing stories skip this; they are the reason a queue must not hold anything.
  const urgent = isBreaking(parseFrontmatter((await articleOf(pr)).article) || {});
  if (!urgent && publishedInGap(publications) > 0) {
    console.log(`QUEUE ${label}\n      - next publication slot opens within ${MIN_GAP_MINUTES} minutes; this story waits for it`);
    summary.push(`| #${pr.number} | queued | spaced publication: one story per ${MIN_GAP_MINUTES} minutes |`);
    continue;
  }
  try {
    // Pinning `sha` makes GitHub refuse the merge if anything was pushed
    // after this evaluation.
    await gh(`/repos/${repo}/pulls/${pr.number}/merge`, {
      method: 'PUT',
      body: JSON.stringify({
        sha: pr.head.sha,
        merge_method: 'squash',
        commit_title: `publish: ${result.title || result.slug} (#${pr.number})`,
        commit_message: 'Automatically published by the Nuvellum publication gate after editorial clearance and all required repository checks passed.'
      })
    });
    console.log(`MERGED ${label}${urgent ? ' (breaking/developing: spacing gap skipped)' : ''}`);
    publications = [...publications, { head: { ref: pr.head.ref }, merged_at: new Date().toISOString() }];
    if (result.slug) merged.push(result.slug);
    summary.push(`| #${pr.number} | merged | all rules passed |`);
    if (deleteBranch) {
      try { await gh(`/repos/${repo}/git/refs/heads/${enc(pr.head.ref)}`, { method: 'DELETE' }); }
      catch (err) { console.warn(`Merged, but could not delete ${pr.head.ref}: ${err.message}`); }
    }
  } catch (err) {
    console.error(`FAILED to merge ${label}: ${err.message}`);
    summary.push(`| #${pr.number} | merge failed | ${err.message} |`);
    process.exitCode = 1;
  }
}

// Downstream of publication: branded social cards. A failure here never undoes the merge; the card
// workflow's own sweep also catches any story this dispatch misses.
if (merged.length) {
  try {
    await gh(`/repos/${repo}/actions/workflows/${CARD_WORKFLOW}/dispatches`, { method: 'POST', body: JSON.stringify({ ref: 'main', inputs: { slugs: merged.join(' ') } }) });
    console.log(`Dispatched ${CARD_WORKFLOW} for ${merged.join(', ')}`);
  } catch (err) {
    console.warn(`::warning::Merged, but could not dispatch ${CARD_WORKFLOW}: ${err.message}`);
  }
}

if (process.env.GITHUB_STEP_SUMMARY && summary.length) {
  const { appendFileSync } = await import('node:fs');
  appendFileSync(process.env.GITHUB_STEP_SUMMARY, `### Nuvellum publication gate${dryRun ? ' (evaluation only)' : ''}\n\n| PR | Decision | Reasons |\n| --- | --- | --- |\n${summary.join('\n')}\n`);
}

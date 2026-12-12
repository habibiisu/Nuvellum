// Daily list of editorial PRs that are waiting on a person.
//
// Held PRs are never merged and never closed by the gate, so without this they age out
// of sight. Runs from the default branch in the observability workflow: it refreshes one
// persistent issue (never a new issue per run) and pings the owner at most once a day.
//
// Env: GITHUB_TOKEN, GITHUB_REPOSITORY, GITHUB_REPOSITORY_OWNER, TELEGRAM_BOT_TOKEN,
//      TELEGRAM_ALERT_CHAT_ID, NUVELLUM_NEWSROOM_CRON_RUNS (default 96), DRY_RUN=1.
import {
  HOLD_MARKER, HOLD_ISSUE_TITLE, buildHoldsDigest, classifyHold, shouldNotify
} from './lib/holds.mjs';

const repo = process.env.GITHUB_REPOSITORY || '';
const token = process.env.GITHUB_TOKEN || '';
const owner = process.env.GITHUB_REPOSITORY_OWNER || repo.split('/')[0] || '';
const configuredRuns = Number(process.env.NUVELLUM_NEWSROOM_CRON_RUNS || 96);
const dryRun = process.env.DRY_RUN === '1';
const NEWSROOM_WORKFLOW = 'Nuvellum newsroom migration';
const LABEL = 'ops-report';

if (!repo || !token) {
  console.error('Missing GITHUB_REPOSITORY or GITHUB_TOKEN.');
  process.exit(1);
}

async function gh(path, init = {}) {
  const res = await fetch(`https://api.github.com/repos/${repo}${path}`, {
    ...init,
    headers: {
      Authorization: `Bearer ${token}`,
      Accept: 'application/vnd.github+json',
      'X-GitHub-Api-Version': '2022-11-28',
      ...(init.headers || {})
    }
  });
  const body = res.status === 204 ? null : await res.json().catch(() => null);
  if (!res.ok) throw new Error(`GitHub API ${res.status} for ${init.method || 'GET'} ${path}: ${body?.message || ''}`);
  return body;
}

const enc = (p) => p.split('/').map(encodeURIComponent).join('/');

async function openIncomingPrs() {
  const prs = [];
  for (let page = 1; page <= 2; page++) {
    const batch = await gh(`/pulls?state=open&base=main&sort=created&direction=desc&per_page=100&page=${page}`);
    prs.push(...batch);
    if (batch.length < 100) break;
  }
  return prs.filter((pr) => String(pr.head?.ref || '').startsWith('incoming/'));
}

async function articleOf(pr) {
  try {
    const files = await gh(`/pulls/${pr.number}/files?per_page=100`);
    const article = files.find((f) => /^src\/content\/articles\/.+\.md$/.test(f.filename));
    if (!article) return '';
    const payload = await gh(`/contents/${enc(article.filename)}?ref=${pr.head.sha}`);
    return Buffer.from(payload.content || '', 'base64').toString('utf8');
  } catch (err) {
    console.warn(`::warning::Could not read the article for PR #${pr.number}: ${err.message}`);
    return '';
  }
}

async function scheduledRuns24h(now) {
  try {
    const runs = (await gh('/actions/runs?per_page=100')).workflow_runs || [];
    return runs.filter((r) => r.name === NEWSROOM_WORKFLOW && r.event === 'schedule'
      && now - Date.parse(r.created_at) <= 24 * 3600000).length;
  } catch (err) {
    console.warn(`::warning::Could not read newsroom runs: ${err.message}`);
    return null;
  }
}

async function existingIssue() {
  const issues = await gh(`/issues?state=open&labels=${LABEL}&per_page=50`);
  return (issues || []).find((i) => String(i.body || '').includes(HOLD_MARKER)) || null;
}

async function deliver(text) {
  const bot = process.env.TELEGRAM_BOT_TOKEN;
  const chat = process.env.TELEGRAM_ALERT_CHAT_ID;
  if (!bot || !chat || dryRun) return false;
  const res = await fetch(`https://api.telegram.org/bot${bot}/sendMessage`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ chat_id: chat, text: text.slice(0, 3900), disable_web_page_preview: true })
  });
  if (!res.ok) throw new Error(`Telegram alert HTTP ${res.status}`);
  return true;
}

const now = Date.now();
const prs = await openIncomingPrs();
const rows = [];
for (const pr of prs) {
  rows.push(classifyHold({ pr, article: await articleOf(pr), now }));
}
const runs = await scheduledRuns24h(now);
const digest = buildHoldsDigest(rows, { now, scheduledRuns24h: runs, configuredRuns24h: configuredRuns, owner });
const parked = rows.filter((r) => r.bucket !== 'ready');

if (dryRun) {
  console.log(digest);
  process.exit(0);
}

const existing = await existingIssue();
let notified = false;
if (existing) {
  await gh(`/issues/${existing.number}`, { method: 'PATCH', body: JSON.stringify({ title: HOLD_ISSUE_TITLE, body: digest }) });
  console.log(`Refreshed hold report #${existing.number} (${parked.length} parked).`);
  if (shouldNotify(existing.body, now)) {
    notified = await deliver(`Nuvellum newsroom: ${parked.length} editorial PR(s) waiting on you.\n${parked.slice(0, 8).map((r) => `#${r.number} ${r.label}: ${r.title.slice(0, 80)}`).join('\n')}`);
  }
} else {
  try {
    await gh('/labels', { method: 'POST', body: JSON.stringify({ name: LABEL, color: '0e8a16', description: 'Recurring report for the repository owner' }) });
  } catch (err) {
    if (err.message.indexOf('422') === -1) console.warn(`::warning::Could not create the ${LABEL} label: ${err.message}`);
  }
  const created = await gh('/issues', { method: 'POST', body: JSON.stringify({ title: HOLD_ISSUE_TITLE, body: digest, labels: [LABEL] }) });
  console.log(`Opened hold report #${created.number} (${parked.length} parked).`);
  notified = await deliver(`Nuvellum newsroom: ${parked.length} editorial PR(s) waiting on you.\n${parked.slice(0, 8).map((r) => `#${r.number} ${r.label}: ${r.title.slice(0, 80)}`).join('\n')}`);
}
console.log(JSON.stringify({ stage: 'holds_report', open: rows.length, parked: parked.length, telegram: notified, newsroom_runs_24h: runs }));

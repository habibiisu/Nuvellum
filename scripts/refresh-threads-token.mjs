// Refreshes the long-lived Threads access token and writes it back to the repository secret.
//
// A workflow can read a secret but cannot write one, so this needs a fine-grained personal access
// token with "Secrets: write" on this repository, stored as THREADS_REFRESH_PAT. Until that secret
// exists the job is dormant: it logs and exits 0 rather than failing once a month.
//
// Threads long-lived tokens last 60 days and every refresh resets the clock, so the schedule runs
// twice a month and the poster's token never approaches expiry. The token is never printed.

import { execFileSync } from 'node:child_process';

const token = process.env.THREADS_TOKEN || '';
const pat = process.env.THREADS_REFRESH_PAT || '';
const repo = process.env.GITHUB_REPOSITORY || '';

if (!pat) {
  console.log('Dormant: THREADS_REFRESH_PAT is not configured, so nothing was refreshed.');
  process.exit(0);
}
if (!token) {
  console.log('Dormant: THREADS_TOKEN is not configured, so there is nothing to refresh.');
  process.exit(0);
}
if (!repo) {
  console.error('Missing GITHUB_REPOSITORY.');
  process.exit(1);
}

const url = `https://graph.threads.net/refresh_access_token?grant_type=th_refresh_token&access_token=${encodeURIComponent(token)}`;
const res = await fetch(url, { signal: AbortSignal.timeout(20000) });
const body = await res.json().catch(() => null);

if (!res.ok || !body?.access_token) {
  console.error(`Refresh failed: HTTP ${res.status}${body?.error?.message ? ` ${body.error.message}` : ''}`);
  process.exit(1);
}

const days = Math.round(Number(body.expires_in || 0) / 86400);

// gh is preinstalled on GitHub runners and does the libsodium sealing for us; no dependency needed.
execFileSync('gh', ['secret', 'set', 'THREADS_TOKEN', '--repo', repo, '--body', body.access_token], {
  env: { ...process.env, GH_TOKEN: pat },
  stdio: ['ignore', 'inherit', 'inherit']
});

console.log(`THREADS_TOKEN refreshed; the new token is valid for about ${days} days.`);

import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { MIN_GAP_MINUTES } from '../scripts/lib/publication-chain.mjs';

const ticker = readFileSync('.github/workflows/ticker.yml', 'utf8');
const runBlocks = ticker.split(/^\s*run: \|\s*$/m).slice(1).map((b) => b.split(/^\s{6}- name:/m)[0]);

test('the ticker chains itself with a dispatch instead of trusting cron', () => {
  assert.match(ticker, /workflow_dispatch:/, 'a dispatch can start a tick');
  assert.match(ticker, /gh workflow run ticker\.yml/, 'each tick hands the chain on');
  assert.match(ticker, /sleep \$\(\( INTERVAL_MINUTES \* 60 \)\)/, 'it waits one interval before handing on');
  assert.match(ticker, /actions: write/, 'dispatching another workflow needs actions: write');
  assert.match(ticker, /group: nuvellum-ticker/, 'two chains never run at once');
  assert.match(ticker, /cancel-in-progress: false/);
  assert.match(ticker, /timeout-minutes:/, 'a tick cannot sleep forever');
});

test('a tick dispatches the gate and the newsroom with the inputs each one needs', () => {
  assert.match(ticker, /gh workflow run auto-publish\.yml[^\n]*-f dry_run=false/,
    'the gate defaults to a dry run, so a dispatch must say otherwise or nothing would ever merge');
  assert.match(ticker, /gh workflow run newsroom-migration\.yml[^\n]*-f mode=production/,
    'the newsroom needs its production mode, or a dispatch only checks feeds');
});

test('the ticker has its own kill switch and leaves the existing ones alone', () => {
  assert.match(ticker, /if: vars\.NUVELLUM_TICKER != 'off'/, 'one variable stops the chain');
  assert.doesNotMatch(ticker, /vars\.NUVELLUM_AUTOPUBLISH/, 'the gate keeps deciding its own merges');
  assert.doesNotMatch(ticker, /vars\.NUVELLUM_NEWSROOM_LIVE/, 'the newsroom keeps deciding its own writes');
  assert.doesNotMatch(ticker, /contents: write|pull-requests: write/, 'the ticker dispatches, it never writes');
});

test('the default interval is short enough to catch a publication slot as it opens', () => {
  const interval = Number(ticker.match(/NUVELLUM_TICK_INTERVAL_MINUTES \|\| '(\d+)'/)[1]);
  assert.ok(interval <= MIN_GAP_MINUTES, `a ${interval}-minute tick must land inside the ${MIN_GAP_MINUTES}-minute gap so the next slot is used promptly`);
  assert.ok(interval < 60, 'a slower tick than an hour would leave cleared stories waiting');
  const newsroomEvery = Number(ticker.match(/NUVELLUM_TICK_NEWSROOM_EVERY \|\| '(\d+)'/)[1]);
  assert.ok(newsroomEvery >= 1, 'every tick, or slower');
});

test('the scheduled backstop stands down when a chain is already running', () => {
  assert.match(ticker, /if: github\.event_name == 'schedule'/, 'only the backstop checks for a running chain');
  assert.match(ticker, /status == "in_progress" or \.status == "queued"/);
  assert.match(ticker, /STAND_DOWN=1/);
  const guarded = ticker.match(/if: env\.STAND_DOWN != '1'/g) || [];
  assert.equal(guarded.length, 4, 'every step after the check honours the stand-down');
});

test('no untrusted input is interpolated into a shell step', () => {
  for (const block of runBlocks) {
    assert.doesNotMatch(block, /\$\{\{\s*(inputs|github\.event|github\.head_commit)/,
      'inputs reach the shell through env, never through expression interpolation');
  }
});

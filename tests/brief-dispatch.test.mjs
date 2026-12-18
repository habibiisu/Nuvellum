import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const observability = readFileSync('.github/workflows/observability.yml', 'utf8');
const briefSend = readFileSync('.github/workflows/brief-send.yml', 'utf8');
const job = observability.slice(observability.indexOf('brief-dispatch:'));

test('observability hands the Brief to the sender when its own cron is late', () => {
  assert.match(job, /gh workflow run brief-send\.yml[^\n]*-f send=true/,
    'a dispatch is dry-run unless it asks for a send, so the dispatch must say send=true');
  assert.match(job, /actions: write/, 'dispatching another workflow needs actions: write');
  assert.match(job, /timeout-minutes:/, 'the dispatch cannot hang');
});

test('the dispatch waits for the delivery window and stops at the Cairo day boundary', () => {
  assert.match(job, /-lt 617/, 'nothing is dispatched before 06:17 UTC, the issue\'s own delivery time');
  assert.match(job, /-ge 2200/, 'nothing is dispatched after Cairo midnight, so an issue is never dated a day early');
});

test('a dispatch stands down while a real Brief run is already in flight', () => {
  assert.match(job, /status == "in_progress" or \.status == "queued"/);
  assert.match(job, /\.event != "push"/,
    'a push run is always a dry run, so it can never send and must not block the dispatch');
});

test('the dispatch has its own kill switch and leaves the sender alone', () => {
  assert.match(job, /if: vars\.NUVELLUM_BRIEF_DISPATCH != 'off'/, 'one variable stops the dispatch');
  assert.match(briefSend, /group: nuvellum-brief-send/, 'the sender keeps its own concurrency group');
  assert.doesNotMatch(job, /contents: write|pull-requests: write/, 'the dispatch dispatches, it never writes');
  assert.match(job, /already-sent-today|sender will report/, 'the day\'s single issue is the sender\'s call, not the dispatcher\'s');
});

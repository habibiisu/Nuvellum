import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const read = (path) => readFileSync(path, 'utf8');
const observability = read('.github/workflows/observability.yml');
const socialPublish = read('.github/workflows/social-publish.yml');
const briefSend = read('.github/workflows/brief-send.yml');

// Every workflow that hands the Brief to the sender. Observability runs every six hours;
// social publish runs hourly and is also dispatched as each story's cards are rendered.
const dispatchers = [
  { name: 'observability', wf: observability },
  { name: 'social publish', wf: socialPublish }
];

const jobOf = (wf) => wf.slice(wf.indexOf('brief-dispatch:'));

for (const { name, wf } of dispatchers) {
  test(`${name} hands the Brief to the sender when its own cron is late`, () => {
    assert.match(wf, /brief-dispatch:/, 'the dispatch job is present');
    const job = jobOf(wf);
    assert.match(job, /gh workflow run brief-send\.yml[^\n]*-f send=true/,
      'a dispatch is dry-run unless it asks for a send, so the dispatch must say send=true');
    assert.match(job, /actions: write/, 'dispatching another workflow needs actions: write');
    assert.match(job, /timeout-minutes:/, 'the dispatch cannot hang');
  });

  test(`${name}: the dispatch waits for the delivery window and stops at the Cairo day boundary`, () => {
    const job = jobOf(wf);
    assert.match(job, /-lt 617/, 'nothing is dispatched before 06:17 UTC, the issue\'s own delivery time');
    assert.match(job, /-ge 2200/, 'nothing is dispatched after Cairo midnight, so an issue is never dated a day early');
  });

  test(`${name}: a dispatch stands down while a real Brief run is already in flight`, () => {
    const job = jobOf(wf);
    assert.match(job, /status == "in_progress" or \.status == "queued"/);
    assert.match(job, /\.event != "push"/,
      'a push run is always a dry run, so it can never send and must not block the dispatch');
  });

  test(`${name}: the dispatch has its own kill switch and leaves the sender alone`, () => {
    const job = jobOf(wf);
    assert.match(job, /if: vars\.NUVELLUM_BRIEF_DISPATCH != 'off'/, 'one variable stops every dispatch');
    assert.match(briefSend, /group: nuvellum-brief-send/, 'the sender keeps its own concurrency group');
    assert.doesNotMatch(job, /contents: write|pull-requests: write/, 'the dispatch dispatches, it never writes');
    assert.match(job, /already-sent-today|sender will report/, 'the day\'s single issue is the sender\'s call, not the dispatcher\'s');
  });
}

test('every copy of the dispatch job is the same job, so the copies cannot drift', () => {
  const normalise = (wf) => jobOf(wf).split('\n').map((line) => line.trimEnd()).join('\n').trim();
  assert.equal(normalise(socialPublish), normalise(observability),
    'the social publish copy must match the observability copy exactly');
});

test('the extra caller is a workflow that runs far more often than observability', () => {
  assert.match(socialPublish, /cron: "35 \* \* \* \*"/, 'social publish fires hourly');
  assert.match(observability, /cron: "23 \*\/6 \* \* \*"/, 'observability fires every six hours');
});

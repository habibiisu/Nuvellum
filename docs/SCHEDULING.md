# Scheduling: what drives the pipeline, and how to stop it

GitHub's scheduler is best-effort. In this repository it delivers a small fraction of the
fires it is asked for: measured 2026-11-08..2026-12-13, every scheduled workflow here ran
**two or three times a day whatever its cron said**. The newsroom asked for 96 runs a day
and got 2-3; the publication gate asked for 72 and swept once in a morning. A cleared story
could therefore sit for hours, and a queued story could sit indefinitely.

A `workflow_dispatch` is a queued request with a run attached, not a hint, so the pipeline
is driven by dispatches and cron is only a backstop.

## The ticker

`.github/workflows/ticker.yml` chains itself:

1. dispatches the publication gate (`auto-publish.yml`, `dry_run=false`);
2. dispatches the newsroom (`newsroom-migration.yml`, `mode=production`) when the tick is due;
3. waits one interval;
4. dispatches the next tick.

| Variable | Default | What it does |
| --- | --- | --- |
| `NUVELLUM_TICKER` | unset (on) | Set to `off` to stop the chain. The tick in flight finishes its work and does not hand on. |
| `NUVELLUM_TICK_INTERVAL_MINUTES` | `13` | One tick every 13 minutes, just over the gate's 12-minute publication gap. |
| `NUVELLUM_TICK_NEWSROOM_EVERY` | `4` | A newsroom run every fourth tick, i.e. hourly (the owner's requested cadence, 2026-10-01). `0` drives the gate only. |

The ticker dispatches; it never writes. It has `actions: write` and `contents: read` only,
and it does not touch either existing kill switch: `NUVELLUM_AUTOPUBLISH` still decides
whether the gate may merge, and `NUVELLUM_NEWSROOM_LIVE` still decides whether the newsroom
may write. A dispatched run is subject to both exactly like a scheduled one.

`ticker.yml` also has a `schedule` of its own, four fires an hour. It is a backstop, not a
driver: when it fires and a chain is already running (an `in_progress` or `queued` ticker
run), it stands down. If the chain ever dies, that backstop restarts it.

## Turning it off

- **Pause everything automated:** set `NUVELLUM_TICKER=off`. The chain stops within one
  interval; cron backstops still fire but stand down because the job's `if:` refuses them.
- **Stop publishing but keep drafting:** `NUVELLUM_AUTOPUBLISH=off` (the gate then evaluates
  and merges nothing) or `NUVELLUM_NEWSROOM_LIVE=off` (the newsroom stops writing).
- **Stop it for good:** delete `.github/workflows/ticker.yml`, or disable it under
  Actions → Nuvellum ticker → `⋯` → Disable workflow.

## Cost

No new service, no new account, no new token. The ticker uses the `GITHUB_TOKEN` every
Actions run already has, and the repository is public, so Actions minutes are free. What it
does consume is runner time: one `ubuntu-latest` job is asleep for most of each tick, so
roughly one runner is occupied continuously. If this repository ever moves to a private
plan where minutes are billed, that is the line to watch.

## Other options that were considered

- **Vercel Schedules (Beta, all plans).** A static schedule in `vercel.json` can hit a route
  every 15 minutes even on Hobby (the older Cron Jobs feature is once-a-day on Hobby). It
  would move the driver off GitHub entirely, but the route needs a GitHub token with
  `actions: write` stored in the Vercel project's environment, and a secret to authenticate
  the scheduler call. That is a second long-lived credential in a second system for the same
  result, so it is documented here rather than built.
- **A third-party cron service** (cron-job.org, EasyCron, Cloudflare Workers). Rejected: it
  means a new account and a new token outside the accounts the owner already has.

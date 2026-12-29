# Nuvellum editorial pipeline

## Goal

Nuvellum runs without a permanent human copy desk. Source material passes through automated editorial gates, is proposed on an `incoming/**` branch, is validated by repository checks, and is published only when every gate agrees the story is ready. Anything uncertain does not publish.

Git is the audit trail. Vercel deploys only from `main`.

## Flow

1. **n8n newsroom** (canonical workflow: `n8n/workflows/`)
   1. Reads the approved RSS sources (`docs/SOURCE_MATRIX.md`).
   2. Normalizes and deduplicates source URLs.
   3. Extracts the source text and rejects thin sources.
   4. Drafts the article.
   5. Runs the editorial/risk review.
   6. Runs the dedicated verification pass on sensitive stories.
   7. Generates the SVG art.
   8. Commits the result to `incoming/<slug>-<source-hash>`.
   9. The contract it must follow is in `n8n/README.md`.
2. **Checks on the pushed commit.** Build, Security, CodeQL and the Editorial duplicate guard all run on `push` to `incoming/**`.
3. **PR for the audit trail.** `auto-open-editorial-pr.yml` opens the PR.
4. **Publication gate.** `auto-publish.yml` runs `scripts/auto-publish.mjs` from `main`. It squash-merges the PR only if every rule below holds, pinned to the exact commit it evaluated.
5. **Deploy.** Vercel deploys `main`.

### Why checks run on `push`

GitHub does not treat events created with the built-in `GITHUB_TOKEN` like normal events. The auto-opened PR is created with that token. On 2026-09-26 the `pull_request` runs for bot-opened PRs #28 and #29 were created, but GitHub parked every one of them as **`action_required`**: waiting for manual approval and never executed. The only checks on those PRs were therefore `open-pr` and a failing Vercel preview.

n8n pushes with its own credential, which shows as actor `Sh-010`. `push` workflows therefore run normally on `incoming/**`, and their results attach to the exact head commit the PR displays.

The gate ignores the parked `action_required` runs. It judges each required check by its latest run that actually executed on that commit. `pull_request` triggers remain for human-opened PRs.

## Publication policy

| | Low-risk | Sensitive |
| --- | --- | --- |
| `origin` | `automation` | `automation` |
| `status` | `published` | `published` |
| `editorialReview` | `passed` | `passed` |
| `verification` | absent or `cleared` | **`cleared`** |
| `reviewedBy` | any | **`Nuvellum Verification Pipeline`** |
| `regions` / `countries` | explicit arrays, `[]` allowed | explicit arrays, `[]` allowed |
| Build, Security checks, CodeQL, Editorial duplicate guard | all `success` on the head commit | all `success` on the head commit |

The gate also requires all of the following:

- The PR is open, not a draft, targets `main`, and comes from an `incoming/**` branch in this repository.
- It adds exactly one **new** article, plus optionally that article's own `public/generated/ai/<slug>.svg`, and nothing else. Automation cannot edit published articles, workflows or scripts.
- The PR has no `hold`, `do-not-publish` or `needs-human` label.
- The format is not Opinion, Essay, Ideas or Review. Those stay human-led.
- New automated stories explicitly declare `regions` and `countries`. Missing or malformed geography metadata is held before publication.
- **The story adds something** (`substanceProblems` in `scripts/lib/newsroom.mjs`): it either reports more than one outlet (`sourceUrls` covering two or more domains) or links the reporting it cites from its own text. The newsroom works from one source at a time, so `scripts/newsroom-engine.py` always writes that source into the story as a closing citation (`citation_block`); a single-source draft therefore publishes, with the link a reader can follow. A single-source rewrite with no citation never publishes, however clean the rest of its metadata is. "A better angle" is allowed by the editorial standard but cannot be judged by a program, so it does not satisfy this on its own.

### Publishing volume and spacing

At most **4 stories a day** (`MAX_DAILY_CAP` in `scripts/lib/publication-chain.mjs`), and at most one story every **three hours** (`MIN_GAP_MINUTES`). The ceiling used to track the Vercel Hobby deployment budget; it now tracks what the reporting can support. Search engines indexed the homepage of this site and none of its stories, and a stream of single-source rewrites is what made that happen, so volume is a cost rather than a benefit until stories are being indexed again.

The spacing matters as much as the ceiling. GitHub delivers this repository's scheduled workflows two or three times a day whatever their cron asks for, so a run that clears three stories used to publish all three within half an hour and leave the front page untouched for eight. One story per three-hour slot spreads the same four across the day.

Two rules keep the spacing from becoming its own problem:

- The gap stays well inside the stale window (3 hours against `STALE_HOURS` 6), so a story waiting for a slot is never closed as stale while it waits. `publication-chain.mjs` checks the two constants against each other at import.
- A story explicitly flagged **breaking** or **developing** (`isBreaking`) skips the spacing gap and is limited only by the daily cap. Plain `News` does not qualify — nearly every automated story is News, and treating that as urgent would make the spacing meaningless.

Failed or uncertain stories never publish, and this is enforced in two places:

- The content validator rejects any article marked `published` whose `editorialReview` or `verification` is `failed` or `uncertain`. It also rejects `reviewedBy: "Nuvellum Verification Pipeline"` without `verification: "cleared"`.
- The gate requires the positive values above. A missing field counts as not cleared.

Sensitive coverage includes politics and elections, armed conflict, crime accusations, deaths or serious harm, security/privacy incidents, lawsuits, and serious legal or reputational claims.

### The human stop

A sensitive story that passed the verification pass publishes automatically, exactly like a low-risk one. Three narrow families still wait for a person, whatever the models say:

- allegations of wrongdoing against a named private individual;
- a death or a court proceeding;
- anything naming a minor.

`scripts/newsroom-engine.py` checks the headline and standfirst for a death, a court proceeding or a minor, and every sentence for an allegation against a named individual, then writes `humanReview: "<reason>"` with `status: "review"` and `verification: "uncertain"`. The gate repeats the same check on the article text (`legalRiskReasons` in `scripts/lib/editorial.mjs`), so a missed model flag cannot publish one of these. Those PRs carry `needs-human` and are listed in the holds report below.

The deterministic escalation that marks a story sensitive in the first place is narrow too: politics and elections, armed conflict, crime, legal allegations and serious harm, matched in the headline, or by two distinct terms in the standfirst. Everything else is left to the review and verification passes. Measured on 528 live feed items, the previous list escalated 23% of them; this one escalates 12%.

## The GitHub Actions newsroom

`scripts/newsroom-engine.py` runs from `.github/workflows/newsroom-migration.yml` (cron `2,17,32,47 * * * *`, every 15 minutes) as an alternative to n8n. Without `--write` it never touches GitHub.

- One run submits up to `--max-submissions` stories (default 3) from up to `--max-candidates` candidates (default 6), inside the per-run Gemini request budget. A run that exhausts the budget stops cleanly and reports `gemini_budget_exhausted`.
- GitHub's scheduler is best-effort. Measured 2026-11-08 to 2026-12-12, this workflow ran two or three times a day whatever its cron asked for, and every other scheduled workflow in the repository behaved the same way, so the cadence is a platform limit rather than a cron bug. The workflow keeps the cron and also accepts `workflow_dispatch` with `mode: production`, which runs the same production path (`--write`, auto-publish, kill switch honoured). An external scheduler can drive that mode when GitHub drops runs.
- The publication gate still merges at most one story every three hours and at most four a day, so a multi-story run cannot publish more than the daily ceiling.

## What a published story shows

- **Sources.** Every story links the reporting it was written from, in a `Sources` block at the foot of the article (`src/pages/article/[slug].astro`), with `target="_blank"` and `rel="noopener noreferrer"`. The internal `sourceNote` and any ingestion metadata stay private, and `scripts/check-build-output.mjs` enforces both halves of that rule on the built page.
- **Images.** `scripts/optimize-images.mjs` re-encodes every story photograph to WebP at 480/900/1400 px (long edge capped at 1400) into the build-only public directory and writes a manifest the homepage renderer reads to emit `srcset`, `sizes`, `width` and `height`. Originals are untouched and nothing generated is committed.

## Holds report

`scripts/newsroom-holds.mjs` runs in the observability workflow and refreshes one issue, **"Newsroom: waiting on a human"** (label `ops-report`), with every open `incoming/**` PR that is parked, why, and what to do with it. It pings the owner at most once a day. Held PRs are never merged and never closed by the gate, so this list is what keeps them from rotting silently.

Articles published before these fields existed are unaffected. The new rules only restrict values that are present, and the gate only acts on new PRs.

## Rollout and kill switch

- The gate merges nothing until the repository variable `NUVELLUM_AUTOPUBLISH` is set to `on` (**Settings → Secrets and variables → Actions → Variables**). Until then it only evaluates and writes its decisions to the run summary.
- To evaluate a PR manually, go to **Actions → Auto-publish verified editorial stories → Run workflow**, enter the PR number, and keep "dry run" ticked.
- To stop one story, add the `hold` label to its PR.
- To stop everything, set `NUVELLUM_AUTOPUBLISH` to `off`.
- Required repository setting: **Settings → Actions → General → Workflow permissions → "Allow GitHub Actions to create and approve pull requests"**. Auto-open needs it.
- **Protect `main` with a branch protection rule or repository ruleset.** Require changes through pull requests and require Build Nuvellum, Security checks, CodeQL and Editorial duplicate guard. Do not require human approvals, because the publication gate is the automated approval policy.
- The gate deletes an `incoming/**` branch only after it has merged that branch. The PR keeps the full history.

## Duplicate protection

1. n8n deduplicates candidates against published stories and in-flight branches.
2. `scripts/validate-content.mjs` rejects a source or title already published on `main`.
3. The Editorial duplicate guard compares the branch's sources with every other in-flight editorial branch: open PRs, and `incoming/**` branches without a closed PR. The oldest branch wins and newer duplicates fail. Branches whose story already reached `main` are ignored.

## Credentials

- **Gemini:** drafting, review, verification and SVG generation, stored in the n8n credential store.
- **GitHub (n8n):** a fine-grained token limited to Nuvellum with Contents read/write.
- **GitHub Actions:** the built-in token opens and merges PRs.

Never place tokens in Code nodes, workflow exports, article files or the repository. `scripts/check-n8n-exports.mjs` fails CI if a committed export contains one.

## Publication contract

- Machine-readable payload: `docs/article-payload.schema.json`
- Human-editable template: `docs/article-template.md`
- Validation: `scripts/validate-content.mjs`
- Policy source of truth: `scripts/lib/editorial.mjs`

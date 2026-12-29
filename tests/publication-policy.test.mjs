import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  evaluatePublication, contentPolicyErrors, duplicateConflicts, normalizeSource,
  REQUIRED_CHECKS, VERIFICATION_REVIEWER
} from '../scripts/lib/editorial.mjs';

const REPO = 'Sh-010/Nuvellum';
const SLUG = 'a-new-story';

function md(fields = {}) {
  const base = {
    title: 'A new story', dek: 'Standfirst', section: 'World', type: 'News',
    status: 'published', origin: 'automation', risk: 'low', editorialReview: 'passed',
    regions: ['north-america'], countries: ['United States'],
    sourceUrls: ['https://example.com/a'], sourceNote: 'Prepared from Example News reporting.', image: '/generated/ai/a-new-story.svg', ...fields
  };
  const fm = Object.entries(base).filter(([, v]) => v !== undefined)
    .map(([k, v]) => `${k}: ${Array.isArray(v) ? JSON.stringify(v) : JSON.stringify(String(v))}`).join('\n');
  return `---\n${fm}\n---\n\n${BODY}\n`;
}

const BODY = 'The reporting describes a measured development with named officials, dates and figures. The reporting describes a measured development with named officials, dates and figures. The reporting describes a measured development with named officials, dates and figures. The reporting describes a measured development with named officials, dates and figures. The reporting describes a measured development with named officials, dates and figures. The reporting describes a measured development with named officials, dates and figures. The reporting describes a measured development with named officials, dates and figures. The reporting describes a measured development with named officials, dates and figures. The reporting describes a measured development with named officials, dates and figures. The reporting describes a measured development with named officials, dates and figures. The reporting describes a measured development with named officials, dates and figures. The reporting describes a measured development with named officials, dates and figures. The reporting describes a measured development with named officials, dates and figures. The reporting describes a measured development with named officials, dates and figures. The reporting describes a measured development with named officials, dates and figures. The reporting describes a measured development with named officials, dates and figures. The figures are from [the original report](https://example.com/a).';

const sensitiveCleared = { risk: 'sensitive', verification: 'cleared', reviewedBy: VERIFICATION_REVIEWER };

function input(over = {}) {
  const sha = 'abc1234def';
  return {
    repo: REPO,
    pr: {
      state: 'open', draft: false, labels: [],
      base: { ref: 'main' },
      head: { ref: `incoming/${SLUG}-1a2b3c4d`, sha, repo: { full_name: REPO } },
      ...(over.pr || {})
    },
    files: over.files || [
      { filename: `src/content/articles/${SLUG}.md`, status: 'added' },
      { filename: `public/generated/ai/${SLUG}.svg`, status: 'added' }
    ],
    article: over.article ?? md(over.fields),
    runs: over.runs || REQUIRED_CHECKS.map(name => ({ name, event: 'push', status: 'completed', conclusion: 'success', created_at: '2026-09-26T10:00:00Z' }))
  };
}

const ok = (i) => { const r = evaluatePublication(i); assert.equal(r.publish, true, r.reasons.join('; ')); };
const no = (i, re) => { const r = evaluatePublication(i); assert.equal(r.publish, false); if (re) assert.match(r.reasons.join('\n'), re); };

// ---- Low-risk ----------------------------------------------------------
test('low-risk: publishes after editorial review passed and all checks green', () => ok(input()));
test('low-risk: publishes without AI art', () => ok(input({ files: [{ filename: `src/content/articles/${SLUG}.md`, status: 'added' }] })));
test('low-risk: blocked without editorial review', () => no(input({ fields: { editorialReview: undefined } }), /editorialReview/));
test('low-risk: blocked when editorial review failed', () => no(input({ fields: { editorialReview: 'failed' } }), /editorialReview/));
test('low-risk: blocked when status is review', () => no(input({ fields: { status: 'review' } }), /status/));
test('low-risk: blocked if a verification ran and did not clear', () => no(input({ fields: { verification: 'uncertain' } }), /verification/));

// ---- Sensitive ---------------------------------------------------------
test('sensitive: a verified sensitive story publishes automatically', () => ok(input({ fields: sensitiveCleared })));
test('sensitive: blocked when verification failed', () => no(input({ fields: { ...sensitiveCleared, verification: 'failed' } }), /verification/));
test('sensitive: blocked when verification uncertain', () => no(input({ fields: { ...sensitiveCleared, verification: 'uncertain' } }), /verification/));
test('sensitive: blocked when verification missing', () => no(input({ fields: { risk: 'sensitive', reviewedBy: VERIFICATION_REVIEWER } }), /verification/));
test('sensitive: blocked when reviewer is not the verification pipeline', () => no(input({ fields: { ...sensitiveCleared, reviewedBy: 'Someone' } }), /reviewedBy/));
test('sensitive: blocked when status is still review', () => no(input({ fields: { ...sensitiveCleared, status: 'review' } }), /status/));
test('unknown risk is blocked', () => no(input({ fields: { risk: undefined } }), /risk/));

// ---- The narrow legal-risk set -----------------------------------------
const LEGAL_BODY = (sentence) => `---\ntitle: "A new story"\ndek: "${sentence}"\nsection: "World"\ntype: "News"\nstatus: "published"\norigin: "automation"\nrisk: "sensitive"\neditorialReview: "passed"\nverification: "cleared"\nreviewedBy: "${VERIFICATION_REVIEWER}"\nregions: ["north-america"]\ncountries: ["United States"]\nsourceUrls: ["https://example.com/a"]\nsourceNote: "Prepared from Example News reporting."\nimage: "/generated/ai/a-new-story.svg"\n---\n\n${BODY}\n\n${sentence}\n`;

test('legal risk: a death keeps a verified sensitive story parked for a person', () =>
  no(input({ article: LEGAL_BODY('The driver died at the scene, police said.') }), /legal-risk hold: reports a death/));
test('legal risk: a court proceeding is parked', () =>
  no(input({ article: LEGAL_BODY('The case is now before a federal court hearing in Ohio.') }), /legal-risk hold: reports a court/));
test('legal risk: naming a minor is parked', () =>
  no(input({ article: LEGAL_BODY('The school said the 15-year-old was not injured.') }), /legal-risk hold: names a minor/));
test('legal risk: an animal, a company or a stadium is not a minor', () => {
  ok(input({ article: LEGAL_BODY('A 12-year-old Bengal tiger was recaptured alive.') }));
  ok(input({ article: LEGAL_BODY('The 12-year-old company was sold to a rival.') }));
  ok(input({ article: LEGAL_BODY('A 9-year-old stadium reopens after repairs.') }));
});
test('legal risk: a bare age in a person sentence still parks', () => {
  no(input({ article: LEGAL_BODY('A 12-year-old boy was reported missing on Friday.') }), /names a minor/);
  no(input({ article: LEGAL_BODY('Police said the 16-year-old student was unhurt.') }), /names a minor/);
});
test('legal risk: the explicit terms always park, whatever the context', () => {
  no(input({ article: LEGAL_BODY('The report named no minors.') }), /names a minor/);
  no(input({ article: LEGAL_BODY('The report named no juvenile offenders.') }), /names a minor/);
});
test('legal risk: an allegation against a named private individual is parked', () =>
  no(input({ article: LEGAL_BODY('The filing alleges that Marcus Webb defrauded investors for years.') }), /legal-risk hold: allegation of wrongdoing/));
test('legal risk: the engine can also park a story by field', () =>
  no(input({ fields: { ...sensitiveCleared, humanReview: 'reports a death' } }), /parked for human review/));
test('legal risk: an official role does not turn a public statement into a named-individual hold', () =>
  ok(input({ article: LEGAL_BODY('President Marisol Duarte denied that her government hid the report.') })));
test('legal risk: a story about a basketball court is not a legal proceeding', () =>
  ok(input({ article: LEGAL_BODY('She returned to the court after the injury and scored 24 points.') })));
test('legal risk: a death mentioned in passing does not park a story', () => {
  const passing = LEGAL_BODY('A breakdown of creative playthrough ideas.')
    .replace('The reporting describes a measured development', 'A death in the game changes the run. The reporting describes a measured development');
  ok(input({ article: passing }));
});

// ---- Checks ------------------------------------------------------------
test('blocked while a required check is still running', () => {
  const runs = REQUIRED_CHECKS.map(name => ({ name, event: 'push', status: name === 'CodeQL' ? 'in_progress' : 'completed', conclusion: name === 'CodeQL' ? null : 'success', created_at: 't1' }));
  no(input({ runs }), /CodeQL/);
});
test('blocked when a required check failed', () => {
  const runs = REQUIRED_CHECKS.map(name => ({ name, event: 'push', status: 'completed', conclusion: name === 'Build Nuvellum' ? 'failure' : 'success', created_at: 't1' }));
  no(input({ runs }), /Build Nuvellum/);
});
test('blocked when a required check never ran', () => no(input({ runs: [] }), /has not run/));
test('uses the latest run of each check (a re-run fixing a failure counts)', () => {
  const runs = [
    ...REQUIRED_CHECKS.map(name => ({ name, event: 'push', status: 'completed', conclusion: 'success', created_at: '2026-09-26T10:05:00Z' })),
    { name: 'Security checks', event: 'push', status: 'completed', conclusion: 'failure', created_at: '2026-09-26T10:00:00Z' }
  ];
  ok(input({ runs }));
});
test('a newer failing run overrides an older success', () => {
  const runs = [
    ...REQUIRED_CHECKS.map(name => ({ name, event: 'push', status: 'completed', conclusion: 'success', created_at: '2026-09-26T10:00:00Z' })),
    { name: 'Security checks', event: 'push', status: 'completed', conclusion: 'cancelled', created_at: '2026-09-26T10:05:00Z' }
  ];
  no(input({ runs }), /cancelled/);
});

// ---- Scope and PR shape ------------------------------------------------
test('blocked when the PR modifies an existing (published) article', () => no(input({ files: [{ filename: `src/content/articles/${SLUG}.md`, status: 'modified' }] }), /not modify/));
test('blocked when the PR touches files outside articles/AI art', () => no(input({ files: [
  { filename: `src/content/articles/${SLUG}.md`, status: 'added' },
  { filename: '.github/workflows/build.yml', status: 'modified' }
] }), /outside the automated publishing scope/));
test('allows a same-slug acquired photo when its metadata is complete', () => ok(input({
  files: [{ filename: `src/content/articles/${SLUG}.md`, status: 'added' }, { filename: `public/uploads/articles/${SLUG}.jpg`, status: 'added' }],
  fields: { image:`/uploads/articles/${SLUG}.jpg`, imageProvider:'wikimedia', imageKind:'photo', imageCaption:'File photo: federal building', imageCredit:'Photographer', imageLicense:'CC BY 4.0', imageLicenseUrl:'https://creativecommons.org/licenses/by/4.0/', imageSourcePage:'https://commons.wikimedia.org/wiki/File:X.jpg' }
})));
test('blocks an acquired photo belonging to another slug', () => no(input({ files: [
  { filename: `src/content/articles/${SLUG}.md`, status: 'added' },
  { filename: 'public/uploads/articles/other.jpg', status: 'added' }
] }), /outside/));
test("blocked when AI art belongs to another slug", () => no(input({ files: [
  { filename: `src/content/articles/${SLUG}.md`, status: 'added' },
  { filename: 'public/generated/ai/other.svg', status: 'added' }
] }), /outside/));
test('blocked with two articles', () => no(input({ files: [
  { filename: `src/content/articles/${SLUG}.md`, status: 'added' },
  { filename: 'src/content/articles/second.md', status: 'added' }
] }), /exactly one article/));
test('blocked for non-incoming branches', () => no(input({ pr: { head: { ref: 'feature/x', sha: 's', repo: { full_name: REPO } } } }), /incoming/));
test('blocked for forks', () => no(input({ pr: { head: { ref: 'incoming/x', sha: 's', repo: { full_name: 'evil/fork' } } } }), /not in this repository/));
test('blocked for drafts, closed PRs and other bases', () => {
  no(input({ pr: { draft: true } }), /draft/);
  no(input({ pr: { state: 'closed' } }), /not open/);
  no(input({ pr: { base: { ref: 'dev' } } }), /main/);
});
test('hold label stops publication', () => no(input({ pr: { labels: [{ name: 'hold' }] } }), /hold/));
test('human-led formats never auto-publish', () => {
  no(input({ fields: { type: 'Opinion' } }), /human-led/);
  no(input({ fields: { section: 'Opinion', type: 'Analysis' } }), /human-led/);
});
test('manual-origin articles never auto-publish', () => no(input({ fields: { origin: 'manual' } }), /origin/));
test('unparseable article is blocked', () => no(input({ article: 'no frontmatter' }), /parsed/));

// ---- Content policy (validator) ----------------------------------------
test('content policy: existing published articles without new fields remain valid', () => {
  assert.deepEqual(contentPolicyErrors({ origin: 'automation', risk: 'sensitive', status: 'published', reviewedBy: 'Sam Shehab' }, 'x'), []);
  assert.deepEqual(contentPolicyErrors({ origin: 'automation', risk: 'low', status: 'published', reviewedBy: '' }, 'x'), []);
});
test('content policy: failed/uncertain stories cannot be published', () => {
  for (const f of [{ verification: 'failed' }, { verification: 'uncertain' }, { editorialReview: 'failed' }, { editorialReview: 'uncertain' }]) {
    assert.ok(contentPolicyErrors({ origin: 'automation', status: 'published', ...f }, 'x').length, JSON.stringify(f));
  }
});
test('content policy: failed stories may exist as review/draft', () => {
  assert.deepEqual(contentPolicyErrors({ origin: 'automation', status: 'review', verification: 'failed' }, 'x'), []);
});
test('content policy: pipeline reviewer requires explicit clearance', () => {
  assert.ok(contentPolicyErrors({ origin: 'automation', status: 'published', reviewedBy: VERIFICATION_REVIEWER }, 'x').length);
  assert.deepEqual(contentPolicyErrors({ origin: 'automation', status: 'published', reviewedBy: VERIFICATION_REVIEWER, verification: 'cleared' }, 'x'), []);
});
test('content policy: rejects unknown values', () => {
  assert.ok(contentPolicyErrors({ origin: 'automation', verification: 'yes' }, 'x').length);
  assert.ok(contentPolicyErrors({ origin: 'automation', editorialReview: 'ok' }, 'x').length);
});

// ---- Duplicate guard ---------------------------------------------------
test('normalizeSource ignores tracking params, fragments, www and trailing slashes', () => {
  assert.equal(normalizeSource('https://www.BBC.co.uk/news/x/?at_medium=RSS#top'), normalizeSource('https://bbc.co.uk/news/x'));
});
test('duplicates: the older branch wins, the newer one yields', () => {
  const src = new Set(['https://bbc.co.uk/news/x']);
  const older = { ref: 'incoming/a', firstCommitAt: '2026-09-26T09:00:00Z', sources: src };
  const newer = { ref: 'incoming/b', firstCommitAt: '2026-09-26T10:00:00Z', sources: src };
  assert.equal(duplicateConflicts(newer, [older]).length, 1);
  assert.equal(duplicateConflicts(older, [newer]).length, 0);
});
test('duplicates: identical timestamps break ties deterministically', () => {
  const src = new Set(['https://x.com/a']);
  const a = { ref: 'incoming/a', firstCommitAt: 't', sources: src };
  const b = { ref: 'incoming/b', firstCommitAt: 't', sources: src };
  assert.equal(duplicateConflicts(a, [b]).length + duplicateConflicts(b, [a]).length, 1);
});
test('duplicates: different sources do not conflict', () => {
  const a = { ref: 'incoming/a', firstCommitAt: '1', sources: new Set(['https://x.com/a']) };
  const b = { ref: 'incoming/b', firstCommitAt: '0', sources: new Set(['https://x.com/b']) };
  assert.equal(duplicateConflicts(a, [b]).length, 0);
});

// Incoming branch pushes run the trusted CI. Later bot-created pull_request
// runs for the same SHA must not override those successful push checks.
test('ignores pull_request runs created after green push runs', () => {
  const runs = [
    ...REQUIRED_CHECKS.map(name => ({ name, event: 'push', status: 'completed', conclusion: 'success', created_at: '2026-09-26T12:50:10Z' })),
    ...REQUIRED_CHECKS.map(name => ({ name, event: 'pull_request', status: 'completed', conclusion: 'action_required', created_at: '2026-09-26T12:50:30Z' }))
  ];
  ok(input({ runs }));
});
test('action_required runs alone never count as passing', () => {
  const runs = REQUIRED_CHECKS.map(name => ({ name, event: 'pull_request', status: 'completed', conclusion: 'action_required', created_at: 't' }));
  no(input({ runs }), /has not run/);
});

// ---- Quality rules for new automated stories (real defects seen in PRs #26/#28/#29)
test('quality: geography arrays are mandatory for new automated stories', () => {
  no(input({ fields: { regions: undefined } }), /regions must be an explicit array/);
  no(input({ fields: { countries: undefined } }), /countries must be an explicit array/);
  no(input({ fields: { regions: ['moon'] } }), /unsupported region/);
});
test('quality: Title Case headline is held', () => no(input({ fields: { title: 'Pope Leo XIV Visits France, Meeting Migrants and Marginalised Communities' } }), /Title Case/));
test('quality: sentence-case headline with proper nouns passes', () => ok(input({ fields: { title: 'India and Pakistan trade accusations at UN General Assembly' } })));
test('quality: "Prepared from Source reporting" placeholder is held', () => no(input({ fields: { sourceNote: 'Prepared from Source reporting and subject to Nuvellum editorial review.' } }), /placeholder/));
test('quality: tracking parameters in sourceUrls are held', () => no(input({ fields: { sourceUrls: ['https://www.bbc.co.uk/news/articles/x?at_medium=RSS&at_campaign=rss'] } }), /tracking/));
test('quality: live blog sources are held (they cluster unrelated stories)', () => no(input({ fields: { sourceUrls: ['https://www.dw.com/en/germany-news-eu-ministers-meet-for-migration-showdown/live-79441034'] } }), /live blog/));
test('quality: thin bodies are held rather than padded', () => no(input({ article: md().replace(/\n\n[\s\S]*$/, '\n\nShort body only.\n') }), /only \d+ words/));
test('quality: very long headlines are held', () => no(input({ fields: { title: 'a'.repeat(141) } }), /characters/));
test('quality: timestamp-named branches are held', () => no(input({ pr: { head: { ref: 'incoming/a-new-story-0377091141', sha: 's', repo: { full_name: REPO } } } }), /does not follow/));
test('quality: branch slug must match the article', () => no(input({ pr: { head: { ref: 'incoming/other-story-1a2b3c4d', sha: 's', repo: { full_name: REPO } } } }), /does not match/));
test('quality: committed AI art must be referenced by the article', () => no(input({ fields: { image: '/images/world.svg' } }), /AI art was committed/));
test('quality: malformed publishedAt is held; valid one passes', () => {
  no(input({ fields: { publishedAt: '26/09/2026 10:00' } }), /publishedAt/);
  ok(input({ fields: { publishedAt: '2026-09-26T10:15:00Z' } }));
});

test('quality: a film item misfiled as Gaming or Technology is held', () => {
  no(input({ fields: { title: 'Director discusses a new film adaptation', section: 'Gaming' } }), /implausible section/);
  no(input({ fields: { title: 'Actor discusses new film', section: 'Technology' } }), /implausible section/);
});
// A licensed picture of the story's subject, captioned so it cannot be read as the scene reported.
function representativePhoto(fields = {}) {
  return input({ files: [
    { filename: `src/content/articles/${SLUG}.md`, status: 'added' },
    { filename: `public/uploads/articles/${SLUG}.jpg`, status: 'added' }
  ], fields: {
    image: `/uploads/articles/${SLUG}.jpg`,
    imageProvider: 'wikimedia', imageKind: 'photo',
    imageCaption: 'File photo: a building. Image of a building, not of the events reported.',
    imageCredit: 'Example', imageLicense: 'CC BY 4.0',
    imageLicenseUrl: 'https://creativecommons.org/licenses/by/4.0/',
    imageSourcePage: 'https://commons.wikimedia.org/wiki/File:Example.jpg',
    ...fields
  } });
}

test('quality: unsupported favourite overclaim is held; a captioned representative photo publishes', () => {
  no(input({ fields: { title: 'The director\'s favorite film is released today' } }), /favourite/);
  // Automated reporting may carry a licensed photograph of the subject when the caption says whose image it is
  // and that it is not of the events reported. Sensitive stories keep the old rule.
  ok(representativePhoto());
  no(representativePhoto({ risk: 'sensitive', verification: 'cleared', reviewedBy: VERIFICATION_REVIEWER }), /unrelated representative photograph/);
});

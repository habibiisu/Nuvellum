import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import {
  canonicalSourceUrl, trackingParams, isAggregatePage, sha256Hex, slugify, branchName, BRANCH_RE,
  readingTime, wordCount, looksTitleCase, parseVerification, parseEditorialReview, SENSITIVE_CRITERIA, EDITORIAL_CRITERIA
} from '../scripts/lib/newsroom.mjs';

test('canonicalSourceUrl strips tracking, fragments, www and trailing slashes', () => {
  assert.equal(canonicalSourceUrl('https://www.BBC.co.uk/news/articles/x/?at_medium=RSS&at_campaign=rss#top'), 'https://bbc.co.uk/news/articles/x');
  assert.equal(canonicalSourceUrl('http://example.com/a?id=5&utm_source=x'), 'https://example.com/a?id=5');
  assert.equal(canonicalSourceUrl('https://www.dw.com/en/x/a-1?maca=en-rss-en-all-1573-rdf'), 'https://dw.com/en/x/a-1');
  assert.throws(() => canonicalSourceUrl('javascript:alert(1)'));
  assert.throws(() => canonicalSourceUrl('not a url'));
  assert.deepEqual(trackingParams('https://x.com/a?utm_source=1&id=2&fbclid=3'), ['utm_source', 'fbclid']);
});

test('isAggregatePage catches live blogs, video and galleries but not normal articles', () => {
  for (const u of ['https://www.dw.com/en/germany-news-eu-ministers/live-79441034', 'https://www.bbc.co.uk/news/live/world-123', 'https://www.bbc.co.uk/news/av/world-1', 'https://www.theguardian.com/world/live/2026/sep/26/x', 'https://x.com/video/abc']) assert.ok(isAggregatePage(u), u);
  for (const u of ['https://www.bbc.co.uk/news/articles/cqgmrr9ekr7ko', 'https://www.aljazeera.com/news/2026/9/25/houthi-attack', 'https://www.france24.com/en/pope-leo-xiv-visits-france', 'https://deliveryservice.example/lively-market']) assert.ok(!isAggregatePage(u), u);
});

test('pure-JS sha256 matches node:crypto', () => {
  for (const s of ['', 'abc', 'https://bbc.co.uk/news/articles/x', 'ü'.repeat(200), 'x'.repeat(64), 'y'.repeat(55)]) {
    assert.equal(sha256Hex(s), createHash('sha256').update(s).digest('hex'));
  }
});

test('branchName is deterministic per canonical source and matches the gate pattern', () => {
  const a = branchName('iran-reopens-strait', 'https://www.bbc.co.uk/news/articles/x?at_medium=RSS');
  const b = branchName('iran-reopens-strait', 'https://bbc.co.uk/news/articles/x/');
  assert.equal(a, b);
  assert.match(a, BRANCH_RE);
  assert.match(branchName('a'.repeat(120), 'https://x.com/1'), BRANCH_RE);
});

test('slugify handles accents, apostrophes and length', () => {
  assert.equal(slugify("Anime’s global audience — no longer niche"), 'animes-global-audience-no-longer-niche');
  assert.equal(slugify('Café Zürich'), 'cafe-zurich');
  assert.ok(slugify('word '.repeat(50)).length <= 90);
});

test('readingTime is derived from the body, never padded', () => {
  assert.equal(readingTime('word '.repeat(10)), '1 min');
  assert.equal(readingTime('word '.repeat(660)), '3 min');
  assert.equal(wordCount('## Heading\n\nTwo words.'), 3);
});

test('looksTitleCase: real Nuvellum headlines', () => {
  const titleCase = [
    'Pope Leo XIV Visits France, Meeting Migrants and Marginalised Communities',
    'EU Ministers Meet in Munich for Migration Talks as Germany Weighs Olympic Bids',
    "One Year On, AI Actress Tilly Norwood Does Not Have an Agent: 'We Don't Need It'",
    'Fuel Costs Create Recruitment Hurdles for Jersey Meal Delivery Service'
  ];
  const sentence = [
    'India and Pakistan trade accusations at UN General Assembly',
    'Iran says Strait of Hormuz could reopen within seven days if US accepts terms',
    'Police say Tasia Fortune was dead before her body was staged hanging from a tree',
    "Zelensky says Russia is widening attacks on Ukraine's data and internet infrastructure",
    'White House leaves CNN off Air Force One trip to Tennessee',
    'Diesel tops £2 at hundreds of Scottish forecourts',
    'OpenAI says agents acted improperly across dozens of institutions',
    'Renewed fighting in Tigray raises fears of wider conflict in Ethiopia'
  ];
  for (const t of titleCase) assert.ok(looksTitleCase(t), t);
  for (const t of sentence) assert.ok(!looksTitleCase(t), t);
});

const allPass = (list) => Object.fromEntries(list.map(c => [c, 'pass']));

test('parseVerification clears only an explicit, complete, passing verdict', () => {
  assert.equal(parseVerification({ verdict: 'cleared', checks: allPass(SENSITIVE_CRITERIA) }).verification, 'cleared');
  assert.equal(parseVerification('```json\n' + JSON.stringify({ verdict: 'cleared', checks: allPass(SENSITIVE_CRITERIA) }) + '\n```').verification, 'cleared');
});

test('parseVerification fails closed', () => {
  const partial = allPass(SENSITIVE_CRITERIA); delete partial.partisan_advocacy;
  const failing = { ...allPass(SENSITIVE_CRITERIA), inferred_motive_intent_guilt_or_causation: 'fail' };
  assert.equal(parseVerification({ verdict: 'cleared', checks: partial }).verification, 'uncertain');
  assert.equal(parseVerification({ verdict: 'cleared', checks: failing }).verification, 'failed');
  assert.equal(parseVerification({ verdict: 'failed', checks: allPass(SENSITIVE_CRITERIA) }).verification, 'failed');
  assert.equal(parseVerification({ verdict: 'maybe', checks: allPass(SENSITIVE_CRITERIA) }).verification, 'uncertain');
  assert.equal(parseVerification('').verification, 'uncertain');
  assert.equal(parseVerification('I think it is fine').verification, 'uncertain');
  assert.equal(parseVerification('{"verdict":"cleared"').verification, 'uncertain');
  assert.equal(parseVerification({ verdict: 'cleared', checks: { ...allPass(SENSITIVE_CRITERIA), partisan_advocacy: 'n/a' } }).verification, 'uncertain');
});

test('parseEditorialReview requires every criterion and a valid risk', () => {
  assert.deepEqual(parseEditorialReview({ verdict: 'passed', risk: 'low', checks: allPass(EDITORIAL_CRITERIA) }), { editorialReview: 'passed', risk: 'low', problems: [] });
  assert.equal(parseEditorialReview({ verdict: 'passed', risk: 'medium', checks: allPass(EDITORIAL_CRITERIA) }).editorialReview, 'uncertain');
  assert.equal(parseEditorialReview({ verdict: 'passed', risk: 'low', checks: { ...allPass(EDITORIAL_CRITERIA), single_story_not_clustered: 'fail' } }).editorialReview, 'failed');
  assert.equal(parseEditorialReview('timeout').editorialReview, 'uncertain');
});

import { buildArticle } from '../scripts/lib/newsroom.mjs';
import { evaluatePublication, contentPolicyErrors, parseFrontmatter, REQUIRED_CHECKS } from '../scripts/lib/editorial.mjs';

const story = (over = {}) => ({
  title: 'Iran says Strait of Hormuz could reopen within seven days', dek: 'Tehran set out conditions through Qatar.',
  section: 'World', date: '2026-09-26', publishedAt: '2026-09-26T10:05:00Z',
  // A story publishes only if it adds something: a second outlet or a citation in the body.
  bodyMarkdown: 'Iran says it has proposed an agreement to the United States. '.repeat(25) + ' Tehran set out the terms in [its statement](https://www.bbc.co.uk/news/articles/cqgmrr9ekr7ko).',
  tags: ['Iran'], regions: ['middle-east-north-africa'], countries: ['Iran'],
  sourceUrls: ['https://www.bbc.co.uk/news/articles/cqgmrr9ekr7ko?at_medium=RSS'], sourceOutlet: 'BBC', aiArt: true,
  review: { editorialReview: 'passed', risk: 'sensitive' }, verification: { verification: 'cleared' }, ...over
});

function gate(built, runs = REQUIRED_CHECKS.map(name => ({ name, event: 'push', status: 'completed', conclusion: 'success', created_at: 't' }))) {
  const files = [{ filename: built.path, status: 'added' }, ...(built.artPath ? [{ filename: built.artPath, status: 'added' }] : [])];
  return evaluatePublication({ repo: 'R', pr: { state: 'open', base: { ref: 'main' }, head: { ref: built.branch, sha: 's', repo: { full_name: 'R' } }, labels: [] }, files, article: built.markdown, runs });
}

test('buildArticle: cleared sensitive story passes the real gate and validator policy', () => {
  const b = buildArticle(story());
  assert.equal(b.status, 'published');
  const fm = parseFrontmatter(b.markdown);
  assert.equal(fm.verification, 'cleared');
  assert.equal(fm.reviewedBy, 'Nuvellum Verification Pipeline');
  assert.deepEqual(fm.regions, ['middle-east-north-africa']);
  assert.deepEqual(fm.countries, ['Iran']);
  assert.deepEqual(fm.sourceUrls, ['https://bbc.co.uk/news/articles/cqgmrr9ekr7ko']);
  assert.equal(fm.sourceNote.startsWith('Prepared from BBC reporting.'), true);
  assert.deepEqual(contentPolicyErrors(fm, 'x'), []);
  const g = gate(b); assert.equal(g.publish, true, g.reasons.join('; '));
});

test('buildArticle: a verified sensitive story about a death still stops at the gate', () => {
  const b = buildArticle(story({ dek: 'The driver died at the scene, police said.' }));
  const g = gate(b);
  assert.equal(g.publish, false);
  assert.match(g.reasons.join('; '), /legal-risk hold: reports a death/);
});

test('buildArticle: uncleared stories are written as review and never pass the gate', () => {
  for (const over of [
    { verification: { verification: 'uncertain' } },
    { verification: { verification: 'failed' } },
    { verification: undefined },
    { review: { editorialReview: 'uncertain', risk: 'low' } },
    { review: { editorialReview: 'passed', risk: null } },
    { sourceOutlet: 'Source' },
    { regions: undefined },
    { countries: undefined },
    { regions: ['not-a-region'] }
  ]) {
    const b = buildArticle(story(over));
    assert.equal(b.status, 'review', JSON.stringify(over));
    assert.deepEqual(contentPolicyErrors(parseFrontmatter(b.markdown), 'x'), []);
    assert.equal(gate(b).publish, false, JSON.stringify(over));
  }
});

test('buildArticle: low-risk story publishes without verification fields', () => {
  const b = buildArticle(story({ review: { editorialReview: 'passed', risk: 'low' }, verification: undefined, aiArt: false, sectionImage: '/images/world.svg' }));
  assert.equal(b.status, 'published');
  const fm = parseFrontmatter(b.markdown);
  assert.equal(fm.verification, undefined);
  assert.equal(fm.reviewedBy, '');
  assert.equal(gate(b).publish, true, gate(b).reasons.join('; '));
});

test('buildArticle is idempotent: same input gives identical file and branch', () => {
  assert.deepEqual(buildArticle(story()), buildArticle(story()));
});


test('publication gate holds screen stories filed under Gaming based on dek or episode wording', () => {
  const cases = [
    {
      title: 'Cast members discuss voice acting and character design in Forgotten Island',
      dek: 'The voices and animation process behind the fantasy adventure film.',
      section: 'Gaming'
    },
    {
      title: 'Avatar: Seven Havens episode 6 ending explained',
      dek: 'Pavi and Nisha confront the Anomaly in a new animated series installment.',
      section: 'Gaming'
    }
  ];
  for (const meta of cases) {
    const candidate = buildArticle(story({ ...meta, review: { editorialReview: 'passed', risk: 'low' }, verification: undefined }));
    const verdict = gate(candidate);
    assert.equal(verdict.publish, false, meta.title);
    assert.match(verdict.reasons.join('; '), /film or television subject described as Gaming/, meta.title);
  }
});

test('publication gate does not mistake an explicit video game tie-in for screen coverage', () => {
  const candidate = buildArticle(story({
    title: 'Game studio introduces a new crossover expansion for a video game',
    dek: 'A movie tie-in is coming to the video game and changes playable equipment.',
    section: 'Gaming',
    review: { editorialReview: 'passed', risk: 'low' },
    verification: undefined
  }));
  const verdict = gate(candidate);
  assert.equal(verdict.publish, true, verdict.reasons.join('; '));
});

test('publication gate trusts successful exact-head push checks over later bot pull_request failures', () => {
  const candidate = buildArticle(story({
    review: { editorialReview: 'passed', risk: 'low' },
    verification: undefined,
    aiArt: false,
    sectionImage: '/images/world.svg'
  }));
  const runs = [
    ...REQUIRED_CHECKS.map(name => ({ name, event: 'push', status: 'completed', conclusion: 'success', created_at: '2026-12-11T10:00:00Z' })),
    ...REQUIRED_CHECKS.map(name => ({ name, event: 'pull_request', status: 'completed', conclusion: 'failure', created_at: '2026-12-11T10:01:00Z' }))
  ];
  const verdict = gate(candidate, runs);
  assert.equal(verdict.publish, true, verdict.reasons.join('; '));
});

test('publication gate still blocks a failed or missing exact-head push check', () => {
  const candidate = buildArticle(story({
    review: { editorialReview: 'passed', risk: 'low' },
    verification: undefined,
    aiArt: false,
    sectionImage: '/images/world.svg'
  }));
  const runs = REQUIRED_CHECKS.map((name, i) => ({
    name, event: 'push', status: 'completed',
    conclusion: i === 1 ? 'failure' : 'success',
    created_at: '2026-12-11T10:00:00Z'
  }));
  const verdict = gate(candidate, runs);
  assert.equal(verdict.publish, false);
  assert.match(verdict.reasons.join('; '), /required check .* concluded failure/);
});

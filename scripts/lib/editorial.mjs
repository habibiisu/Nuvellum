import { newStoryQualityProblems } from './newsroom.mjs';

// Shared editorial rules used by the content validator, the duplicate guard
// and the auto-publish gate, so the policy is defined in exactly one place.

export const VERIFICATION_REVIEWER = 'Nuvellum Verification Pipeline';
export const EDITORIAL_REVIEW_VALUES = new Set(['passed', 'failed', 'uncertain']);
export const VERIFICATION_VALUES = new Set(['cleared', 'failed', 'uncertain']);
export const HUMAN_LED_TYPES = new Set(['Opinion', 'Essay', 'Ideas', 'Review']);

// Workflow names (the `name:` field) that must all be green on the exact
// head commit before an incoming story may be merged automatically.
export const REQUIRED_CHECKS = ['Acquire editorial visual', 'Build Nuvellum', 'Security checks', 'CodeQL', 'Editorial duplicate guard'];
export const HOLD_LABELS = new Set(['hold', 'do-not-publish', 'needs-human']);

// --- The narrow human-only set -------------------------------------------------
// A sensitive story that passed the independent verification pass may publish
// automatically. These three families never do: allegations of wrongdoing against a
// named private individual, a death or a court proceeding, and anything naming a
// minor. The newsroom engine parks them and sets humanReview; this module checks the
// article text again so a missed model flag cannot publish one of them.
// Deliberately over-inclusive: a false positive parks a story for a person, while a
// false negative would publish an allegation, a death or a minor without one.
const LEGAL_DEATH = /\b(died|dead|deaths?|death toll|killed|killing|fatal\w*|body (?:was )?found|autops\w*|suicide|obituar\w*)\b/i;
const LEGAL_COURT = /\b(court (?:case|hearing|ruling|filing|order|battle|proceeding)|in court|appeared in court|trial|jury|judge|verdict|sentenc\w*|indict\w*|lawsuit|sued|prosecutor\w*|prosecution|arraign\w*|plea (?:deal|agreement)|testif\w*|testimony|subpoena|injunction|extradition)\b/i;
// A minor is judged in two steps. Explicit terms always park. A bare age parks only when
// the same sentence names a person: "a 12-year-old Bengal tiger", "a 12-year-old company"
// and "a 12-year-old stadium" are not minors, and parking them buries real stories.
const LEGAL_MINOR_EXPLICIT = /\b(minors?|juvenile|under-?18|child (?:victim|abuse|pornograph\w*)|school(?:girl|boy|pupil)s?)\b/i;
const LEGAL_MINOR_AGE = /\b(?:1[0-7]|[1-9])[- ]year[- ]old\b|\b(?:1[0-7]|[1-9]) years? old\b/i;
const LEGAL_PERSON_CONTEXT = /\b(child|children|boy|girl|teen|teens|teenager|student|pupil|school|son|daughter|brother|sister|victim|suspect|witness|family|police said)\b/i;
const LEGAL_ALLEGATION = /\b(accused|accuses|alleged|alleging|allegations?|charged with|investigated (?:for|over)|sued (?:for|by)|raped|assaulted|molested|abused|harassed|defrauded|embezzl\w*|stalked|threatened|blackmailed)\b/i;
const PERSON_NAME = /\b([A-Z][a-z][a-z'’.\-]+)\s+(?:[A-Z]\.\s+)?([A-Z][a-z][a-z'’.\-]+)\b/g;
const PUBLIC_ROLE = /\b(President|Prime Minister|Minister|Chancellor|Senator|Governor|Mayor|Judge|Justice|General|Colonel|Admiral|Sheriff|Chief|Commissioner|Secretary|Spokesperson|Spokesman|Spokeswoman|CEO|Chair|Chairman|Director|Coach|Professor|Doctor|Dr|King|Queen|Prince|Princess|Pope|Imam|Rabbi|Bishop|Captain|Officer|Ambassador|MP|Congressman|Congresswoman)\b/;
const NOT_A_PERSON = new Set(['New', 'Los', 'Las', 'San', 'Santa', 'Saint', 'Hong', 'United', 'Wall', 'Silicon', 'North', 'South', 'East', 'West', 'Middle', 'Saudi', 'Tel', 'Cape', 'Grand', 'Port', 'World', 'National', 'Federal', 'European', 'African', 'Asian', 'American', 'British', 'Daily', 'Times', 'Post', 'Guardian', 'Financial', 'Associated', 'Press', 'Apple', 'Meta', 'Google', 'Microsoft', 'Amazon', 'Tesla', 'OpenAI', 'Netflix', 'Disney', 'Paramount']);

/**
 * Reasons a story belongs to the narrow human-only legal-risk set. Empty when it does not.
 * @param {object} data parsed frontmatter
 * @param {string} body article body (title and dek are read from data)
 * @returns {string[]}
 */
export function legalRiskReasons(data, body) {
  // A death, a court proceeding or a minor is judged on the headline and standfirst: the
  // story has to be about it, not mention it in passing. The allegation rule is judged
  // sentence by sentence across the whole article.
  const headline = [data?.title, data?.dek].map((v) => String(v || '')).join(' ');
  const text = [headline, body].map((v) => String(v || '')).join(' ');
  if (!text.trim()) return [];
  if (LEGAL_MINOR_EXPLICIT.test(headline)) return ['names a minor or a person under 18'];
  for (const sentence of headline.split(/(?<=[.!?])\s+/)) {
    if (LEGAL_MINOR_AGE.test(sentence) && LEGAL_PERSON_CONTEXT.test(sentence)) return ['names a minor or a person under 18'];
  }
  if (LEGAL_DEATH.test(headline)) return ['reports a death'];
  if (LEGAL_COURT.test(headline)) return ['reports a court or legal proceeding'];
  for (const sentence of text.split(/(?<=[.!?])\s+/)) {
    if (!LEGAL_ALLEGATION.test(sentence)) continue;
    for (const match of sentence.matchAll(PERSON_NAME)) {
      const [whole, first, last] = match;
      if (NOT_A_PERSON.has(first) || NOT_A_PERSON.has(last)) continue;
      if (PUBLIC_ROLE.test(sentence.slice(Math.max(0, match.index - 40), match.index))) continue;
      return [`allegation of wrongdoing against a named individual (${first} ${last})`];
    }
  }
  return [];
}

export const ARTICLE_PATH_RE = /^src\/content\/articles\/([a-z0-9]+(?:-[a-z0-9]+)*)\.md$/;
export const AI_ART_PATH_RE = /^public\/generated\/ai\/([a-z0-9]+(?:-[a-z0-9]+)*)\.svg$/;
export const PHOTO_PATH_RE = /^public\/uploads\/articles\/([a-z0-9]+(?:-[a-z0-9]+)*)\.(?:jpe?g|png|webp)$/i;

function parseValue(value) {
  const v = String(value ?? '').trim();
  if (v.startsWith('[') && v.endsWith(']')) {
    try { return JSON.parse(v); } catch { return v; }
  }
  if ((v.startsWith('"') && v.endsWith('"')) || (v.startsWith("'") && v.endsWith("'"))) return v.slice(1, -1);
  if (v === 'true') return true;
  if (v === 'false') return false;
  return v;
}

/** Parse the flat Nuvellum frontmatter format. Returns null when absent. */
export function parseFrontmatter(src) {
  const text = String(src ?? '');
  if (!text.startsWith('---')) return null;
  const end = text.indexOf('\n---', 3);
  if (end < 0) return null;
  const data = {};
  for (const line of text.slice(3, end).trim().split(/\r?\n/)) {
    const m = line.match(/^([A-Za-z][A-Za-z0-9]*):\s*(.*)$/);
    if (m) data[m[1]] = parseValue(m[2]);
  }
  return data;
}

export function normalizeSource(value) {
  try {
    const u = new URL(String(value).trim());
    u.hash = '';
    u.search = '';
    u.hostname = u.hostname.toLowerCase().replace(/^www\./, '');
    u.pathname = u.pathname.replace(/\/+$/, '') || '/';
    return u.toString();
  } catch {
    return String(value || '').trim().replace(/[?#].*$/, '').replace(/\/+$/, '');
  }
}

export function articleSources(markdown) {
  const data = parseFrontmatter(markdown) || {};
  const list = Array.isArray(data.sourceUrls) ? data.sourceUrls : [];
  return new Set(list.map(normalizeSource).filter(Boolean));
}

/**
 * Content-level publication policy, enforced by the repository validator on
 * every article (existing ones included). It only restricts values that are
 * present, so articles published before these fields existed stay valid.
 */
export function contentPolicyErrors(data, name) {
  const errors = [];
  if (data.origin !== 'automation') return errors;

  if (data.editorialReview !== undefined && !EDITORIAL_REVIEW_VALUES.has(data.editorialReview)) {
    errors.push(`${name}: editorialReview must be passed, failed or uncertain`);
  }
  if (data.verification !== undefined && !VERIFICATION_VALUES.has(data.verification)) {
    errors.push(`${name}: verification must be cleared, failed or uncertain`);
  }
  if (data.status === 'published') {
    if (data.editorialReview === 'failed' || data.editorialReview === 'uncertain') {
      errors.push(`${name}: a story whose editorial review is "${data.editorialReview}" cannot be published`);
    }
    if (data.verification === 'failed' || data.verification === 'uncertain') {
      errors.push(`${name}: a story whose verification is "${data.verification}" cannot be published`);
    }
  }
  if (String(data.reviewedBy || '').trim() === VERIFICATION_REVIEWER && data.verification !== 'cleared') {
    errors.push(`${name}: reviewedBy "${VERIFICATION_REVIEWER}" requires verification: "cleared"`);
  }
  return errors;
}

/**
 * Decide whether an incoming editorial PR may be merged automatically.
 * Pure function: every input is data fetched by the caller.
 *
 * @param {object} input
 * @param {object} input.pr       GitHub pull request object
 * @param {string} input.repo     "owner/name"
 * @param {Array}  input.files    PR files [{filename, status}]
 * @param {string} input.article  Markdown of the article at the PR head
 * @param {Array}  input.runs     workflow runs for the PR head SHA [{name, status, conclusion, created_at}]
 * @returns {{publish: boolean, reasons: string[], slug?: string, title?: string}}
 */
export function evaluatePublication({ pr, repo, files, article, runs }) {
  const reasons = [];
  const fail = (r) => { reasons.push(r); };

  // --- The pull request itself -------------------------------------------
  if (!pr || pr.state !== 'open') fail('PR is not open');
  if (pr?.draft) fail('PR is a draft');
  if (pr?.base?.ref !== 'main') fail('PR does not target main');
  if (!String(pr?.head?.ref || '').startsWith('incoming/')) fail('head branch is not incoming/**');
  if (pr?.head?.repo?.full_name !== repo) fail('head branch is not in this repository');
  const labels = (pr?.labels || []).map(l => String(l.name || l).toLowerCase());
  const hold = labels.find(l => HOLD_LABELS.has(l));
  if (hold) fail(`PR carries the "${hold}" label`);

  // --- Changed files: exactly one new article, optionally its own AI art or acquired photo --
  const articleFiles = (files || []).filter(f => ARTICLE_PATH_RE.test(f.filename));
  let slug;
  if (articleFiles.length !== 1) {
    fail(`expected exactly one article file, found ${articleFiles.length}`);
  } else {
    slug = articleFiles[0].filename.match(ARTICLE_PATH_RE)[1];
    if (articleFiles[0].status !== 'added') fail('automation may only add new articles, not modify existing ones');
  }
  for (const f of files || []) {
    if (ARTICLE_PATH_RE.test(f.filename)) continue;
    const art = f.filename.match(AI_ART_PATH_RE);
    if (art && slug && art[1] === slug && f.status === 'added') continue;
    const photo = f.filename.match(PHOTO_PATH_RE);
    if (photo && slug && photo[1] === slug && f.status === 'added') continue;
    fail(`file outside the automated publishing scope: ${f.filename} (${f.status})`);
  }

  // --- Editorial clearance recorded in the article -----------------------
  const data = parseFrontmatter(article);
  if (!data) {
    fail('article frontmatter could not be parsed');
  } else {
    if (data.origin !== 'automation') fail('origin is not automation');
    if (data.status !== 'published') fail(`status is "${data.status}", not "published"`);
    if (data.editorialReview !== 'passed') fail(`editorialReview is "${data.editorialReview ?? 'missing'}", not "passed"`);
    if (data.section === 'Opinion' || HUMAN_LED_TYPES.has(data.type)) fail('Opinion/Essay/Ideas/Review are human-led formats');

    if (data.risk === 'low') {
      if (data.verification !== undefined && data.verification !== 'cleared') fail(`verification is "${data.verification}"`);
    } else if (data.risk === 'sensitive') {
      if (data.verification !== 'cleared') fail(`sensitive story verification is "${data.verification ?? 'missing'}", not "cleared"`);
      if (String(data.reviewedBy || '').trim() !== VERIFICATION_REVIEWER) fail(`sensitive story reviewedBy is not "${VERIFICATION_REVIEWER}"`);
      // A sensitive story that passed the independent verification pass publishes
      // automatically. The narrow legal-risk set below is the only human stop.
    } else {
      fail(`risk is "${data.risk ?? 'missing'}"`);
    }

    const text = String(article);
    const body = text.slice(text.indexOf('\n---', 3) + 4);
    // Human stops that no model verdict can override.
    if (String(data.humanReview || '').trim()) fail(`parked for human review: ${data.humanReview}`);
    for (const reason of legalRiskReasons(data, body)) fail(`legal-risk hold: ${reason}`);
    const hasAiArt = (files || []).some(f => AI_ART_PATH_RE.test(f.filename));
    const hasPhoto = (files || []).some(f => PHOTO_PATH_RE.test(f.filename));
    if (hasPhoto && slug) {
      const expectedImagePrefix = `/uploads/articles/${slug}.`;
      if (!String(data.image || '').startsWith(expectedImagePrefix) || !/\.(?:jpe?g|png|webp)$/i.test(String(data.image || ''))) fail(`quality: acquired photo was committed but image is "${data.image}"`);
      if (data.imageProvider !== 'wikimedia' || data.imageKind !== 'photo') fail('quality: acquired photo requires imageProvider: wikimedia and imageKind: photo');
      for (const k of ['imageCaption','imageCredit','imageLicense','imageLicenseUrl','imageSourcePage']) if (!String(data[k] || '').trim()) fail(`quality: acquired photo is missing ${k}`);
      if (!/^File photo:/i.test(String(data.imageCaption || ''))) fail('quality: automated Wikimedia caption must begin "File photo:"');
    }
    for (const q of newStoryQualityProblems(data, body, { slug, branch: pr?.head?.ref, hasAiArt: hasAiArt && !hasPhoto })) fail(`quality: ${q}`);
    // Deterministic safety net for categories and imagery that passed a model review.
    const title = String(data.title || '');
    const section = String(data.section || '').toLowerCase();
    if (/\b(films?|movies?|cinema|filmmakers?|directors?|actors?|actresses?|adaptations?|television|tv series)\b/i.test(title)
        && ['gaming','technology','science'].includes(section)) {
      fail('quality: screen/film subject has an implausible section; reclassification required');
    }
    // Source-site desk labels can misclassify an animated film or TV episode as Gaming.
    // Check the dek as well as the headline; don't suppress legitimate articles about
    // video games based on those screen properties (for example, game tie-ins).
    const screenDescription = String(data.dek || '');
    const screenTopic = /\b(animated films?|feature films?|films?|movies?|television|tv shows?|tv series|streaming series|docuseries)\b/i.test(screenDescription)
      || /\b(episode\s+\d+|season\s+\d+\s+(?:premiere|finale))\b/i.test(title);
    const explicitGameTopic = /\b(games?|gaming|gameplay|video games?|dlc|console|steam|playstation|xbox|nintendo)\b/i.test(title);
    if (section === 'gaming' && screenTopic && !explicitGameTopic) {
      fail('quality: film or television subject described as Gaming; reclassification required');
    }
    if (/\bfavou?rite\b/i.test(title) && !/\bfavou?rite\b/i.test(body)) {
      fail('quality: headline claims a favourite without evidence in the article');
    }
    // A representative photograph is a licensed picture of the story's subject, captioned so it cannot be read
    // as the scene reported ("Image of X, not of the events reported"). It is allowed in automated reporting;
    // a sensitive story keeps the old rule and runs text-led instead.
    if (data.imageProvider === 'wikimedia' && /not of the events? reported/i.test(String(data.imageCaption || ''))) {
      if (String(data.risk || '') === 'sensitive') fail('quality: unrelated representative photograph is not allowed on a sensitive story; use text-led');
      if (!/^File photo: /i.test(String(data.imageCaption || ''))) fail('quality: representative photograph must be captioned "File photo: …"');
    }
  }

  // --- Repository checks on this exact commit ----------------------------
  // Incoming branches are pushed by the newsroom automation, so the push
  // event runs the required CI against the exact head SHA. Bot-created
  // pull_request-context runs can also appear for that same SHA; they are
  // not the publication gate's trusted CI signal and must not override the
  // successful push run merely because they were created later.
  for (const name of REQUIRED_CHECKS) {
    const latest = (runs || [])
      .filter(r => r.name === name && r.event === 'push' && r.conclusion !== 'action_required')
      .sort((a, b) => String(a.created_at).localeCompare(String(b.created_at)))
      .pop();
    if (!latest) fail(`required check "${name}" has not run on ${pr?.head?.sha?.slice(0, 7) ?? 'head'}`);
    else if (latest.status !== 'completed') fail(`required check "${name}" is ${latest.status}`);
    else if (latest.conclusion !== 'success') fail(`required check "${name}" concluded ${latest.conclusion}`);
  }

  return { publish: reasons.length === 0, reasons, slug, title: data?.title };
}

/**
 * Given this branch's sources and other in-flight branches, decide which
 * duplicates this branch must yield to. The oldest branch for a source wins;
 * ties break on branch name so exactly one branch survives.
 */
export function duplicateConflicts(self, others) {
  const conflicts = [];
  for (const other of others) {
    const overlap = [...self.sources].filter(s => other.sources.has(s));
    if (!overlap.length) continue;
    const otherFirst = String(other.firstCommitAt || '');
    const selfFirst = String(self.firstCommitAt || '');
    const otherIsOlder = otherFirst < selfFirst || (otherFirst === selfFirst && other.ref < self.ref);
    if (otherIsOlder) conflicts.push({ ref: other.ref, pr: other.pr, sources: overlap });
  }
  return conflicts;
}

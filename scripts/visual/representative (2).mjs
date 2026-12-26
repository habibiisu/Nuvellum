// Representative visuals: when no photograph of the story itself qualifies, find a legitimate image of the
// story's primary subject (the person, organisation, institution, event or place it is about) before falling
// back to a text-led layout.
//
// Sources: the subject's Wikidata item (its canonical image, P18), Wikimedia Commons files that are tagged as
// depicting it (P180) or filed in its Commons category, and, for events, files naming the event. Every
// candidate passes the unchanged acquisition checks (core.mjs visualCandidateProblems: licence allowlist,
// credit, Commons source page, size, landscape ratio, no remote SVG) and then the editorial rules below.
// The caption says whose image it is and that it is not of the events reported.
import { visualCandidateProblems, editorialVisualScore } from './core.mjs';
import { normalizeCommonsPage, requestData } from './wikimedia.mjs';

const UA = 'NuvellumVisualEngine/1.0 (https://www.nuvellum.news; representative open-licence image discovery)';
const WD = 'https://www.wikidata.org/w/api.php';
const COMMONS = 'https://commons.wikimedia.org/w/api.php';

// Wikidata classes (P31) of things a story can be "about". Anything else (concepts, taxa, songs,
// disambiguation pages, name items) is never a subject.
const KIND = {
  person: ['Q5'],
  institution: ['Q3918', 'Q902104', 'Q875538', 'Q15936437', 'Q23002054', 'Q38723', 'Q615150', 'Q62078547', 'Q3354859', 'Q1371037', 'Q33506', 'Q3152824'],
  organisation: ['Q43009164', 'Q1334294', 'Q81989119', 'Q43229', 'Q4830453', 'Q783794', 'Q891723', 'Q6881511', 'Q327333', 'Q2659904', 'Q17505024', 'Q1752939', 'Q2178147', 'Q163740', 'Q48204', 'Q15911314', 'Q1664720', 'Q7210356', 'Q210167', 'Q1762059', 'Q1331793', 'Q18388277', 'Q1058914', 'Q15265344', 'Q5621421', 'Q167037', 'Q2085381', 'Q7278', 'Q476028', 'Q847017', 'Q12973014', 'Q1320047'],
  event: ['Q57305', 'Q11483816', 'Q1656682', 'Q2761147', 'Q464980', 'Q1569406', 'Q15275719', 'Q625994', 'Q132241', 'Q18608583', 'Q27020041', 'Q15900647'],
  place: ['Q515', 'Q1549591', 'Q486972', 'Q41176', 'Q811979', 'Q2221906', 'Q1370598', 'Q12280', 'Q483110', 'Q24354', 'Q1007870', 'Q16970', 'Q44539', 'Q1248784'],
  // Creative works count only when the item names someone from the story (the right "Icebreaker").
  work: ['Q7725634', 'Q8261', 'Q47461344', 'Q11424', 'Q5398426', 'Q7889', 'Q571', 'Q1004', 'Q21191270', 'Q24856']
};
const kindOfClass = new Map(Object.entries(KIND).flatMap(([k, ids]) => ids.map((id) => [id, k])));

// Nothing sensational is ever "representative".
export const RESTRAINT_RE = /\b(police|arrest(ed)?|mugshot|crime|criminal|murder|killing|shooting|guns?|weapons?|blood|victims?|riot|protest(ers)?|demonstration|prison|jail|handcuffs?|court ?room|trial|funeral|crash|wreck|fire|burning|explosion|war|soldiers?|military|assault|rape|abuse|scandal|meme|caricature|cartoon|demolition|collapse|disaster)\b/i;
// A person's photo should show that person, not a meeting or crowd that suggests another occasion.
const OTHER_PEOPLE_RE = /\b(with|and|meets?|meeting|alongside|greets|welcomes|receives?|shaking hands|press conference|rally|debate|signing|crowd|interview|interviewed|by)\b|,|&/i;
// For institutions, organisations and events: "Name at CinemaCon", "Name walking …" are photos of a person.
const PERSON_SHOT_RE = /^[A-Z][a-zà-ÿ'’.-]+(?: [A-Z][a-zà-ÿ'’.-]+){1,3}(?:,| at | walking | on | with | speaking| arrives)/;
const VENUE_HINT_RE = /\b(banner|banners|sign|signage|stage|hall|venue|entrance|archway|building|headquarters|hq|campus|aerial|tower|library|quad|facade|façade|exterior|insignia|logo|seal)\b/i;
// Legal/crime stories may only show the institution or place itself: buildings, campus, grounds, landscape.
export const INSTITUTION_VIEW_RE = /\b(campus|aerial|view|hall|building|tower|library|quad|chapel|facade|exterior|gate|gorge|lake|headquarters|hq|museum|clock|arch|entrance|skyline|panorama|street|plaza)\b/i;
const PEOPLE_SCENE_RE = /\b(graduation|commencement|students?|student's|crowd|ceremony|team|class of|party|dorm|dormitory|room|rooms|bedroom|portrait|people|fans|players?|reunion|parade|celebration)\b/i;
const PEOPLE_SCENE_STRICT_RE = /\b(dorm|dormitory|bedroom|room|party|graduation|commencement)\b/i;
const MEETING_RE = /\b(with|meets?|meeting|bilateral|alongside|greets|welcomes|interview(ed)?|talks with|summit|delegation|press conference)\b/i;
// A person shown at a specific occasion implies that occasion; plain, neutral shots come first.
const OCCASION_RE = /\b(visits?|presents?|arrives?|delivers?|remarks|signs?|tours?|speaks?|speaking|attends?|rally|briefing|medal|summit|church|hurricane|memorial|inauguration|campaign|trip|travels?|state visit)\b/i;
// Legal/crime stories: never put a person next to allegations; institutions and places only.
export const LEGAL_RE = /\b(alleged|allegations?|prosecutors?|charged|charges|indicted|lawsuit|sued|trial|court|rape|assault|murder|abuse|convicted|investigation|police)\b/i;

const STOP = new Set(['the', 'and', 'for', 'with', 'from', 'this', 'that', 'into', 'over', 'about', 'more', 'than', 'they', 'their', 'have', 'has', 'will', 'says', 'said', 'american', 'new', 'united', 'states', 'book', 'film', 'game', 'video', 'single', 'series', 'show', 'company', 'born', 'first']);
const terms = (s) => new Set(String(s || '').toLowerCase().replace(/[^a-z0-9\s-]/g, ' ').split(/\s+/).filter((w) => w.length >= 4 && !STOP.has(w)));

// A short name can belong to an unrelated entity: AFC means a conference in NFL stories, and
// UTA can mean a talent agency. A label or alias returned by Wikidata is not independent evidence.
const IDENTITY_STOP = new Set(['association','football','league','club','team','sports','general','public','private','research','university','company','organisation','organization','national','international','group','based','born','american','united','states']);
const IDENTITY_JOIN = new Set(['a','an','the','and','of','for','at','in','on','to']);
const identityWords = (v) => String(v || '').toLowerCase().replace(/[^\p{L}\p{N}]+/gu, ' ').trim().split(/ +/).filter(Boolean);
const identityPhrase = (v) => identityWords(v).join(' ');
const acronymOf = (v) => {
  const words = identityWords(v).filter(w => !IDENTITY_JOIN.has(w));
  return words.length >= 2 && words.every(w => w.length >= 2) ? words.map(w => w[0]).join('').toUpperCase() : '';
};
function corroboratesIdentity(name, { label, aliases, desc }, storyText, ambiguous) {
  const normalized = identityPhrase(name);
  const story = ` ${identityPhrase(storyText)} `;
  const forms = [label, ...aliases].filter(f => identityWords(f).length >= 2 && identityPhrase(f) !== normalized);
  if (forms.some(f => story.includes(` ${identityPhrase(f)} `))) return true;
  const acronym = name.replace(/[.\s]/g, '');
  const initialism = /^[A-Z]{2,6}$/.test(acronym);
  const query = new Set(identityWords(name));
  const context = new Set(identityWords(storyText));
  const evidence = [...new Set(identityWords(desc))].filter(w => w.length >= 4 && !IDENTITY_JOIN.has(w) && !IDENTITY_STOP.has(w) && !query.has(w) && context.has(w) && /\p{L}/u.test(w));
  if (initialism) {
    // A spelled-out organization that really expands to the acronym still needs a domain clue (e.g. space for NASA).
    if (forms.some(f => acronymOf(f) === acronym)) return evidence.length > 0;
    // A short label alone (even a canonical one) is not enough to resolve a name collision.
    return evidence.length >= 2;
  }
  if (identityPhrase(label) !== normalized) return evidence.length >= 2;
  if (ambiguous && query.size === 1) return evidence.length > 0;
  return true;
}

/** Subject names to try, most central first: tags named in the headline (a surname counts), then the rest. */
export function subjectCandidates(article) {
  const rawTitle = String(article?.title || '');
  const title = rawTitle.toLowerCase();
  const tags = (Array.isArray(article?.tags) ? article.tags : []).map((t) => String(t).trim()).filter((t) => t && /^[A-Z0-9]/.test(t) && t.length >= 3 && !/^(USA|UK|US|EU|Tech|AI)$/.test(t));
  const pos = (t) => {
    const full = title.indexOf(t.toLowerCase());
    if (full >= 0) return full;
    const last = t.split(/\s+/).pop().toLowerCase();
    return t.includes(' ') && last.length >= 4 ? title.search(new RegExp(`\\b${last.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}\\b`)) : -1;
  };
  const inTitle = tags.filter((t) => pos(t) >= 0).sort((a, b) => pos(a) - pos(b));
  // Names written in the headline itself ("…Scarface scheduled to leave Netflix"), for stories whose tags are
  // lowercase or generic. Resolution still requires a real subject item, so a sentence-initial "Classic" costs
  // one lookup and is dropped.
  const proper = [];
  for (const m of rawTitle.matchAll(/\b[A-Z][\w'’:-]{2,}(?:\s+[A-Z][\w'’:-]{2,})*/g)) {
    const word = m[0].trim();
    // A sentence-initial capital is not a name: "Sale rugby turnaround…" is not about the town of Sale.
    if (m.index === 0 && !word.includes(' ')) continue;
    if (/^(The|A|An|Classic|New|Why|How|What|Who|When|Where|Inside|First|Last|After|Before|Amid|With|From|This|That)$/.test(word)) continue;
    proper.push(word);
  }
  return [...new Set([...inTitle, ...proper, ...tags])].slice(0, 6);
}

// Wikidata and Commons answer a busy search with an error body; requestData retries it instead of letting the
// representative pass collapse into "no image".
async function getJson(url, fetchImpl) {
  return requestData(url, fetchImpl);
}
const claimIds = (e, p) => (e?.claims?.[p] || []).map((c) => c?.mainsnak?.datavalue?.value).map((v) => (v && typeof v === 'object' ? v.id : v)).filter(Boolean);
const kindOf = (e) => claimIds(e, 'P31').map((c) => kindOfClass.get(c)).find(Boolean) || null;

/**
 * Resolve a subject name to the Wikidata item the story is about, or null. Only exact label/alias matches of
 * a subject class. Among several, the description must share a meaningful term with the story (NASA the agency,
 * not the plant genus); a person with a unique exact name needs no such overlap.
 */
export async function resolveEntity(name, storyText, { fetchImpl = fetch } = {}) {
  const search = await getJson(`${WD}?${new URLSearchParams({ action: 'wbsearchentities', format: 'json', language: 'en', type: 'item', limit: '7', search: name })}`, fetchImpl);
  const hits = (search.search || []).filter((h) => String(h.label).toLowerCase() === name.toLowerCase() || (h.aliases || []).some((a) => a.toLowerCase() === name.toLowerCase()) || String(h.match?.text || '').toLowerCase() === name.toLowerCase());
  if (!hits.length) return null;
  const got = await getJson(`${WD}?${new URLSearchParams({ action: 'wbgetentities', format: 'json', ids: hits.map((h) => h.id).join('|'), props: 'claims|labels|descriptions|aliases', languages: 'en' })}`, fetchImpl);
  const story = terms(storyText), storyLower = String(storyText).toLowerCase();
  const items = hits.map((h, rank) => {
    const e = got.entities?.[h.id];
    if (!e) return null;
    const label = e.labels?.en?.value || h.label || name;
    const desc = e.descriptions?.en?.value || h.description || '';
    const aliases = (e.aliases?.en || []).map((a) => a.value);
    let overlap = 0;
    for (const t of terms(desc)) if (story.has(t)) overlap++;
    return { e, rank, label, desc, aliases, kind: kindOf(e), exactCase: label === name || aliases.includes(name), overlap };
  }).filter((x) => x && x.kind);
  // A work (a series, film, album, game) is the story's subject when the label names it exactly and the medium in
  // its description is the one the story is about. Requiring "by <author>" alone rejected every television series
  // and film, which is most of the entertainment desk.
  const MEDIUM = [
    [/\b(television series|tv series|streaming series|miniseries|web series|television|tv)\b/, 'tv'],
    [/\b(film|feature film|movie|documentary|cinema)\b/, 'film'],
    [/\b(video game|game)\b/, 'game'],
    [/\b(album|soundtrack)\b/, 'album'],
    [/\b(novel|novels|book|books)\b/, 'book'],
    [/\b(song|single)\b/, 'song']
  ];
  const media = (t) => {
    const text = String(t).toLowerCase();
    const out = new Set();
    for (const [re, kind] of MEDIUM) if (re.test(text)) out.add(kind);
    return out;
  };
  const storyMedia = media(storyText);
  const mediumMatches = (x) => [...media(x.desc)].filter((m) => storyMedia.has(m)).length;
  const eligible = items.filter((x) => {
    if (!corroboratesIdentity(name, x, storyText, hits.length > 1)) return false;
    if (x.kind === 'work') {
      // A title that names its author ("Icebreaker by Viktor Suvorov") is only the subject when the story names
      // that author too; the medium rule is for works described by what they are (a 2026 film, a TV series).
      const by = /\bby ([A-Z][\w'’.-]+(?: [A-Z][\w'’.-]+)*)/.exec(x.desc);
      if (by) return storyLower.includes(by[1].toLowerCase());
      return x.exactCase && mediumMatches(x) > 0;
    }
    if (x.overlap > 0) return true;
    if (x.kind === 'person') return items.filter((y) => y.kind === 'person').length === 1;
    return x.exactCase && items.filter((y) => y.kind !== 'work').length === 1;
  });
  eligible.sort((a, b) => (b.overlap - a.overlap) || (mediumMatches(b) - mediumMatches(a)) || (b.exactCase - a.exactCase) || (a.rank - b.rank));
  const best = eligible[0];
  if (!best) return null;
  const e = best.e;
  const aliases = (e.aliases?.en || []).map((a) => a.value).filter((a) => a.length >= 4 && a.length <= 24 && /^[A-Z]/.test(a));
  return { id: e.id, name, label: best.label, aliases, description: best.desc, kind: best.kind, images: claimIds(e, 'P18'), category: claimIds(e, 'P373')[0] || '' };
}

async function commonsFiles(params, fetchImpl) {
  const q = new URLSearchParams({ action: 'query', format: 'json', origin: '*', prop: 'imageinfo|info|categories', inprop: 'url', iiprop: 'url|size|mime|extmetadata', iiurlwidth: '1600', cllimit: 'max', ...params });
  const data = await getJson(`${COMMONS}?${q}`, fetchImpl);
  return Object.values(data?.query?.pages || {}).map(normalizeCommonsPage).filter(Boolean);
}
const search = (gsrsearch, fetchImpl, limit = 40) => commonsFiles({ generator: 'search', gsrnamespace: '6', gsrlimit: String(limit), gsrsearch }, fetchImpl);

/** Candidate images of the entity: canonical image, files depicting it, its category, and (events) files naming it. */
export async function entityImages(entity, { fetchImpl = fetch } = {}) {
  const out = new Map();
  const errors = [];
  let succeeded = false;
  const collect = async (via, get) => {
    try {
      for (const c of await get()) {
        const previous = out.get(c.sourcePage);
        if (!previous || (previous.via === 'category' && via === 'depicts')) out.set(c.sourcePage, { ...c, via });
      }
      succeeded = true;
    } catch (error) {
      // A busy search index should not discard a canonical portrait or a result from another query.
      errors.push(`${via}: ${error.message}`);
    }
  };
  if (entity.images.length) await collect('canonical', () => commonsFiles({ titles: entity.images.slice(0, 3).map((f) => `File:${f}`).join('|') }, fetchImpl));
  // An exact category can be read without relying on the Commons full-text search index.
  if (entity.category) await collect('category', () => commonsFiles({ generator: 'categorymembers', gcmtitle: `Category:${entity.category}`, gcmtype: 'file', gcmnamespace: '6', gcmlimit: '40' }, fetchImpl));
  await collect('depicts', () => search(`haswbstatement:P180=${entity.id} filetype:bitmap`, fetchImpl, 50));
  // People: official and portrait photographs first; they rarely rank in the first page of "depicts" results.
  if (entity.kind === 'person') await collect('depicts', () => search(`haswbstatement:P180=${entity.id} (portrait OR official) filetype:bitmap`, fetchImpl, 30));
  if (entity.kind === 'event') await collect('named', () => search(`intitle:"${entity.label}" filetype:bitmap`, fetchImpl));
  if (!succeeded) throw new Error(errors.join('; '));
  if (errors.length) console.warn(`Commons lookup partially failed for ${entity.id}: ${errors.join('; ')}`);
  return [...out.values()];
}

/** The file is visibly about the entity: canonical, or the name in the file title. */
const BINOMIAL_RE = /\(\s*[A-Z][a-z]{3,}\s+[a-z]{3,}\s*\)/; // "(Amazona aestiva)" — a species, never the subject
export function aboutEntity(candidate, entity) {
  if (candidate.via === 'canonical') return true;
  const raw = String(candidate.title || '');
  // A lowercase "amazon" in a bird's name is not the company: the subject has to appear as a name, capitalised,
  // and the file must not be a species entry.
  if (BINOMIAL_RE.test(raw)) return false;
  const names = [entity.label, entity.name, ...(entity.aliases || []), entity.kind === 'person' ? String(entity.label).split(' ').pop() : ''].filter((n) => n && n.length >= 3);
  return names.some((n) => {
    const re = new RegExp(`(?:^|[^\\p{L}])${String(n).replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}(?:[^\\p{L}]|$)`, 'u');
    const m = re.exec(raw);
    return Boolean(m) && /\p{Lu}/u.test(m[0].replace(/[^\p{L}]/gu, '').charAt(0));
  });
}

/** Editorial rules on top of the unchanged technical/licence checks; returns a reason when rejected. */
// A plaque, a filming-location marker, a staircase or a book cover is a picture of something *about* the
// subject, not a picture of it. Those read as "the site does not know what it is looking at".
const NOT_THE_SUBJECT_RE = /\b(plaque|marker|historical marker|staircase|steps|filming location|tour|walk of fame|book cover|cover of|portada|cubierta|edici[oó]n|edition of|poster for the)\b/i;
export function representativeProblem(c, entity, { legal = false } = {}) {
  const tech = visualCandidateProblems(c);
  if (tech.length) return tech[0];
  if (!aboutEntity(c, entity)) return 'does not name the subject';
  const text = `${c.title} ${c.description}`;
  if (NOT_THE_SUBJECT_RE.test(text)) return 'shows something about the subject, not the subject';
  if (RESTRAINT_RE.test(text)) return 'sensational or conflict imagery';
  if (entity.kind === 'person' && c.via !== 'canonical' && OTHER_PEOPLE_RE.test(String(c.title))) return 'shows other people or an occasion';
  if (entity.kind === 'person' && OCCASION_RE.test(String(c.title))) return 'a specific occasion (visit, speech, ceremony)';
  if (entity.kind === 'person' && c.via !== 'canonical' && MEETING_RE.test(String(c.description))) return 'described as a meeting with others';
  // Several people in one frame: "(left) … (right)" descriptions, or names joined in the title ("Trump-Vance").
  if (entity.kind === 'person' && (/\((left|right|centre|center)\)/i.test(String(c.description)) || /\p{Lu}\p{Ll}+-\p{Lu}\p{Ll}+/u.test(String(c.title)))) return 'shows more than one person';
  if (entity.kind !== 'person' && PERSON_SHOT_RE.test(String(c.title))) return 'a photo of a person, not of the subject';
  if (legal && (PEOPLE_SCENE_RE.test(String(c.title)) || PEOPLE_SCENE_STRICT_RE.test(String(c.description)) || !INSTITUTION_VIEW_RE.test(c.title))) return 'legal story: only buildings, grounds or landscape views';
  return null;
}

export function selectRepresentative(candidates, entity, { minScore = 70, legal = false, storyYear = 0 } = {}) {
  const ranked = [];
  for (const c of candidates) {
    if (representativeProblem(c, entity, { legal })) continue;
    let score = editorialVisualScore(c, { mode: 'photo', title: `${entity.label} ${entity.description}`, entities: [entity.label] });
    // The item's own image is the portrait its encyclopaedia entry leads with; for a person that is the one
    // picture a reader is meant to recognise, so it outranks an incidental shot of the same face.
    if (c.via === 'canonical') score += entity.kind === 'person' ? 18 : 12;
    if (c.via === 'depicts') score += 8;
    if (entity.kind !== 'person' && VENUE_HINT_RE.test(c.title)) score += 10;
    if (entity.kind === 'event' && /\b(sign|signage|banners?)\b/i.test(c.title)) score += 6; // official event branding first
    if (entity.kind === 'organisation' && /\b(logo|logomark|wordmark|emblem)\b/i.test(c.title)) score -= 12; // photographs before logos
    // Official photography (government and institutional photographers) reads as restrained and neutral.
    if (entity.kind === 'person' && /\b(white house|official|government|u\.s\. (department|embassy|mission)|nasa|european (commission|parliament)|kremlin)\b/i.test(String(c.credit))) score += 10;
    if (entity.kind === 'person' && /\b(rally|stage|concert|convention|conference|con\b)/i.test(String(c.description))) score -= 6;
    // People change: a recent photograph represents them better than a decade-old one.
    if (entity.kind === 'person') {
      const years = `${c.title} ${c.description}`.match(/\b(19[5-9]\d|20[0-4]\d)\b/g);
      if (years) {
        const newest = Math.max(...years.map(Number));
        score += Math.max(0, Math.min(6, Math.round((newest - 2012) / 2)));
        // An old picture is an archive snapshot, not a picture of the person now: a 2007 convention photo must
        // not represent someone in 2026 just because it happens to be a clean landscape crop.
        if (storyYear && newest < storyYear - 6) score -= Math.min(14, Math.round((storyYear - newest - 6) * 1.5));
      }
    }
    // An institution is better shown by its campus or grounds than by one utility building.
    if ((entity.kind === 'institution' || entity.kind === 'place') && /\b(campus|aerial|quad|panorama|skyline|hall|library|tower)\b/i.test(String(c.title))) score += 6;
    if (entity.kind === 'institution' && /\b(creek|gorge|falls|lake|trail|woods|river)\b/i.test(String(c.title))) score -= 8; // a nature scene does not say which institution
    if (entity.kind === 'person' && /^[\p{L} .'’-]+(?:\s*\(\d+\))?(?:\s+\d{1,4})?\.(jpe?g|png|webp)$/iu.test(String(c.title))) score += 6; // plain named portrait
    if (entity.kind !== 'person' && / and [A-Z]/.test(String(c.title))) score -= 12; // shared with another subject
    if (String(c.title).length > 70) score -= 8; // a specific scene rather than the subject
    // A picture of a picture, or of a plaque about the subject, is not the subject.
    if (/\b(graffiti|mural|street art|cosplay|statue|figurine|toy|replica|drawing|sketch|painting)\b/i.test(`${c.title} ${c.description}`)) score -= 14;
    if (/\b(plaque|memorial|historical marker|marker|signboard|inscription)\b/i.test(`${c.title} ${c.description}`)) score -= 20;
    if (entity.kind === 'person' && /\b(portrait|official)\b/i.test(c.title)) score += 6;
    ranked.push({ ...c, representativeScore: score });
  }
  ranked.sort((a, b) => b.representativeScore - a.representativeScore);
  return { best: ranked.find((c) => c.representativeScore >= minScore) || null, ranked };
}

export const FALLBACK_TYPE = { person: 'representative-person', institution: 'representative-institution', event: 'representative-event', place: 'representative-place', organisation: 'representative-organisation', work: 'representative-work' };

/** The caption says what the image shows and that it is not of the events reported. */
export function representativeCaption(desc, entity) {
  const d = String(desc).replace(/[.\s]+$/, '');
  return `File photo: ${d}. Image of ${entity.label}, not of the events reported.`.slice(0, 280);
}

/**
 * Try the story's subjects in headline order. Legal and crime stories skip people entirely (institutions and
 * places only). Returns the first subject with a qualifying image.
 */
export async function findRepresentative(article, { fetchImpl = fetch, bodyText = '' } = {}) {
  const storyText = [article.title, article.dek, ...(article.tags || []), article.section, bodyText].join(' ');
  const legal = LEGAL_RE.test(`${article.title} ${article.dek}`);
  const tried = [];
  for (const name of subjectCandidates(article)) {
    let entity = null;
    try { entity = await resolveEntity(name, storyText, { fetchImpl }); } catch (e) { tried.push({ name, error: e.message }); continue; }
    if (!entity) { tried.push({ name, entity: 'no matching subject item' }); continue; }
    if (legal && entity.kind === 'person') { tried.push({ name, entity: `${entity.id} ${entity.label}`, skipped: 'legal story: no person imagery' }); continue; }
    let candidates = [];
    try { candidates = await entityImages(entity, { fetchImpl }); } catch (e) { tried.push({ name, error: e.message }); continue; }
    const pick = selectRepresentative(candidates, entity, { legal, storyYear: Number(String(article.publishedAt || article.date || '').slice(0, 4)) || 0 });
    tried.push({ name, entity: `${entity.id} ${entity.label} (${entity.kind})`, candidates: candidates.length, top: pick.ranked.slice(0, 3).map((c) => `${c.title} [${c.via}] ${c.representativeScore}`) });
    if (pick.best) return { outcome: 'selected', candidate: pick.best, entity, fallbackType: FALLBACK_TYPE[entity.kind], tried };
  }
  return { outcome: 'none', tried };
}

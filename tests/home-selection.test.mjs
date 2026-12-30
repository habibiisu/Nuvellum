import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { selectHome, selectAcrossDesks, loadPublished, byNewest, HERO_WINDOW, LEAD_MAX_AGE_DAYS } from '../scripts/lib/home-selection.mjs';
import { storyImage, hasStoryImage } from '../src/lib/story-image.js';

let n = 0;
const story = (over) => ({ slug: `s${++n}`, title: `Story ${n}`, dek: 'Dek', section: 'World', type: 'News', status: 'published',
  date: '2026-09-20', publishedAt: '2026-09-20T09:00:00Z', origin: 'automation', ...over });
const slugs = (list) => list.map((a) => a.slug);

test('a newer manual World story becomes the hero', () => {
  const auto = story({ slug: 'auto-world', date: '2026-09-28', publishedAt: '2026-09-28T08:00:00Z' });
  const manual = story({ slug: 'manual-world', origin: 'manual', date: '2026-09-29', publishedAt: '2026-09-29T07:00:00Z' });
  assert.equal(selectHome([auto, manual]).hero.slug, 'manual-world');
  // Same day: the later publish time wins, whatever the origin.
  const early = story({ slug: 'manual-early', origin: 'manual', date: '2026-09-29', publishedAt: '2026-09-29T06:00:00Z' });
  const late = story({ slug: 'auto-late', date: '2026-09-29', publishedAt: '2026-09-29T10:00:00Z' });
  assert.equal(selectHome([early, late]).hero.slug, 'auto-late');
});

test('a published manual story takes part in Latest', () => {
  const list = [
    story({ slug: 'w1', date: '2026-09-29' }),
    story({ slug: 'b1', section: 'Business', date: '2026-09-29' }),
    story({ slug: 't1', section: 'Technology', date: '2026-09-29' }),
    story({ slug: 'c1', section: 'Culture', date: '2026-09-28' }),
    story({ slug: 'manual-culture', origin: 'manual', section: 'Culture', type: 'Essay', date: '2026-09-27' }),
    story({ slug: 'w2', date: '2026-09-26' })
  ];
  const home = selectHome(list);
  const all = slugs(home.latestFilters.find((f) => f.key === 'all').items);
  assert.ok(all.includes('manual-culture'), `Latest/All: ${all}`);
  assert.ok(slugs(home.latestFilters.find((f) => f.key === 'culture').items).includes('manual-culture'));
});

test('the newest manual story is placed at the top when it is not World (under the hero), never dropped', () => {
  const list = [
    story({ slug: 'auto-world', date: '2026-09-28' }),
    story({ slug: 'manual-science', origin: 'manual', section: 'Science', type: 'Essay', date: '2026-09-29' }),
    story({ slug: 'auto-film', section: 'Film & TV', date: '2026-09-28' })
  ];
  const home = selectHome(list);
  assert.equal(home.hero.slug, 'auto-world', 'the hero is the newest World story');
  assert.equal(home.supporting[0].slug, 'manual-science', 'the newest story overall leads the row under the hero');
  assert.ok(!slugs(home.latestFilters[0].items).includes('manual-science'), 'and is not repeated in Latest');
});

test('section filters include a newest story even when it is already featured above', () => {
  const home = selectHome([
    story({ slug: 'world', section: 'World', date: '2026-09-30', image: '/uploads/articles/world.jpg' }),
    story({ slug: 'sport-new', section: 'Sports', date: '2026-09-30', image: '/uploads/articles/sport-new.jpg' }),
    story({ slug: 'tech', section: 'Technology', date: '2026-09-29' }),
    story({ slug: 'film', section: 'Film & TV', date: '2026-09-28' }),
    story({ slug: 'sport-old', section: 'Sports', date: '2026-09-27' })
  ]);
  assert.ok(home.supporting.some((a) => a.slug === 'sport-new'), 'newest Sports story is featured above');
  assert.deepEqual(slugs(home.latestFilters.find((f) => f.key === 'sports').items), ['sport-new', 'sport-old']);
  assert.ok(!slugs(home.latestFilters.find((f) => f.key === 'all').items).includes('sport-new'), 'All still avoids duplicating the top row');
});

test('manual and automated stories coexist, ordered only by date', () => {
  const list = [
    story({ slug: 'a-w', date: '2026-09-25' }),
    story({ slug: 'm-w', origin: 'manual', date: '2026-09-24' }),
    story({ slug: 'a-b', section: 'Business', date: '2026-09-23' }),
    story({ slug: 'm-t', origin: 'manual', section: 'Technology', date: '2026-09-22' }),
    story({ slug: 'a-c', section: 'Culture', date: '2026-09-21' }),
    story({ slug: 'm-w2', origin: 'manual', date: '2026-09-20' }),
    story({ slug: 'a-w2', date: '2026-09-19' })
  ];
  const home = selectHome(list);
  assert.equal(home.hero.slug, 'a-w');
  assert.deepEqual(slugs(home.supporting), ['a-b', 'm-t', 'a-c']);
  assert.deepEqual(slugs(home.latestFilters[0].items), ['m-w', 'm-w2', 'a-w2']);
  assert.deepEqual(slugs(home.latestFilters.find((f) => f.key === 'world').items), ['a-w', 'm-w', 'm-w2', 'a-w2']);
  const origins = new Set([home.hero, ...home.supporting, ...home.latestFilters[0].items].map((a) => a.origin));
  assert.deepEqual([...origins].sort(), ['automation', 'manual']);
});

test('placement ignores origin entirely: relabelling every story gives the same homepage', () => {
  const list = [
    story({ slug: 'x1', date: '2026-09-29' }), story({ slug: 'x2', section: 'Gaming', date: '2026-09-28' }),
    story({ slug: 'x3', section: 'Opinion', type: 'Opinion', date: '2026-09-27' }), story({ slug: 'x4', section: 'Business', type: 'Analysis', date: '2026-09-26' }),
    story({ slug: 'x5', date: '2026-09-25', type: 'Analysis' }), story({ slug: 'x6', section: 'Anime', date: '2026-09-24' })
  ];
  const shape = (h) => JSON.stringify({ hero: h.hero.slug, sup: slugs(h.supporting), latest: h.latestFilters.map((f) => slugs(f.items)), focus: slugs(h.focusStories) });
  const asAuto = shape(selectHome(list));
  const asManual = shape(selectHome(list.map((a) => ({ ...a, origin: 'manual' }))));
  const mixed = shape(selectHome(list.map((a, i) => ({ ...a, origin: i % 2 ? 'manual' : 'automation' }))));
  assert.equal(asManual, asAuto); assert.equal(mixed, asAuto);
});

test('automated-only selection is unchanged (hero, row, Latest, In Focus)', () => {
  const list = [
    story({ slug: 'w-news', date: '2026-09-29' }),
    story({ slug: 'w-analysis', type: 'Analysis', date: '2026-09-28' }),
    story({ slug: 'tech', section: 'Technology', date: '2026-09-28' }),
    story({ slug: 'film', section: 'Film & TV', date: '2026-09-27' }),
    story({ slug: 'biz', section: 'Business', type: 'Explainer', date: '2026-09-26' }),
    story({ slug: 'w-old', date: '2026-09-25' })
  ];
  const home = selectHome(list);
  assert.equal(home.hero.slug, 'w-news');
  assert.deepEqual(slugs(home.supporting), ['tech', 'film', 'biz']);
  assert.deepEqual(slugs(home.latestFilters[0].items), ['w-analysis', 'w-old']);
  // In Focus uses stories not already on top first (w-analysis, w-old), then the newest top story to fill the block.
  assert.deepEqual(slugs(home.focusStories), ['w-analysis', 'w-old', 'tech']);
  const noWorld = selectHome([story({ slug: 'g', section: 'Gaming', date: '2026-09-29' }), story({ slug: 'c', section: 'Culture', date: '2026-09-28' })]);
  assert.equal(noWorld.hero.slug, 'g', 'without a World story the newest story leads');
});

test('In Focus never repeats the hero or the supporting row while other stories are available', () => {
  const list = [
    story({ slug: 'w1', date: '2026-09-30' }), story({ slug: 'tech', section: 'Technology', date: '2026-09-30' }),
    story({ slug: 'film', section: 'Film & TV', date: '2026-09-29' }), story({ slug: 'biz', section: 'Business', type: 'Analysis', date: '2026-09-29' }),
    story({ slug: 'w2', date: '2026-09-28' }), story({ slug: 'sport', section: 'Sports', date: '2026-09-27' }), story({ slug: 'w3', date: '2026-09-26' })
  ];
  const home = selectHome(list);
  const top = new Set([home.hero.slug, ...slugs(home.supporting)]);
  assert.equal(home.focusStories.length, 3);
  assert.ok(home.focusStories.every((a) => !top.has(a.slug)), `In Focus repeats a top story: ${slugs(home.focusStories)}`);
  assert.equal(home.focusStories[0].slug, 'w2', 'the lead In Focus story is the newest World story not already on top');
});

test('drafts and review stories never reach the homepage; nothing is invented to fill space', () => {
  const home = selectHome([story({ slug: 'pub' }), story({ slug: 'draft', status: 'draft', date: '2026-09-30' }), story({ slug: 'rev', status: 'review', date: '2026-09-30' })]);
  assert.equal(home.hero.slug, 'pub');
  assert.equal(home.supporting.length, 0);
  assert.equal(home.latestFilters.find((f) => f.key === 'all').items.length, 0, 'Latest/All stays empty when the only story is already featured');
  assert.deepEqual(slugs(home.latestFilters.find((f) => f.key === 'world').items), ['pub'], 'an explicit section filter still shows its featured story');
  assert.throws(() => selectHome([]), /at least one published story/);
});

test('the repository homepage: the real manual story is placed, and every origin can lead', () => {
  const published = loadPublished(fileURLToPath(new URL('../src/content/articles/', import.meta.url)));
  const home = selectHome(published);
  assert.deepEqual(slugs(home.articles), slugs([...published].sort(byNewest)));
  // Whatever is published right now (stories can be unpublished from the desk), the newest story of each origin
  // is placed; the fixture tests above prove this for manual stories specifically.
  const onPage = new Set([home.hero.slug, ...slugs(home.supporting), ...home.latestFilters.flatMap((f) => slugs(f.items))]);
  for (const origin of new Set(published.slice(0, 4).map((a) => a.origin))) {
    const newest = published.find((a) => a.origin === origin);
    assert.ok(onPage.has(newest.slug), `${newest.slug} (${origin}) is on the homepage`);
  }
  // The lead is a World story while World is filing, and the newest eligible filing once World has gone quiet.
  const newest = [...published].sort(byNewest)[0];
  const gapDays = (a) => Math.abs(Date.parse(a.publishedAt || a.date) - Date.parse(newest.publishedAt || newest.date)) / 86400000;
  const current = (a) => Boolean(a) && gapDays(a) <= LEAD_MAX_AGE_DAYS;
  const byRecency = [...published].sort(byNewest);
  const world = published.filter((a) => a.section === 'World');
  const worldPicture = world.slice(0, HERO_WINDOW).find(hasStoryImage);
  const anyPicture = byRecency.slice(0, HERO_WINDOW).find(hasStoryImage);
  const expected = (current(worldPicture) && worldPicture) || (current(world[0]) && world[0]) || (current(anyPicture) && anyPicture) || newest;
  assert.equal(home.hero.slug, expected.slug, 'hero = a current World story, else the newest eligible filing');
  assert.ok(gapDays(home.hero) <= LEAD_MAX_AGE_DAYS, 'the lead is never more than LEAD_MAX_AGE_DAYS behind the newest filing');
});

test('hero: a fresh story with a picture leads instead of a text-led hero; nothing changes without pictures', () => {
  const img = (slug) => `/uploads/articles/${slug}.jpg`;
  // Newest World story is text-led; the next World story has a photo → the photo story leads.
  let home = selectHome([story({ slug: 'w-text', date: '2026-09-30' }), story({ slug: 'w-photo', date: '2026-09-29', image: img('w-photo') }), story({ slug: 'biz', section: 'Business', date: '2026-09-30', image: img('biz') })]);
  assert.equal(home.hero.slug, 'w-photo');
  assert.ok(slugs(home.supporting).includes('w-text'), 'the text-led World story is still on the page');
  // A text-led World story retains the lead instead of being displaced by unrelated art.
  home = selectHome([story({ slug: 'w-text', date: '2026-09-30' }), story({ slug: 'biz', section: 'Business', date: '2026-09-29', image: img('biz') })]);
  assert.equal(home.hero.slug, 'w-text');
  // Generic section art is not a picture of the story.
  home = selectHome([story({ slug: 'w-text', date: '2026-09-30' }), story({ slug: 'biz', section: 'Business', date: '2026-09-29', image: '/images/business.svg' })]);
  assert.equal(home.hero.slug, 'w-text');
  // Only fresh stories qualify: a picture story beyond the window does not jump the queue.
  const many = Array.from({ length: HERO_WINDOW }, (_, i) => story({ slug: `w${i}`, date: `2026-09-${String(30 - i).padStart(2, '0')}` }));
  home = selectHome([...many, story({ slug: 'old-photo', date: '2026-09-01', image: img('old-photo') })]);
  assert.equal(home.hero.slug, 'w0', 'unchanged: newest World story');
});

test('images: manual stories show only their own image; text-led ones produce no image at all', () => {
  assert.equal(storyImage({ origin: 'manual', image: '/uploads/articles/m.jpg' }), '/uploads/articles/m.jpg');
  assert.equal(storyImage({ origin: 'manual', image: 'https://upload.wikimedia.org/x.jpg' }), 'https://upload.wikimedia.org/x.jpg');
  assert.equal(storyImage({ origin: 'manual' }), '', 'no image recorded -> text-led, no generated art');
  assert.equal(storyImage({ origin: 'manual', image: '   ' }), '');
  assert.equal(storyImage({ origin: 'manual', image: '/generated/some-slug.svg' }), '', 'procedural art never stands in for a manual story');
  // A licensed photograph of the subject, captioned as such, is shown; an unlabelled archive photo is not.
  const labelled = { origin: 'automation', image: '/uploads/articles/x.jpg', imageProvider: 'wikimedia', imageKind: 'photo',
    imageCaption: 'File photo: Amazon campus in Hyderabad. Image of Amazon, not of the events reported.' };
  assert.equal(storyImage(labelled), '/uploads/articles/x.jpg');
  assert.equal(storyImage({ ...labelled, imageCaption: 'File photo: some other event, not of the events reported' }), '', 'unlabelled archive photo stays text-led');
  assert.equal(storyImage({ ...labelled, risk: 'sensitive' }), '/uploads/articles/x.jpg', 'the label carries the disclosure');
  assert.equal(storyImage({ origin: 'automation', image: '/generated/ai/x.svg' }), '/generated/ai/x.svg', 'approved AI illustration still shows for automated stories');
});

test('renderer and legacy injector both place every origin, and never emit an image without a source', () => {
  const renderer = readFileSync(new URL('../scripts/render-editorial-home.mjs', import.meta.url), 'utf8');
  // Displayed publish times are applied to the loaded stories first (scripts/lib/publication-times.mjs),
  // so the shared selection call may be wrapped; every origin still goes through it.
  assert.match(renderer, /selectHome\((?:withPublicationTimes\()?loadPublished\(articlesDir\)/);
  assert.doesNotMatch(renderer, /origin\s*===\s*'automation'/);
  const injector = readFileSync(new URL('../scripts/inject-home-content.mjs', import.meta.url), 'utf8');
  assert.doesNotMatch(injector, /\.filter\(a => a\.origin === 'automation'\)/, 'no origin filter on homepage stories');
  assert.match(injector, /if \(a\.origin !== 'automation'\) return storyImage\(a\);/, 'manual images: own image or none');
  assert.equal(injector.split('<img ').length - 1, 1, 'one shared image tag (imgTag), used only when art(a) is set');
  assert.match(injector, /art\(a\) \? `<a class="media"/, 'image slots render only when there is an image');
  assert.match(injector, /return a \? leadMarkup\(hero\)|a \? sideMarkup\(a, i === 1\) : original/, 'demo slots are kept only where no real story fills them');
  const check = readFileSync(new URL('../scripts/check-build-output.mjs', import.meta.url), 'utf8');
  assert.match(check, /an image has an empty or undefined src/);
});

test('Across the Desks favours several editorial beats instead of five consecutive screen items', () => {
  const stories = [
    story({ slug:'film1', section:'Film & TV' }),
    story({ slug:'anime1', section:'Anime' }),
    story({ slug:'game1', section:'Gaming' }),
    story({ slug:'culture1', section:'Culture' }),
    story({ slug:'world1', section:'World' }),
    story({ slug:'business1', section:'Business' }),
    story({ slug:'tech1', section:'Technology' }),
    story({ slug:'sports1', section:'Sports' })
  ];
  assert.deepEqual(slugs(selectAcrossDesks(stories)), ['film1','world1','business1','tech1','sports1']);
  assert.deepEqual(slugs(selectAcrossDesks(stories.slice(0,3))), ['film1','anime1','game1']);
});

test('the lead follows the newest filing once World has gone quiet', () => {
  const at = (date) => ({ date, publishedAt: `${date}T09:00:00Z` });
  const oldWorld = story({ slug: 'world-old', section: 'World', ...at('2026-10-18'), image: '/uploads/articles/w.jpg' });
  const sport = story({ slug: 'sport-new', section: 'Sports', ...at('2026-12-13'), image: '/uploads/articles/s.jpg' });
  const film = story({ slug: 'film-new', section: 'Film & TV', ...at('2026-12-13') });
  assert.equal(selectHome([sport, film, oldWorld]).hero.slug, 'sport-new', 'a fresh pictured story leads instead of a two-month-old World lead');
  // Nothing fresh has a picture: the newest filing still leads, text-led.
  assert.equal(selectHome([film, oldWorld]).hero.slug, 'film-new');
});

test('World keeps the lead while World is filing', () => {
  const at = (date) => ({ date, publishedAt: `${date}T09:00:00Z` });
  const world = story({ slug: 'world-new', section: 'World', ...at('2026-12-13'), image: '/uploads/articles/w.jpg' });
  const film = story({ slug: 'film-new', section: 'Film & TV', ...at('2026-12-13') });
  assert.equal(selectHome([world, film]).hero.slug, 'world-new');
});

test('the lead never lags the newest filing by more than LEAD_MAX_AGE_DAYS', () => {
  const at = (date) => ({ date, publishedAt: `${date}T09:00:00Z` });
  const newest = story({ slug: 'newest', section: 'Film & TV', ...at('2026-12-13') });
  for (const gap of [0, 1, 2, 3]) {
    const day = String(13 - gap).padStart(2, '0');
    const world = story({ slug: `world-${gap}`, section: 'World', ...at(`2026-12-${day}`), image: '/uploads/articles/w.jpg' });
    assert.equal(selectHome([newest, world]).hero.slug, `world-${gap}`, `a World story ${gap} day(s) older still leads`);
  }
  const stale = story({ slug: 'world-stale', section: 'World', ...at('2026-12-09'), image: '/uploads/articles/w.jpg' });
  assert.equal(selectHome([newest, stale]).hero.slug, 'newest', 'four days behind the newest filing, freshness wins');
});

test('a deliberate pin leads; an expired or unpublished pin is ignored', () => {
  const at = (date) => ({ date, publishedAt: `${date}T09:00:00Z` });
  const newest = story({ slug: 'newest', section: 'Film & TV', ...at('2026-12-13') });
  const older = story({ slug: 'pinned', section: 'World', ...at('2026-11-01'), image: '/uploads/articles/p.jpg' });
  assert.equal(selectHome([newest, older], { pinnedSlug: 'pinned' }).hero.slug, 'pinned');
  assert.equal(selectHome([newest, older], { pinnedSlug: 'not-published' }).hero.slug, 'newest');
  assert.equal(selectHome([newest, older], { pinnedSlug: '' }).hero.slug, 'newest');
});

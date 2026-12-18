// Guards for two front-of-site fixes (2026-12-19):
//  1. The masthead lists only desks that have published reporting, so an empty Opinion section is
//     not advertised. The route and section page stay in place.
//  2. The image credits page counts Nuvellum's own AI illustrations instead of reporting zero.
import test from 'node:test';
import assert from 'node:assert/strict';
import { mastheadSections, MASTHEAD_SECTIONS } from '../src/lib/section-nav.js';
import { resolveCredit } from '../src/lib/image-credits.js';

const article = (section) => ({ section });

test('the masthead drops Opinion while the section has no published story', () => {
  const keys = mastheadSections([article('World'), article('Sports')]).map(s => s.key);
  assert.deepEqual(keys, ['world', 'business', 'technology', 'culture', 'entertainment', 'sports']);
  assert.ok(!keys.includes('opinion'));
});

test('the masthead lists Opinion again once a column publishes, in its usual place', () => {
  const keys = mastheadSections([article('World'), article('Opinion')]).map(s => s.key);
  assert.equal(keys[keys.length - 1], 'opinion');
  assert.deepEqual(keys, MASTHEAD_SECTIONS.map(s => s.key));
});

test('section matching ignores case and surrounding space, and no article list hides every desk', () => {
  assert.ok(mastheadSections([article(' opinion ')]).some(s => s.key === 'opinion'));
  assert.deepEqual(mastheadSections([]).map(s => s.key), ['world', 'business', 'technology', 'culture', 'entertainment', 'sports']);
});

test('Nuvellum AI illustrations are credited as illustrations, not dropped', () => {
  const credit = resolveCredit({ slug: 'x', image: '/generated/ai/horror-is-big-business.svg' });
  assert.equal(credit.kind, 'illustration');
  assert.equal(credit.source, 'Nuvellum');
  assert.equal(credit.path, '/generated/ai/horror-is-big-business.svg');
});

test('Wikimedia photographs keep their author and licence', () => {
  const credit = resolveCredit({
    slug: 'y', image: '/uploads/articles/y.jpg', imageProvider: 'wikimedia',
    imageCaption: 'File photo: someone', imageCredit: 'Jane Doe', imageLicense: 'CC BY-SA 4.0',
    imageLicenseUrl: 'https://creativecommons.org/licenses/by-sa/4.0', imageSourcePage: 'https://commons.wikimedia.org/wiki/File:Y.jpg'
  });
  assert.equal(credit.kind, 'photo');
  assert.equal(credit.author, 'Jane Doe');
  assert.equal(credit.license, 'CC BY-SA 4.0');
});

test('a story without an image has no credit row', () => {
  assert.equal(resolveCredit({ slug: 'z', image: '' }), null);
});

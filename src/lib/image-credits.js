// Credits and crop focus for article images upgraded by scripts/backfill-article-images.mjs.
// The data file is written by that script; entries exist only for backfilled images.
import credits from '../data/image-credits.json' with { type: 'json' };

export const IMAGE_CREDITS = credits;

/** Credit entry for an article's current image, or null (AI art, or a text-led story with no image). */
export function imageCredit(slug, image) {
  const c = credits[slug];
  return c && image && c.path === image ? c : null;
}

/**
 * CSS object-position for the image's focal point: the backfill record first, then the story's own
 * imageFocus frontmatter (acquisition writes it for a portrait, so the crop keeps the subject's head).
 */
export function imageFocus(slug, image, frontmatterFocus) {
  const c = imageCredit(slug, image);
  const focus = c?.focus || String(frontmatterFocus || '').trim();
  return focus ? `object-position:${focus}` : undefined;
}

/** Nuvellum's own editorial illustrations live under public/generated/ai. */
const ILLUSTRATION_RE = /^\/generated\/ai\//i;

/**
 * The credit row for an article's current image, or null when the story has no image at all.
 * Photographs come from Wikimedia Commons (frontmatter) or the backfill record; Nuvellum's own
 * AI illustrations are listed as illustrations so the credits page can count them honestly.
 */
export function resolveCredit(article) {
  if (!article || !article.image) return null;
  if (article.imageProvider === 'wikimedia') {
    return {
      kind: 'photo', source: 'Wikimedia Commons',
      caption: article.imageCaption || 'File photo',
      author: article.imageCredit || 'Unknown creator',
      license: article.imageLicense || '',
      licenseUrl: article.imageLicenseUrl || '',
      descriptionUrl: article.imageSourcePage || '',
      path: article.image
    };
  }
  const recorded = imageCredit(article.slug, article.image);
  if (recorded) return recorded;
  if (ILLUSTRATION_RE.test(article.image)) {
    return {
      kind: 'illustration', source: 'Nuvellum',
      caption: article.imageCaption || '',
      author: 'Nuvellum', license: '', licenseUrl: '', descriptionUrl: '',
      path: article.image
    };
  }
  return null;
}

/** Plain-text attribution, e.g. "Photo: Jane Doe / Wikimedia Commons, CC BY-SA 4.0". */
export function creditText(c) {
  if (!c) return '';
  if (c.kind !== 'photo') return c.source === 'Nuvellum' ? 'Illustration: Nuvellum' : '';
  const licence = /public domain|^pd/i.test(c.license) ? 'public domain' : c.license;
  return `Photo: ${c.author} / ${c.source}, ${licence}`;
}

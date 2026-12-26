// A story image has to depict the story. Section placeholders, house plates and procedural fallback
// art do not, so they count as "no image": the story is set text-led rather than dressed in generic art.
const GENERIC_IMAGE_RE = /^\/(?:images\/[a-z-]+\.svg$|uploads\/house\/|generated\/(?!ai\/)[^/]+\.svg$)/i;

export function storyImage(article) {
  const src = String(article?.image ?? '').trim();
  const caption = String(article?.imageCaption || '');
  // A licensed photograph of the story's subject is shown, because its caption says whose image it is and that
  // it is not of the events reported. An unlabelled archive photo of some other occasion still hides the image
  // and the story runs text-led.
  const labelledRepresentative = article?.imageProvider === 'wikimedia' && article?.imageKind === 'photo'
    && /^File photo: .+?\.\s*Image of .+?, not of the events reported\.?\s*$/i.test(caption);
  const unrelatedArchive = !labelledRepresentative && /not of the events? reported/i.test(caption);
  // Never depict a real sensitive event with a machine-generated scene.
  const sensitiveAi = article?.risk === 'sensitive' && /^\/generated\/ai\//i.test(src);
  return src && !GENERIC_IMAGE_RE.test(src) && !unrelatedArchive && !sensitiveAi ? src : '';
}

export const hasStoryImage = (article) => storyImage(article) !== '';

import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { storyImage } from './story-image.js';
import { readingTime } from './reading-time.js';

// When each story actually went live, from the commit that published it (scripts/derive-publication-times.mjs).
// The newsroom stamps publishedAt at draft time and the publication gate merges hours later, so the file's
// own stamp can age a story that has only just appeared. Display only: the frontmatter is never rewritten.
// Absent (a dev run without the build step) simply keeps the frontmatter time.
const publicationTimes: Record<string, string> = (() => {
  try {
    const data = JSON.parse(readFileSync(join(process.cwd(), '.build', 'publication-times.json'), 'utf8'));
    return data && typeof data === 'object' && !Array.isArray(data) ? data : {};
  } catch { return {}; }
})();

export type ArticleHeading = {
  depth: number;
  slug: string;
  text: string;
};

export type Article = {
  slug: string;
  title: string;
  dek: string;
  section: string;
  type: string;
  author: string;
  date: string;
  /** ISO 8601 timestamp; orders same-day stories. Optional for older articles. */
  publishedAt?: string;
  updated?: string;
  readingTime: string;
  /** '' when the story has no acceptable image (see story-image.js); it is then set text-led. */
  image: string;
  imageAlt: string;
  imageProvider?: 'wikimedia' | 'nuvellum-illustration' | 'manual' | 'newsroom-ai';
  imageKind?: 'photo' | 'illustration' | 'map';
  imageCaption?: string;
  imageCredit?: string;
  imageLicense?: string;
  imageLicenseUrl?: string;
  imageSourcePage?: string;
  status: string;
  tags: string[];
  /** Optional World Desk metadata. Slugs use the canonical eight-region taxonomy. */
  regions?: string[];
  countries?: string[];
  sourceNote?: string;
  sourceUrls?: string[];
  origin?: 'manual' | 'automation';
  risk?: 'low' | 'sensitive';
  editorialReview?: 'passed' | 'failed' | 'uncertain';
  verification?: 'cleared' | 'failed' | 'uncertain';
  reviewedBy?: string;
  Content: any;
  getHeadings?: () => ArticleHeading[] | Promise<ArticleHeading[]>;
};

export async function getArticles(): Promise<Article[]> {
  const modules = import.meta.glob('../content/articles/*.md', { eager: true }) as Record<string, any>;
  const sources = import.meta.glob('../content/articles/*.md', { query: '?raw', import: 'default', eager: true }) as Record<string, string>;
  return Object.entries(modules)
    .map(([path, mod]) => {
      const slug = path.split('/').pop()!.replace(/\.md$/, '');
      const article = {
        slug,
        ...mod.frontmatter,
        readingTime: readingTime(sources[path]),
        Content: mod.Content,
        getHeadings: mod.getHeadings
      } as Article;
      // '' means no acceptable image: every surface then sets the story text-led.
      article.image = storyImage(article);
      if (!article.image) article.imageAlt = '';
      if (publicationTimes[slug]) article.publishedAt = publicationTimes[slug];
      return article;
    })
    .filter((a) => a.status === 'published')
    // Newest first. publishedAt (if present) breaks same-day ties; articles
    // without it keep their previous relative order (stable sort).
    .sort((a,b) => (+new Date(b.date) - +new Date(a.date)) || (+new Date(b.publishedAt || 0) - +new Date(a.publishedAt || 0)));
}

export function slugify(input: string) {
  return input.toLowerCase().trim().replace(/[^a-z0-9]+/g,'-').replace(/^-|-$/g,'');
}

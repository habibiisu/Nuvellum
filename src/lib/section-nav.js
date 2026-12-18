// The masthead's section list. A desk appears only once it has a published story: Opinion keeps
// its route and section page, but an empty section in the nav sends readers to a page that says
// nothing has been filed yet.
export const MASTHEAD_SECTIONS = [
  { key: 'world', label: 'World', href: '/section/world' },
  { key: 'business', label: 'Business', href: '/section/business' },
  { key: 'technology', label: 'Technology', href: '/section/technology' },
  { key: 'culture', label: 'Culture', href: '/section/culture' },
  { key: 'entertainment', label: 'Screen & Play', href: '/section/entertainment' },
  { key: 'sports', label: 'Sports', href: '/section/sports' },
  { key: 'opinion', label: 'Opinion', href: '/section/opinion', requiresStory: 'opinion' }
];

export function mastheadSections(articles = []) {
  const published = new Set(articles.map(a => String(a?.section || '').trim().toLowerCase()).filter(Boolean));
  return MASTHEAD_SECTIONS.filter(s => !s.requiresStory || published.has(s.requiresStory));
}

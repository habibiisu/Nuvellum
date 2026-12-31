# Google Search Console for www.nuvellum.news

Search Console is free and needs no code on the site. Everything below except the sign-in and the DNS record is already in place and checked by the build.

## What the site provides

Host, canonical, robots and RSS were checked against production on 2026-09-30. The World Explorer and World Desk sitemap entries and the empty-desk `noindex` ship with the GA4/Search Console PR.

| Item | State |
| --- | --- |
| Canonical host | `https://www.nuvellum.news`. `nuvellum.news` redirects there with a 308. Every page's `<link rel="canonical">` and `og:url` use it (built from `SITE_URL`). |
| robots.txt | `https://www.nuvellum.news/robots.txt`: allows everything except `/admin` and `/api/`, and names the sitemap. |
| Sitemap | `https://www.nuvellum.news/sitemap.xml`: home, Latest, the publication pages, World Explorer, credits, every published article (with a full W3C `lastmod` datetime), sections, authors, and every region and country desk that carries reporting. Empty desks are `noindex` and left out. The build fails if the two ever disagree. |
| News sitemap | `https://www.nuvellum.news/news-sitemap.xml`: the stories published in the last 48 hours in the Google News format (`news:publication`, `news:publication_date`, `news:title`), newest first, capped at 1,000. Generated at build time, so it is current whenever the site is. `robots.txt` declares it. |
| IndexNow | The site hosts its key at `https://www.nuvellum.news/<key>.txt`, and `.github/workflows/indexnow.yml` submits each story to `api.indexnow.org` on the push that publishes it, which reaches Bing, Yandex, Naver and Seznam. Google does not use IndexNow. |
| RSS | `https://www.nuvellum.news/rss.xml` (latest stories; absolute www links) |
| Private pages | `/admin` and `/brief/unsubscribe` are `noindex`, not in the sitemap, and served with `X-Robots-Tag` |

`nuvellum.vercel.app` still serves the site, but its pages declare the www canonical, so Google consolidates onto www.

## Owner steps (needs your Google sign-in)

1. Open https://search.google.com/search-console and add a property.
   - **Domain property** (recommended): enter `nuvellum.news`. Google shows a TXT record. Add it at your DNS host (the registrar or Vercel DNS, wherever `nuvellum.news` is managed) and press Verify. This covers www and every subdomain.
   - Alternative, a **URL-prefix property** for `https://www.nuvellum.news/`: verification by HTML file or meta tag would need a small code change; ask for it.
2. **Sitemaps** → submit `https://www.nuvellum.news/sitemap.xml` and `https://www.nuvellum.news/news-sitemap.xml`.
3. **URL inspection** → test `https://www.nuvellum.news/` and one article, then **Request indexing** for each.
4. Optionally link Search Console to the GA4 property (GA4 → Admin → Product links → Search Console).

Indexing takes days to weeks and is not guaranteed. Do not rely on Search Console numbers until Google reports them. Nothing in this repository claims any page is indexed.

## Google News (Publisher Center)

The news sitemap is the technical half; the other half is a Google News publication, which only the owner can create because it is tied to his Google account.

1. Open https://publishercenter.google.com and create a publication for `nuvellum.news` (name `Nuvellum`, language English, category General News).
2. Add the site as the publication's URL and complete the ownership check Publisher Center asks for (it reuses the Search Console verification above).
3. In **Google News settings → Sitemaps**, submit `https://www.nuvellum.news/news-sitemap.xml`.
4. Submit the RSS feed, `https://www.nuvellum.news/rss.xml`, as the content feed if Publisher Center offers one.

Nothing in this repository claims the publication exists or that Google has accepted it. Until step 1 is done, the news sitemap still helps ordinary Search crawling of fresh stories, which is the part that matters for indexing.

## After submitting

- **Pages**: watch "Crawled, currently not indexed" and "Duplicate without user-selected canonical". The first is normal for a new site; the second would point at a canonical bug.
- **Sitemaps**: the submitted count should roughly match the number of `<loc>` entries in the live sitemap.
- Excluded `/admin`, `/api/*` and `/brief/unsubscribe` are intentional.

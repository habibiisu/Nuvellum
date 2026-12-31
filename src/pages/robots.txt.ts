import type { APIRoute } from 'astro';

export const GET: APIRoute = ({ site }) => {
  const root = (site || new URL('https://nuvellum.vercel.app')).toString().replace(/\/$/,'');
  // /admin and its API are private (and authenticated); keep crawlers away from them.
  // The news sitemap carries only the last 48 hours; the full archive stays in sitemap.xml.
  return new Response(`User-agent: *\nAllow: /\nDisallow: /admin\nDisallow: /api/\nSitemap: ${root}/sitemap.xml\nSitemap: ${root}/news-sitemap.xml\n`, {
    headers: { 'Content-Type': 'text/plain; charset=utf-8' }
  });
};

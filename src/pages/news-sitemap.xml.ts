import type {APIRoute} from 'astro';
import {getArticles} from '../lib/articles';
import {newsEntries,renderNewsSitemap} from '../lib/sitemaps.js';

// Google News sitemap: the stories published in the last 48 hours, in the format
// Search Console and Publisher Center expect. Built at build time, and the site is
// rebuilt on every deploy, so it is current whenever the site is.
export const GET:APIRoute=async({site})=>{
 const root=(site||new URL('https://nuvellum.vercel.app')).toString().replace(/\/$/,'');
 const articles=await getArticles();
 const body=renderNewsSitemap(root,newsEntries(articles));
 return new Response(body,{headers:{'Content-Type':'application/xml; charset=utf-8'}})
};

import type {APIRoute} from 'astro';
import {getArticles,slugify} from '../lib/articles';
import {COUNTRIES,countrySlug,storiesForCountry} from '../lib/countries.js';
import {REGIONS,regionsForArticle} from '../lib/geography.js';
import {lastModifiedTime,toW3C} from '../lib/sitemaps.js';

export const GET:APIRoute=async({site})=>{
 const root=(site||new URL('https://nuvellum.vercel.app')).toString().replace(/\/$/,'');
 const a=await getArticles();
 // Section fronts are listed only when they carry reporting (empty fronts are noindex).
 const screen=a.filter(x=>['anime','film-tv','gaming'].includes(slugify(x.section)));
 const sections=[...new Set([...a.map(x=>`/section/${slugify(x.section)}`),...(screen.length?['/section/entertainment']:[])])];
 const authors=[...new Set(a.map(x=>`/author/${slugify(x.author)}`))];
 // lastmod: the story's own last change as a full W3C datetime, so a recrawl has a
 // time to work from rather than a bare day; listing pages take their newest story's.
 const stamp=(x)=>toW3C(lastModifiedTime(x));
 const latest=a.map(stamp).filter(Boolean).sort().pop();
 const mod=new Map();
 const newer=(u,t)=>{if(t&&(!mod.get(u)||mod.get(u)<t))mod.set(u,t);};
 for(const x of a){const t=stamp(x);newer(`/article/${x.slug}`,t);newer(`/section/${slugify(x.section)}`,t);newer(`/author/${slugify(x.author)}`,t);}
 for(const p of ['/','/latest'])if(latest)mod.set(p,latest);
 if(screen.length){const t=screen.map(stamp).filter(Boolean).sort().pop();if(t)mod.set('/section/entertainment',t);}
 const urls=['/','/latest','/about','/standards','/corrections','/contact','/advertise','/privacy','/terms','/world-explorer','/credits',...a.map(x=>`/article/${x.slug}`),...sections,...authors];
 // World Desk: regions and country desks are listed only when they carry reporting (empty desks are noindex).
 for(const r of REGIONS){const xs=a.filter(x=>regionsForArticle(x).includes(r.slug));if(xs.length){urls.push(`/world/${r.slug}`);newer(`/world/${r.slug}`,xs.map(stamp).filter(Boolean).sort().pop());}}
 for(const c of COUNTRIES){const xs=storiesForCountry(a,c.name);if(xs.length){const u=`/country/${countrySlug(c.name)}`;urls.push(u);newer(u,xs.map(stamp).filter(Boolean).sort().pop());}}
 const unique=[...new Set(urls)];
 return new Response(`<?xml version="1.0" encoding="UTF-8"?><urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">${unique.map(u=>`<url><loc>${root}${u}</loc>${mod.get(u)?`<lastmod>${mod.get(u)}</lastmod>`:''}</url>`).join('')}</urlset>`,{headers:{'Content-Type':'application/xml; charset=utf-8'}})
};

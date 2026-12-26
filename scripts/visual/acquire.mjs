#!/usr/bin/env node
import { readFileSync, writeFileSync, existsSync, mkdirSync, rmSync } from 'node:fs';
import { basename, dirname, extname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseFrontmatter } from '../lib/editorial.mjs';
import { buildVisualBrief, chooseVisualMode, selectBestVisual, focusFor, LABELLED_REPRESENTATIVE_RE } from './core.mjs';
import { searchWikimedia } from './wikimedia.mjs';
import { findRepresentative, representativeCaption } from './representative.mjs';
import { preflightArticle } from '../lib/editorial-preflight.mjs';

const root=dirname(dirname(dirname(fileURLToPath(import.meta.url))));
const UA='NuvellumVisualEngine/1.0 (https://nuvellum.vercel.app)';

// A representative image's Commons description was written about some other occasion; one that refers to an
// unnamed "he"/"she" would read as if it meant the person in our story, so the file title is used instead.
// Commons descriptions arrive in whatever language the uploader used; an English publication cannot print a
// Russian or Spanish caption. Anything that is not plainly English falls back to the file title.
const LATIN_ONLY=/^[\p{Script=Latin}\p{N}\p{P}\p{Zs}\p{S}]+$/u;
const NOT_ENGLISH=/\b(de|la|el|los|las|del|una|para|con|por|ao|do|da|dos|das|em|com|um|uma|sur|sous|avec|pour|des|les|une|et|der|die|das|und|mit|von|im|een|van|het)\b/gi;
export function looksEnglish(text){
  const t=String(text||'');
  if(!LATIN_ONLY.test(t))return false;
  return (t.match(NOT_ENGLISH)||[]).length<2;
}
export function cleanDescription(candidate,{representative=false}={}){
  const d=String(candidate?.description||'').replace(/\s+/g,' ').trim();
  if(d.length>=18&&d.length<=220&&looksEnglish(d)&&!(representative&&/\b(he|she|his|her|him|they|their|them)\b/i.test(d)))return d.replace(/[.\s]+$/,'');
  return String(candidate?.title||'Editorial photograph').replace(/\.[A-Za-z0-9]{2,5}$/,'').replace(/[_-]+/g,' ').replace(/\s+/g,' ').trim();
}
export function applyVisualMetadata(src,fields){
  if(!String(src).startsWith('---'))throw new Error('article is missing frontmatter');
  const end=src.indexOf('\n---',3);if(end<0)throw new Error('article frontmatter is not closed');
  let lines=src.slice(4,end).split(/\r?\n/);
  const keys=new Set(Object.keys(fields));
  lines=lines.filter(line=>{const m=line.match(/^([A-Za-z][A-Za-z0-9]*):/);return !m||!keys.has(m[1]);});
  const imageAltIndex=lines.findIndex(l=>/^imageAlt:/.test(l));
  const anchor=imageAltIndex>=0?imageAltIndex+1:lines.length;
  const inserted=Object.entries(fields).map(([k,v])=>`${k}: ${JSON.stringify(String(v??''))}`);
  lines.splice(anchor,0,...inserted);
  return `---\n${lines.join('\n')}\n---${src.slice(end+4)}`;
}

const VISUAL_KEYS=new Set(['image','imageAlt','imageProvider','imageKind','imageCaption','imageCredit','imageLicense','imageLicenseUrl','imageSourcePage','imageGenerationMode','imageFocus']);
export function removeVisualMetadata(src){
  if(!String(src).startsWith('---'))throw new Error('article is missing frontmatter');
  const end=src.indexOf('\n---',3);if(end<0)throw new Error('article frontmatter is not closed');
  const lines=src.slice(4,end).split(/\r?\n/).filter(line=>{
    const m=line.match(/^([A-Za-z][A-Za-z0-9]*):/);
    return !m||!VISUAL_KEYS.has(m[1]);
  });
  return `---\n${lines.join('\n')}\n---${src.slice(end+4)}`;
}
function queries(article,brief){
  const countries=(article.countries||[]).slice(0,2).join(' ');
  const tags=(article.tags||[]).slice(0,3).join(' ');
  const title=String(article.title||'').replace(/[“”"'’]/g,' ').replace(/\s+/g,' ').trim();
  return [...new Set([brief.photoQuery,`${countries} ${tags}`.trim(),title].filter(q=>q&&q.length>=4))];
}
async function download(url){
  const res=await fetch(url,{headers:{'user-agent':UA},signal:AbortSignal.timeout(30000)});
  if(!res.ok)throw new Error(`image download returned ${res.status}`);
  const type=(res.headers.get('content-type')||'').split(';')[0].trim().toLowerCase();
  if(!/^image\/(jpeg|png|webp)$/.test(type))throw new Error(`unexpected image type ${type||'unknown'}`);
  return {bytes:Buffer.from(await res.arrayBuffer()),mime:type};
}
function extension(mime,url){
  if(mime==='image/png')return'png';
  if(mime==='image/webp')return'webp';
  const e=extname(new URL(url).pathname).toLowerCase();
  return e==='.png'?'png':e==='.webp'?'webp':'jpg';
}
// Fallback chain: the story's own photograph → a representative image of its primary subject (person,
// organisation, institution, event or venue; representative.mjs) → the text-led layout. Licence, credit and
// provenance checks are identical for both kinds of photo; only the caption differs.
export async function acquireForArticle(path,{doApply=false,search=searchWikimedia,representative=findRepresentative,fetchImage=download}={}){
  const abs=join(root,path);const original=readFileSync(abs,'utf8');
  const src=preflightArticle(original);if(doApply&&src!==original)writeFileSync(abs,src);
  const data=parseFrontmatter(src)||{};
  const slug=basename(path).replace(/\.md$/,'');data.slug=slug;
  if(/not of the events? reported/i.test(String(data.imageCaption||''))&&!LABELLED_REPRESENTATIVE_RE.test(String(data.imageCaption||''))){
    // Only an UNLABELLED archive photo is removed here. A labelled representative photograph ("File photo: …
    // Image of X, not of the events reported.") is the sanctioned fallback that representative.mjs installs and
    // the publish gate allows, and it has to survive a second pass: this branch used to strip it too, and since
    // the workflow's own commit re-triggers the pass, run two deleted the picture run one had just installed
    // (story #883, 2026-12-26 — published with no picture).

    if(doApply){writeFileSync(abs,removeVisualMetadata(src));const image=String(data.image||'');const photo=join(root,'public',image);if(existsSync(photo)&&['jpg','jpeg','png','webp'].some(ext=>image===`/uploads/articles/${slug}.${ext}`))rmSync(photo);}
    return{outcome:'text-led',slug,fallbackType:'text-led'};
  }
  if(data.imageProvider==='wikimedia'||new RegExp(`^/uploads/articles/${slug}\\.(?:jpe?g|png|webp)$`,'i').test(String(data.image||'')))return{outcome:'already-acquired',slug};
  const mode=chooseVisualMode(data);
  if(mode==='existing')return{outcome:'existing-real-visual',slug};
  if(mode==='illustration'||mode==='map-review')return{outcome:'keep-illustration',slug,mode};
  const brief=buildVisualBrief(data);
  const seen=new Map();
  for(const q of queries(data,brief)){
    try{for(const c of await search(q,{brief,limit:16,width:1600}))if(!seen.has(c.sourcePage))seen.set(c.sourcePage,c);}
    catch(err){console.warn(`visual search failed for "${q.slice(0,80)}": ${err.message}`);}
  }
  const strict=data.risk==='sensitive';
  const pick=selectBestVisual([...seen.values()],brief,{minConfidence:strict?86:78,minSemantic:strict?18:12});
  // A "story photo" must be contemporaneous: a file dated years before the story (a 2010 awards ceremony for a
  // 2026 contract story) is an archive image of something else. It is not used as the story's own picture;
  // the representative tier, whose caption says so, gets the chance instead.
  const storyYear=Number(String(data.publishedAt||data.date||'').slice(0,4))||0;
  // Nor is a photo of a different occasion (a ceremony, meeting, visit or award) the story's own picture,
  // whatever keywords it shares ("Nasa awards … contract" is not "NASA honors employees").
  const OTHER_OCCASION=/\b(hosts?|hosted|honou?rs|honou?red|ceremony|meeting|conference|visits?|visited|awards? ceremony|summit|gala|reception|tour|celebrat\w*)\b/i;
  const stale=c=>{const ys=`${c.title} ${c.description}`.match(/(?<!\d)(19[5-9]\d|20[0-4]\d)(?=\d{4}(?!\d)|(?!\d))/g);return Boolean(storyYear&&ys&&Math.max(...ys.map(Number))<storyYear-1);};
  const notTheStory=c=>stale(c)||(OTHER_OCCASION.test(String(c.title))&&!OTHER_OCCASION.test(String(data.title)));
  const minC=strict?86:78,minS=strict?18:12;
  let candidate=pick.best&&!notTheStory(pick.best)?pick.best:(pick.ranked.find(c=>c.selectionConfidence>=minC&&c.semanticScore>=minS&&!notTheStory(c))||null);
  let fallbackType='story-photo',entity=null,repTried=null;
  // No photograph of the events: fall back to a licensed picture of the story's subject, captioned so no reader
  // can mistake it for the scene reported. This applies to automated stories too (Sam, 2026-12-26: the site ran
  // with no pictures at all); the caption carries the disclosure and the gate checks it.
  if(!candidate){
    try{
      const rep=await representative({...data},{bodyText:src.slice(src.indexOf('\n---',3)+4)});
      if(rep.outcome==='selected'){candidate=rep.candidate;fallbackType=rep.fallbackType;entity=rep.entity;}
      else repTried=rep.tried;
    }catch(err){console.warn(`representative search failed: ${err.message}`);}
  }
  if(!candidate){
    // For ordinary news, a failed photo search means intentional text-led presentation, not generic AI art.
    // Illustration remains a fallback only for analysis/abstract pieces explicitly classified photo-or-illustration.
    if(mode==='photo'&&doApply){
      const image=String(data.image||'');
      if(/^\/generated\/ai\/.+\.svg$/i.test(image)||/^\/uploads\/house\/[a-z-]+\.svg$/i.test(image)){
        writeFileSync(abs,removeVisualMetadata(src));
        const ai=join(root,'public','generated','ai',`${slug}.svg`);
        if(existsSync(ai))rmSync(ai);
        return{outcome:'text-led',slug,mode,fallbackType:'text-led',candidates:pick.ranked.slice(0,5),representative:repTried};
      }
    }
    return{outcome:'fallback',slug,mode,fallbackType:'text-led',candidates:pick.ranked.slice(0,5),representative:repTried};
  }
  if(!doApply)return{outcome:'selected',slug,mode,fallbackType,candidate,entity};
  const dl=await fetchImage(candidate.url);
  const ext=extension(dl.mime,candidate.url);
  const publicPath=`/uploads/articles/${slug}.${ext}`;
  const disk=join(root,'public',publicPath);
  mkdirSync(dirname(disk),{recursive:true});writeFileSync(disk,dl.bytes);
  // Captions stay free of double quotes: the frontmatter writer JSON-quotes scalars, and a quote inside the
  // description comes back escaped on the next parse (the admin round-trip check caught that).
  const desc=cleanDescription(candidate,{representative:Boolean(entity)}).replace(/"/g,"'");
  const fields={image:publicPath,imageAlt:desc.slice(0,220),imageProvider:'wikimedia',imageKind:'photo',imageCaption:entity?representativeCaption(desc,entity):`File photo: ${desc}`.slice(0,280),imageCredit:candidate.credit,imageLicense:candidate.license,imageLicenseUrl:candidate.licenseUrl||candidate.sourcePage,imageSourcePage:candidate.sourcePage};
  const focus=focusFor(candidate);
  if(focus)fields.imageFocus=focus;
  writeFileSync(abs,applyVisualMetadata(src,fields));
  const ai=join(root,'public','generated','ai',`${slug}.svg`);
  if(existsSync(ai))rmSync(ai);
  return{outcome:'applied',slug,mode,fallbackType,subject:entity?`${entity.label} (${entity.kind})`:null,caption:fields.imageCaption,path:publicPath,candidate:{title:candidate.title,credit:candidate.credit,license:candidate.license,sourcePage:candidate.sourcePage,selectionConfidence:candidate.selectionConfidence,semanticScore:candidate.semanticScore}};
}
async function main(){
  const args=process.argv.slice(2),doApply=args.includes('--apply'),articlePath=args.find(x=>!x.startsWith('--'));
  if(!articlePath){console.error('Usage: node scripts/visual/acquire.mjs [--apply] src/content/articles/<slug>.md');process.exit(2);}
  console.log(JSON.stringify(await acquireForArticle(articlePath,{doApply}),null,2));
}
if(process.argv[1]&&fileURLToPath(import.meta.url)===process.argv[1])main().catch(err=>{console.error(err.stack||err.message);process.exit(1);});

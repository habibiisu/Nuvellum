import { licenseAllowed, visualCandidateProblems, rankVisualCandidates } from './core.mjs';

const API='https://commons.wikimedia.org/w/api.php';
const UA='NuvellumVisualEngine/1.0 (https://nuvellum.vercel.app; automated open-licence image discovery)';
const sleep=ms=>new Promise(r=>setTimeout(r,ms));
function stripHtml(value){return String(value||'').replace(/<[^>]+>/g,' ').replace(/&nbsp;/g,' ').replace(/&amp;/g,'&').replace(/&#39;/g,"'").replace(/&quot;/g,'"').replace(/\s+/g,' ').trim();}
function pick(meta,key){const v=meta?.[key]?.value;return v==null?'':stripHtml(v);}
// Commons answers a throttled or overloaded search with HTTP 200 and an error body
// ({"error":{"code":"cirrussearch-too-busy-error"}}). Treating that as an empty result silently set stories
// text-led, which is how the front page lost its pictures. Error bodies are retried like 5xx.
const RETRYABLE_CODES=/too-?busy|ratelimit|rate-limit|maxlag|timeout|internal|backend-fail/i;
export async function requestData(url,fetchImpl=fetch){
  let lastError=null;
  for(let attempt=0;attempt<5;attempt++){
    let res;
    try{res=await fetchImpl(url,{headers:{'user-agent':UA},signal:AbortSignal.timeout(20000)});}
    catch(err){lastError=err;if(attempt===4)throw err;await sleep(900*(attempt+1));continue;}
    if(!res.ok){
      if(res.status!==429&&res.status<500)throw new Error(`Wikimedia API returned ${res.status}`);
      lastError=new Error(`Wikimedia API kept returning ${res.status}`);
      if(attempt===4)throw lastError;
      await sleep(1500*(attempt+1));
      continue;
    }
    let data;
    try{data=await res.json();}
    catch(err){lastError=err;if(attempt===4)throw err;await sleep(900*(attempt+1));continue;}
    const code=String(data?.error?.code||'');
    if(code&&RETRYABLE_CODES.test(code)){
      lastError=new Error(`Wikimedia API error: ${code}`);
      if(attempt===4)throw lastError;
      await sleep(2000*(attempt+1));
      continue;
    }
    if(code)throw new Error(`Wikimedia API error: ${code}`);
    return data;
  }
  throw lastError||new Error('Wikimedia API request failed');
}
export function normalizeCommonsPage(page){
  const info=Array.isArray(page?.imageinfo)?page.imageinfo[0]:null;
  if(!info)return null;
  const meta=info.extmetadata||{};
  const license=pick(meta,'LicenseShortName')||pick(meta,'UsageTerms');
  const credit=pick(meta,'Artist')||pick(meta,'Credit')||'Unknown creator';
  const sourcePage=page.canonicalurl||`https://commons.wikimedia.org/wiki/${encodeURIComponent(String(page.title||'').replace(/ /g,'_'))}`;
  const categoryText=(page?.categories||[]).map(c=>String(c?.title||'')).join(' ').toLowerCase();
  const badges=[];
  if(/featured picture/.test(categoryText))badges.push('featured');
  if(/quality image/.test(categoryText))badges.push('quality');
  if(/valued image/.test(categoryText))badges.push('valued');
  return {provider:'wikimedia',title:String(page.title||'').replace(/^File:/,''),description:pick(meta,'ImageDescription'),badges,credit,license,licenseUrl:pick(meta,'LicenseUrl').replace(/^http:\/\/(creativecommons\.org|commons\.wikimedia\.org|[a-z]+\.wikipedia\.org)\//i,'https://$1/'),sourcePage,url:info.thumburl||info.url||'',originalUrl:info.url||'',// Size checks use the ORIGINAL file: Commons reports the requested thumbnail width even when it serves an
  // unscaled smaller original (a 1000px file came back as 1600px wide).
  width:Number(info.width||info.thumbwidth||0),height:Number(info.height||info.thumbheight||0),thumbWidth:Number(info.thumbwidth||0),mime:info.mime||''};
}
export async function searchWikimedia(query,{limit=14,width=1600,brief=null,fetchImpl=fetch}={}){
  const q=String(query||'').trim();if(!q)return[];
  const params=new URLSearchParams({action:'query',format:'json',origin:'*',generator:'search',gsrnamespace:'6',gsrsearch:q,gsrlimit:String(Math.max(1,Math.min(30,limit))),prop:'imageinfo|info|categories',inprop:'url',iiprop:'url|size|mime|extmetadata',iiurlwidth:String(width),cllimit:'max'});
  const data=await requestData(`${API}?${params}`,fetchImpl);
  const candidates=Object.values(data?.query?.pages||{}).map(normalizeCommonsPage).filter(Boolean).filter(c=>licenseAllowed(c.license)).map(c=>({...c,problems:visualCandidateProblems(c)})).filter(c=>c.problems.length===0);
  return rankVisualCandidates(candidates,brief||{mode:'photo',title:q,entities:[]});
}

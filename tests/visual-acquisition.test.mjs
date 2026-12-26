import test from 'node:test';
import assert from 'node:assert/strict';
import { chooseVisualMode, hasRealVisual, licenseAllowed, selectBestVisual, visualCandidateProblems } from '../scripts/visual/core.mjs';
import { readFileSync, writeFileSync, rmSync } from 'node:fs';
import { normalizeCommonsPage } from '../scripts/visual/wikimedia.mjs';
import { acquireForArticle, applyVisualMetadata, cleanDescription, removeVisualMetadata } from '../scripts/visual/acquire.mjs';

test('only open Commons-friendly licences are accepted',()=>{
  assert.equal(licenseAllowed('CC BY-SA 4.0'),true);
  assert.equal(licenseAllowed('Public domain'),true);
  assert.equal(licenseAllowed('CC BY-NC 4.0'),false);
});
test('opinion stays illustration-first; analysis may illustrate; ordinary news is photo-or-text-led',()=>{
  assert.equal(chooseVisualMode({title:'Why seriousness is fashionable',section:'Culture',type:'Opinion',image:'/generated/ai/x.svg'}),'illustration');
  assert.equal(chooseVisualMode({title:'AI infrastructure and digital sovereignty',section:'Technology',type:'Analysis',image:'/generated/ai/x.svg'}),'photo-or-illustration');
  assert.equal(chooseVisualMode({title:'Film festival opens in Zurich',section:'Film & TV',type:'News',image:'/generated/ai/x.svg'}),'photo');
  assert.equal(chooseVisualMode({title:'Anthropic releases a faster AI model',section:'Technology',type:'News',tags:['Anthropic','AI'],image:'/generated/ai/x.svg'}),'photo');
  assert.equal(chooseVisualMode({title:'Studio announces new film with named director',section:'Film & TV',type:'News',image:'/generated/ai/x.svg'}),'photo');
});
test('Wikimedia normalization retains credit, source and licence',()=>{
  const c=normalizeCommonsPage({title:'File:Bern.jpg',canonicalurl:'https://commons.wikimedia.org/wiki/File:Bern.jpg',imageinfo:[{thumburl:'https://upload.wikimedia.org/x.jpg',url:'https://upload.wikimedia.org/orig.jpg',thumbwidth:1600,thumbheight:900,mime:'image/jpeg',extmetadata:{Artist:{value:'Example Photographer'},LicenseShortName:{value:'CC BY-SA 4.0'},LicenseUrl:{value:'https://creativecommons.org/licenses/by-sa/4.0/'},ImageDescription:{value:'Federal Palace in Bern, Switzerland'}}}]});
  assert.equal(c.credit,'Example Photographer');
  assert.equal(c.license,'CC BY-SA 4.0');
  assert.deepEqual(visualCandidateProblems(c),[]);
});
test('automatic selector declines an attractive but irrelevant image',()=>{
  const brief={mode:'photo',title:'Swiss voters reject neutrality rules',dek:'A referendum in Switzerland',entities:['Switzerland','referendum']};
  const unrelated={provider:'wikimedia',title:'Museum interior at dusk',description:'Architecture in Lisbon',credit:'X',license:'CC BY 4.0',licenseUrl:'https://creativecommons.org/licenses/by/4.0/',sourcePage:'https://commons.wikimedia.org/wiki/File:X.jpg',url:'https://upload.wikimedia.org/x.jpg',width:1600,height:900,mime:'image/jpeg'};
  assert.equal(selectBestVisual([unrelated],brief,{minConfidence:78,minSemantic:12}).best,null);
});
test('frontmatter writer records visual provenance without touching the story body',()=>{
  const src='---\ntitle: "Story"\nimage: "/generated/ai/story.svg"\nimageAlt: "Old"\nstatus: "published"\n---\n\nBody remains here.\n';
  const out=applyVisualMetadata(src,{image:'/uploads/articles/story.jpg',imageAlt:'Federal Palace in Bern',imageProvider:'wikimedia',imageKind:'photo',imageCaption:'File photo: Federal Palace in Bern',imageCredit:'A',imageLicense:'CC BY 4.0',imageLicenseUrl:'https://creativecommons.org/licenses/by/4.0/',imageSourcePage:'https://commons.wikimedia.org/wiki/File:X.jpg'});
  assert.match(out,/imageProvider: "wikimedia"/);
  assert.match(out,/image: "\/uploads\/articles\/story.jpg"/);
  assert.match(out,/Body remains here\./);
  assert.equal((out.match(/^image:/gm)||[]).length,1);
});
test('description cleaner removes filename noise',()=>{
  assert.equal(cleanDescription({title:'Federal_Palace-Bern.jpg',description:''}),'Federal Palace Bern');
});

test('house section plates and AI SVGs are fallbacks, so acquisition still looks for a real photo',()=>{
  assert.equal(hasRealVisual({image:'/uploads/house/world.svg'}),false);
  assert.equal(hasRealVisual({image:'/generated/ai/story.svg'}),false);
  assert.equal(hasRealVisual({image:'/uploads/articles/story.jpg'}),true);
  assert.equal(chooseVisualMode({title:'Flood kills dozens',section:'World',type:'News',image:'/uploads/house/world.svg'}),'photo');
});


test('text-led cleanup removes all visual frontmatter but preserves article body',()=>{
  const src='---\ntitle: "Story"\nimage: "/generated/ai/story.svg"\nimageAlt: "Generic art"\nimageKind: "illustration"\nimageProvider: "ai"\nstatus: "published"\n---\n\nBody remains here.\n';
  const out=removeVisualMetadata(src);
  assert.ok(!/^image(?:Alt|Kind|Provider)?:/m.test(out));
  assert.match(out,/status: "published"/);
  assert.match(out,/Body remains here\./);
});

const REP_CAPTION = 'File photo: Brandon Sanderson at CONduit 17 in Salt Lake City, Utah. Image of Brandon Sanderson, not of the events reported.';
function tempArticle(name, extra) {
  const disk = new URL(`./.tmp-${name}.md`, import.meta.url);
  writeFileSync(disk, `---
title: "Readers rank top-rated books by fantasy author Brandon Sanderson"
dek: "A roundup of fan ratings on Goodreads."
section: "Gaming"
type: "News"
date: "2026-12-26"
publishedAt: "2026-12-26T10:30:20Z"
status: "published"
tags: ["books","fantasy","publishing"]
countries: []
risk: "low"
${extra}---

Body remains here.
`);
  return { path: `tests/.tmp-${name}.md`, disk };
}

test('a labelled representative photograph survives a second acquisition pass', async (t) => {
  // The workflow's own visual commit re-triggers the pass, so a picture has to be idempotent. Run two used to
  // delete the labelled representative photo run one had installed, and #883 published text-led because of it.
  const { path, disk } = tempArticle('labelled-rep', `image: "/uploads/articles/.tmp-labelled-rep.png"
imageAlt: "Brandon Sanderson at CONduit 17 in Salt Lake City, Utah"
imageProvider: "wikimedia"
imageKind: "photo"
imageCaption: ${JSON.stringify(REP_CAPTION)}
imageCredit: "Nihonjoe"
imageLicense: "CC BY 3.0"
imageLicenseUrl: "https://creativecommons.org/licenses/by/3.0"
imageSourcePage: "https://commons.wikimedia.org/wiki/File:Brandon_Sanderson_at_CONduit_2007.png"
`);
  t.after(() => rmSync(disk, { force: true }));
  const r = await acquireForArticle(path, { doApply: true, search: async () => { throw new Error('must not search'); }, representative: async () => { throw new Error('must not search'); } });
  assert.equal(r.outcome, 'already-acquired');
  const after = readFileSync(disk, 'utf8');
  assert.match(after, /image: "\/uploads\/articles\/\.tmp-labelled-rep\.png"/, 'the representative picture is kept');
  assert.match(after, /imageCaption: "File photo: Brandon Sanderson/, 'its caption is kept');
});

test('an unlabelled archive photo is still cleared to a text-led layout', async (t) => {
  const { path, disk } = tempArticle('archive-photo', `image: "/uploads/articles/.tmp-archive-photo.jpg"
imageProvider: "wikimedia"
imageKind: "photo"
imageCaption: "A 2010 awards ceremony, not of the events reported"
`);
  t.after(() => rmSync(disk, { force: true }));
  const r = await acquireForArticle(path, { doApply: true, search: async () => { throw new Error('must not search'); }, representative: async () => { throw new Error('must not search'); } });
  assert.equal(r.outcome, 'text-led');
  const after = readFileSync(disk, 'utf8');
  assert.ok(!/^image(?:Alt|Provider|Kind|Caption|Credit|License|LicenseUrl|SourcePage)?:/m.test(after), 'visual frontmatter is removed');
  assert.match(after, /Body remains here\./);
});

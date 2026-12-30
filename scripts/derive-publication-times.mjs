#!/usr/bin/env node
// Build step: work out when each story actually went live and write it to .build/publication-times.json.
//
// The newsroom writes `publishedAt` when it drafts a story; the publication gate merges it hours later.
// The commit that first adds the file to `main` is the moment the story became public, so the build
// derives the displayed time from that. Runs before the homepage renderer and `astro build`, both of
// which read the file. See scripts/lib/publication-times.mjs.
import { mkdirSync, writeFileSync } from 'node:fs';
import { dirname } from 'node:path';
import { PUBLICATION_TIMES_FILE, publicationTimes } from './lib/publication-times.mjs';

const times = publicationTimes({ deepen: true });
mkdirSync(dirname(PUBLICATION_TIMES_FILE), { recursive: true });
writeFileSync(PUBLICATION_TIMES_FILE, `${JSON.stringify(times, null, 2)}\n`);

const count = Object.keys(times).length;
console.log(`publication times: ${count} ${count === 1 ? 'story' : 'stories'} dated from the commit that published them`);
if (!count) console.log('publication times: no usable git history here; display keeps the frontmatter publish time');

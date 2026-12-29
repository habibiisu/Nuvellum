// Story images are the heaviest thing the front page ships: the originals are full-size JPEG and PNG
// files (390 KB to 3.7 MB each), and 28 of them on one page is roughly 10 MB.
//
// This step re-encodes every published story image to WebP at a few widths, caps the long edge at
// MAX_EDGE and writes a manifest the homepage renderer reads to emit srcset + width/height.
//
// Everything it produces lands in the build-only public directory (.build/public, gitignored) and the
// manifest in .build/, so the tracked public/ directory is never modified and no binary derivative is
// committed. It runs after prepare-public.mjs and before render-editorial-home.mjs.
import { readdirSync, readFileSync, writeFileSync, mkdirSync, existsSync } from 'node:fs';
import { join, extname, basename } from 'node:path';
import { root, buildPublicDir, articlesDir } from './lib/paths.mjs';
import { parseFrontmatter } from './lib/editorial.mjs';
import sharp from 'sharp';

// Widths the page can ask for. Cards render between 92px and 430px wide, the hero up to 1452px, so three
// steps cover 1x and 2x without inventing variants nobody requests.
const WIDTHS = [480, 900, 1400];
// Long edge ceiling: nothing wider than this is worth sending to a 1452px column at 1x.
const MAX_EDGE = 1400;
const WEBP_QUALITY = 72;
const RASTER = /\.(?:jpe?g|png|webp)$/i;
const OUT_DIR = join(buildPublicDir, 'generated', 'home');
const MANIFEST = join(root, '.build', 'home-images.json');

/** Distinct local story images referenced by published articles. */
function publishedImages() {
  const images = new Map();
  for (const name of readdirSync(articlesDir).sort()) {
    if (!name.endsWith('.md')) continue;
    const data = parseFrontmatter(readFileSync(join(articlesDir, name), 'utf8')) || {};
    if (data.status !== 'published') continue;
    const src = String(data.image || '').trim();
    // Only local raster paths: AI art is SVG (already small) and anything absolute is not ours to rewrite.
    if (!src.startsWith('/') || !RASTER.test(src)) continue;
    if (!images.has(src)) images.set(src, basename(src).replace(RASTER, ''));
  }
  return images;
}

async function main() {
  const images = publishedImages();
  mkdirSync(OUT_DIR, { recursive: true });
  const manifest = {};
  let originals = 0;
  let produced = 0;
  let bytes = 0;

  for (const [src, name] of images) {
    const source = join(buildPublicDir, src.slice(1));
    if (!existsSync(source)) continue;
    const meta = await sharp(source).metadata();
    if (!meta.width || !meta.height) continue;
    const variants = [];
    for (const width of WIDTHS) {
      // 'inside' against a square box of MAX_EDGE caps the long edge whatever the orientation is;
      // withoutEnlargement keeps a small original at its own size instead of upscaling it.
      const info = await sharp(source)
        .resize({ width, height: MAX_EDGE, fit: 'inside', withoutEnlargement: true })
        .webp({ quality: WEBP_QUALITY })
        .toFile(join(OUT_DIR, `${name}-${width}.webp`));
      // A small original can produce the same size twice; the browser only needs it once.
      if (variants.some((v) => v.w === info.width)) continue;
      variants.push({ w: info.width, h: info.height, url: `/generated/home/${name}-${width}.webp` });
      produced += 1;
      bytes += info.size;
    }
    if (!variants.length) continue;
    const largest = variants[variants.length - 1];
    manifest[src] = { width: largest.w, height: largest.h, variants };
    originals += 1;
  }

  writeFileSync(MANIFEST, JSON.stringify(manifest, null, 0));
  const kb = Math.round(bytes / 1024);
  console.log(`Optimized ${originals} story images into ${produced} WebP variants (${kb} KB total) at /generated/home.`);
}

main().catch((err) => {
  console.error(`Image optimization failed: ${err.message}`);
  process.exit(1);
});

// Build the free checker.
//   1. Copy public/ to dist/ (what gets deployed) and bundle src/app.ts (the checker page) and src/site.ts
//      (the other pages) into dist/assets/js/.
//   2. Minify the CSS and, when SITE_URL is set
//      (e.g. SITE_URL=https://example.com/ node build.mjs), add canonical links, absolute og:image/og:url,
//      sitemap.xml and the robots.txt Sitemap line. Without SITE_URL those are skipped, with a warning.
// Other settings from the environment: FORM_ACCESS_KEY (the Web3Forms key, instead of editing src/config.ts) and
// DIST_DIR (output folder; the browser test builds into dist-test/ with a fake key).
import { build, transform } from 'esbuild';
import { cp, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { gzipSync } from 'node:zlib';

const here = fileURLToPath(new URL('.', import.meta.url));
// Local settings (FORM_ACCESS_KEY, SITE_URL) may live in code/checker/.env, which git ignores. Real environment variables win.
try {
  process.loadEnvFile(`${here}.env`);
} catch {
  /* no .env: use the environment only */
}
const pub = `${here}public`;
const distName = process.env.DIST_DIR || 'dist';
if (!/^[A-Za-z0-9_-]+$/.test(distName)) throw new Error('DIST_DIR must be a plain folder name (it is deleted and rebuilt)');
const dist = `${here}${distName}`;
const out = `${dist}/assets/js`;
const key = (process.env.FORM_ACCESS_KEY ?? '').trim();
if (key && !/^[A-Za-z0-9-]{6,64}$/.test(key)) throw new Error('FORM_ACCESS_KEY looks wrong (letters, digits and dashes only)');
const gtm = (process.env.GTM_ID ?? '').trim(); // Google Tag Manager container (D21); empty = no analytics
if (gtm && !/^GTM-[A-Z0-9]{4,12}$/.test(gtm)) throw new Error('GTM_ID looks wrong (GTM-XXXXXXX)');

await rm(`${pub}/assets/js`, { recursive: true, force: true }); // older builds wrote here
await rm(dist, { recursive: true, force: true });
await cp(pub, dist, { recursive: true });
const res = await build({
  entryPoints: [`${here}src/app.ts`, `${here}src/site.ts`, `${here}src/page.ts`],
  outdir: out,
  bundle: true,
  splitting: true,
  format: 'esm',
  platform: 'browser',
  target: 'es2022',
  minify: true,
  legalComments: 'none',
  entryNames: '[name]',
  chunkNames: 'chunk-[hash]',
  metafile: true,
  logLevel: 'warning',
  define: { __FORM_ACCESS_KEY__: JSON.stringify(key), __GTM_ID__: JSON.stringify(gtm) },
});
for (const [file, info] of Object.entries(res.metafile.outputs)) console.log(`${file.replace(/^.*assets\//, 'assets/')}  ${(info.bytes / 1024).toFixed(0)} KB`);
if (!gtm) console.warn('warning: GTM_ID not set: no analytics in this build.');
if (!key) console.warn('warning: FORM_ACCESS_KEY not set: the early-access form will say it is not connected and send nothing.');

const css = await readFile(`${dist}/assets/styles.css`, 'utf8');
await writeFile(`${dist}/assets/styles.css`, (await transform(css, { loader: 'css', minify: true, target: 'chrome100' })).code);

let site = (process.env.SITE_URL ?? '').trim();
if (site) {
  const u = new URL(site); // throws on garbage
  if (u.protocol !== 'https:' || u.username || u.password || u.search || u.hash) throw new Error('SITE_URL must be a plain https:// address');
  site = u.href.endsWith('/') ? u.href : `${u.href}/`;
  // Goes into HTML attributes and XML: allow only characters that need no escaping.
  if (!/^https:\/\/[A-Za-z0-9.-]+(:\d+)?(\/[A-Za-z0-9._~\/-]*)?$/.test(site)) throw new Error(`SITE_URL has characters we don't allow: ${site}`);
}

const pages = (await readdir(dist)).filter((f) => f.endsWith('.html'));
const indexable = pages.filter((f) => f !== '404.html');
if (site) {
  for (const f of pages) {
    const url = f === 'index.html' ? site : `${site}${f}`;
    let html = await readFile(`${dist}/${f}`, 'utf8');
    const tags = [];
    if (f !== '404.html') tags.push(`<link rel="canonical" href="${url}">`, `<meta property="og:url" content="${url}">`);
    html = html.replace('<meta property="og:image" content="assets/img/og.png">', () => `<meta property="og:image" content="${site}assets/img/og.png">`);
    if (tags.length) html = html.replace('</title>', () => `</title>\n  ${tags.join('\n  ')}`);
    await writeFile(`${dist}/${f}`, html);
  }
  const today = new Date().toISOString().slice(0, 10);
  const urls = indexable.map((f) => `  <url><loc>${f === 'index.html' ? site : site + f}</loc><lastmod>${today}</lastmod></url>`);
  await writeFile(`${dist}/sitemap.xml`, `<?xml version="1.0" encoding="UTF-8"?>\n<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">\n${urls.join('\n')}\n</urlset>\n`);
  await writeFile(`${dist}/robots.txt`, `User-agent: *\nAllow: /\n\nSitemap: ${site}sitemap.xml\n`);
} else {
  const msg = 'SITE_URL not set: skipped canonical links, absolute og:image, sitemap.xml and the robots Sitemap line. Set it for the live build.';
  console.warn(process.env.CI ? `::warning::${msg}` : `warning: ${msg}`);
}

// What a first visit downloads (gzip): the home page, CSS, the entry script and the chunks it imports statically.
const gz = async (p) => gzipSync(await readFile(p)).length;
const appMeta = Object.entries(res.metafile.outputs).find(([f]) => f.endsWith('/app.js'))?.[1];
const firstJs = ['app.js', ...(appMeta?.imports ?? []).filter((i) => i.kind === 'import-statement').map((i) => i.path.replace(/^.*\//, ''))];
let first = (await gz(`${dist}/index.html`)) + (await gz(`${dist}/assets/styles.css`));
for (const f of firstJs) first += await gz(`${dist}/assets/js/${f}`);
console.log(`${dist.replace(here, '')}/ ready. First visit: ${(first / 1024).toFixed(0)} KB gzip (${firstJs.length} script files); PDF code and the video load only on demand.`);

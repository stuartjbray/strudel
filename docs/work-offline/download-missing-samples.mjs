// Downloads the Strudel sound sets that are missing from ./samples so they can be
// served locally (e.g. `npx http-server samples -p 8000 --cors`).
//
// Usage (from the repo root):
//   node docs/work-offline/download-missing-samples.mjs [options]
//
// Options:
//   --out <dir>        where to save (default: <repo>/samples)
//   --base <url>       URL the out dir will be served at (default: http://localhost:8000/)
//   --gm <file>        path to strudel's packages/soundfonts/gm.mjs
//                      (default: C:/Source_GitHub/official-strudel/strudel/packages/soundfonts/gm.mjs)
//   --only <list>      comma list of: drumkit,wavetables,mridangam,alias,soundfonts
//   --skip-soundfonts  skip the soundfonts (they are large: ~900 files, roughly 0.5-1 GB)
//   --concurrency <n>  parallel downloads (default 6)
//
// Re-running is safe: files that already exist are skipped, so an interrupted run resumes.
// Each sample set's JSON is saved with "_base" rewritten to --base, because Strudel uses a
// JSON's own "_base" in preference to the base URL you pass to samples().

import { mkdir, writeFile, stat, rename } from 'node:fs/promises';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const CDN = 'https://strudel.b-cdn.net';
const SOUNDFONT_URL = 'https://felixroos.github.io/webaudiofontdata/sound';

// ---- args ----
const here = dirname(fileURLToPath(import.meta.url));
const args = process.argv.slice(2);
const arg = (name, fallback) => {
  const i = args.indexOf(`--${name}`);
  return i >= 0 && args[i + 1] ? args[i + 1] : fallback;
};
const outDir = resolve(arg('out', join(here, '..', '..', 'samples')));
let localBase = arg('base', 'http://localhost:8000/');
if (!localBase.endsWith('/')) localBase += '/';
const gmPath = resolve(arg('gm', 'C:/Source_GitHub/official-strudel/strudel/packages/soundfonts/gm.mjs'));
const concurrency = Number(arg('concurrency', 6));
const only = arg('only', '')
  .split(',')
  .map((s) => s.trim())
  .filter(Boolean);
const want = (name) => (only.length ? only.includes(name) : name !== 'soundfonts' || !args.includes('--skip-soundfonts'));

// Sample sets as loaded by strudel.cc (website/src/repl/prebake.mjs)
const SETS = [
  { id: 'drumkit', json: 'uzu-drumkit.json', folder: 'uzu-drumkit' },
  { id: 'wavetables', json: 'uzu-wavetables.json', folder: 'uzu-wavetables' },
  { id: 'mridangam', json: 'mridangam.json', folder: 'mrid' },
];

// ---- helpers ----
const exists = async (p) => {
  try {
    return (await stat(p)).size > 0;
  } catch {
    return false;
  }
};

async function fetchOk(url, tries = 3) {
  let lastErr;
  for (let i = 0; i < tries; i++) {
    try {
      const res = await fetch(url);
      if (res.ok) return res;
      lastErr = new Error(`HTTP ${res.status}`);
      if (res.status === 404) break; // no point retrying
    } catch (e) {
      lastErr = e;
    }
    await new Promise((r) => setTimeout(r, 1000 * (i + 1)));
  }
  throw new Error(`${url}: ${lastErr?.message}`);
}

// Downloads to a .part file first so an interrupted download is never mistaken for a finished one.
async function download(urls, dest) {
  if (await exists(dest)) return 'skipped';
  await mkdir(dirname(dest), { recursive: true });
  let lastErr;
  for (const url of urls) {
    try {
      const buf = Buffer.from(await (await fetchOk(url)).arrayBuffer());
      await writeFile(dest + '.part', buf);
      await rename(dest + '.part', dest);
      return 'downloaded';
    } catch (e) {
      lastErr = e;
    }
  }
  throw lastErr;
}

async function runPool(label, jobs) {
  const stats = { downloaded: 0, skipped: 0, failed: [] };
  let next = 0;
  let done = 0;
  const worker = async () => {
    while (next < jobs.length) {
      const job = jobs[next++];
      try {
        stats[await download(job.urls, job.dest)]++;
      } catch (e) {
        stats.failed.push(e.message);
      }
      done++;
      if (done % 25 === 0 || done === jobs.length) {
        process.stdout.write(`\r  ${label}: ${done}/${jobs.length}`);
      }
    }
  };
  await Promise.all(Array.from({ length: Math.max(1, concurrency) }, worker));
  process.stdout.write('\n');
  console.log(`  downloaded ${stats.downloaded}, already had ${stats.skipped}, failed ${stats.failed.length}`);
  stats.failed.slice(0, 10).forEach((f) => console.log(`    ! ${f}`));
  if (stats.failed.length > 10) console.log(`    ... and ${stats.failed.length - 10} more`);
  return stats;
}

// All file paths in a sample map; values may be arrays, strings, or { note: file(s) } objects.
function filesInMap(map) {
  const files = new Set();
  for (const [key, value] of Object.entries(map)) {
    if (key === '_base') continue;
    const vals = typeof value === 'string' ? [value] : Array.isArray(value) ? value : Object.values(value).flat();
    vals.filter((v) => typeof v === 'string').forEach((v) => files.add(v));
  }
  return [...files];
}

// ---- main ----
console.log(`Saving to ${outDir}`);
console.log(`Local JSON files will point at ${localBase}\n`);
let anyFailed = false;

for (const set of SETS) {
  if (!want(set.id)) continue;
  console.log(`${set.json}`);
  const map = await (await fetchOk(`${CDN}/${set.json}`)).json();
  const upstreamBase = map._base; // GitHub fallback if the CDN lacks a file
  const files = filesInMap(map);
  const jobs = files.map((f) => ({
    dest: join(outDir, set.folder, ...decodeURIComponent(f).split('/')),
    urls: [`${CDN}/${set.folder}/${f}`, upstreamBase && upstreamBase + f].filter(Boolean),
  }));
  const stats = await runPool(set.folder, jobs);
  anyFailed ||= stats.failed.length > 0;
  await writeFile(
    join(outDir, set.json),
    JSON.stringify({ ...map, _base: `${localBase}${set.folder}/` }, null, 2),
  );
  console.log(`  wrote ${set.json}\n`);
}

if (want('alias')) {
  console.log('tidal-drum-machines-alias.json');
  const text = await (await fetchOk(`${CDN}/tidal-drum-machines-alias.json`)).text();
  await writeFile(join(outDir, 'tidal-drum-machines-alias.json'), text);
  console.log('  wrote tidal-drum-machines-alias.json\n');
}

if (want('soundfonts')) {
  console.log(`soundfonts (list from ${gmPath})`);
  let gm;
  try {
    gm = (await import(pathToFileURL(gmPath).href)).default;
  } catch (e) {
    console.log(`  ! could not read gm.mjs: ${e.message}`);
    console.log('  pass --gm <path to packages/soundfonts/gm.mjs> and re-run with --only soundfonts');
    anyFailed = true;
  }
  if (gm) {
    const names = [...new Set(Object.values(gm).flat())];
    const jobs = names.map((name) => ({
      dest: join(outDir, 'webaudiofontdata', 'sound', `${name}.js`),
      urls: [`${SOUNDFONT_URL}/${name}.js`],
    }));
    const stats = await runPool('webaudiofontdata/sound', jobs);
    anyFailed ||= stats.failed.length > 0;
    console.log();
  }
}

console.log(anyFailed ? 'Finished with some failures - re-run to retry them.' : 'All done.');
console.log(`
To use them, serve the samples folder:
  npx http-server "${outDir}" -p 8000 --cors

then at the top of a Strudel tune:
  samples('${localBase}uzu-drumkit.json', '', { tag: 'drum-machines' })
  samples('${localBase}uzu-wavetables.json')
  samples('${localBase}mridangam.json', '', { tag: 'drum-machines' })
  aliasBank('${localBase}tidal-drum-machines-alias.json')
  setSoundfontUrl('${localBase}webaudiofontdata/sound')
`);
process.exitCode = anyFailed ? 1 : 0;

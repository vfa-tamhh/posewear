#!/usr/bin/env node
import fs from 'node:fs/promises';
import path from 'node:path';
import { catalogIndex, catalogNames, publishedSite, readCatalog } from './catalog-source.mjs';

const args = process.argv.slice(2);
const flag = (name, fallback) => {
  const i = args.indexOf(name);
  return i >= 0 && args[i + 1] ? args[i + 1] : fallback;
};
const outDir = path.resolve(flag('--dir', 'local-cache'));
const concurrency = Math.max(1, Math.min(12, Number(flag('--concurrency', '6'))));
const includeOrig = args.includes('--include-orig');
const skipExt = args.includes('--skip-ext');

const releaseOrigin = new URL(publishedSite).origin;
const mediaOrigin = 'https://pwimg.0vo.pro';
const UA = 'Mozilla/5.0 (PoseWear local offline cache)';

async function fileReady(p) {
  try {
    const s = await fs.stat(p);
    return s.size > 0;
  } catch {
    return false;
  }
}

async function downloadFile(url, dest, tries = 4) {
  if (await fileReady(dest)) return 'skip';
  await fs.mkdir(path.dirname(dest), { recursive: true });
  let lastErr;
  for (let attempt = 1; attempt <= tries; attempt++) {
    try {
      const res = await fetch(url, {
        headers: { 'user-agent': UA },
        signal: AbortSignal.timeout(45000),
      });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const buf = Buffer.from(await res.arrayBuffer());
      if (!buf.length) throw new Error('empty body');
      const part = `${dest}.part.${process.pid}`;
      await fs.writeFile(part, buf);
      await fs.rename(part, dest);
      return buf.length;
    } catch (e) {
      lastErr = e;
      if (attempt < tries) await new Promise(r => setTimeout(r, 800 * attempt));
    }
  }
  throw lastErr;
}

async function main() {
  const catalogsDir = path.join(outDir, 'catalogs');
  await fs.mkdir(catalogsDir, { recursive: true });

  console.log(`Target cache directory: ${outDir}`);
  console.log(`Discovering 12 catalogs from ${publishedSite}...`);
  const index = await catalogIndex(process.env.POSEWEAR_CATALOG_URL || publishedSite);

  const jobs = new Map();
  for (const name of catalogNames) {
    const { text, items } = await readCatalog(index, name);
    if (!items.length) throw new Error(`Empty catalog: ${name}`);
    const dest = path.join(catalogsDir, `${name}.json`);
    await fs.writeFile(dest + '.part', text, 'utf8');
    await fs.rename(dest + '.part', dest);

    const parsed = JSON.parse(text);
    const list = Array.isArray(parsed) ? parsed : (parsed.items || []);
    const keys = includeOrig ? ['t', 'm', 'i', 'o'] : ['t', 'm', 'i'];

    for (const item of list) {
      if (!item || typeof item !== 'object') continue;
      const entries = Array.isArray(item.angles) ? item.angles : [item];
      for (const entry of entries) {
        for (const k of keys) {
          const val = entry[k];
          if (!val || typeof val !== 'string') continue;
          if (/^https?:\/\//i.test(val)) {
            if (skipExt) continue;
            const u = new URL(val);
            const rel = path.posix.join(u.hostname, decodeURIComponent(u.pathname).replace(/^\/+/, ''));
            const fileDest = path.join(outDir, 'ext', rel);
            if (!jobs.has(fileDest)) jobs.set(fileDest, { url: val, dest: fileDest });
          } else {
            const clean = val.replace(/^\/+/, '');
            const base = (k === 't' || k === 'o' || clean.startsWith('o/')) ? mediaOrigin : releaseOrigin;
            const fileDest = path.join(outDir, 'media', clean);
            if (!jobs.has(fileDest)) jobs.set(fileDest, { url: `${base}/${clean}`, dest: fileDest });
          }
        }
      }
    }
    console.log(`  ✓ ${name}.json (${list.length} items)`);
  }

  const queue = [...jobs.values()];
  console.log(`\nTotal unique asset files to ensure: ${queue.length} (concurrency=${concurrency}, includeOrig=${includeOrig}, skipExt=${skipExt})`);

  let cursor = 0, downloaded = 0, skipped = 0, failed = 0, totalBytes = 0;
  const failures = [];
  const t0 = Date.now();

  async function worker() {
    while (cursor < queue.length) {
      const idx = cursor++;
      const job = queue[idx];
      try {
        const result = await downloadFile(job.url, job.dest);
        if (result === 'skip') skipped++;
        else { downloaded++; totalBytes += result; }
      } catch (e) {
        failed++;
        if (failures.length < 20) failures.push(`${job.url} -> ${e.message}`);
      }
      const done = downloaded + skipped + failed;
      if (done % 500 === 0 || done === queue.length) {
        const mb = (totalBytes / 1048576).toFixed(1);
        const sec = ((Date.now() - t0) / 1000).toFixed(0);
        console.log(`[${done}/${queue.length}] new=${downloaded} (${mb} MB) skip=${skipped} fail=${failed} elapsed=${sec}s`);
      }
    }
  }

  await Promise.all(Array.from({ length: concurrency }, worker));
  console.log(`\nDone! new=${downloaded} (${(totalBytes / 1048576).toFixed(1)} MB), skip=${skipped}, fail=${failed}`);
  if (failures.length) {
    console.log('Sample failures:\n  ' + failures.join('\n  '));
  }
}

main().catch(err => {
  console.error(err);
  process.exit(1);
});

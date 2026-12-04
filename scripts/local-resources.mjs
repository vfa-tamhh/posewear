import fs from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { randomUUID, randomInt } from 'node:crypto';
import { setTimeout as delay } from 'node:timers/promises';

const execFileAsync = promisify(execFile);

// Extensible registry of custom local resource types.
// Add new entries (e.g. scene, prop, furniture, portrait) here to enable upload, AI cleanse, and delete.
export const RESOURCE_TYPES = {
  costume: {
    catalog: 'costumes',
    prefix: 'MY-C',
    cleanseSize: [768, 1024],
    cleansePrompt:
      'Isolate ONLY the garments, shoes, and fashion accessories from image 1 as a pure hollow invisible-mannequin (ghost mannequin) e-commerce product photo centered on a pure seamless white studio background, straight front view, soft even studio lighting. Leave the neckline, sleeve cuffs, skirt hem, pant cuffs, and shoe openings completely hollow and empty white — strictly NO human body parts, NO head, NO neck, NO skin, NO arms, NO hands, NO wrists, NO legs, NO ankles, NO feet, NO background objects, and NO text. Preserve exact clothing colors, cut, silhouette, fabric texture, patterns, and layering faithfully.',
    buildItem(id, titleInput, cleanse) {
      const v = Date.now();
      return {
        id,
        cat: '自定义',
        catEn: 'custom',
        kw: `custom ${id.toLowerCase()} ${titleInput}`.trim(),
        zh: titleInput ? `${titleInput}（自定义服装）` : '上传的自定义服装，还原整套衣物的版型、颜色、面料、图案与鞋包配饰。',
        en: 'custom uploaded outfit reproducing the complete garments, cut, color, fabric texture, pattern, and accessories',
        ti: titleInput || id,
        t: `/_custom/costume/t/${id}.webp?v=${v}`,
        m: `/_custom/costume/m/${id}.webp?v=${v}`,
        i: `/_custom/costume/i/${id}.webp?v=${v}`,
        o: `/_custom/costume/o/${id}.png?v=${v}`,
        custom: 1,
        cleansed: cleanse ? 1 : 0,
      };
    },
  },
  pose: {
    catalog: 'poses',
    prefix: 'MY-P',
    cleanseSize: [768, 1024],
    workflow: '/Users/jimmyhuynh/Development/antigravity/ComfyUI/workflows/posewear-dwpose-cleanse-api.json',
    cleansePrompt:
      'From the OpenPose stick-figure skeleton in image 1, draw a clean black-and-white anatomical artist mannequin line-art pose sketch on a pure solid white background, strictly matching every joint position, limb angle, hand gesture, leg stance, head tilt, and framing of the skeleton in image 1. Draw a smooth bald faceless oval head with simple cross guidelines, sleek anatomical torso, slim arms and legs with small circular joint markers, and bare feet using crisp thin black ink lines on pure solid white, with no skeleton stick lines visible.',
    buildItem(id, titleInput, cleanse) {
      const label = titleInput || id;
      const v = Date.now();
      return {
        id,
        no: id,
        line: '全身·自定义',
        cat: '自定义',
        ja: label,
        zh: titleInput ? `${titleInput}（自定义线稿姿势）` : '自定义线稿姿势',
        en: titleInput ? `${titleInput}, matching the reference pose` : 'custom pose matching the reference sketch',
        lineEn: 'full body, solo',
        angles: [
          {
            zh: '正面',
            en: 'front view',
            t: `/_custom/pose/t/${id}.webp?v=${v}`,
            i: `/_custom/pose/i/${id}.webp?v=${v}`,
            o: `/_custom/pose/o/${id}.png?v=${v}`,
          },
        ],
        custom: 1,
        cleansed: cleanse ? 1 : 0,
      };
    },
  },
  depth: {
    catalog: 'depths',
    prefix: 'MY-D',
    cleanseSize: [768, 1024],
    workflow: '/Users/jimmyhuynh/Development/antigravity/ComfyUI/workflows/posewear-dwpose-cleanse-api.json',
    cleansePrompt:
      'From the OpenPose stick-figure skeleton in image 1, render a smooth monochrome 3D grayscale depth-map statue of a bald, faceless, sleek anatomical human figure on a pure solid black background, strictly matching every joint position, limb angle, hand gesture, leg stance, head tilt, and framing of the skeleton in image 1. Smooth matte grey-to-white 3D anatomical surface shaded purely by depth and soft studio form lighting (brighter closer to camera, darker farther away), smooth bald head, slim torso, slender arms and legs, bare feet, completely plain smooth surface on pure solid black, with no skeleton lines visible.',
    buildItem(id, titleInput, cleanse) {
      const label = titleInput || id;
      const v = Date.now();
      return {
        id,
        no: id,
        line: '全身·自定义',
        lineEn: 'full body, solo',
        lineJa: '全身1人・カスタム',
        cat: '自定义',
        catJa: 'カスタム',
        ja: label,
        zh: titleInput ? `${titleInput}（自定义深度姿势）` : '自定义深度姿势',
        en: titleInput ? `${titleInput}, matching the reference pose` : 'custom pose matching the reference depth map',
        pack: 'custom-depth',
        angles: [
          {
            zh: '正面',
            en: 'front view',
            ja: '正面',
            t: `/_custom/depth/t/${id}.webp?v=${v}`,
            i: `/_custom/depth/i/${id}.webp?v=${v}`,
            o: `/_custom/depth/o/${id}.png?v=${v}`,
          },
        ],
        custom: 1,
        cleansed: cleanse ? 1 : 0,
      };
    },
  },
};

const DEFAULT_CLEANSE_WORKFLOW =
  process.env.POSEWEAR_CLEANSE_WORKFLOW ||
  '/Users/jimmyhuynh/Development/antigravity/ComfyUI/workflows/posewear-cleanse-1ref-api.json';
const DEFAULT_CLEANSE_2REF_WORKFLOW =
  process.env.POSEWEAR_CLEANSE_2REF_WORKFLOW ||
  '/Users/jimmyhuynh/Development/antigravity/ComfyUI/workflows/posewear-cleanse-2ref-api.json';

function customRoot(offlineDir) {
  return path.join(offlineDir || path.resolve('local-cache'), 'custom');
}

function manifestPath(offlineDir, type) {
  return path.join(customRoot(offlineDir), type, 'manifest.json');
}

export async function readCustomItems(offlineDir, type) {
  if (!RESOURCE_TYPES[type]) return [];
  try {
    const raw = await fs.readFile(manifestPath(offlineDir, type), 'utf8');
    const items = JSON.parse(raw);
    return Array.isArray(items) ? items : [];
  } catch (e) {
    if (e.code === 'ENOENT') return [];
    throw e;
  }
}

export async function readCustomItemsByCatalog(offlineDir, catalogName) {
  const entry = Object.entries(RESOURCE_TYPES).find(([, cfg]) => cfg.catalog === catalogName);
  if (!entry) return [];
  return readCustomItems(offlineDir, entry[0]);
}

async function writeManifest(offlineDir, type, items) {
  const file = manifestPath(offlineDir, type);
  await fs.mkdir(path.dirname(file), { recursive: true });
  const part = `${file}.part.${process.pid}`;
  await fs.writeFile(part, JSON.stringify(items, null, 2), 'utf8');
  await fs.rename(part, file);
}

async function uploadToComfy(engine, blob, filename, signal) {
  const upload = new FormData();
  upload.set('image', blob, filename);
  const upRes = await fetch(engine.origin + '/upload/image', { method: 'POST', body: upload, signal, redirect: 'error' });
  if (!upRes.ok) throw new Error('ComfyUI upload failed: HTTP ' + upRes.status);
  const saved = await upRes.json();
  if (!saved.name) throw new Error('ComfyUI did not return an uploaded filename.');
  return [saved.subfolder, saved.name].filter(Boolean).join('/');
}

async function comfyCleanse(engine, imageBlob, prompt, size, signal, styleRefPath, customWorkflow) {
  if (!engine || engine.name !== 'comfyui') {
    throw new Error('Local ComfyUI engine is required for AI cleanse.');
  }
  let styleBlob = null;
  if (styleRefPath) {
    try {
      const buf = await fs.readFile(styleRefPath);
      const ext = path.extname(styleRefPath).toLowerCase();
      const mime = ext === '.webp' ? 'image/webp' : ext === '.jpg' ? 'image/jpeg' : 'image/png';
      styleBlob = new Blob([buf], { type: mime });
    } catch {}
  }
  const workflowFile = customWorkflow || (styleBlob ? DEFAULT_CLEANSE_2REF_WORKFLOW : DEFAULT_CLEANSE_WORKFLOW);
  const graph = JSON.parse(await fs.readFile(workflowFile, 'utf8'));
  const id = randomUUID();
  const [width, height] = size;

  for (const node of Object.values(graph)) {
    const title = node._meta?.title;
    if (title === 'PoseWear Prompt') node.inputs.text = prompt;
    if (title === 'PoseWear Size') Object.assign(node.inputs, { width, height });
    if (title === 'PoseWear Seed') {
      node.inputs['noise_seed' in (node.inputs || {}) ? 'noise_seed' : 'seed'] = randomInt(0, 2 ** 32);
    }
    if (title === 'PoseWear Image 1') {
      node.inputs.image = await uploadToComfy(engine, imageBlob, `posewear-cleanse-${id}-1.png`, signal);
    }
    if (title === 'PoseWear Image 2' && styleBlob) {
      node.inputs.image = await uploadToComfy(engine, styleBlob, `posewear-cleanse-${id}-2${path.extname(styleRefPath)}`, signal);
    }
  }

  const outEntry = Object.entries(graph).find(([, n]) => n._meta?.title === 'PoseWear Output');
  if (!outEntry) throw new Error('Cleanse workflow is missing PoseWear Output node.');
  const outputId = outEntry[0];

  const jobRes = await fetch(engine.origin + '/prompt', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ prompt: graph, client_id: id }),
    signal,
    redirect: 'error',
  });
  if (!jobRes.ok) throw new Error('ComfyUI rejected cleanse workflow: ' + (await jobRes.text()).slice(0, 400));
  const job = await jobRes.json();
  if (!job.prompt_id) throw new Error('ComfyUI did not return a prompt_id.');

  const histPath = '/history/' + encodeURIComponent(job.prompt_id);
  try {
    for (;;) {
      const hRes = await fetch(engine.origin + histPath, { signal, redirect: 'error' });
      if (!hRes.ok) throw new Error('ComfyUI history error: HTTP ' + hRes.status);
      const record = (await hRes.json())[job.prompt_id];
      if (record) {
        if (record.status?.status_str === 'error') {
          const msg = record.status.messages?.find(([kind]) => kind === 'execution_error')?.[1]?.exception_message || '';
          throw new Error('ComfyUI cleanse failed. ' + msg);
        }
        const images = record.outputs?.[outputId]?.images;
        if (!images?.length) throw new Error('Cleanse workflow did not output an image.');
        const { filename, subfolder = '', type = 'output' } = images[0];
        const viewRes = await fetch(
          engine.origin + '/view?' + new URLSearchParams({ filename, subfolder, type }),
          { signal, redirect: 'error' }
        );
        if (!viewRes.ok) throw new Error('ComfyUI view error: HTTP ' + viewRes.status);
        return Buffer.from(await viewRes.arrayBuffer());
      }
      await delay(500, undefined, { signal });
    }
  } finally {
    if (signal.aborted) {
      await fetch(engine.origin + '/queue', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ delete: [job.prompt_id] }),
        signal: AbortSignal.timeout(1500),
      }).catch(() => {});
    }
  }
}

async function saveVariants(baseDir, id, inputBuffer) {
  const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'pw-res-'));
  try {
    const srcRaw = path.join(tmpDir, 'src');
    const pngOrig = path.join(tmpDir, 'orig.png');
    await fs.writeFile(srcRaw, inputBuffer);

    // Normalize input to PNG via macOS sips
    await execFileAsync('/usr/bin/sips', ['-s', 'format', 'png', srcRaw, '--out', pngOrig]);

    const dirs = ['t', 'm', 'i', 'o'].map(v => path.join(baseDir, v));
    await Promise.all(dirs.map(d => fs.mkdir(d, { recursive: true })));

    // Save original PNG
    await fs.copyFile(pngOrig, path.join(baseDir, 'o', `${id}.png`));

    // Generate t (360px), m (768px), i (1024px) WebP variants
    const variants = [
      ['t', 360, 82],
      ['m', 768, 86],
      ['i', 1024, 90],
    ];
    for (const [sub, maxPx, quality] of variants) {
      const resizedPng = path.join(tmpDir, `${sub}.png`);
      await execFileAsync('/usr/bin/sips', ['-Z', String(maxPx), pngOrig, '--out', resizedPng]);
      const destWebp = path.join(baseDir, sub, `${id}.webp`);
      await execFileAsync('/opt/homebrew/bin/cwebp', ['-quiet', '-q', String(quality), resizedPng, '-o', destWebp]);
    }
  } finally {
    await fs.rm(tmpDir, { recursive: true, force: true }).catch(() => {});
  }
}

function nextId(prefix, items) {
  let max = 0;
  const re = new RegExp(`^${prefix}(\\d+)$`);
  for (const it of items) {
    const m = re.exec(String(it.id || ''));
    if (m) max = Math.max(max, Number(m[1]));
  }
  return `${prefix}${String(max + 1).padStart(4, '0')}`;
}

export async function handleLocalResourceRequest(engine, offlineDir, request, onMutate) {
  const url = new URL(request.url);
  if (
    request.headers.get('x-posewear-local') !== '1' ||
    (['POST', 'DELETE'].includes(request.method) && request.headers.get('origin') !== url.origin)
  ) {
    return new Response(null, { status: 403 });
  }

  // GET /api/local/resources?type=costume
  if (request.method === 'GET' && url.pathname === '/api/local/resources') {
    const type = url.searchParams.get('type') || 'costume';
    if (!RESOURCE_TYPES[type]) return Response.json({ error: 'Unsupported resource type' }, { status: 400 });
    const items = await readCustomItems(offlineDir, type);
    return Response.json({ type, items }, { headers: { 'cache-control': 'no-store' } });
  }

  // POST /api/local/resources
  if (request.method === 'POST' && url.pathname === '/api/local/resources') {
    const signal = AbortSignal.any([request.signal, AbortSignal.timeout(600000)]);
    try {
      const form = await request.formData();
      const type = String(form.get('type') || 'costume');
      const spec = RESOURCE_TYPES[type];
      if (!spec) return Response.json({ error: 'Unsupported resource type' }, { status: 400 });

      const file = form.get('image');
      if (!file || typeof file === 'string' || !file.size) {
        return Response.json({ error: 'Image file is required.' }, { status: 400 });
      }
      if (file.size > 25 * 1024 * 1024) {
        return Response.json({ error: 'Image file is too large (max 25 MB).' }, { status: 413 });
      }

      const cleanse = form.get('cleanse') !== '0';
      const titleInput = String(form.get('title') || '').trim().slice(0, 80);

      let imgBuffer;
      if (cleanse) {
        const styleRefPath = spec.styleRefRel
          ? path.join(offlineDir || path.resolve('local-cache'), spec.styleRefRel)
          : null;
        imgBuffer = await comfyCleanse(engine, file, spec.cleansePrompt, spec.cleanseSize, signal, styleRefPath, spec.workflow);
      } else {
        imgBuffer = Buffer.from(await file.arrayBuffer());
      }

      const items = await readCustomItems(offlineDir, type);
      const id = nextId(spec.prefix, items);
      const typeDir = path.join(customRoot(offlineDir), type);
      await saveVariants(typeDir, id, imgBuffer);

      const item = spec.buildItem(id, titleInput, cleanse);

      const nextItems = [item, ...items];
      await writeManifest(offlineDir, type, nextItems);
      if (onMutate) onMutate();

      return Response.json({ ok: true, item }, { status: 201, headers: { 'cache-control': 'no-store' } });
    } catch (e) {
      if (['ECONNREFUSED', 'ECONNRESET', 'UND_ERR_SOCKET'].includes(e.cause?.code)) {
        return Response.json(
          { error: 'ComfyUI is not running. Start ComfyUI at 127.0.0.1:8188 or turn off AI Cleanse.' },
          { status: 503, headers: { 'cache-control': 'no-store' } }
        );
      }
      return Response.json({ error: e.message || String(e) }, { status: 502, headers: { 'cache-control': 'no-store' } });
    }
  }

  // DELETE /api/local/resources/:type/:id
  const delMatch = /^\/api\/local\/resources\/([a-z]+)\/([A-Za-z0-9_-]+)$/.exec(url.pathname);
  if (request.method === 'DELETE' && delMatch) {
    const [, type, id] = delMatch;
    if (!RESOURCE_TYPES[type]) return Response.json({ error: 'Unsupported resource type' }, { status: 400 });
    const items = await readCustomItems(offlineDir, type);
    const remaining = items.filter(it => it.id !== id);
    if (remaining.length === items.length) {
      return Response.json({ error: 'Resource not found.' }, { status: 404 });
    }
    await writeManifest(offlineDir, type, remaining);
    const typeDir = path.join(customRoot(offlineDir), type);
    await Promise.all([
      fs.rm(path.join(typeDir, 't', `${id}.webp`), { force: true }),
      fs.rm(path.join(typeDir, 'm', `${id}.webp`), { force: true }),
      fs.rm(path.join(typeDir, 'i', `${id}.webp`), { force: true }),
      fs.rm(path.join(typeDir, 'o', `${id}.png`), { force: true }),
    ]);
    if (onMutate) onMutate();
    return Response.json({ ok: true, id }, { headers: { 'cache-control': 'no-store' } });
  }

  return new Response(null, { status: 404 });
}

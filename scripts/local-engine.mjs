import { readFile } from 'node:fs/promises';
import { setTimeout as delay } from 'node:timers/promises';
import { randomUUID, randomInt } from 'node:crypto';

// This adapter runs in the loopback preview process. Only its operator chooses the backend and workflow.
export function localEngine(env) {
  const name = env.POSEWEAR_LOCAL_ENGINE || 'comfyui';
  if (name === 'off') return null;
  if (!['comfyui','sd-cpp'].includes(name)) throw Error('POSEWEAR_LOCAL_ENGINE must be comfyui, sd-cpp or off');
  const origin = new URL(env.POSEWEAR_LOCAL_URL || (name === 'comfyui' ? 'http://127.0.0.1:8188' : 'http://127.0.0.1:1234'));
  if (!['127.0.0.1','localhost','[::1]'].includes(origin.hostname) || !['http:','https:'].includes(origin.protocol) ||
      origin.username || origin.password || origin.pathname !== '/' || origin.search || origin.hash) throw Error('POSEWEAR_LOCAL_URL must be a loopback origin');
  const preset = name === 'comfyui' && !env.POSEWEAR_COMFY_WORKFLOW;
  const workflow = preset ? new URL('../docs/comfyui/img2img-api.json',import.meta.url) : env.POSEWEAR_COMFY_WORKFLOW;
  const workflows3d = {
    ultratex: env.POSEWEAR_COMFY_3D_ULTRATEX_WORKFLOW || '/Users/jimmyhuynh/Development/antigravity/ComfyUI/workflows/posewear-img2glb-hunyuan3d-v21-ultratex-api.json',
    fast: env.POSEWEAR_COMFY_3D_FAST_WORKFLOW || '/Users/jimmyhuynh/Development/antigravity/ComfyUI/workflows/posewear-img2glb-hunyuan3d-v21-fastcolor-api.json',
    full360: env.POSEWEAR_COMFY_3D_360_WORKFLOW || '/Users/jimmyhuynh/Development/antigravity/ComfyUI/workflows/posewear-img2glb-hunyuan3d-v21-360color-api.json',
    multiview: env.POSEWEAR_COMFY_3D_MULTIVIEW_WORKFLOW || '/Users/jimmyhuynh/Development/antigravity/ComfyUI/workflows/posewear-img2glb-hunyuan3d-v21-multiview-api.json',
    clay: env.POSEWEAR_COMFY_3D_WORKFLOW || env.POSEWEAR_COMFY_WORKFLOW_3D || '/Users/jimmyhuynh/Development/antigravity/ComfyUI/workflows/posewear-img2glb-hunyuan3d-v21-api.json',
  };
  return {name,origin:origin.origin,workflow,workflow3d:workflows3d.fast,workflows3d,preset};
}

async function upstream(engine, path, signal, init = {}) {
  const res = await fetch(engine.origin+path,{...init,signal,redirect:'error'});
  if (!res.ok) throw Error('Local engine HTTP '+res.status+' · '+(await res.text()).slice(0,600));
  return res;
}
function promptField(node) {
  if (typeof node.inputs?.text === 'string') return 'text';
  if (typeof node.inputs?.prompt === 'string') return 'prompt';
  return null;
}
function workflowSlots(graph, count) {
  const nodes = Object.entries(graph);
  const prompts = nodes.filter(([,n]) => n._meta?.title === 'PoseWear Prompt').map(([,n]) => n);
  const dynamicGuider = nodes.find(([,n]) => n._meta?.title === 'PoseWear DynamicRefs')?.[1] || null;
  const images = nodes.filter(([,n]) => /^PoseWear Image \d+$/.test(n._meta?.title))
    .map(([,n]) => ({node:n,index:Number(n._meta.title.split(' ').at(-1))})).sort((a,b)=>a.index-b.index);
  const outputs = nodes.filter(([,n])=>n._meta?.title==='PoseWear Output');
  if (!prompts.length || prompts.some(n=>!promptField(n)) || outputs.length!==1)
    throw Error('The workflow needs a text node named PoseWear Prompt and one image output named PoseWear Output.');
  if (!dynamicGuider && (images.length!==count || images.some((it,i)=>it.index!==i+1 || it.node.class_type!=='LoadImage')))
    throw Error(`Workflow expects ${images.length} numbered LoadImage reference(s); selection has ${count}.`);
  return {prompts, images, output:outputs[0][0], dynamicGuider};
}
async function comfyImage(engine, form, signal) {
  const graph = JSON.parse(await readFile(engine.workflow,'utf8'));
  const refs = form.getAll('image[]'), slots = workflowSlots(graph,refs.length);
  if (engine.preset) graph['1'].inputs.ckpt_name = form.get('checkpoint');
  for (const node of slots.prompts) node.inputs[promptField(node)]=form.get('prompt');
  if (form.has('size')) {
    const [width,height]=form.get('size').split('x').map(Number);
    if (engine.preset) {
      // The bundled graph connects LoadImage (2) directly to VAEEncode (5) in Auto mode.
      graph['9'] = {class_type:'ImageScale',inputs:{image:['2',0],upscale_method:'lanczos',width,height,crop:'center'}};
      graph['5'].inputs.pixels = ['9',0];
    } else {
      const sizes=Object.values(graph).filter(n=>n._meta?.title==='PoseWear Size');
      if (!sizes.length) throw Error('Use Auto aspect ratio, or name a width/height node PoseWear Size.');
      for (const node of sizes) Object.assign(node.inputs,{width,height});
    }
  }
  for (const n of Object.values(graph)) if(n._meta?.title==='PoseWear Seed') n.inputs['noise_seed' in (n.inputs||{})?'noise_seed':'seed']=randomInt(0,2**32);
  const id = randomUUID();
  if (slots.dynamicGuider) {
    const vaeNode = Object.values(graph).find(n => n.class_type === 'VAEDecode');
    const vaeRef = vaeNode?.inputs?.vae;
    if (!vaeRef) throw Error('Dynamic workflow requires a VAEDecode node with a vae connection.');
    let posRef = slots.dynamicGuider.inputs.positive;
    let negRef = slots.dynamicGuider.inputs.negative;
    const mp = refs.length <= 2 ? 0.85 : refs.length <= 4 ? 0.65 : 0.5;
    for (let i = 0; i < refs.length; i++) {
      const upload = new FormData();
      upload.set('image', refs[i], `posewear-${id}-${i + 1}.jpg`);
      const saved = await (await upstream(engine, '/upload/image', signal, { method: 'POST', body: upload })).json();
      if (!saved.name) throw Error('ComfyUI did not return an input filename.');
      const filename = [saved.subfolder, saved.name].filter(Boolean).join('/');
      const loadId = `dyn_load_${i + 1}`;
      const scaleId = `dyn_scale_${i + 1}`;
      const vaeId = `dyn_vae_${i + 1}`;
      const posId = `dyn_pos_${i + 1}`;
      const negId = `dyn_neg_${i + 1}`;
      graph[loadId] = { class_type: 'LoadImage', inputs: { image: filename } };
      graph[scaleId] = { class_type: 'ImageScaleToTotalPixels', inputs: { image: [loadId, 0], upscale_method: 'lanczos', megapixels: mp, resolution_steps: 16 } };
      graph[vaeId] = { class_type: 'VAEEncode', inputs: { pixels: [scaleId, 0], vae: vaeRef } };
      graph[posId] = { class_type: 'ReferenceLatent', inputs: { conditioning: posRef, latent: [vaeId, 0] } };
      graph[negId] = { class_type: 'ReferenceLatent', inputs: { conditioning: negRef, latent: [vaeId, 0] } };
      posRef = [posId, 0];
      negRef = [negId, 0];
    }
    slots.dynamicGuider.inputs.positive = posRef;
    slots.dynamicGuider.inputs.negative = negRef;
  } else {
    for (const {node,index} of slots.images) {
      const upload = new FormData();
      upload.set('image',refs[index-1],`posewear-${id}-${index}.jpg`);
      const saved = await (await upstream(engine,'/upload/image',signal,{method:'POST',body:upload})).json();
      if (!saved.name) throw Error('ComfyUI did not return an input filename.');
      node.inputs.image=[saved.subfolder,saved.name].filter(Boolean).join('/');
    }
  }
  const job=await (await upstream(engine,'/prompt',signal,{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify({prompt:graph,client_id:id})})).json();
  if(!job.prompt_id) throw Error('ComfyUI did not accept the workflow.');
  const path='/history/'+encodeURIComponent(job.prompt_id);
  try {
    for (;;) {
      const record=(await (await upstream(engine,path,signal)).json())[job.prompt_id];
      if (record) {
        if(record.status?.status_str==='error') throw Error('ComfyUI workflow failed. '+(record.status.messages?.find(([kind])=>kind==='execution_error')?.[1]?.exception_message||''));
        const result=record.outputs?.[slots.output]?.images;
        if(result?.length!==1) throw Error('PoseWear Output must return one image per request.');
        const {filename,subfolder='',type='output'}=result[0];
        return await upstream(engine,'/view?'+new URLSearchParams({filename,subfolder,type}),signal);
      }
      await delay(500,undefined,{signal});
    }
  } finally {
    // Delete only this pending job. An already executing job may finish on the local engine.
    if (signal.aborted) await upstream(engine,'/queue',AbortSignal.timeout(1500),{method:'POST',
      headers:{'content-type':'application/json'},body:JSON.stringify({delete:[job.prompt_id]})}).catch(()=>{});
  }
}
async function comfy3D(engine, form, signal) {
  if (engine.name !== 'comfyui') throw Error('3D model generation requires local ComfyUI.');
  const img = form.get('image');
  const reuseInput = String(form.get('input_name') || '').trim();
  if (!reuseInput && (!img || typeof img === 'string')) throw Error('An input image is required for 3D generation.');
  const mode = String(form.get('mode') || 'fast');
  const wfPath = engine.workflows3d?.[mode] || engine.workflow3d;
  const graph = JSON.parse(await readFile(wfPath, 'utf8'));
  const nodes = Object.entries(graph);
  const loadNode = nodes.find(([, n]) => n._meta?.title === 'PoseWear Image 1')?.[1];
  const outEntry = nodes.find(([, n]) => n._meta?.title === 'PoseWear 3D Output');
  if (!loadNode || !outEntry) throw Error('3D workflow needs PoseWear Image 1 and PoseWear 3D Output nodes.');

  const rawSeed = form.get('seed');
  const parsedSeed = rawSeed !== null && String(rawSeed).trim() !== '' ? Number(rawSeed) : NaN;
  const meshSeed = Number.isInteger(parsedSeed) && parsedSeed >= 0 ? parsedSeed : randomInt(0, 2 ** 32);
  const clampNum = (v, lo, hi, def) => {
    if (v === null || v === undefined || String(v).trim() === '') return def;
    const n = Number(v);
    return Number.isFinite(n) ? Math.max(lo, Math.min(hi, n)) : def;
  };
  const offsetX = clampNum(form.get('offset_x'), -0.5, 0.5, 0.0);
  const offsetY = clampNum(form.get('offset_y'), -0.5, 0.5, 0.0);
  const scaleAdj = clampNum(form.get('scale_adjust'), 0.5, 1.5, 1.0);
  const yawDeg = clampNum(form.get('yaw'), -90, 90, 0.0);

  for (const [, n] of nodes) {
    if (n._meta?.title === 'PoseWear Seed') {
      n.inputs['noise_seed' in (n.inputs || {}) ? 'noise_seed' : 'seed'] = meshSeed;
    } else if (n._meta?.title === 'PoseWear Back Seed') {
      n.inputs['noise_seed' in (n.inputs || {}) ? 'noise_seed' : 'seed'] = randomInt(0, 2 ** 32);
    } else if (n._meta?.title === 'PoseWear Align') {
      n.inputs.offset_x = offsetX;
      n.inputs.offset_y = offsetY;
      n.inputs.scale_adjust = scaleAdj;
      n.inputs.contour_warp = form.get('contour_warp') === '1';
    } else if (n._meta?.title === 'PoseWear Front Cam') {
      n.inputs['mode.yaw'] = yawDeg;
    } else if (n._meta?.title === 'PoseWear Back Cam') {
      n.inputs['mode.yaw'] = ((yawDeg + 180) % 360);
    }
  }

  const id = randomUUID();
  let inputName = reuseInput;
  if (!inputName) {
    const upload = new FormData();
    upload.set('image', img, `posewear-3d-${id}.png`);
    const saved = await (await upstream(engine, '/upload/image', signal, { method: 'POST', body: upload })).json();
    if (!saved.name) throw Error('ComfyUI did not return an input filename.');
    inputName = [saved.subfolder, saved.name].filter(Boolean).join('/');
  }
  loadNode.inputs.image = inputName;
  const job = await (await upstream(engine, '/prompt', signal, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ prompt: graph, client_id: id }),
  })).json();
  if (!job.prompt_id) throw Error('ComfyUI did not accept the 3D workflow.');
  const histPath = '/history/' + encodeURIComponent(job.prompt_id);
  try {
    for (;;) {
      const record = (await (await upstream(engine, histPath, signal)).json())[job.prompt_id];
      if (record) {
        if (record.status?.status_str === 'error') {
          const detail = record.status.messages?.find(([kind]) => kind === 'execution_error')?.[1]?.exception_message || '';
          throw Error('ComfyUI 3D workflow failed. ' + detail);
        }
        const outObj = record.outputs?.[outEntry[0]] || {};
        const list = outObj['3d'] || outObj.result || Object.values(outObj).find(v => Array.isArray(v) && v[0]?.filename);
        if (!list?.length) throw Error('PoseWear 3D Output did not return a .glb file.');
        const { filename, subfolder = '', type = 'output' } = list[0];
        const glb = await upstream(engine, '/view?' + new URLSearchParams({ filename, subfolder, type }), signal);
        return { glb, seed: meshSeed, inputName };
      }
      await delay(750, undefined, { signal });
    }
  } finally {
    if (signal.aborted) {
      await Promise.all([
        upstream(engine, '/queue', AbortSignal.timeout(1500), {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ delete: [job.prompt_id] }),
        }).catch(() => {}),
        upstream(engine, '/interrupt', AbortSignal.timeout(1500), { method: 'POST' }).catch(() => {}),
      ]);
    }
  }
}
export async function localRequest(engine,request) {
  if (!engine) return new Response(null,{status:404});
  const url=new URL(request.url);
  if (request.headers.get('x-posewear-local')!=='1' || (request.method==='POST' && request.headers.get('origin')!==url.origin))
    return new Response(null,{status:403});
  const signal=AbortSignal.any([request.signal,AbortSignal.timeout(1200000)]);
  try {
    if(url.pathname==='/api/local/status' && request.method==='GET') {
      const path=engine.name==='comfyui'?'/system_stats':'/v1/models';
      const status=await (await upstream(engine,path,signal)).json();
      if (engine.name==='comfyui'? !status.system : !Array.isArray(status.data)) throw Error('Unexpected local engine response.');
      const result = {engine:engine.name};
      if (engine.preset) {
        const info = await (await upstream(engine,'/object_info/CheckpointLoaderSimple',signal)).json();
        const checkpoints = info.CheckpointLoaderSimple?.input?.required?.ckpt_name?.[0];
        if (!Array.isArray(checkpoints) || !checkpoints.every(name => typeof name === 'string'))
          throw Error('ComfyUI did not return its checkpoint list.');
        result.checkpoints = checkpoints;
      }
      return Response.json(result,{headers:{'cache-control':'no-store'}});
    }
    if (url.pathname === '/api/local/generate-3d' && request.method === 'POST') {
      const form3d = await request.formData();
      const hasImage = form3d.get('image') && typeof form3d.get('image') !== 'string';
      const hasReuse = typeof form3d.get('input_name') === 'string' && form3d.get('input_name').trim().length > 0;
      if (!hasImage && !hasReuse) {
        return new Response('Invalid 3D image request', { status: 400 });
      }
      const { glb, seed, inputName } = await comfy3D(engine, form3d, signal);
      return new Response(glb.body, {
        headers: {
          'content-type': 'model/gltf-binary',
          'cache-control': 'no-store',
          'x-posewear-3d-seed': String(seed),
          'x-posewear-3d-input': inputName,
        },
      });
    }
    if (url.pathname!=='/api/local/generate' || request.method!=='POST') return new Response(null,{status:404});
    const form=await request.formData();
    if(!form.get('prompt') || form.getAll('image[]').some(i=>typeof i==='string')) return new Response('Invalid image request',{status:400});
    if (engine.preset) {
      const checkpoint = form.get('checkpoint');
      if (typeof checkpoint !== 'string' || !checkpoint.trim()) return new Response('Select a ComfyUI checkpoint.',{status:400});
      if (form.getAll('image[]').length !== 1) return new Response('The ComfyUI preset needs one reference image.',{status:400});
      if (form.has('size') && !/^[1-9]\d*x[1-9]\d*$/.test(form.get('size'))) return new Response('Invalid image size.',{status:400});
    }
    let image;
    if(engine.name==='comfyui') image=await comfyImage(engine,form,signal);
    else {
      const imgs=form.getAll('image[]');
      const result=imgs.length ? await upstream(engine,'/v1/images/edits',signal,{method:'POST',body:form}) :
        await upstream(engine,'/v1/images/generations',signal,{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify(Object.fromEntries(form))});
      const data=(await result.json()).data?.[0]?.b64_json;
      if(!data) throw Error('sd-server did not return image data.');
      image=new Response(Buffer.from(data,'base64'),{headers:{'content-type':'image/png'}});
    }
    const contentType=image.headers.get('content-type')||'';
    if(!contentType.startsWith('image/')) throw Error('The local engine did not return an image.');
    return new Response(image.body,{headers:{'content-type':contentType,'cache-control':'no-store'}});
  } catch(e) {
    if (['ECONNREFUSED','ECONNRESET','UND_ERR_SOCKET'].includes(e.cause?.code)) {
      const name = engine.name === 'comfyui' ? 'ComfyUI' : 'sd-server';
      return new Response(`Start ${name} at ${engine.origin}, then reconnect.`,{status:503,headers:{'cache-control':'no-store'}});
    }
    return new Response(e.message,{status:502,headers:{'cache-control':'no-store'}});
  }
}

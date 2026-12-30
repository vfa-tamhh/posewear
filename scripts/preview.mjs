import http from 'node:http';
import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { Readable } from 'node:stream';
import { catalogIndex, catalogNames, publishedSite, readCatalog } from './catalog-source.mjs';
import { onRequest } from '../functions/api/proxy.js';
import { localEngine, localRequest } from './local-engine.mjs';
import { handleLocalResourceRequest, readCustomItemsByCatalog } from './local-resources.mjs';
const engine = localEngine(process.env);

const root = fileURLToPath(new URL('../src/', import.meta.url));
const stagedPages = process.env.POSEWEAR_STAGING || fileURLToPath(new URL('../dist/', import.meta.url));
const offlineDir = process.env.POSEWEAR_OFFLINE_DIR ? path.resolve(process.env.POSEWEAR_OFFLINE_DIR) : '';
const offlineStrict = process.env.POSEWEAR_OFFLINE_STRICT === '1';
const release = new URL(publishedSite).origin;
const media = 'https://pwimg.0vo.pro';
const port = Number(process.env.PORT || 8787);
const mime = {'.html':'text/html; charset=utf-8','.js':'text/javascript','.css':'text/css','.svg':'image/svg+xml',
  '.png':'image/png','.jpg':'image/jpeg','.jpeg':'image/jpeg','.webp':'image/webp','.glb':'model/gltf-binary',
  '.webmanifest':'application/manifest+json','.json':'application/json'};
const catalogs = catalogNames;
let snapshot;
const statNames = {poses:'pose',depths:'depth',costumes:'cos',anime:'ani',portraits:'por',expressions:'exp',
  hair:'hair',dynasties:'dyn',scenes:'scene',lights:'light',props:'prop',furniture:'furn'};
function safeJoin(base, rel) {
  const full = path.resolve(base, rel);
  return full.startsWith(base + path.sep) ? full : null;
}
function rewriteExternalUrls(text) {
  return text.replace(/https:\/\/([a-z0-9.-]+)\//gi, '/_ext/$1/');
}
async function mergeCustomCatalog(name, rawText, rewriteExt) {
  const custom = offlineDir ? await readCustomItemsByCatalog(offlineDir, name) : [];
  const baseText = rewriteExt ? rewriteExternalUrls(rawText) : rawText;
  if (!custom.length) {
    const parsed = JSON.parse(baseText);
    const items = Array.isArray(parsed) ? parsed : (parsed.items || []);
    return { text: baseText, items };
  }
  const parsed = JSON.parse(baseText);
  if (Array.isArray(parsed)) {
    const merged = [...custom, ...parsed];
    return { text: JSON.stringify(merged), items: merged };
  }
  const mergedItems = [...custom, ...(parsed.items || [])];
  return { text: JSON.stringify({ ...parsed, items: mergedItems }), items: mergedItems };
}
async function discoverLocal() {
  const data = new Map(), counts = {};
  for (const name of catalogs) {
    const raw = await fs.readFile(path.join(offlineDir, 'catalogs', name + '.json'), 'utf8');
    const { text, items } = await mergeCustomCatalog(name, raw, true);
    if (!items.length) throw new Error('Empty local catalog: ' + name);
    const publicItems = items.filter(item => !item.a);
    const key = statNames[name];
    if (key) counts[key] = [publicItems.length, items.length];
    data.set(name, text);
  }
  return {data,counts};
}
async function discover() {
  if (offlineDir) {
    try { return await discoverLocal(); }
    catch (e) { if (offlineStrict) throw e; }
  }
  const index = await catalogIndex(process.env.POSEWEAR_CATALOG_URL || publishedSite);
  const data = new Map(), counts = {};
  for (let i = 0; i < catalogs.length; i += 4) {
    await Promise.all(catalogs.slice(i,i+4).map(async name => {
      const {text: raw} = await readCatalog(index,name);
      const {text, items} = await mergeCustomCatalog(name, raw, Boolean(offlineDir));
      if (!items.length) throw new Error('Empty catalog: '+name);
      const publicItems = items.filter(item => !item.a);
      const key = statNames[name];
      if (key) counts[key] = [publicItems.length, items.length];
      data.set(name, text);
    }));
  }
  return {data,counts};
}
async function serveCachedAsset(res, filePath, upstreamUrl, method) {
  if (!filePath) return res.writeHead(400).end();
  try {
    const buf = await fs.readFile(filePath);
    const ct = mime[path.extname(filePath).toLowerCase()] || 'application/octet-stream';
    res.writeHead(200, {'content-type': ct, 'cache-control': 'public, max-age=31536000, immutable'});
    res.end(method === 'HEAD' ? undefined : buf);
    return;
  } catch (e) {
    if (e.code !== 'ENOENT') throw e;
  }
  if (offlineStrict || !upstreamUrl) return res.writeHead(404).end();
  const r = await fetch(upstreamUrl, { method: 'GET' });
  if (!r.ok) return res.writeHead(r.status).end();
  const buf = Buffer.from(await r.arrayBuffer());
  const ct = r.headers.get('content-type') || mime[path.extname(filePath).toLowerCase()] || 'application/octet-stream';
  fs.mkdir(path.dirname(filePath), { recursive: true })
    .then(() => fs.writeFile(filePath + '.part', buf).then(() => fs.rename(filePath + '.part', filePath)))
    .catch(() => {});
  res.writeHead(200, {'content-type': ct, 'cache-control': 'public, max-age=31536000, immutable'});
  res.end(method === 'HEAD' ? undefined : buf);
}
function publishedSnapshot() {
  snapshot ??= discover().catch(error => { snapshot = undefined; throw error; });
  return snapshot;
}
function streamOut(res, body) {
  const stream = Readable.fromWeb(body);
  // Drop only the aborted response when upstream resets mid-stream instead of crashing the preview process.
  stream.on('error', () => { if (!res.writableEnded) res.destroy(); });
  res.on('error', () => {});
  stream.pipe(res);
}
async function remote(res, url, method, successStatus) {
  const r = await fetch(url, { method });
  const headers = {};
  for (const key of ['content-type','cache-control']) if (r.headers.has(key)) headers[key] = r.headers.get(key);
  res.writeHead(r.ok && successStatus ? successStatus : r.status, headers);
  if (r.body) streamOut(res, r.body); else res.end();
  return r.status;
}
const server = http.createServer(async (req,res) => {
  try {
    const currentPort = server.address().port;
    if (!['127.0.0.1:'+currentPort,'localhost:'+currentPort].includes(req.headers.host)) return res.writeHead(400).end();
    const u = new URL(req.url, 'http://'+req.headers.host);
    if (u.pathname === '/api/local/resources' || u.pathname.startsWith('/api/local/resources/')) {
      const controller = new AbortController();
      res.once('close',()=>{ if(!res.writableEnded) controller.abort(); });
      const request = new Request(u,{method:req.method,headers:req.headers,signal:controller.signal,
        ...(req.method==='POST'?{body:Readable.toWeb(req),duplex:'half'}:{})});
      const reply = await handleLocalResourceRequest(engine, offlineDir, request, () => { snapshot = undefined; });
      res.writeHead(reply.status,Object.fromEntries(reply.headers));
      if(reply.body) streamOut(res, reply.body); else res.end();
      return;
    }
    if (u.pathname.startsWith('/api/local/')) {
      const controller = new AbortController();
      res.once('close',()=>{ if(!res.writableEnded) controller.abort(); });
      const request = new Request(u,{method:req.method,headers:req.headers,signal:controller.signal,
        ...(req.method==='POST'?{body:Readable.toWeb(req),duplex:'half'}:{})});
      const reply = await localRequest(engine,request);
      res.writeHead(reply.status,Object.fromEntries(reply.headers));
      if(reply.body) streamOut(res, reply.body); else res.end();
      return;
    }
    if (u.pathname === '/api/proxy') {
      const request = new Request(u,{method:req.method,headers:req.headers,
        ...(req.method === 'POST' ? {body:Readable.toWeb(req),duplex:'half'} : {})});
      const response = await onRequest({request,env:process.env});
      res.writeHead(response.status,Object.fromEntries(response.headers));
      if (response.body) streamOut(res, response.body); else res.end();
      return;
    }
    if (!['GET','HEAD'].includes(req.method)) return res.writeHead(405).end();
    const name = u.pathname.slice(1).replace(/\.json$/,'');
    if (u.pathname === '/'+name+'.json' && catalogs.includes(name)) {
      const {data} = await publishedSnapshot();
      res.writeHead(200,{'content-type':mime['.json'],'cache-control':'no-cache'}).end(data.get(name));
      return;
    }
    const rel = u.pathname === '/' ? 'index.html' : u.pathname.slice(1);
    if (/^[a-zA-Z0-9.-]+$/.test(rel) && rel !== '.' && rel !== '..') {
      try {
        let content = await fs.readFile(path.join(root,rel));
        if (rel === 'index.html') {
          const {counts} = await publishedSnapshot();
          content = content.toString().replace(/<b data-stat="(\w+)"[^>]*>[^<]*<\/b>/g, (_,key) => {
            const [visible,total] = counts[key];
            return `<b data-stat="${key}" data-n="${visible}" data-na="${total}">${visible.toLocaleString('en-US')}</b>`;
          });
        }
        if (rel === 'index.html' && engine) {
          const preset = engine.preset ? ' data-local-preset="1"' : '';
          content = content.toString().replace('<html ',`<html data-local-engine="${engine.name}"${preset} `);
        }
        if (rel === 'app.js' && !offlineDir) content = content.toString().replace("const AH='';","const AH='"+media+"/';");
        res.writeHead(200,{'content-type':mime[path.extname(rel)] || 'application/octet-stream','cache-control':'no-store'}).end(content);
        return;
      } catch (e) { if (e.code !== 'ENOENT') throw e; }
    }
    if (u.pathname.startsWith('/_custom/')) {
      const relCustom = decodeURIComponent(u.pathname.slice('/_custom/'.length));
      const baseCustom = path.join(offlineDir || path.resolve('local-cache'), 'custom');
      const filePath = safeJoin(baseCustom, relCustom);
      if (!filePath) return res.writeHead(400).end();
      try {
        const buf = await fs.readFile(filePath);
        const ct = mime[path.extname(filePath).toLowerCase()] || 'application/octet-stream';
        res.writeHead(200, {'content-type': ct, 'cache-control': 'no-store'});
        res.end(req.method === 'HEAD' ? undefined : buf);
      } catch (e) {
        if (e.code === 'ENOENT') return res.writeHead(404).end();
        throw e;
      }
      return;
    }
    if (offlineDir) {
      if (u.pathname.startsWith('/_ext/')) {
        const rest = decodeURIComponent(u.pathname.slice('/_ext/'.length));
        const slash = rest.indexOf('/');
        if (slash > 0) {
          const host = rest.slice(0, slash), restPath = rest.slice(slash);
          const filePath = safeJoin(path.join(offlineDir, 'ext'), rest);
          await serveCachedAsset(res, filePath, `https://${host}${restPath}`, req.method);
          return;
        }
      }
      if (/^\/(?:[a-z]\/(?:t|m|i)\/[\w.%/-]+|o\/[a-z]\/[\w.%/-]+)$/.test(u.pathname)) {
        const relMedia = decodeURIComponent(u.pathname.slice(1));
        const filePath = safeJoin(path.join(offlineDir, 'media'), relMedia);
        const upstreamBase = /^\/(?:[a-z]\/t\/|o\/)/.test(u.pathname) ? media : release;
        await serveCachedAsset(res, filePath, upstreamBase + u.pathname, req.method);
        return;
      }
    }
    // Static pages use the theme asset from the same build as their HTML.
    if (/^\/assets\/theme\.[0-9a-f]{10}\.js$/.test(u.pathname)) {
      try {
        const script = await fs.readFile(path.join(stagedPages,u.pathname));
        return res.writeHead(200,{'content-type':mime['.js']}).end(script);
      } catch (error) {
        if (error.code !== 'ENOENT') throw error;
      }
      await remote(res,release+u.pathname,req.method);
      return;
    }
    const seoRoute = /^\/(?:en|pose|costume|anime|portrait|tag)\/[\w/-]*$/.test(u.pathname);
    if (seoRoute) {
      try {
        const html = await fs.readFile(path.join(stagedPages,u.pathname,'index.html'));
        return res.writeHead(200,{'content-type':mime['.html'],'cache-control':'no-cache'}).end(html);
      } catch (error) {
        if (error.code !== 'ENOENT' && error.code !== 'ENOTDIR') throw error;
      }
    }
    if (seoRoute || /^\/[pcareysltf]\/(?:m|i)\/[\w.%-]+\.webp$/.test(u.pathname)) {
      await remote(res,release+u.pathname,req.method);
      return;
    }
    if ((req.headers.accept || '').includes('text/html')) {
      try {
        const html = await fs.readFile(path.join(stagedPages,'404.html'));
        return res.writeHead(404,{'content-type':mime['.html']}).end(html);
      } catch (error) {
        if (error.code !== 'ENOENT') throw error;
      }
      // The published 404 document itself returns 200. Keep the unknown route a 404.
      await remote(res,release+'/404.html',req.method,404);
      return;
    }
    res.writeHead(404).end();
  } catch (error) {
    if (!res.headersSent) res.writeHead(502,{'content-type':'text/plain; charset=utf-8'});
    res.end('Preview unavailable: '+error.message);
  }
});
server.requestTimeout = 1200000;
server.headersTimeout = 1205000;
server.listen(port,'127.0.0.1',() => console.log('PoseWear: http://127.0.0.1:'+server.address().port+'/'));

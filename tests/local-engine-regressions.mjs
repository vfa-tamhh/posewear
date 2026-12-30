import assert from 'node:assert/strict';
import http from 'node:http';
import { readFile, writeFile, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { Readable } from 'node:stream';
import vm from 'node:vm';
import { localEngine, localRequest } from '../scripts/local-engine.mjs';

function makeMinimalGLB() {
  const pos = new Float32Array([0, 0.8, 0, -0.5, -0.5, 0.5, 0.5, -0.5, 0.5, 0, -0.5, -0.6]);
  const idx = new Uint16Array([0, 1, 2, 0, 2, 3, 0, 3, 1, 1, 3, 2]);
  const binRaw = Buffer.concat([Buffer.from(pos.buffer), Buffer.from(idx.buffer)]);
  const binPad = (4 - (binRaw.length % 4)) % 4;
  const binChunkData = Buffer.concat([binRaw, Buffer.alloc(binPad)]);
  const jsonObj = {
    asset: { version: '2.0' },
    buffers: [{ byteLength: binChunkData.length }],
    bufferViews: [
      { buffer: 0, byteOffset: 0, byteLength: pos.byteLength },
      { buffer: 0, byteOffset: pos.byteLength, byteLength: idx.byteLength },
    ],
    accessors: [
      { bufferView: 0, componentType: 5126, count: 4, type: 'VEC3' },
      { bufferView: 1, componentType: 5123, count: 12, type: 'SCALAR' },
    ],
    meshes: [{ primitives: [{ attributes: { POSITION: 0 }, indices: 1 }] }],
  };
  let jsonBytes = Buffer.from(JSON.stringify(jsonObj), 'utf8');
  const jsonPad = (4 - (jsonBytes.length % 4)) % 4;
  if (jsonPad) jsonBytes = Buffer.concat([jsonBytes, Buffer.alloc(jsonPad, 0x20)]);
  const totalLen = 12 + 8 + jsonBytes.length + 8 + binChunkData.length;
  const header = Buffer.alloc(12);
  header.writeUInt32LE(0x46546c67, 0);
  header.writeUInt32LE(2, 4);
  header.writeUInt32LE(totalLen, 8);
  const jHead = Buffer.alloc(8);
  jHead.writeUInt32LE(jsonBytes.length, 0);
  jHead.writeUInt32LE(0x4e4f534a, 4);
  const bHead = Buffer.alloc(8);
  bHead.writeUInt32LE(binChunkData.length, 0);
  bHead.writeUInt32LE(0x004e4942, 4);
  return Buffer.concat([header, jHead, jsonBytes, bHead, binChunkData]);
}
const glbBytes = makeMinimalGLB();

const bytes=await readFile(new URL('./fixtures/mk1.png',import.meta.url));
const events=[];
const models = ['base.safetensors','服饰/portrait v2.safetensors'];
let listed = models, submittedGraph;
const server=http.createServer(async(req,res)=>{
  events.push(req.url);
  const json=value=>res.writeHead(200,{'content-type':'application/json'}).end(JSON.stringify(value));
  if(req.url==='/v1/models')return json({data:[{id:'local'}]});
  if(req.url==='/system_stats')return json({system:{os:'fixture'}});
  if(req.url==='/object_info/CheckpointLoaderSimple')
    return json({CheckpointLoaderSimple:{input:{required:{ckpt_name:[listed,{tooltip:'checkpoint'}]}}}});
  if(req.url==='/upload/image'||req.url==='/v1/images/edits'){
    const form=await new Response(Readable.toWeb(req),{headers:req.headers}).formData();
    if(req.url==='/upload/image'){
      assert.deepEqual(Buffer.from(await form.get('image').arrayBuffer()),bytes);
      return json({name:'loaded.jpg',subfolder:'input-folder'});
    }
    assert.equal(form.get('prompt'),'reference test');
    for (const file of form.getAll('image[]'))assert.deepEqual(Buffer.from(await file.arrayBuffer()),bytes);
    assert.equal(form.getAll('image[]').length,2);
    return json({data:[{b64_json:bytes.toString('base64')}]});
  }
  if(req.url==='/v1/images/generations'){
    const data=await new Response(Readable.toWeb(req)).json(); assert.equal(data.prompt,'reference test');
    return json({data:[{b64_json:bytes.toString('base64')}]});
  }
  if(req.url==='/prompt'){
    const {prompt}=await new Response(Readable.toWeb(req)).json();
    submittedGraph = prompt;
    const out3dId = Object.entries(prompt).find(([,n]) => n._meta?.title === 'PoseWear 3D Output')?.[0];
    if (out3dId || prompt['10']?.class_type === 'SaveGLB') {
      const imgNode = Object.values(prompt).find(n => n._meta?.title === 'PoseWear Image 1') || prompt['2'];
      assert.equal(imgNode.inputs.image, 'input-folder/loaded.jpg');
      return json({prompt_id:'job-3d-' + (out3dId || '10')});
    }
    const outputId = Object.entries(prompt).find(([,n]) => n._meta?.title === 'PoseWear Output')?.[0] || '8';
    const promptNode = Object.values(prompt).find(n => n._meta?.title === 'PoseWear Prompt');
    assert.equal(promptNode.inputs.text ?? promptNode.inputs.prompt, 'reference test');
    const imageNodes = Object.values(prompt).filter(n => /^PoseWear Image \d+$/.test(n._meta?.title));
    assert.ok(imageNodes.every(n => n.inputs.image === 'input-folder/loaded.jpg'));
    return json({prompt_id:'job-'+outputId});
  }
  if(req.url.startsWith('/history/job-3d-')){
    const id = req.url.slice('/history/'.length);
    const outNode = id.slice('job-3d-'.length);
    return json({[id]:{outputs:{[outNode]:{'3d':[{filename:'posewear_3d_00001_.glb',subfolder:'3d',type:'output'}]}}}});
  }
  if(req.url.startsWith('/history/job-')){
    const id = req.url.slice('/history/'.length);
    const outNode = id.slice('job-'.length);
    return json({[id]:{outputs:{[outNode]:{images:[{filename:'output.png',type:'output'}]}}}});
  }
  if(req.url.startsWith('/view?')&&req.url.includes('.glb'))return res.writeHead(200,{'content-type':'model/gltf-binary'}).end(glbBytes);
  if(req.url.startsWith('/view?'))return res.writeHead(200,{'content-type':'image/png'}).end(bytes);
  res.writeHead(404).end();
});
await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));
const origin='http://127.0.0.1:'+server.address().port;
const preview='http://127.0.0.1:8787';
const request=(engine,method,refs=0,checkpoint,size)=>{
  const form=new FormData();form.set('prompt','reference test');
  if(checkpoint!==undefined)form.set('checkpoint',checkpoint);
  if(size!==undefined)form.set('size',size);
  for(let i=0;i<refs;i++)form.append('image[]',new Blob([bytes],{type:'image/png'}),'reference.png');
  return localRequest(engine,new Request(preview+'/api/local/'+(method==='GET'?'status':'generate'),{
    method,headers:{origin:preview,'x-posewear-local':'1'},body:method==='POST'?form:undefined}));
};
const preset = localEngine({POSEWEAR_LOCAL_URL:origin});
try{
  const defaults=localEngine({});
  assert.equal(defaults.name,'comfyui');
  assert.equal(defaults.origin,'http://127.0.0.1:8188');
  assert.equal(defaults.preset,true);
  assert.equal(localEngine({POSEWEAR_LOCAL_ENGINE:'off'}),null);
  assert.throws(()=>localEngine({POSEWEAR_LOCAL_URL:'https://remote.example'}),/loopback/);
  assert.deepEqual(events,[],'configuring the optional preset contacted an engine');
  for(const [method,headers] of [
    ['GET',{}],['POST',{'x-posewear-local':'1',origin:'https://other.example'}]
  ]){
    const path=method==='GET'?'status':'generate';
    assert.equal((await localRequest(preset,new Request(preview+'/api/local/'+path,{method,headers}))).status,403);
  }
  assert.deepEqual(events,[]);
  assert.deepEqual(await (await request(preset,'GET')).json(),{engine:'comfyui',checkpoints:models});
  assert.deepEqual(events,['/system_stats','/object_info/CheckpointLoaderSimple']);
  listed=[];
  assert.deepEqual(await (await request(preset,'GET')).json(),{engine:'comfyui',checkpoints:[]});
  listed=null;
  assert.equal((await request(preset,'GET')).status,502);
  listed=models;
  const before=events.length;
  assert.equal((await request(preset,'POST',1)).status,400);
  assert.equal((await request(preset,'POST',0,models[1])).status,400);
  assert.equal((await request(preset,'POST',2,models[1])).status,400);
  assert.equal((await request(preset,'POST',1,models[1],'portrait')).status,400);
  assert.equal(events.length,before,'invalid preset input uploaded files');
  for(const [name,size] of [[models[1],'576x1024'],[models[0],undefined]]) {
    const image=await request(preset,'POST',1,name,size);
    assert.equal(image.status,200);
    assert.deepEqual(Buffer.from(await image.arrayBuffer()),bytes);
    assert.equal(submittedGraph['1'].inputs.ckpt_name,name);
    if (size) {
      assert.deepEqual(submittedGraph['5'].inputs.pixels,['9',0]);
      assert.deepEqual(submittedGraph['9'],{class_type:'ImageScale',inputs:{image:['2',0],upscale_method:'lanczos',width:576,height:1024,crop:'center'}});
    } else {
      assert.deepEqual(submittedGraph['5'].inputs.pixels,['2',0]);
      assert.ok(!submittedGraph['9']);
    }
  }
  console.log('PASS preview preset model discovery, explicit selection and reference validation');
  for(const name of ['sd-cpp','comfyui']){
    const engine=localEngine({POSEWEAR_LOCAL_ENGINE:name,POSEWEAR_LOCAL_URL:origin,
      POSEWEAR_COMFY_WORKFLOW:new URL('../docs/comfyui/img2img-api.json',import.meta.url)});
    assert.equal(engine.preset,false);
    assert.deepEqual(await (await request(engine,'GET')).json(),{engine:name});
    const image=await request(engine,'POST',name==='comfyui'?1:2,name==='comfyui'?models[1]:undefined);
    assert.equal(image.status,200);
    assert.deepEqual(Buffer.from(await image.arrayBuffer()),bytes);
    if(name==='comfyui'){
      assert.equal(submittedGraph['1'].inputs.ckpt_name,'YOUR_CHECKPOINT.safetensors','custom workflow model changed');
      assert.equal((await request(engine,'POST',1,models[1],'576x1024')).status,502,'custom workflow still needs a size node');
      const previous=events.length;assert.equal((await request(engine,'POST',2)).status,502);assert.equal(events.length,previous);
    }else assert.equal((await request(engine,'POST')).status,200);
    console.log('PASS local '+name+' connection, submission and result');
  }
  const depthEngine=localEngine({POSEWEAR_LOCAL_ENGINE:'comfyui',POSEWEAR_LOCAL_URL:origin,
    POSEWEAR_COMFY_WORKFLOW:new URL('../docs/comfyui/depth-controlnet-api.json',import.meta.url)});
  const depthImg=await request(depthEngine,'POST',1,undefined,'576x1024');
  assert.equal(depthImg.status,200);
  assert.equal(submittedGraph['4'].inputs.text,'reference test');
  assert.equal(submittedGraph['7'].inputs.width,576);
  assert.equal(submittedGraph['7'].inputs.height,1024);

  const qwenEngine=localEngine({POSEWEAR_LOCAL_ENGINE:'comfyui',POSEWEAR_LOCAL_URL:origin,
    POSEWEAR_COMFY_WORKFLOW:new URL('../docs/comfyui/multi-ref-qwen-edit-api.json',import.meta.url)});
  assert.equal((await request(qwenEngine,'POST',2)).status,502,'3-ref workflow should reject 2 references');
  const qwenImg=await request(qwenEngine,'POST',3,undefined,'1024x1536');
  assert.equal(qwenImg.status,200);
  assert.equal(submittedGraph['8'].inputs.prompt,'reference test');
  assert.equal(submittedGraph['10'].inputs.width,1024);
  assert.equal(submittedGraph['10'].inputs.height,1536);
  console.log('PASS bundled ComfyUI depth ControlNet and 3-ref Qwen-Image-Edit templates');

  // Test 3D image-to-GLB pipeline & viewer3d.js GLB parser with a self-contained workflow fixture
  const wf3dPath = path.join(os.tmpdir(), `posewear-3d-test-${process.pid}.json`);
  await writeFile(wf3dPath, JSON.stringify({
    '2': { class_type: 'LoadImage', _meta: { title: 'PoseWear Image 1' }, inputs: { image: 'input.png' } },
    '10': { class_type: 'SaveGLB', _meta: { title: 'PoseWear 3D Output' }, inputs: { mesh: ['2', 0] } },
  }), 'utf8');
  try {
    const engine3d = localEngine({
      POSEWEAR_LOCAL_ENGINE: 'comfyui',
      POSEWEAR_LOCAL_URL: origin,
      POSEWEAR_COMFY_3D_WORKFLOW: wf3dPath,
    });
    const form3d = new FormData();
    form3d.set('mode', 'clay');
    form3d.set('image', new Blob([bytes], { type: 'image/png' }), 'input.png');
    const res3d = await localRequest(engine3d, new Request(preview + '/api/local/generate-3d', {
      method: 'POST',
      headers: { origin: preview, 'x-posewear-local': '1' },
      body: form3d,
    }));
    assert.equal(res3d.status, 200);
    assert.equal(res3d.headers.get('content-type'), 'model/gltf-binary');
    const outGlb = await res3d.arrayBuffer();
    assert.equal(Buffer.from(outGlb).length, glbBytes.length);
    const viewerSrc = await readFile(new URL('../src/viewer3d.js', import.meta.url), 'utf8');
    const ctx = { window: {}, TextDecoder, Float32Array, Uint32Array, Uint16Array, Uint8Array, Int16Array, Int8Array, DataView, Math, Error };
    vm.runInNewContext(viewerSrc, ctx);
    const parsedMesh = ctx.window.PoseWearViewer3D.parseGLB(outGlb);
    assert.equal(parsedMesh.vertexCount, 4);
    assert.equal(parsedMesh.faceCount, 4);
    console.log('PASS local comfyui 3D generation and WebGL2 GLB parser');
  } finally {
    await rm(wf3dPath, { force: true });
  }
  assert.equal((await request(null,'GET')).status,404);
}finally{server.closeAllConnections();await new Promise(resolve=>server.close(resolve));}
const unavailable=await request(preset,'GET');
assert.equal(unavailable.status,503);
assert.ok((await unavailable.text()).includes('Start ComfyUI at '+origin));
console.log('PASS unavailable engine and disabled bridge have distinct HTTP responses');

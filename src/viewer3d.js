'use strict';

// Self-contained WebGL2 glTF 2.0 (.glb) 360° orbit viewer — zero external dependencies, 100% offline.
window.PoseWearViewer3D = (() => {
  const COMP_BYTES = { 5120: 1, 5121: 1, 5122: 2, 5123: 2, 5125: 4, 5126: 4 };
  const TYPE_COUNTS = { SCALAR: 1, VEC2: 2, VEC3: 3, VEC4: 4, MAT4: 16 };

  function readAccessor(gltf, binBuffer, accIdx) {
    if (accIdx == null) return null;
    const acc = gltf.accessors[accIdx];
    const bv = gltf.bufferViews[acc.bufferView];
    const count = acc.count;
    const numComp = TYPE_COUNTS[acc.type] || 1;
    const compSize = COMP_BYTES[acc.componentType] || 4;
    const byteOffset = (bv.byteOffset || 0) + (acc.byteOffset || 0);
    const stride = bv.byteStride || numComp * compSize;
    const dv = new DataView(binBuffer);
    const out = acc.componentType === 5126
      ? new Float32Array(count * numComp)
      : new Uint32Array(count * numComp);

    for (let i = 0; i < count; i++) {
      const base = byteOffset + i * stride;
      for (let c = 0; c < numComp; c++) {
        const off = base + c * compSize;
        let val = 0;
        switch (acc.componentType) {
          case 5126: val = dv.getFloat32(off, true); break;
          case 5125: val = dv.getUint32(off, true); break;
          case 5123: val = dv.getUint16(off, true); break;
          case 5122: val = dv.getInt16(off, true); break;
          case 5121: val = dv.getUint8(off); break;
          case 5120: val = dv.getInt8(off); break;
        }
        if (acc.normalized && acc.componentType !== 5126) {
          const max = acc.componentType === 5121 ? 255 : acc.componentType === 5123 ? 65535 : 1;
          val /= max;
        }
        out[i * numComp + c] = val;
      }
    }
    return { data: out, count, numComp, componentType: acc.componentType };
  }

  function computeNormals(positions, indices) {
    const normals = new Float32Array(positions.length);
    const triCount = indices.length / 3;
    for (let t = 0; t < triCount; t++) {
      const i0 = indices[t * 3] * 3;
      const i1 = indices[t * 3 + 1] * 3;
      const i2 = indices[t * 3 + 2] * 3;
      const ax = positions[i1] - positions[i0], ay = positions[i1 + 1] - positions[i0 + 1], az = positions[i1 + 2] - positions[i0 + 2];
      const bx = positions[i2] - positions[i0], by = positions[i2 + 1] - positions[i0 + 1], bz = positions[i2 + 2] - positions[i0 + 2];
      const nx = ay * bz - az * by, ny = az * bx - ax * bz, nz = ax * by - ay * bx;
      normals[i0] += nx; normals[i0 + 1] += ny; normals[i0 + 2] += nz;
      normals[i1] += nx; normals[i1 + 1] += ny; normals[i1 + 2] += nz;
      normals[i2] += nx; normals[i2 + 1] += ny; normals[i2 + 2] += nz;
    }
    for (let i = 0; i < normals.length; i += 3) {
      const len = Math.hypot(normals[i], normals[i + 1], normals[i + 2]) || 1;
      normals[i] /= len; normals[i + 1] /= len; normals[i + 2] /= len;
    }
    return normals;
  }

  function parseGLB(arrayBuffer) {
    const dv = new DataView(arrayBuffer);
    if (arrayBuffer.byteLength < 20 || dv.getUint32(0, true) !== 0x46546C67) {
      throw new Error('Invalid GLB file header.');
    }
    let offset = 12;
    let gltf = null;
    let binChunk = null;
    while (offset + 8 <= arrayBuffer.byteLength) {
      const chunkLen = dv.getUint32(offset, true);
      const chunkType = dv.getUint32(offset + 4, true);
      const start = offset + 8;
      if (chunkType === 0x4E4F534A) {
        const text = new TextDecoder().decode(new Uint8Array(arrayBuffer, start, chunkLen));
        gltf = JSON.parse(text);
      } else if (chunkType === 0x004E4942) {
        binChunk = arrayBuffer.slice(start, start + chunkLen);
      }
      offset = start + chunkLen;
    }
    if (!gltf || !binChunk) throw new Error('Incomplete GLB chunks.');

    const allPos = [], allNorm = [], allCol = [], allUv = [], allIdx = [];
    let vertexOffset = 0;
    let hasUV = false;

    for (const mesh of gltf.meshes || []) {
      for (const prim of mesh.primitives || []) {
        if (prim.mode != null && prim.mode !== 4) continue;
        const posAcc = readAccessor(gltf, binChunk, prim.attributes?.POSITION);
        if (!posAcc) continue;
        const vCount = posAcc.count;
        const pos = posAcc.data;
        let idx;
        if (prim.indices != null) {
          idx = readAccessor(gltf, binChunk, prim.indices).data;
        } else {
          idx = new Uint32Array(vCount);
          for (let i = 0; i < vCount; i++) idx[i] = i;
        }
        const normAcc = readAccessor(gltf, binChunk, prim.attributes?.NORMAL);
        const norm = normAcc ? normAcc.data : computeNormals(pos, idx);

        const uvAcc = readAccessor(gltf, binChunk, prim.attributes?.TEXCOORD_0);
        const uv = new Float32Array(vCount * 2);
        if (uvAcc) {
          hasUV = true;
          uv.set(uvAcc.data.subarray(0, vCount * 2));
        }

        const colAcc = readAccessor(gltf, binChunk, prim.attributes?.COLOR_0);
        const col = new Float32Array(vCount * 3);
        if (colAcc) {
          const step = colAcc.numComp;
          const d = colAcc.data;
          for (let i = 0; i < vCount; i++) {
            col[i * 3] = d[i * step];
            col[i * 3 + 1] = d[i * step + 1];
            col[i * 3 + 2] = d[i * step + 2];
          }
        } else {
          col.fill(0.88);
        }

        allPos.push(pos);
        allNorm.push(norm);
        allCol.push(col);
        allUv.push(uv);
        const shifted = new Uint32Array(idx.length);
        for (let i = 0; i < idx.length; i++) shifted[i] = idx[i] + vertexOffset;
        allIdx.push(shifted);
        vertexOffset += vCount;
      }
    }

    if (!vertexOffset) throw new Error('GLB contains no triangle geometry.');

    const positions = new Float32Array(vertexOffset * 3);
    const normals = new Float32Array(vertexOffset * 3);
    const colors = new Float32Array(vertexOffset * 3);
    const uvs = new Float32Array(vertexOffset * 2);
    let pOff = 0;
    let uOff = 0;
    for (let k = 0; k < allPos.length; k++) {
      positions.set(allPos[k], pOff);
      normals.set(allNorm[k], pOff);
      colors.set(allCol[k], pOff);
      uvs.set(allUv[k], uOff);
      pOff += allPos[k].length;
      uOff += allUv[k].length;
    }

    // Extract embedded baseColorTexture image bytes if present
    let textureBytes = null;
    let textureMime = 'image/png';
    const mat = gltf.materials?.find(m => m?.pbrMetallicRoughness?.baseColorTexture != null);
    const texIdx = mat?.pbrMetallicRoughness?.baseColorTexture?.index;
    const imgIdx = texIdx != null ? gltf.textures?.[texIdx]?.source : gltf.images?.length ? 0 : null;
    const imgDef = imgIdx != null ? gltf.images?.[imgIdx] : null;
    if (imgDef && imgDef.bufferView != null) {
      const bv = gltf.bufferViews?.[imgDef.bufferView];
      if (bv) {
        const bStart = bv.byteOffset || 0;
        textureBytes = new Uint8Array(binChunk, bStart, bv.byteLength);
        textureMime = imgDef.mimeType || 'image/png';
      }
    }
    const totalIdx = allIdx.reduce((s, a) => s + a.length, 0);
    const indices = new Uint32Array(totalIdx);
    let iOff = 0;
    for (const a of allIdx) { indices.set(a, iOff); iOff += a.length; }

    // Normalize bounding box to center at origin and fit radius ~1.0
    let minX = Infinity, minY = Infinity, minZ = Infinity;
    let maxX = -Infinity, maxY = -Infinity, maxZ = -Infinity;
    for (let i = 0; i < positions.length; i += 3) {
      const x = positions[i], y = positions[i + 1], z = positions[i + 2];
      if (x < minX) minX = x; if (x > maxX) maxX = x;
      if (y < minY) minY = y; if (y > maxY) maxY = y;
      if (z < minZ) minZ = z; if (z > maxZ) maxZ = z;
    }
    const cx = (minX + maxX) / 2, cy = (minY + maxY) / 2, cz = (minZ + maxZ) / 2;
    const span = Math.max(maxX - minX, maxY - minY, maxZ - minZ) || 1;
    const scale = 1.8 / span;
    for (let i = 0; i < positions.length; i += 3) {
      positions[i] = (positions[i] - cx) * scale;
      positions[i + 1] = (positions[i + 1] - cy) * scale;
      positions[i + 2] = (positions[i + 2] - cz) * scale;
    }
    const floorY = (minY - cy) * scale;

    return { positions, normals, colors, uvs, hasUV, textureBytes, textureMime, indices, floorY, vertexCount: vertexOffset, faceCount: totalIdx / 3 };
  }

  function mat4Perspective(fovRad, aspect, near, far) {
    const f = 1 / Math.tan(fovRad / 2), nf = 1 / (near - far);
    return new Float32Array([
      f / aspect, 0, 0, 0,
      0, f, 0, 0,
      0, 0, (far + near) * nf, -1,
      0, 0, 2 * far * near * nf, 0,
    ]);
  }

  function mat4LookAt(eye, target, up) {
    let zx = eye[0] - target[0], zy = eye[1] - target[1], zz = eye[2] - target[2];
    let len = Math.hypot(zx, zy, zz) || 1; zx /= len; zy /= len; zz /= len;
    let xx = up[1] * zz - up[2] * zy, xy = up[2] * zx - up[0] * zz, xz = up[0] * zy - up[1] * zx;
    len = Math.hypot(xx, xy, xz) || 1; xx /= len; xy /= len; xz /= len;
    const yx = zy * xz - zz * xy, yy = zz * xx - zx * xz, yz = zx * xy - zy * xx;
    return new Float32Array([
      xx, yx, zx, 0,
      xy, yy, zy, 0,
      xz, yz, zz, 0,
      -(xx * eye[0] + xy * eye[1] + xz * eye[2]),
      -(yx * eye[0] + yy * eye[1] + yz * eye[2]),
      -(zx * eye[0] + zy * eye[1] + zz * eye[2]),
      1,
    ]);
  }

  function create(canvas) {
    const gl = canvas.getContext('webgl2', { antialias: true, alpha: false });
    if (!gl) return null;

    const vsSrc = `#version 300 es
      layout(location=0) in vec3 aPos;
      layout(location=1) in vec3 aNorm;
      layout(location=2) in vec3 aCol;
      layout(location=3) in vec2 aUV;
      uniform mat4 uProj, uView;
      out vec3 vNorm, vPos, vCol;
      out vec2 vUV;
      void main() {
        vec4 wp = vec4(aPos, 1.0);
        vPos = wp.xyz;
        vNorm = aNorm;
        vCol = aCol;
        vUV = aUV;
        gl_Position = uProj * uView * wp;
      }`;

    const fsSrc = `#version 300 es
      precision highp float;
      in vec3 vNorm, vPos, vCol;
      in vec2 vUV;
      uniform vec3 uEye;
      uniform float uWire;
      uniform float uUseTex;
      uniform float uUnlit;
      uniform sampler2D uTex;
      out vec4 fragColor;
      void main() {
        if (uWire > 0.5) {
          fragColor = vec4(0.95, 0.22, 0.32, 1.0);
          return;
        }
        vec3 N = normalize(vNorm);
        vec3 V = normalize(uEye - vPos);
        if (dot(N, V) < 0.0) N = -N;
        vec3 L1 = normalize(vec3(0.55, 0.75, 0.65));
        vec3 L2 = normalize(vec3(-0.65, 0.25, -0.45));
        vec3 H1 = normalize(L1 + V);
        float diff1 = max(dot(N, L1), 0.0);
        float diff2 = max(dot(N, L2), 0.0) * 0.35;
        float rim = pow(1.0 - max(dot(N, V), 0.0), 3.0) * 0.28;
        float spec = pow(max(dot(N, H1), 0.0), 36.0) * 0.18;
        if (uUseTex > 0.5) {
          vec3 baseCol = texture(uTex, vUV).rgb;
          if (uUnlit > 0.5) {
            fragColor = vec4(baseCol, 1.0);
            return;
          }
          vec3 col = baseCol * (0.82 + diff1 * 0.20 + diff2 * 0.10) + vec3(spec * 0.12 + rim * 0.10);
          fragColor = vec4(clamp(col, 0.0, 1.0), 1.0);
          return;
        }
        float hemi = 0.28 + 0.12 * N.y;
        vec3 col = vCol * (hemi + diff1 * 0.68 + diff2) + vec3(spec + rim);
        fragColor = vec4(pow(clamp(col, 0.0, 1.0), vec3(1.0 / 1.08)), 1.0);
      }`;

    const compile = (type, src) => {
      const sh = gl.createShader(type);
      gl.shaderSource(sh, src);
      gl.compileShader(sh);
      if (!gl.getShaderParameter(sh, gl.COMPILE_STATUS)) throw new Error(gl.getShaderInfoLog(sh));
      return sh;
    };
    const prog = gl.createProgram();
    gl.attachShader(prog, compile(gl.VERTEX_SHADER, vsSrc));
    gl.attachShader(prog, compile(gl.FRAGMENT_SHADER, fsSrc));
    gl.linkProgram(prog);

    const uProj = gl.getUniformLocation(prog, 'uProj');
    const uView = gl.getUniformLocation(prog, 'uView');
    const uEye = gl.getUniformLocation(prog, 'uEye');
    const uWire = gl.getUniformLocation(prog, 'uWire');
    const uUseTex = gl.getUniformLocation(prog, 'uUseTex');
    const uUnlit = gl.getUniformLocation(prog, 'uUnlit');
    const uTex = gl.getUniformLocation(prog, 'uTex');

    let vao = null, wireIbo = null, wireCount = 0, indexCount = 0;
    let gridVao = null, gridCount = 0;
    let glTex = null, hasTexture = false, showTexture = true, unlit = false;
    let yaw = 0.35, pitch = 0.12, dist = 2.65, panX = 0, panY = 0;
    let autoSpin = true, wireframe = false, raf = 0, active = false;

    function buildGrid(floorY) {
      const lines = [];
      const steps = 10, half = 1.2;
      for (let i = -steps; i <= steps; i++) {
        const t = (i / steps) * half;
        lines.push(-half, floorY, t, half, floorY, t);
        lines.push(t, floorY, -half, t, floorY, half);
      }
      gridCount = lines.length / 3;
      if (gridVao) gl.deleteVertexArray(gridVao);
      gridVao = gl.createVertexArray();
      gl.bindVertexArray(gridVao);
      const b = gl.createBuffer();
      gl.bindBuffer(gl.ARRAY_BUFFER, b);
      gl.bufferData(gl.ARRAY_BUFFER, new Float32Array(lines), gl.STATIC_DRAW);
      gl.enableVertexAttribArray(0);
      gl.vertexAttribPointer(0, 3, gl.FLOAT, false, 0, 0);
      gl.disableVertexAttribArray(1);
      gl.vertexAttrib3f(1, 0, 1, 0);
      gl.disableVertexAttribArray(2);
      gl.vertexAttrib3f(2, 0.35, 0.36, 0.4);
      gl.bindVertexArray(null);
    }

    function loadBuffer(arrayBuffer) {
      const mesh = parseGLB(arrayBuffer);
      if (vao) gl.deleteVertexArray(vao);
      vao = gl.createVertexArray();
      gl.bindVertexArray(vao);

      const mkBuf = (loc, data, size = 3) => {
        const b = gl.createBuffer();
        gl.bindBuffer(gl.ARRAY_BUFFER, b);
        gl.bufferData(gl.ARRAY_BUFFER, data, gl.STATIC_DRAW);
        gl.enableVertexAttribArray(loc);
        gl.vertexAttribPointer(loc, size, gl.FLOAT, false, 0, 0);
      };
      mkBuf(0, mesh.positions, 3);
      mkBuf(1, mesh.normals, 3);
      mkBuf(2, mesh.colors, 3);
      mkBuf(3, mesh.uvs, 2);

      if (glTex) { gl.deleteTexture(glTex); glTex = null; }
      hasTexture = false;
      showTexture = true;
      if (mesh.hasUV && mesh.textureBytes) {
        const blob = new Blob([mesh.textureBytes], { type: mesh.textureMime || 'image/png' });
        const uploadTex = source => {
          if (glTex) gl.deleteTexture(glTex);
          glTex = gl.createTexture();
          gl.bindTexture(gl.TEXTURE_2D, glTex);
          gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, false);
          gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, source);
          gl.generateMipmap(gl.TEXTURE_2D);
          gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR_MIPMAP_LINEAR);
          gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
          gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
          gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
          gl.bindTexture(gl.TEXTURE_2D, null);
          hasTexture = true;
        };
        if (typeof createImageBitmap === 'function') {
          createImageBitmap(blob).then(bmp => { uploadTex(bmp); bmp.close?.(); }).catch(() => {});
        } else {
          const url = URL.createObjectURL(blob);
          const img = new Image();
          img.onload = () => { uploadTex(img); URL.revokeObjectURL(url); };
          img.onerror = () => URL.revokeObjectURL(url);
          img.src = url;
        }
      }

      const ibo = gl.createBuffer();
      gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, ibo);
      gl.bufferData(gl.ELEMENT_ARRAY_BUFFER, mesh.indices, gl.STATIC_DRAW);
      indexCount = mesh.indices.length;

      // Wireframe edge indices
      const wIdx = new Uint32Array(mesh.indices.length * 2);
      for (let i = 0, j = 0; i < mesh.indices.length; i += 3, j += 6) {
        const a = mesh.indices[i], b = mesh.indices[i + 1], c = mesh.indices[i + 2];
        wIdx[j] = a; wIdx[j + 1] = b; wIdx[j + 2] = b; wIdx[j + 3] = c; wIdx[j + 4] = c; wIdx[j + 5] = a;
      }
      wireIbo = gl.createBuffer();
      gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, wireIbo);
      gl.bufferData(gl.ELEMENT_ARRAY_BUFFER, wIdx, gl.STATIC_DRAW);
      wireCount = wIdx.length;
      gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, ibo);
      vao._ibo = ibo;
      gl.bindVertexArray(null);

      buildGrid(mesh.floorY);
      resetCamera();
      start();
      return { vertices: mesh.vertexCount, faces: mesh.faceCount, hasTexture: Boolean(mesh.hasUV && mesh.textureBytes) };
    }

    function resetCamera() {
      yaw = 0.35; pitch = 0.12; dist = 2.65; panX = 0; panY = 0;
    }

    function drawFrame() {
      if (!active) return;
      raf = requestAnimationFrame(drawFrame);
      if (autoSpin) yaw += 0.006;

      const dpr = Math.min(window.devicePixelRatio || 1, 2);
      const w = Math.max(1, Math.floor(canvas.clientWidth * dpr));
      const h = Math.max(1, Math.floor(canvas.clientHeight * dpr));
      if (canvas.width !== w || canvas.height !== h) { canvas.width = w; canvas.height = h; }

      gl.viewport(0, 0, w, h);
      const dark = document.documentElement.dataset.theme === 'dark';
      if (dark) gl.clearColor(0.09, 0.09, 0.1, 1);
      else gl.clearColor(0.95, 0.95, 0.96, 1);
      gl.clear(gl.COLOR_BUFFER_BIT | gl.DEPTH_BUFFER_BIT);
      gl.enable(gl.DEPTH_TEST);

      if (!vao) return;
      const target = [panX, panY, 0];
      const eye = [
        target[0] + dist * Math.cos(pitch) * Math.sin(yaw),
        target[1] + dist * Math.sin(pitch),
        target[2] + dist * Math.cos(pitch) * Math.cos(yaw),
      ];
      const proj = mat4Perspective(Math.PI / 4.5, w / h, 0.05, 50);
      const view = mat4LookAt(eye, target, [0, 1, 0]);

      gl.useProgram(prog);
      gl.uniformMatrix4fv(uProj, false, proj);
      gl.uniformMatrix4fv(uView, false, view);
      gl.uniform3fv(uEye, eye);

      if (gridVao) {
        gl.uniform1f(uWire, 0);
        gl.uniform1f(uUseTex, 0);
        gl.bindVertexArray(gridVao);
        gl.drawArrays(gl.LINES, 0, gridCount);
      }

      gl.bindVertexArray(vao);
      if (wireframe) {
        gl.uniform1f(uWire, 1);
        gl.uniform1f(uUseTex, 0);
        gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, wireIbo);
        gl.drawElements(gl.LINES, wireCount, gl.UNSIGNED_INT, 0);
      } else {
        gl.uniform1f(uWire, 0);
        if (hasTexture && showTexture && glTex) {
          gl.activeTexture(gl.TEXTURE0);
          gl.bindTexture(gl.TEXTURE_2D, glTex);
          gl.uniform1i(uTex, 0);
          gl.uniform1f(uUseTex, 1);
          gl.uniform1f(uUnlit, unlit ? 1 : 0);
        } else {
          gl.uniform1f(uUseTex, 0);
          gl.uniform1f(uUnlit, 0);
        }
        gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, vao._ibo);
        gl.drawElements(gl.TRIANGLES, indexCount, gl.UNSIGNED_INT, 0);
      }
      gl.bindVertexArray(null);
    }

    function start() {
      if (active) return;
      active = true;
      raf = requestAnimationFrame(drawFrame);
    }
    function stop() {
      active = false;
      cancelAnimationFrame(raf);
    }

    // Pointer orbit / pan / wheel zoom
    let drag = null;
    canvas.addEventListener('pointerdown', e => {
      canvas.setPointerCapture(e.pointerId);
      autoSpin = false;
      drag = { x: e.clientX, y: e.clientY, pan: e.button === 2 || e.shiftKey };
    });
    canvas.addEventListener('pointermove', e => {
      if (!drag) return;
      const dx = e.clientX - drag.x, dy = e.clientY - drag.y;
      drag.x = e.clientX; drag.y = e.clientY;
      if (drag.pan) {
        panX -= dx * 0.003 * dist;
        panY += dy * 0.003 * dist;
      } else {
        yaw -= dx * 0.008;
        pitch = Math.max(-1.45, Math.min(1.45, pitch + dy * 0.008));
      }
    });
    const endDrag = () => { drag = null; };
    canvas.addEventListener('pointerup', endDrag);
    canvas.addEventListener('pointercancel', endDrag);
    canvas.addEventListener('contextmenu', e => e.preventDefault());
    canvas.addEventListener('wheel', e => {
      e.preventDefault();
      dist = Math.max(0.7, Math.min(8.0, dist * (1 + Math.sign(e.deltaY) * 0.09)));
    }, { passive: false });

    return {
      loadBuffer,
      resetCamera,
      start,
      stop,
      toggleSpin() { autoSpin = !autoSpin; return autoSpin; },
      toggleWire() { wireframe = !wireframe; return wireframe; },
      toggleTexture() { showTexture = !showTexture; return showTexture; },
      toggleUnlit() { unlit = !unlit; return unlit; },
      get spinning() { return autoSpin; },
      get wired() { return wireframe; },
      get textured() { return showTexture; },
      get unlit() { return unlit; },
      get hasTexture() { return hasTexture; },
    };
  }

  return { create, parseGLB };
})();

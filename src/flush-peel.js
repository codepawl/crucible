import { resumeGlass } from './flush-glass-work-gl.js';
import { solidLayerBound } from './primitive-depth.js';
import { dualPeel, DUAL_SEARCH } from './flush-dual.js';
import { drawSheets, sheetOrder } from './flush-sheet-order.js';
import { fitsLayerWork, layerBudget } from './flush-budget.js';

// Each pass finds the farthest remaining surface per pixel. Replay all fragments at that
// depth in stable scene order into the real target. Its opaque depth and MSAA stay intact.
const PEEL = `
uniform highp sampler2D previousLayer;
uniform highp sampler2D replayLayer;
uniform highp int layerPass;
uniform highp int tieSteps;
uniform highp int nearerSign;
highp int layerKey(highp sampler2D image) {
  highp ivec2 pixel = ivec2(gl_FragCoord.xy);
  pixel.y %= textureSize(image, 0).y;
  highp vec4 packedDepth = texelFetch(image, pixel, 0);
  highp uvec4 bytes = uvec4(round(packedDepth * 255.0));
  return int(bytes.x | (bytes.y << 8u) | (bytes.z << 16u) | (bytes.w << 24u));
}
void main() {
  highp int key = floatBitsToInt(gl_FragCoord.z) + 1;
  ${DUAL_SEARCH}
  // A multisample replay can round a centre depth differently from the single-sample search.
  // Exclude the preceding tie group as well so an edge fragment never contributes twice.
  if (layerPass >= 2 && layerPass != 5) {
    highp int previous = layerKey(previousLayer);
    if (previous == 0 || (key - previous) * nearerSign <= tieSteps) discard;
  }
  if (layerPass == 3 || layerPass == 5) {
    highp int current = layerKey(replayLayer);
    if (current == 0 || abs(key - current) > tieSteps) discard;
  }
  shadeSurface();
  if (layerPass == 1 || layerPass == 2) {
    highp uint bits = uint(key);
    outputColor = vec4(uvec4(bits, bits >> 8u, bits >> 16u, bits >> 24u) & 255u) / 255.0;
  }
}`;

export function layerShader(fragment) {
  return fragment.replace('void main() {', 'void shadeSurface() {') + PEEL;
}

export function startDepthProgram(renderer, vertex, fragment) {
  if (renderer.benchmark) return null;
  const source = layerShader(fragment);
  // A split draw starts gl_InstanceID at zero again. Keep a custom crowd shader on its
  // original palette entry when a per-instance contact forces that draw to split.
  if (renderer.shaderFeatures.has('crowd') && vertex.includes('gl_InstanceID')) {
    vertex = vertex.replace('precision highp float;', 'precision highp float;\nuniform highp int crowdBase;')
      .replace(/\bgl_InstanceID\b/g, '(gl_InstanceID + crowdBase)');
  }
  const started = renderer.backend.startProgram(vertex, source);
  if (renderer.hasSkins || renderer.hasMorphs) {
    const gl = renderer.context;
    gl.transformFeedbackVaryings(started.program, ['worldPosition'], gl.INTERLEAVED_ATTRIBS);
    gl.linkProgram(started.program);
  }
  return started;
}

// Capture with the linked colour vertex shader, including morphs, wind and all instance attributes.
// The search and this draw must see the same pose. A previous frame's asynchronous result would
// be incorrect on a seek, so read only batches that have no matching CPU sampler.
export function capturePositions(renderer, batch) {
  const gl = renderer.context;
  const vertices = batch.parts[0].geometry.positions.length / 3;
  const data = new Float32Array(vertices * 3 * batch.instanceCount);
  const buffer = gl.createBuffer();
  const previous = renderer.frameDraws;
  const target = gl.TRANSFORM_FEEDBACK_BUFFER;
  try {
    gl.bindBuffer(target, buffer);
    gl.bufferData(target, data.byteLength, gl.STREAM_READ);
    renderer.frameDraws = new Map([[batch.parts, () => {
      gl.bindVertexArray(batch.vertexArray);
      gl.bindBufferBase(target, 0, buffer);
      gl.enable(gl.RASTERIZER_DISCARD);
      gl.beginTransformFeedback(gl.POINTS);
      gl.drawArraysInstanced(gl.POINTS, 0, vertices, batch.instanceCount);
      gl.endTransformFeedback();
      gl.disable(gl.RASTERIZER_DISCARD);
      gl.bindBufferBase(target, 0, null);
      gl.bindBuffer(target, buffer);
      gl.getBufferSubData(target, 0, data);
    }]]);
    renderer.drawAlphaBatch(batch, true);
    if (gl.getError() !== gl.NO_ERROR || !data.every(Number.isFinite)) throw new Error('Could not capture finite vertex positions. Provide a crowd sampler or use offset.');
    return data;
  } finally {
    renderer.frameDraws = previous;
    gl.disable(gl.RASTERIZER_DISCARD);
    gl.bindBufferBase(target, 0, null);
    gl.deleteBuffer(buffer);
    gl.bindVertexArray(null);
    renderer.applyDepthRank(0);
  }
}

function layerTexture(gl, width, height) {
  const texture = gl.createTexture();
  gl.bindTexture(gl.TEXTURE_2D, texture);
  gl.texStorage2D(gl.TEXTURE_2D, 1, gl.RGBA8, width, height);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.NEAREST);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.NEAREST);
  return texture;
}

// Hold at most one pair per renderer. Resizing, changing strip size or
// dropping the transparent pass releases the old storage.
function releaseLayers(renderer) {
  renderer.peelTargets?.dispose();
  renderer.peelTargets = null;
}

function layerTargets(renderer, width, rows, tree) {
  const gl = renderer.context;
  let targets = renderer.peelTargets;
  if (!targets || targets.width !== width || targets.rows !== rows || Boolean(targets.rays) !== Boolean(tree)) {
    releaseLayers(renderer);
    const frame = rows ? gl.createFramebuffer() : null;
    const depth = rows ? gl.createRenderbuffer() : null;
    const textures = rows ? [layerTexture(gl, width, rows), layerTexture(gl, width, rows)] : [];
    if (rows) {
      gl.bindFramebuffer(gl.FRAMEBUFFER, frame);
      gl.bindRenderbuffer(gl.RENDERBUFFER, depth);
      gl.renderbufferStorage(gl.RENDERBUFFER, gl.DEPTH_COMPONENT32F, width, rows);
      gl.framebufferRenderbuffer(gl.FRAMEBUFFER, gl.DEPTH_ATTACHMENT, gl.RENDERBUFFER, depth);
      renderer.renderTargets?.record('peelLayers', { width, height: rows, format: 'RGBA8', layers: 2 });
      renderer.renderTargets?.record('peelDepth', { width, height: rows, format: 'DEPTH_COMPONENT32F' });
    }
    const rays = tree ? gl.createTexture() : null;
    targets = { width, rows, frame, textures, rays, dispose() {
      renderer.renderTargets?.release('peelLayers', 'peelDepth');
      gl.deleteFramebuffer(frame);
      gl.deleteRenderbuffer(depth);
      for (const texture of textures) gl.deleteTexture(texture);
      if (rays) gl.deleteTexture(rays);
      targets.wave?.targets.forEach(target => target.dispose());
      if (targets.waveProgram) gl.deleteProgram(targets.waveProgram);
    } };
    renderer.peelTargets = targets;
  }
  if (tree) {
    gl.bindTexture(gl.TEXTURE_2D, targets.rays);
    // Indirect light samples advance in place even while the tree is static.
    if (targets.tree !== tree || targets.samples !== tree[8]) {
      gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA32F, 1024, tree.length / 4096, 0, gl.RGBA, gl.FLOAT, tree);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.NEAREST);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.NEAREST);
      targets.tree = tree;
      targets.samples = tree[8];
    }
  }
  return targets;
}

export function peelLayers(renderer, batches, lights, accurate, incomplete) {
  const glass = renderer.frameDraws.glass;
  const additive = lights.filter(batch => !batch.throughGlass);
  if (!batches.length && !glass && !additive.length) {
    releaseLayers(renderer);
    return true;
  }
  const gl = renderer.context;
  const { width, height } = renderer.canvas;
  const pixels = width * height;
  const uniform = name => gl.getUniformLocation(renderer.program, name);
  const phase = uniform('layerPass');
  const tree = glass && renderer.frameDraws.rayTree;
  const surfaces = [...batches, ...additive, ...(glass?.batches ?? [])];
  const triangles = surfaces.reduce((sum, batch) => sum + batch.indexCount / 3 * batch.instanceCount, 0);
  // With one front face per ray, replaying a single-sample key on MSAA
  // would only reject covered samples along triangle boundaries.
  const volumes = glass?.rayExits && tree?.[11] > 0 && !batches.length && !additive.length &&
    surfaces.reduce((sum, batch) => sum + batch.instanceCount, 0) === tree[7];
  const direct = volumes || glass?.rayExits && tree?.[15] > 0 && surfaces.length === 1 && solidLayerBound(surfaces, triangles) === 1;
  const required = (renderer.memoryPlan?.estimatedBytes ?? 0) + (direct ? 0 : pixels * 12) + (tree?.byteLength ?? 0);
  const draws = surfaces.length;
  const budget = layerBudget(false, triangles, pixels * (renderer.samples || 1), triangles, draws);
  if (!glass && (triangles > budget || triangles > 512 || required > renderer.memoryBudgetMiB * 1048576)) {
    const ordered = sheetOrder(renderer, surfaces);
    if (ordered) {
      releaseLayers(renderer);
      drawSheets(renderer, ordered);
      renderer.depthReport.layers = { bound: triangles, limit: triangles, block: 0, ordered: ordered.length };
      const bypass = lights.filter(batch => batch.throughGlass);
      lights.length = 0;
      for (const batch of bypass) lights.push(batch);
      return true;
    }
  }
  const overBudget = required > renderer.memoryBudgetMiB * 1048576 && !renderer.growAutomaticBudgetTo(required);
  const available = overBudget ? renderer.memoryBudgetMiB * 1048576 - (renderer.memoryPlan?.estimatedBytes ?? 0) : Infinity;
  const rows = direct ? (overBudget ? 0 : height) : Math.min(height, Math.floor(Math.min(available - (tree?.byteLength ?? 0), 256 * 1048576) / (width * 12)));
  const striped = rows < height;
  let reuseBackground = false;
  if (!phase || rows < 1) {
    releaseLayers(renderer);
    incomplete('transparent layer storage');
    if (glass) drawGlass(0, false);
    return false;
  }
  const unit = gl.getParameter(gl.MAX_COMBINED_TEXTURE_IMAGE_UNITS) - 1;
  const active = gl.getParameter(gl.ACTIVE_TEXTURE);
  gl.activeTexture(gl.TEXTURE0 + unit);
  const saved = gl.getParameter(gl.TEXTURE_BINDING_2D);
  gl.activeTexture(gl.TEXTURE0 + unit - 1);
  const savedReplay = gl.getParameter(gl.TEXTURE_BINDING_2D);
  gl.activeTexture(gl.TEXTURE0 + unit - 2);
  const savedRays = gl.getParameter(gl.TEXTURE_BINDING_2D);
  gl.activeTexture(gl.TEXTURE0 + unit - 3);
  const savedWave = gl.getParameter(gl.TEXTURE_BINDING_2D_ARRAY);
  gl.activeTexture(gl.TEXTURE0 + unit - 2);
  let work;
  const destination = gl.getParameter(gl.DRAW_FRAMEBUFFER_BINDING);
  const depthFunc = gl.getParameter(gl.DEPTH_FUNC);
  const reversed = depthFunc === gl.GREATER;
  const dither = gl.isEnabled(gl.DITHER);
  const previousRenderbuffer = gl.getParameter(gl.RENDERBUFFER_BINDING);
  const { frame, textures } = layerTargets(renderer, width, direct ? 0 : rows, tree);
  if (!tree) gl.bindTexture(gl.TEXTURE_2D, savedRays);
  gl.activeTexture(gl.TEXTURE0 + unit);
  const viewport = striped && gl.getParameter(gl.VIEWPORT);
  const scissor = striped && gl.getParameter(gl.SCISSOR_BOX);
  const scissored = striped && gl.isEnabled(gl.SCISSOR_TEST);
  const empty = new Float32Array(4);
  const far = new Float32Array([reversed ? 1 : 0]);
  const bound = direct ? 1 : solidLayerBound(surfaces, triangles);
  const limit = accurate ? bound : Math.min(budget, bound);
  // A synchronous readback at layer zero only pays off if there are
  // enough later passes to skip. A proven short stack needs no probe.
  const readback = accurate && (limit > 8 || !fitsLayerWork(limit, triangles, draws)) ? new Uint8Array(width * rows * 4) : null;
  renderer.depthReport.layers = { bound, limit, block: 1, rows };
  if (glass?.rayExits) renderer.depthReport.layers.rayExits = true;
  // throughGlass lights deliberately bypass attenuation and remain in the final light pass.
  let kept = 0;
  for (const batch of lights) if (batch.throughGlass) lights[kept++] = batch;
  lights.length = kept;
  function drawGlass(step, useTree = true) {
    const location = name => gl.getUniformLocation(renderer.liquidProgram, name);
    gl.useProgram(renderer.liquidProgram);
    if (tree?.volumeInfo?.queue) {
      gl.uniform1i(location('glassQueue'), unit - 3);
      gl.uniform4iv(location('workRegion'), work ? new Int32Array(work.uniforms.subarray(20, 24)) : new Int32Array(4));
    }
    if (useTree) {
      gl.uniform1i(location('rayTree'), unit - 2);
      gl.uniform1i(location('previousLayer'), unit);
      gl.uniform1i(location('replayLayer'), unit - 1);
      gl.uniform1i(location('nearerSign'), reversed ? 1 : -1);
      gl.uniform1i(location('tieSteps'), renderer.samples > 1 ? 2 : 0);
      gl.uniform1i(location('layerPass'), step);
    }
    const search = step === 1 || step === 2;
    gl.disable(gl.BLEND);
    try {
      // Resolve the whole colour image once before a refracting layer.
      const refresh = step && striped && !search && !reuseBackground;
      if (refresh) {
        gl.disable(gl.SCISSOR_TEST);
        // Keep the scissor active for the actual front-face draw.
        try {
          glass.refresh();
        } finally {
          gl.enable(gl.SCISSOR_TEST);
        }
      }
      glass.draw(search, reuseBackground || refresh, useTree, direct && useTree);
      if (!search && striped) reuseBackground = true;
    } finally {
      gl.uniform1i(location('layerPass'), 0);
      gl.uniform1i(location('previousLayer'), 1);
      gl.uniform1i(location('replayLayer'), 1);
      gl.useProgram(renderer.program);
      renderer.backend.bindTextureUnit(0, renderer.shadowTexture);
      if (!search) gl.enable(gl.BLEND);
    }
  }
  function draw(step) {
    const search = step === 1 || step === 2 || step === 6 || step === 7;
    if (glass) drawGlass(step);
    gl.uniform1i(phase, step);
    if (!search) renderer.backend.setRenderState({ blendMode: 'premultiplied' });
    if (step === 4) renderer.drawBlendedInOrder(batches);
    else for (const batch of batches) renderer.drawAlphaBatch(batch, true);
    if (!search && additive.length) renderer.backend.setRenderState({ blendMode: 'srcAlphaOne' });
    for (const batch of additive) renderer.drawAlphaBatch(batch, true);
  }
  function composite() {
    gl.bindFramebuffer(gl.FRAMEBUFFER, destination);
    gl.depthFunc(depthFunc);
    gl.depthMask(false);
    gl.enable(gl.BLEND);
    if (dither) gl.enable(gl.DITHER);
  }
  function peelStrip(y, round) {
    const count = Math.min(rows, height - y);
    for (let layer = 0; layer < (round == null ? limit : round + 1); layer++) {
      if (striped) {
        gl.disable(gl.SCISSOR_TEST);
        gl.viewport(0, -y, width, height);
      }
      gl.bindFramebuffer(gl.FRAMEBUFFER, frame);
      gl.activeTexture(gl.TEXTURE0 + unit - 1);
      gl.bindTexture(gl.TEXTURE_2D, null);
      gl.activeTexture(gl.TEXTURE0 + unit);
      gl.bindTexture(gl.TEXTURE_2D, textures[1 - layer % 2]);
      gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, textures[layer % 2], 0);
      if (gl.checkFramebufferStatus(gl.FRAMEBUFFER) !== gl.FRAMEBUFFER_COMPLETE) throw new Error('Cannot allocate transparency layers. Reduce the output resolution.');
      gl.disable(gl.BLEND);
      gl.disable(gl.DITHER);
      gl.depthMask(true);
      gl.depthFunc(reversed ? gl.LEQUAL : gl.GEQUAL);
      gl.clearBufferfv(gl.COLOR, 0, empty);
      gl.clearBufferfv(gl.DEPTH, 0, far);
      draw(layer ? 2 : 1);
      if (readback && layer % 8 === 0) {
        gl.readPixels(0, 0, width, count, gl.RGBA, gl.UNSIGNED_BYTE, readback);
        if (gl.getError() !== gl.NO_ERROR) throw new Error('Cannot read a transparency layer. Reduce resolution or select realtime.');
        if (!new Uint32Array(readback.buffer, 0, width * count).some(Boolean)) return;
        if (!fitsLayerWork(layer + 1, triangles, draws)) incomplete('transparent layer work budget');
      }
      if (round != null && layer !== round) continue;
      if (striped) {
        gl.viewport(...viewport);
        gl.enable(gl.SCISSOR_TEST);
        gl.scissor(0, y, width, count);
      }
      composite();
      gl.activeTexture(gl.TEXTURE0 + unit - 1);
      gl.bindTexture(gl.TEXTURE_2D, textures[layer % 2]);
      draw(layer ? 3 : 5);
    }
    if (limit < bound && (round == null || round + 1 === limit)) {
      // Realtime retains all remaining fragments using the normal sorted blend.
      if (y === 0) incomplete('transparent layer limit');
      gl.activeTexture(gl.TEXTURE0 + unit);
      gl.bindTexture(gl.TEXTURE_2D, textures[(limit - 1) % 2]);
      draw(4);
    }
  }
  try {
    if (direct) {
      renderer.depthReport.layers.block = 0;
      renderer.depthReport.layers.ordered = 1;
      composite();
      if (volumes) {
        work = resumeGlass(renderer, tree, unit, (renderer.memoryBudgetMiB ?? Infinity) * 1048576 - required);
        const { eye, ...volumeInfo } = tree.volumeInfo;
        renderer.depthReport.layers.volumeInfo = volumeInfo;
        renderer.depthReport.layers.volumePasses = work?.passes ?? 0;
        renderer.depthReport.layers.volumeSteps = tree[tree[11] * 4 + 3];
        gl.depthMask(true);
      }
      drawGlass(0);
      return true;
    }
    gl.bindFramebuffer(gl.FRAMEBUFFER, frame);
    gl.uniform1i(uniform('previousLayer'), unit);
    gl.uniform1i(uniform('nearerSign'), reversed ? 1 : -1);
    gl.uniform1i(uniform('tieSteps'), renderer.samples > 1 ? 2 : 0);
    gl.uniform1i(uniform('replayLayer'), unit - 1);
    const dualBytes = Math.ceil(limit / 2) * pixels * 8;
    const spare = (renderer.memoryBudgetMiB ?? Infinity) * 1048576 - required;
    if (!glass && !striped && limit === bound && limit >= 48 && limit <= 256 &&
        dualBytes <= Math.min(spare, 64 * 1048576) && gl.getExtension('EXT_color_buffer_float') && gl.getExtension('EXT_float_blend')) {
      renderer.depthReport.layers.dual = true;
      dualPeel(gl, width, height, limit, unit, draw, composite);
      return true;
    }
    if (striped && glass) {
      const work = limit * (limit + 1) / 2 * Math.ceil(height / rows);
      if (!fitsLayerWork(work, triangles, draws)) throw new RangeError('Glass strips exceed the frame work budget. Reduce overlapping layers.');
      for (let round = 0; round < limit; round++) {
        reuseBackground = false;
        for (let y = 0; y < height; y += rows) peelStrip(y, round);
      }
    } else {
      for (let y = 0; y < height; y += rows) peelStrip(y);
    }
    return true;
  } finally {
    if (striped) {
      gl.viewport(...viewport);
      gl.scissor(...scissor);
      if (!scissored) gl.disable(gl.SCISSOR_TEST);
    }
    composite();
    gl.uniform1i(phase, 0);
    gl.uniform1i(uniform('previousLayer'), 1);
    gl.uniform1i(uniform('replayLayer'), 1);
    gl.activeTexture(gl.TEXTURE0 + unit - 1);
    gl.bindTexture(gl.TEXTURE_2D, savedReplay);
    gl.activeTexture(gl.TEXTURE0 + unit);
    gl.bindTexture(gl.TEXTURE_2D, saved);
    gl.activeTexture(gl.TEXTURE0 + unit - 2);
    gl.bindTexture(gl.TEXTURE_2D, savedRays);
    gl.activeTexture(gl.TEXTURE0 + unit - 3);
    gl.bindTexture(gl.TEXTURE_2D_ARRAY, savedWave);
    gl.activeTexture(active);
    gl.bindRenderbuffer(gl.RENDERBUFFER, previousRenderbuffer);
  }
}

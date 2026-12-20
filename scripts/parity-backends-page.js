// The browser half of `npm run parity:backends` (#4359): builds one recipe into Glaze parts and draws it with the WebGL2
// renderer and, when the support check allows, with the WebGPU Glaze renderer. Vite serves this file to the headless Chrome
// that scripts/parity-backends.mjs starts; the page calls `window.parityRender` once per scene and backend.
import { mat4 } from 'gl-matrix';
import { createAgentScene, loadAllAgentSceneModules } from '../src/agent-scene.js';
import { agentSceneModule } from '../src/agent-scene-modules.js';
import { fitAgentShadow, resolveAgentShadow } from '../src/agent-look.js';
import { agentLitEnvironment } from '../src/agent-lit-environment.js';
import { agentGroundPlacement, createAgentGround } from '../src/agent-ground.js';
import { clayPartsFor } from '../src/clay-look.js';
import { installCameraEffects, effectsWithFStop } from '../src/camera-effects.js';
import { effectsNeedingDepth } from '../src/file-scene-depth.js';
import { createGlazeRenderer } from '../src/glaze-webgpu.js';
import { markLiveGeometry } from '../src/live-geometry.js';
import { updatePartVertices } from '../src/update-part-vertices.js';
import { geometryWithSurfaceMasks, normalizeMaterialWear } from '../src/material-wear.js';
import { box } from '../src/geometry.js';
import { geometryBoundingSphere } from '../src/render-culling.js';
import { supportsWebGpuGlazeFrame, supportsWebGpuGlazeScene } from '../src/glaze-webgpu-support.js';
import { loadViewTransformForRendererOptions } from '../src/view-transform-loading.js';
import { registerCatalogEnvironment, registerCatalogLook } from '../src/look-catalog.js';
import { parseRadianceHdr } from '../src/hdri.js';
import { parseCube } from '../src/view-transform.js';
import { installRenderPasses } from '../src/render-passes.js';
import { installObjectMotionBlur, packObjectMotion, sampleWorldMatrices } from '../src/object-motion-blur.js';
import { withWireframe } from '../src/wireframe-pass.js';
import { applyWaterReflection, attachWaterReflection, attachWetMirror, wetMirrorSurface } from '../src/water-reflection.js';
import { registerPuddleMask } from '../src/wetness-puddles.js';
import '../src/linear-output-shader.js';
import '../src/hair-shader.js';
import { createFloatOutput, readFloatPixels } from '../src/float-output.js';
import { paintFrameOverlay } from '../src/frame-overlay.js';
import { drawOverlayCanvas } from './frame-compositor.js';
import { applyParityTextures } from './parity-backends-textures.js';

const SAMPLES = 4;

// The HDRI and .cube files a recipe names, as { kind: 'environment', base64 } or { kind: 'look', text } by name: the page has no file access.
function registerLookData(lookData) {
  for (const [reference, entry] of Object.entries(lookData)) {
    if (entry.kind === 'environment') registerCatalogEnvironment(reference, parseRadianceHdr(Uint8Array.from(atob(entry.base64), character => character.charCodeAt(0))));
    else registerCatalogLook(reference, parseCube(entry.text));
  }
}

function buildScene(recipe, time) {
  const scene = createAgentScene(recipe);
  if (time > 0) scene.sampleMotion(time);
  scene.settleFlush?.();
  scene.settleBake?.();
  return scene;
}

function rendererOptionsFor(scene, parts, placement) {
  const hasBlendedWater = parts.some(part => part.material.tag === 'water' && part.material.alphaMode === 'blend');
  const cascadeCount = agentSceneModule('cascades').effectiveShadowCascades(scene.environment, fitAgentShadow(scene.shadow, scene.parts));
  return {
    ground: placement ? createAgentGround(placement) : false,
    hdr: true,
    compactColor: !hasBlendedWater,
    world: scene.environment.world,
    environment: agentLitEnvironment(parts, scene.environment, Boolean(placement)),
    shadowBounds: resolveAgentShadow(fitAgentShadow(scene.shadow, scene.parts), scene.environment.lightDirection),
    ...(cascadeCount > 0 ? { shadowCascades: agentSceneModule('cascades').createCascadedShadows({ count: cascadeCount }) } : {}),
    samples: SAMPLES,
    pixelRatio: 1,
    viewTransform: scene.environment.viewTransform,
  };
}

// The renderers read the exposure from `frame.exposure`; `effects.exposure` is only the recipe's record of it, and the support check counts it as a post effect.
function frameFor(scene, options, time) {
  const { exposure, ...effects } = scene.effects;
  // A camera with an f-stop turns the lens blur on through effects, as the MCP preview does; neither renderer reads fStop off the frame.
  return { ...scene.camera, environment: options.environment, effects: effectsWithFStop(effects, scene.camera), exposure, time, lines: scene.environment.lines };
}

// WebGL2 draws depth of field in an optional stage that reads the scene depth, and skips ambient occlusion without a depth target:
// the MCP preview builds its WebGL2 renderer with depth and the stages for every frame, so a frame that reads the depth does here.
function createWebGl2Renderer(canvas, parts, options, frame, needsObjectMotion) {
  if (effectsNeedingDepth(frame.effects).length === 0 && !needsObjectMotion) return createGlazeRenderer(canvas, parts, { ...options, backend: 'webgl2' });
  return createGlazeRenderer(canvas, parts, { ...options, backend: 'webgl2', depth: true }).then(installCameraEffects);
}

function parityAuxTexture() {
  const surface = document.createElement('canvas');
  surface.width = 64;
  surface.height = 64;
  const context = surface.getContext('2d');
  for (let row = 0; row < 4; row++) {
    for (let column = 0; column < 4; column++) {
      context.fillStyle = (row + column) % 2 === 0 ? 'rgb(240 110 48)' : 'rgb(64 220 190)';
      context.fillRect(column * 16, row * 16, 16, 16);
    }
  }
  return { image: surface, colorSpace: 'linear', minFilter: 9729, magFilter: 9729 };
}

function shiftedPreviousMatrices(parts, { names, offset }) {
  const nameSet = new Set(names);
  const previous = sampleWorldMatrices(parts);
  for (const part of parts) {
    if (!nameSet.has(part.name)) continue;
    const moved = mat4.clone(part.matrix);
    moved[12] += offset[0];
    moved[13] += offset[1];
    moved[14] += offset[2];
    previous.set(part, moved);
  }
  return previous;
}

// A scene's `patch` sets what a recipe cannot: renderer options (`rendererOptions`) and part fields (`partFields`, a list of
// { names, fields, materialFields }, the last merged into a copy of each part's material). The fields object is shared by the parts it names, so a clipPlanes array given there is one array for
// all of them, which is what the batching by array needs, and both backends get the same.
function applyParityPatch(parts, patch) {
  const fieldsByName = new Map();
  for (const { names, fields = {}, materialFields } of patch.partFields ?? []) {
    for (const name of names) fieldsByName.set(name, { ...fields, materialFields });
  }
  return parts.map(part => (fieldsByName.has(part.name) ? withPatchedFields(part, fieldsByName.get(part.name)) : part));
}

// The eight corners of a box (bit 0 is x, bit 1 is y, bit 2 is z) and two outward triangles for each of its six faces.
const BOX_TRIANGLES = new Uint32Array([1, 3, 7, 1, 7, 5, 0, 4, 6, 0, 6, 2, 2, 6, 7, 2, 7, 3, 0, 1, 5, 0, 5, 4, 4, 5, 7, 4, 7, 6, 0, 2, 3, 0, 3, 1]);

// The coarse shadow level of `shadowLodsBox`: the bounding box of the part's own geometry. Geometry cannot cross from the harness as JSON.
function boundingBoxGeometry(geometry) {
  const { minimum, maximum } = geometryBoundingSphere(geometry);
  const positions = new Float32Array(24);
  for (let corner = 0; corner < 8; corner++) {
    for (let axis = 0; axis < 3; axis++) positions[corner * 3 + axis] = (corner >> axis) & 1 ? maximum[axis] : minimum[axis];
  }
  return { positions, normals: new Float32Array(24), uvs: new Float32Array(16), indices: BOX_TRIANGLES };
}

// Procedural 8x8 hemi-octahedral impostor atlas (colour + normal) so parity checks 4-cell bilinear view blending and shadow cutout.
function buildImpostorAtlas(frames = 8, cellSize = 16) {
  const size = frames * cellSize;
  const colorCanvas = document.createElement('canvas');
  colorCanvas.width = size;
  colorCanvas.height = size;
  const colorCtx = colorCanvas.getContext('2d');
  const normalCanvas = document.createElement('canvas');
  normalCanvas.width = size;
  normalCanvas.height = size;
  const normalCtx = normalCanvas.getContext('2d');
  const colorImage = colorCtx.createImageData(size, size);
  const normalImage = normalCtx.createImageData(size, size);
  for (let cellY = 0; cellY < frames; cellY++) {
    for (let cellX = 0; cellX < frames; cellX++) {
      const redTint = 65 + Math.round((cellX / (frames - 1)) * 75);
      const greenTint = 130 + Math.round((cellY / (frames - 1)) * 65);
      for (let localY = 0; localY < cellSize; localY++) {
        for (let localX = 0; localX < cellSize; localX++) {
          const offsetX = ((localX + 0.5) / cellSize) * 2 - 1;
          const offsetY = 1 - ((localY + 0.5) / cellSize) * 2;
          const distSquared = offsetX * offsetX + offsetY * offsetY;
          const pixel = ((cellY * cellSize + localY) * size + (cellX * cellSize + localX)) * 4;
          const alpha = distSquared < 0.72 ? 255 : (distSquared < 0.88 ? Math.round((0.88 - distSquared) / 0.16 * 255) : 0);
          colorImage.data[pixel] = redTint;
          colorImage.data[pixel + 1] = greenTint;
          colorImage.data[pixel + 2] = 48;
          colorImage.data[pixel + 3] = alpha;
          const normalZ = Math.sqrt(Math.max(0.05, 1 - Math.min(distSquared, 0.95)));
          normalImage.data[pixel] = Math.round((offsetX * 0.5 + 0.5) * 255);
          normalImage.data[pixel + 1] = Math.round((offsetY * 0.5 + 0.5) * 255);
          normalImage.data[pixel + 2] = Math.round((normalZ * 0.5 + 0.5) * 255);
          normalImage.data[pixel + 3] = 255;
        }
      }
    }
  }
  colorCtx.putImageData(colorImage, 0, 0);
  normalCtx.putImageData(normalImage, 0, 0);
  return {
    map: { image: colorCanvas, colorSpace: 'srgb', wrapS: 33071, wrapT: 33071 },
    normalMap: { image: normalCanvas, colorSpace: 'linear', wrapS: 33071, wrapT: 33071 },
  };
}

let cachedImpostorAtlas = null;

function impostorQuadGeometry(radius, centerHeight) {
  return {
    positions: new Float32Array([
      -radius, centerHeight + radius, 0,
      radius, centerHeight + radius, 0,
      -radius, centerHeight - radius, 0,
      radius, centerHeight - radius, 0,
    ]),
    normals: new Float32Array([0, 0, 1, 0, 0, 1, 0, 0, 1, 0, 0, 1]),
    uvs: new Float32Array([0, 0, 1, 0, 0, 1, 1, 1]),
    indices: new Uint32Array([0, 2, 1, 1, 2, 3]),
  };
}

// `shadowLodsBox: error` gives the part shadow levels: its own geometry, then its bounding box with that error.
function withPatchedFields(part, { shadowLodsBox, lodsBox, denseMesh, vertexOpacityRamp, colorAlphaRamp, vertexColorRamp, skyVisibilityRamp, stripUvs, impostorCard, liveGeometry, materialFields, ...fields }) {
  if (denseMesh) {
    // Degenerate triangles raise the density above one triangle per pixel without changing the reference picture.
    const indices = new Uint32Array(part.geometry.indices.length + 960 * 540 * 3);
    indices.set(part.geometry.indices);
    fields.geometry = { ...part.geometry, indices };
  }
  if (vertexOpacityRamp || colorAlphaRamp || vertexColorRamp) {
    const geometry = fields.geometry ?? part.geometry;
    const count = Math.floor(geometry.positions.length / 3);
    const { minimum, maximum } = geometryBoundingSphere(geometry);
    const ramp = axis => Float32Array.from({ length: count }, (_, index) =>
      (geometry.positions[index * 3 + axis] - minimum[axis]) / Math.max(maximum[axis] - minimum[axis], 0.0001));
    const across = ramp(0);
    const height = ramp(1);
    const next = { ...geometry };
    if (vertexOpacityRamp) {
      next.vertexOpacity = Float32Array.from(across, value => 0.05 + 0.95 * value);
    }
    if (colorAlphaRamp) {
      const colors = new Float32Array(count * 3);
      for (let vertex = 0; vertex < count; vertex++) {
        colors[vertex * 3] = 0.25 + 0.75 * across[vertex];
        colors[vertex * 3 + 1] = 0.35 + 0.55 * height[vertex];
        colors[vertex * 3 + 2] = 0.9 - 0.65 * across[vertex];
      }
      next.colors = colors;
      next.colorAlpha = Float32Array.from(across, value => 0.05 + 0.95 * value);
      next.skyVisibility = Float32Array.from(height, value => 0.35 + 0.65 * value);
    }
    if (vertexColorRamp) {
      const colors = new Float32Array(count * 3);
      const depth = ramp(2);
      for (let vertex = 0; vertex < count; vertex++) {
        colors[vertex * 3] = 0.25 + 0.75 * across[vertex];
        colors[vertex * 3 + 1] = 0.5 + 0.5 * (1 - depth[vertex]);
        colors[vertex * 3 + 2] = 0.4 + 0.6 * depth[vertex];
      }
      next.colors = colors;
    }
    fields.geometry = next;
  }
  if (liveGeometry) {
    const base = fields.geometry ?? part.geometry;
    const cloned = {
      ...base,
      positions: new Float32Array(base.positions),
      normals: new Float32Array(base.normals),
      indices: new base.indices.constructor(base.indices),
    };
    markLiveGeometry(cloned);
    fields.geometry = cloned;
  }
  if (lodsBox !== undefined) {
    const coarse = box(0);
    const { minimum, maximum } = geometryBoundingSphere(part.geometry);
    for (let index = 0; index < coarse.positions.length; index++) {
      coarse.positions[index] = (coarse.positions[index] > 0 ? maximum : minimum)[index % 3];
    }
    fields.lods = [{ geometry: part.geometry, error: 0 }, { geometry: coarse, error: lodsBox }];
  }
  const shadowLods = shadowLodsBox === undefined ? {} : { shadowLods: [{ geometry: part.geometry, error: 0 }, { geometry: boundingBoxGeometry(part.geometry), error: shadowLodsBox }] };
  const material = materialFields === undefined ? {} : { material: { ...part.material, ...materialFields } };
  if (skyVisibilityRamp) {
    const geometry = fields.geometry ?? part.geometry;
    const count = Math.floor(geometry.positions.length / 3);
    const { minimum, maximum } = geometryBoundingSphere(geometry);
    const skyVisibility = Float32Array.from({ length: count }, (_, index) =>
      0.15 + 0.85 * ((geometry.positions[index * 3 + 1] - minimum[1]) / Math.max(maximum[1] - minimum[1], 0.0001)));
    fields.geometry = { ...geometry, skyVisibility };
  }
  if (stripUvs) {
    const geometry = fields.geometry ?? part.geometry;
    const { uvs: _dropped, ...withoutUvs } = geometry;
    fields.geometry = withoutUvs;
  }
  if (impostorCard) {
    fields.geometry = impostorQuadGeometry(impostorCard.radius, impostorCard.centerHeight);
    cachedImpostorAtlas ??= buildImpostorAtlas();
    material.material = { ...(material.material ?? part.material), ...cachedImpostorAtlas };
  }
  if (materialFields?.aovMap === 'checker') material.material.aovMap = parityAuxTexture();
  if (materialFields?.transmissionMap === 'checker') material.material.transmissionMap = parityAuxTexture();
  if (materialFields?.wear) {
    const geometry = fields.geometry ?? part.geometry;
    const wear = normalizeMaterialWear(materialFields.wear);
    const { minimum, maximum } = geometryBoundingSphere(geometry);
    const ramp = axis => Float32Array.from({ length: geometry.positions.length / 3 }, (_, index) =>
      (geometry.positions[index * 3 + axis] - minimum[axis]) / Math.max(maximum[axis] - minimum[axis], 0.0001));
    const vertexGroups = { edge: ramp(0), dust: ramp(2) };
    fields.geometry = geometryWithSurfaceMasks({ ...geometry, vertexGroups }, wear, part.name);
    material.material.wear = wear;
  }
  return { ...part, ...fields, ...shadowLods, ...material };
}

function canvasPng(source, width, height, transparent) {
  const copy = document.createElement('canvas');
  copy.width = width;
  copy.height = height;
  const context = copy.getContext('2d');
  context.drawImage(source, 0, 0);
  if (transparent) {
    // FLIP reads RGB only. A contrasting backing makes wrong coverage visible to the comparison.
    const pixels = context.getImageData(0, 0, width, height).data;
    let clear = 0;
    let partial = 0;
    for (let index = 3; index < pixels.length; index += 4) {
      if (pixels[index] === 0) clear++;
      else if (pixels[index] < 255) partial++;
    }
    if (!clear || !partial) throw new Error('Transparent reference needs both clear and partially covered pixels.');
    context.globalCompositeOperation = 'destination-over';
    context.fillStyle = 'rgb(196 216 240)';
    context.fillRect(0, 0, width, height);
  }
  return copy.toDataURL('image/png').split(',')[1];
}

function floatPixelsPng(pixels, width, height) {
  const copy = document.createElement('canvas');
  copy.width = width;
  copy.height = height;
  const context = copy.getContext('2d');
  const image = context.createImageData(width, height);
  for (let row = 0; row < height; row++) {
    const sourceRow = (height - 1 - row) * width * 4;
    const destinationRow = row * width * 4;
    for (let column = 0; column < width; column++) {
      const source = sourceRow + column * 4;
      const destination = destinationRow + column * 4;
      for (let channel = 0; channel < 3; channel++) {
        const radiance = Math.max(0, pixels[source + channel]);
        image.data[destination + channel] = Math.round((radiance / (1 + radiance)) * 255);
      }
      image.data[destination + 3] = 255;
    }
  }
  context.putImageData(image, 0, 0);
  return copy.toDataURL('image/png').split(',')[1];
}

function compositeParityOverlay(backend, renderer, canvas, overlay, fade, width, height) {
  const surface = document.createElement('canvas');
  surface.width = width;
  surface.height = height;
  const scratch = document.createElement('canvas');
  paintFrameOverlay(surface.getContext('2d'), overlay, { width, height, scratch });
  const options = { brightness: 1 - (fade ?? 0) };
  if (backend === 'webgpu') renderer.drawOverlayCanvas(surface, options);
  else drawOverlayCanvas(canvas, surface, options);
}

function applyLiveStep(renderer, parts, liveStep) {
  if (!liveStep) return;
  for (const name of liveStep.names ?? []) {
    const part = parts.find(candidate => candidate.name === name);
    if (!part) continue;
    const source = part.geometry.positions;
    const moved = new Float32Array(source.length);
    for (let index = 0; index < source.length; index += 3) {
      const x = source[index];
      const y = source[index + 1];
      const z = source[index + 2];
      moved[index] = x;
      moved[index + 1] = y + (liveStep.liftY ?? 0) + Math.sin(x * 4) * (liveStep.waveY ?? 0);
      moved[index + 2] = z + Math.cos(y * 3) * (liveStep.waveZ ?? 0);
    }
    updatePartVertices(renderer, part, moved, new Float32Array(part.geometry.normals));
  }
}

function parityPuddleMask() {
  const width = 64;
  const height = 64;
  const data = new Uint8ClampedArray(width * height * 4);
  for (let row = 0; row < height; row++) {
    for (let column = 0; column < width; column++) {
      const dx = (column / (width - 1)) - 0.5;
      const dy = (row / (height - 1)) - 0.5;
      const value = Math.max(0, Math.min(255, Math.round((1 - Math.hypot(dx * 1.4, dy * 1.4)) * 255)));
      const offset = (row * width + column) * 4;
      data[offset] = value;
      data[offset + 1] = value;
      data[offset + 2] = value;
      data[offset + 3] = 255;
    }
  }
  return { width, height, data };
}

/**
 * Draws one scene. `backend` is `webgl2` or `webgpu`. Always answers with the support verdict; the picture is there only when the backend drew it.
 */
async function parityRender({ recipe, lookData, backend, width, height, time, textures, patch, warmup }) {
  await loadAllAgentSceneModules();
  registerLookData(lookData);
  if (patch?.puddleMaskId) registerPuddleMask(patch.puddleMaskId, parityPuddleMask());
  const scene = buildScene(recipe, time);
  const surfaceParts = textures ? applyParityTextures(scene.parts, textures) : scene.parts;
  const clayParts = clayPartsFor(surfaceParts, Boolean(scene.environment.clay));
  const patchedParts = patch ? applyParityPatch(clayParts, patch) : clayParts;
  const reflected = patch?.waterReflection ? applyWaterReflection(patchedParts) : null;
  const parts = reflected ? reflected.parts : patchedParts;
  const placement = agentGroundPlacement(scene.parts, scene.environment);
  const baseOptions = rendererOptionsFor(scene, parts, placement);
  const options = {
    ...baseOptions,
    ...patch?.rendererOptions,
    ...(patch?.environment ? { environment: { ...baseOptions.environment, ...patch.environment } } : {}),
  };
  const frame = { ...frameFor(scene, options, time), ...patch?.frame };
  const sceneVerdict = supportsWebGpuGlazeScene(parts, options);
  const frameVerdict = supportsWebGpuGlazeFrame(frame, options);
  const reasons = [...new Set([...sceneVerdict.reasons, ...frameVerdict.reasons])];
  const support = { supported: reasons.length === 0, reasons };
  if (backend === 'webgpu' && !support.supported) return { support, png: null };
  await loadViewTransformForRendererOptions(options);
  const canvas = document.createElement('canvas');
  canvas.width = width;
  canvas.height = height;
  document.body.append(canvas);
  const needsObjectMotion = Boolean(patch?.objectShift);
  const renderer = backend === 'webgl2'
    ? await createWebGl2Renderer(canvas, parts, options, frame, needsObjectMotion)
    : await createGlazeRenderer(canvas, parts, { ...options, backend });
  try {
    if (reflected?.surface) attachWaterReflection(renderer, reflected.surface);
    else if (wetMirrorSurface(parts)) attachWetMirror(renderer, parts);
    if (frame.pass !== undefined || needsObjectMotion) installRenderPasses(renderer);
    if (needsObjectMotion) {
      const current = sampleWorldMatrices(parts);
      const previous = shiftedPreviousMatrices(parts, patch.objectShift);
      if (!frame.pass) {
        installObjectMotionBlur(renderer);
        if (backend === 'webgl2' || !patch.objectShift.autoObjectId) {
          renderer.render({ ...frame, pass: 'objectId', previousCamera: undefined });
        }
      }
      frame.objectMotion = packObjectMotion(renderer, current, previous);
    }
    // A warm-up frame draws first from another view at an earlier time, so an adapting effect (auto exposure) arrives at the frame with history.
    if (warmup) renderer.render({ ...frame, ...warmup });
    applyLiveStep(renderer, parts, patch?.liveStep);
    let png;
    if (frame.linearOutput) {
      let pixels;
      if (backend === 'webgpu') {
        pixels = await renderer.readFloatPixels(frame);
      } else {
        const floatTarget = createFloatOutput(renderer.context, width, height);
        try {
          renderer.render({ ...frame, outputFramebuffer: floatTarget.framebuffer });
          pixels = readFloatPixels(renderer.context, floatTarget.framebuffer, width, height);
        } finally {
          floatTarget.dispose();
        }
      }
      let peak = 0;
      for (let index = 0; index < pixels.length; index += 4) {
        peak = Math.max(peak, pixels[index], pixels[index + 1], pixels[index + 2]);
      }
      if (!(peak > 1)) throw new Error(`Linear output on ${backend} stayed at or below 1 (${peak}).`);
      png = floatPixelsPng(pixels, width, height);
    } else if (frame.pass === 'wireframe') {
      withWireframe(renderer, () => renderer.render(frame));
      png = canvasPng(canvas, width, height, options.transparent);
    } else {
      renderer.render(frame);
      if (scene.environment.frameOverlay) {
        compositeParityOverlay(backend, renderer, canvas, scene.environment.frameOverlay, frame.fade, width, height);
      }
      // The canvas is copied before the readback awaits, because a WebGPU canvas is blank once the page yields.
      png = canvasPng(canvas, width, height, options.transparent);
      if (backend === 'webgpu' && options.depth) {
        const depthValues = await renderer.readDepth();
        let nearHit = 1;
        let farHit = 0;
        for (let index = 0; index < depthValues.length; index++) {
          const value = depthValues[index];
          if (!Number.isFinite(value) || value < 0 || value > 1) throw new Error(`Invalid depth value ${value} from WebGPU readDepth.`);
          if (value < nearHit) nearHit = value;
          if (value > farHit) farHit = value;
        }
        const depthOk = renderer.reversedDepth ? (nearHit === 0 && farHit > 0.01) : (nearHit < 0.99 && farHit === 1);
        if (!depthOk) throw new Error(`Expected geometry and sky depth from WebGPU readDepth, got [${nearHit}, ${farHit}].`);
      }
    }
    const autoExposure = backend === 'webgpu' ? await renderer.readAutoExposure() : renderer.autoExposure;
    return { support, png, drawnBy: renderer.constructor.name, autoExposure: autoExposure ?? undefined };
  } finally {
    renderer.dispose?.();
    canvas.remove();
  }
}

// The raw object ID bytes of one backend, as base64: WebGL2 reads the pass target with gl.readPixels, WebGPU awaits readObjectIds (#4364).
// Parts that make the id numbering, the cutout rules and face culling visible: repeated instances, a mirrored part, mask and blend
// parts with an opacity scale, an additive and an overlay part, and two single-sided quads facing opposite ways so one is seen from behind.
function idStressParts(parts, groups) {
  const template = parts.find(part => part.material?.alphaMode === undefined || part.material.alphaMode === 'opaque') ?? parts[0];
  const quad = { positions: new Float32Array([-0.5, 0, 0, 0.5, 0, 0, 0.5, 1, 0, -0.5, 1, 0]), normals: new Float32Array([0, 0, 1, 0, 0, 1, 0, 0, 1, 0, 0, 1]), uvs: new Float32Array([0, 0, 1, 0, 1, 1, 0, 1]), indices: new Uint32Array([0, 1, 2, 0, 2, 3]) };
  const at = (x, y, z, scaleX = 1) => [scaleX, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, x, y, z, 1];
  const make = (name, geometry, matrix, material, extra = {}) => ({ ...template, name, geometry, matrix, material: { ...template.material, ...material }, ...extra });
  const single = { doubleSided: false };
  return [
    ...parts,
    ...(groups.includes('repeats') ? [-2.6, -1.3, 1.3, 2.6].map((x, index) => make(`stress-repeat-${index}`, template.geometry, at(x, 0.2, -1.2), {})) : []),
    ...(groups.includes('mirrored') ? [make('stress-mirrored', template.geometry, at(0, 0.2, -2, -1), {})] : []),
    ...(groups.includes('mask') ? [make('stress-mask', quad, at(-1, 0, 1.2), { ...single, alphaMode: 'mask', alphaCutoff: 0.5, opacity: 0.7 })] : []),
    ...(groups.includes('blend') ? [make('stress-blend', quad, at(0.2, 0, 1.4), { ...single, alphaMode: 'blend', opacity: 0.6 }, { opacityScale: { value: 0.9 } })] : []),
    // An additive part takes no ID on WebGL2 (takesObjectIds in src/renderer.js), and an overlay blend part is a depth-tested cutout like any blend part.
    ...(groups.includes('additive') ? [make('stress-add', quad, at(-0.6, 0, 1.5), { ...single, alphaMode: 'add', opacity: 0.8 }), make('stress-overlay', quad, at(0.8, 0, -0.4), { ...single, alphaMode: 'blend', opacity: 0.8, depthTest: false })] : []),
    ...(groups.includes('single-sided') ? [make('stress-front', quad, at(1.2, 0, 1.2), single), make('stress-back', quad, [-1, 0, 0, 0, 0, 1, 0, 0, 0, 0, -1, 0, -0.6, 0, 1.7, 1], single)] : []),
  ];
}

async function parityObjectIds({ recipe, lookData, backend, width, height, time, textures, stress, patch }) {
  await loadAllAgentSceneModules();
  registerLookData(lookData);
  const scene = buildScene(recipe, time);
  const surfaceParts = textures ? applyParityTextures(scene.parts, textures) : scene.parts;
  const clayParts = clayPartsFor(surfaceParts, Boolean(scene.environment.clay));
  const parts = patch ? applyParityPatch(clayParts, patch) : clayParts;
  const options = { ...rendererOptionsFor(scene, parts, agentGroundPlacement(scene.parts, scene.environment)), ...patch?.rendererOptions };
  const frame = frameFor(scene, options, time);
  await loadViewTransformForRendererOptions(options);
  const canvas = document.createElement('canvas');
  canvas.width = width;
  canvas.height = height;
  document.body.append(canvas);
  const renderer = await createGlazeRenderer(canvas, stress ? idStressParts(parts, stress) : parts, { ...options, backend });
  try {
    applyLiveStep(renderer, parts, patch?.liveStep);
    let bytes;
    if (backend === 'webgpu') {
      bytes = await renderer.readObjectIds(frame);
      await renderer.objectIdTable();
    } else {
      installRenderPasses(renderer);
      renderer.render({ ...frame, pass: 'objectId' });
      const gl = renderer.context;
      bytes = new Uint8Array(width * height * 4);
      gl.bindFramebuffer(gl.FRAMEBUFFER, renderer.passSupport.framebuffer);
      gl.readPixels(0, 0, width, height, gl.RGBA, gl.UNSIGNED_BYTE, bytes);
      gl.bindFramebuffer(gl.FRAMEBUFFER, null);
    }
    let binary = '';
    for (let offset = 0; offset < bytes.length; offset += 32768) binary += String.fromCharCode(...bytes.subarray(offset, offset + 32768));
    return { base64: btoa(binary), drawnBy: renderer.constructor.name };
  } finally {
    renderer.dispose?.();
    canvas.remove();
  }
}

window.parityObjectIds = parityObjectIds;
window.parityRender = parityRender;
window.parityReady = true;

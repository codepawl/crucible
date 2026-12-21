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
import { installMeshBlend } from '../src/mesh-blend.js';
import { installPixelGrid } from '../src/pixel-grid.js';
import { installLineArt } from '../src/line-art.js';
import { installUserPasses } from '../src/user-pass.js';
import { installObjectMotionBlur, packObjectMotion, sampleWorldMatrices } from '../src/object-motion-blur.js';
import { withWireframe } from '../src/wireframe-pass.js';
import { applyWaterReflection, attachWaterReflection, attachWetMirror, wetMirrorSurface } from '../src/water-reflection.js';
import { registerPuddleMask } from '../src/wetness-puddles.js';
import { placeIrradianceGrid } from '../src/irradiance-grid.js';
import { installCrowdShader } from '../src/shaders.js';
import '../src/skinning.js';
import '../src/linear-output-shader.js';
import '../src/hair-shader.js';
import '../src/explosion-shader.js';
import { fogSkyVisibility } from '../src/fog-sky-visibility.js';
import { registerVolumeGrid, floatToHalf } from '../src/volume-grid.js';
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
function createWebGl2Renderer(canvas, parts, options, frame, needsDepthPass) {
  if (effectsNeedingDepth(frame.effects).length === 0 && !needsDepthPass) return createGlazeRenderer(canvas, parts, { ...options, backend: 'webgl2' });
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

function parityProbeMap() {
  const width = 64;
  const height = 32;
  const data = new Float32Array(width * height * 4);
  for (let row = 0; row < height; row++) {
    const sky = 1 - row / (height - 1);
    for (let column = 0; column < width; column++) {
      const band = Math.sin((column / width) * Math.PI * 4) * 0.5 + 0.5;
      const offset = (row * width + column) * 4;
      data[offset] = 0.25 + 1.8 * sky + 0.6 * band;
      data[offset + 1] = 0.35 + 1.1 * sky;
      data[offset + 2] = 0.45 + 0.8 * (1 - sky) + 0.9 * (1 - band);
      data[offset + 3] = 1;
    }
  }
  return { kind: 'environment-map', width, height, channels: 4, data, floorY: 0, intensity: 1.2, rotation: 0, backgroundBlur: 0, showBackground: false };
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
function parityIrradianceGrid() {
  const size = [6, 5, 6];
  const origin = [-2.5, -0.4, -2.5];
  const cellSize = 1.0;
  const [nodesX, nodesY, nodesZ] = size;
  const data = new Float32Array(nodesX * nodesY * nodesZ * 16);
  for (let z = 0; z < nodesZ; z++) {
    for (let y = 0; y < nodesY; y++) {
      for (let x = 0; x < nodesX; x++) {
        const fractionX = x / (nodesX - 1);
        const fractionY = y / (nodesY - 1);
        const fractionZ = z / (nodesZ - 1);
        const offset = (x + nodesX * (y + nodesY * z)) * 16;
        // Red channel: warm bounce stronger on the +X side, facing -X (negative L1 x term).
        data[offset] = 0.25 + 0.55 * fractionX;
        data[offset + 1] = -0.35 * fractionX + 0.12 * (1 - fractionX);
        data[offset + 2] = 0.14 * (1 - fractionY);
        data[offset + 3] = 0.08 * (fractionZ - 0.5);
        // Green channel: softer vertical bounce.
        data[offset + 4] = 0.18 + 0.22 * fractionY;
        data[offset + 5] = -0.1 * (fractionX - 0.5);
        data[offset + 6] = 0.16 - 0.18 * fractionY;
        data[offset + 7] = 0.05 * (fractionZ - 0.5);
        // Blue channel: cool bounce stronger on the -X side, facing +X.
        data[offset + 8] = 0.2 + 0.6 * (1 - fractionX);
        data[offset + 9] = 0.36 * (1 - fractionX) - 0.1 * fractionX;
        data[offset + 10] = 0.1 * fractionY;
        data[offset + 11] = -0.09 * (fractionZ - 0.5);
        // Alpha channel: spatially varying sky occlusion (darker near bottom centre).
        const radial = Math.hypot(fractionX - 0.5, fractionZ - 0.5);
        data[offset + 12] = 0.42 + 0.58 * Math.min(1, fractionY * 0.7 + radial * 0.9);
        data[offset + 13] = 0.08 * (fractionX - 0.5);
        data[offset + 14] = 0.18 * (1 - fractionY);
        data[offset + 15] = 0.06 * (fractionZ - 0.5);
      }
    }
  }
  return { size, origin, cellSize, data };
}

function parityCrowdPalette() {
  const palette = new Float32Array(3 * 16);
  const poses = [
    { angle: 0.35, scale: [1.15, 0.9, 1.0], translate: [-0.9, 0.05, -0.1] },
    { angle: -0.45, scale: [0.95, 1.25, 0.85], translate: [0.0, 0.18, 0.15] },
    { angle: 0.7, scale: [1.05, 0.85, 1.2], translate: [0.2, 0.08, -0.05] },
  ];
  const scratch = mat4.create();
  for (let slot = 0; slot < poses.length; slot++) {
    const pose = poses[slot];
    mat4.identity(scratch);
    mat4.translate(scratch, scratch, pose.translate);
    mat4.rotateY(scratch, scratch, pose.angle);
    mat4.scale(scratch, scratch, pose.scale);
    palette.set(scratch, slot * 16);
  }
  return { data: palette };
}

function applyParityCrowd(parts, crowdPatch) {
  if (!crowdPatch) return parts;
  if (crowdPatch.mode === 'native') {
    installCrowdShader(crowdPatch.transform);
  } else {
    installCrowdShader(crowdPatch.code);
  }
  const sharedCrowd = parityCrowdPalette();
  const names = new Set(crowdPatch.names ?? []);
  const sharedGeometry = parts.find(part => names.has(part.name))?.geometry ?? null;
  return parts.map(part => (names.has(part.name)
    ? { ...part, geometry: sharedGeometry ?? part.geometry, crowd: sharedCrowd }
    : part));
}

function parityCanvasMap(size, colorSpace, paint) {
  const canvas = document.createElement('canvas');
  canvas.width = size;
  canvas.height = size;
  paint(canvas.getContext('2d'), size);
  return { image: canvas, colorSpace };
}

function parityLayerMapsPreset(preset) {
  if (preset === 'coat') {
    const clearcoatTexture = parityCanvasMap(64, 'linear', (ctx, size) => {
      for (let y = 0; y < size; y++) {
        for (let x = 0; x < size; x++) {
          const on = ((Math.floor(x / 8) + Math.floor(y / 8)) % 2) === 0;
          const v = on ? 255 : 40;
          ctx.fillStyle = `rgb(${v},${v},${v})`;
          ctx.fillRect(x, y, 1, 1);
        }
      }
    });
    const clearcoatRoughnessTexture = parityCanvasMap(64, 'linear', (ctx, size) => {
      for (let x = 0; x < size; x++) {
        const g = Math.round(40 + (x / size) * 200);
        ctx.fillStyle = `rgb(0,${g},0)`;
        ctx.fillRect(x, 0, 1, size);
      }
    });
    const clearcoatNormalTexture = parityCanvasMap(64, 'linear', (ctx, size) => {
      const img = ctx.createImageData(size, size);
      for (let y = 0; y < size; y++) {
        for (let x = 0; x < size; x++) {
          const sx = 0.65 * Math.cos(x * 0.45);
          const sy = 0.65 * Math.sin(y * 0.45);
          const len = Math.hypot(sx, sy, 1);
          const offset = (y * size + x) * 4;
          img.data[offset] = Math.round((sx / len * 0.5 + 0.5) * 255);
          img.data[offset + 1] = Math.round((sy / len * 0.5 + 0.5) * 255);
          img.data[offset + 2] = Math.round((1 / len * 0.5 + 0.5) * 255);
          img.data[offset + 3] = 255;
        }
      }
      ctx.putImageData(img, 0, 0);
    });
    return { clearcoatTexture, clearcoatRoughnessTexture, clearcoatNormalTexture };
  }
  if (preset === 'sheen') {
    const sheenColorTexture = parityCanvasMap(64, 'srgb', (ctx, size) => {
      for (let y = 0; y < size; y++) {
        const r = Math.round(140 + (y / size) * 110);
        const b = Math.round(240 - (y / size) * 160);
        ctx.fillStyle = `rgb(${r},120,${b})`;
        ctx.fillRect(0, y, size, 1);
      }
    });
    const sheenRoughnessTexture = parityCanvasMap(64, 'linear', (ctx, size) => {
      const img = ctx.createImageData(size, size);
      for (let y = 0; y < size; y++) {
        for (let x = 0; x < size; x++) {
          const offset = (y * size + x) * 4;
          img.data[offset] = 255;
          img.data[offset + 1] = 255;
          img.data[offset + 2] = 255;
          img.data[offset + 3] = Math.round(70 + (x / size) * 185);
        }
      }
      ctx.putImageData(img, 0, 0);
    });
    return { sheenColorTexture, sheenRoughnessTexture };
  }
  if (preset === 'aniso') {
    const anisotropyTexture = parityCanvasMap(64, 'linear', (ctx, size) => {
      const img = ctx.createImageData(size, size);
      for (let y = 0; y < size; y++) {
        for (let x = 0; x < size; x++) {
          const angle = (x / size) * Math.PI;
          const offset = (y * size + x) * 4;
          img.data[offset] = Math.round((Math.cos(angle) * 0.5 + 0.5) * 255);
          img.data[offset + 1] = Math.round((Math.sin(angle) * 0.5 + 0.5) * 255);
          img.data[offset + 2] = Math.round((0.35 + 0.65 * (y / size)) * 255);
          img.data[offset + 3] = 255;
        }
      }
      ctx.putImageData(img, 0, 0);
    });
    return { anisotropyTexture };
  }
  return null;
}

function paritySplatPreset() {
  const makeLayer = (r0, g0, b0, r1, g1, b1, roughBase, freq) => ({
    color: parityCanvasMap(64, 'srgb', (ctx, size) => {
      for (let y = 0; y < size; y += 8) {
        for (let x = 0; x < size; x += 8) {
          const odd = ((x + y) / 8) % 2 === 0;
          ctx.fillStyle = odd ? `rgb(${r0},${g0},${b0})` : `rgb(${r1},${g1},${b1})`;
          ctx.fillRect(x, y, 8, 8);
        }
      }
    }),
    normal: parityCanvasMap(64, 'linear', (ctx, size) => {
      const img = ctx.createImageData(size, size);
      for (let y = 0; y < size; y++) {
        for (let x = 0; x < size; x++) {
          const sx = 0.5 * Math.cos(x * freq);
          const sy = 0.5 * Math.sin(y * freq);
          const len = Math.hypot(sx, sy, 1);
          const offset = (y * size + x) * 4;
          img.data[offset] = Math.round((sx / len * 0.5 + 0.5) * 255);
          img.data[offset + 1] = Math.round((sy / len * 0.5 + 0.5) * 255);
          img.data[offset + 2] = Math.round((1 / len * 0.5 + 0.5) * 255);
          img.data[offset + 3] = 255;
        }
      }
      ctx.putImageData(img, 0, 0);
    }),
    roughness: parityCanvasMap(64, 'linear', (ctx, size) => {
      const v = Math.round(roughBase * 255);
      ctx.fillStyle = `rgb(${v},${v},${v})`;
      ctx.fillRect(0, 0, size, size);
    }),
    height: parityCanvasMap(64, 'linear', (ctx, size) => {
      const img = ctx.createImageData(size, size);
      for (let y = 0; y < size; y++) {
        for (let x = 0; x < size; x++) {
          const h = Math.round((0.5 + 0.45 * Math.sin(x * freq) * Math.cos(y * freq)) * 255);
          const offset = (y * size + x) * 4;
          img.data[offset] = h;
          img.data[offset + 1] = h;
          img.data[offset + 2] = h;
          img.data[offset + 3] = 255;
        }
      }
      ctx.putImageData(img, 0, 0);
    }),
  });
  const maskMap = parityCanvasMap(64, 'linear', (ctx, size) => {
    const img = ctx.createImageData(size, size);
    for (let y = 0; y < size; y++) {
      for (let x = 0; x < size; x++) {
        const dx = x / size - 0.5;
        const dy = y / size - 0.5;
        const path = Math.max(0, 1 - Math.abs(dx + 0.2 * Math.sin(dy * 6)) * 5);
        const offset = (y * size + x) * 4;
        img.data[offset] = Math.round(path * 255);
        img.data[offset + 1] = Math.round((y / size) * 255);
        img.data[offset + 2] = 0;
        img.data[offset + 3] = 255;
      }
    }
    ctx.putImageData(img, 0, 0);
  });
  return {
    layers: [
      { ...makeLayer(92, 130, 62, 68, 102, 46, 0.85, 0.35), scale: 1.5, tint: [1, 1, 1] },
      { ...makeLayer(125, 118, 108, 92, 86, 80, 0.75, 0.55), scale: 1.2, triplanar: true, normalStrength: 1.2 },
      { ...makeLayer(180, 152, 112, 150, 126, 92, 0.9, 0.45), scale: 1.0 },
    ],
    splat: {
      rules: [
        null,
        { slope: [22, 90], slopeSoftness: 6 },
        { mask: 'r' },
      ],
      maskMap,
      maskBounds: [-2.2, -2.2, 2.2, 2.2],
      heightBlend: 0.22,
      heightInfluence: 1,
      triplanarStart: 28,
      triplanarEnd: 48,
      antiTiling: 1,
      cavity: 0.55,
      variation: 0.85,
      edgeNoise: 0.7,
      parallax: 0.03,
    },
  };
}

function parityHillGeometry() {
  const steps = 28;
  const span = 4.2;
  const positions = new Float32Array((steps + 1) * (steps + 1) * 3);
  const normals = new Float32Array((steps + 1) * (steps + 1) * 3);
  const uvs = new Float32Array((steps + 1) * (steps + 1) * 2);
  const heightAt = (x, z) => 0.9 * Math.exp(-((x + 0.5) * (x + 0.5) + (z + 0.2) * (z + 0.2)) * 0.7) + 0.45 * Math.sin(x * 1.4) * Math.cos(z * 1.3);
  for (let row = 0; row <= steps; row++) {
    for (let col = 0; col <= steps; col++) {
      const vertex = row * (steps + 1) + col;
      const u = col / steps;
      const v = row / steps;
      const x = (u - 0.5) * span;
      const z = (v - 0.5) * span;
      const y = heightAt(x, z);
      positions[vertex * 3] = x;
      positions[vertex * 3 + 1] = y;
      positions[vertex * 3 + 2] = z;
      const eps = 0.02;
      const dx = (heightAt(x + eps, z) - heightAt(x - eps, z)) / (2 * eps);
      const dz = (heightAt(x, z + eps) - heightAt(x, z - eps)) / (2 * eps);
      const len = Math.hypot(-dx, 1, -dz);
      normals[vertex * 3] = -dx / len;
      normals[vertex * 3 + 1] = 1 / len;
      normals[vertex * 3 + 2] = -dz / len;
      uvs[vertex * 2] = u;
      uvs[vertex * 2 + 1] = v;
    }
  }
  const indices = new Uint32Array(steps * steps * 6);
  let cursor = 0;
  for (let row = 0; row < steps; row++) {
    for (let col = 0; col < steps; col++) {
      const topLeft = row * (steps + 1) + col;
      const topRight = topLeft + 1;
      const bottomLeft = topLeft + steps + 1;
      const bottomRight = bottomLeft + 1;
      indices[cursor++] = topLeft;
      indices[cursor++] = bottomLeft;
      indices[cursor++] = topRight;
      indices[cursor++] = topRight;
      indices[cursor++] = bottomLeft;
      indices[cursor++] = bottomRight;
    }
  }
  return { positions, normals, uvs, indices };
}

function withPatchedFields(part, { shadowLodsBox, lodsBox, denseMesh, hillMesh, vertexOpacityRamp, colorAlphaRamp, vertexColorRamp, skyVisibilityRamp, stripUvs, impostorCard, liveGeometry, materialFields, ...fields }) {
  if (hillMesh) fields.geometry = parityHillGeometry();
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
  if (materialFields?.environmentProbe === 'room') material.material.environmentProbe = parityProbeMap();
  if (materialFields?.layerMapsPreset) {
    material.material.layerMaps = parityLayerMapsPreset(materialFields.layerMapsPreset);
    delete material.material.layerMapsPreset;
  }
  if (materialFields?.normalTransformPreset) {
    const baseNormal = parityLayerMapsPreset('coat').clearcoatNormalTexture;
    material.material.normalMap = { ...baseNormal, uvTransform: [2.5, 1.75, 0.2, 0.15] };
    delete material.material.normalTransformPreset;
  }
  if (materialFields?.splatPreset) {
    Object.assign(material.material, paritySplatPreset());
    delete material.material.splatPreset;
  }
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

function parityFogField() {
  const width = 16;
  const height = 16;
  const data = new Float32Array(width * height * 4);
  for (let row = 0; row < height; row++) {
    for (let column = 0; column < width; column++) {
      const offset = (row * width + column) * 4;
      const nx = (column + 0.5) / width;
      const nz = (row + 0.5) / height;
      const ridge = 0.45 + 0.55 * Math.sin(nx * Math.PI) * Math.sin(nz * Math.PI);
      data[offset] = ridge;
      data[offset + 1] = 1.6 + 1.8 * ridge;
      data[offset + 2] = 0.4 * Math.cos(nz * Math.PI * 2);
      data[offset + 3] = 0.3 * Math.sin(nx * Math.PI * 2);
    }
  }
  return { width, height, data };
}

function parityFireVolumeGrid() {
  const resolution = [16, 16, 16];
  const total = resolution[0] * resolution[1] * resolution[2];
  const density = new Uint16Array(total);
  const temperature = new Uint16Array(total);
  const flame = new Uint16Array(total);
  const velocityX = new Uint16Array(total);
  const velocityY = new Uint16Array(total);
  const velocityZ = new Uint16Array(total);
  for (let z = 0; z < resolution[2]; z++) {
    for (let y = 0; y < resolution[1]; y++) {
      for (let x = 0; x < resolution[0]; x++) {
        const index = x + resolution[0] * (y + resolution[1] * z);
        const ux = (x + 0.5) / resolution[0] * 2 - 1;
        const uy = (y + 0.5) / resolution[1];
        const uz = (z + 0.5) / resolution[2] * 2 - 1;
        const radial = Math.hypot(ux, uz);
        const plume = Math.max(0, 1 - radial / (0.85 - 0.35 * uy)) * Math.sin(uy * Math.PI);
        const core = Math.max(0, 1 - Math.hypot(ux, (uy - 0.34) * 2.1, uz) / 0.58);
        density[index] = floatToHalf(plume * 1.4);
        temperature[index] = floatToHalf(core * 0.95);
        flame[index] = floatToHalf(core * 0.85);
        velocityX[index] = floatToHalf(0.6 * (ux * 0.3 + 0.4));
        velocityY[index] = floatToHalf(1.8 * (0.4 + plume));
        velocityZ[index] = floatToHalf(-0.3 * uz);
      }
    }
  }
  return {
    kind: 'volume-grid',
    resolution,
    size: [1.6, 1.8, 1.6],
    channels: { density, temperature, flame, velocityX, velocityY, velocityZ },
  };
}

/**
 * Draws one scene. `backend` is `webgl2` or `webgpu`. Always answers with the support verdict; the picture is there only when the backend drew it.
 */
async function parityRender({ recipe, lookData, backend, width, height, time, textures, patch, warmup }) {
  await loadAllAgentSceneModules();
  registerLookData(lookData);
  if (patch?.puddleMaskId) registerPuddleMask(patch.puddleMaskId, parityPuddleMask());
  if (patch?.volumeGridId) registerVolumeGrid(patch.volumeGridId, parityFireVolumeGrid());
  const scene = buildScene(recipe, time);
  const surfaceParts = textures ? applyParityTextures(scene.parts, textures) : scene.parts;
  const clayParts = clayPartsFor(surfaceParts, Boolean(scene.environment.clay));
  const patchedParts = patch ? applyParityPatch(clayParts, patch) : clayParts;
  const crowdParts = patch?.crowd ? applyParityCrowd(patchedParts, patch.crowd) : patchedParts;
  const gridParts = patch?.irradianceGrid ? placeIrradianceGrid(crowdParts, parityIrradianceGrid()) : crowdParts;
  const reflected = patch?.waterReflection ? applyWaterReflection(gridParts) : null;
  const parts = reflected ? reflected.parts : gridParts;
  const placement = agentGroundPlacement(scene.parts, scene.environment);
  const baseOptions = rendererOptionsFor(scene, parts, placement);
  const patchedEnvironment = patch?.environment ? { ...baseOptions.environment, ...patch.environment } : baseOptions.environment;
  if (patch?.fogField && patchedEnvironment.volumeFog) {
    patchedEnvironment.volumeFog = { ...patchedEnvironment.volumeFog, field: parityFogField() };
  }
  const options = {
    ...baseOptions,
    ...patch?.rendererOptions,
    ...(patch?.fogSkyVisibility ? { fogSkyVisibility } : {}),
    environment: patchedEnvironment,
  };
  const frame = { ...frameFor(scene, options, time), ...patch?.frame };
  const needsMeshBlend = Boolean(patch?.meshBlend) || parts.some(part => Boolean(part.blend));
  const needsLineArt = Boolean(frame.lines);
  const postPasses = patch?.postPasses ?? scene.postPasses ?? [];
  const needsUserPasses = postPasses.length > 0;
  const needsPassSupport = needsLineArt || postPasses.some(pass => Boolean(pass.objects) || Boolean(pass.needs?.length));
  const pixelGrid = scene.pixelGrid ?? patch?.pixelGrid ?? null;
  const installedPasses = [
    ...(needsPassSupport ? [installRenderPasses] : []),
    ...(needsMeshBlend ? [installMeshBlend] : []),
    ...(needsLineArt ? [installLineArt] : []),
    ...(needsUserPasses ? [installUserPasses] : []),
    ...(pixelGrid ? [installPixelGrid] : []),
  ];
  if (installedPasses.length > 0) options.passes = [...(options.passes ?? []), ...installedPasses];
  const sceneVerdict = supportsWebGpuGlazeScene(parts, options);
  const frameVerdict = supportsWebGpuGlazeFrame(frame, options);
  const reasons = [...new Set([...sceneVerdict.reasons, ...frameVerdict.reasons])];
  const support = { supported: reasons.length === 0, reasons };
  if (backend === 'webgpu' && !support.supported) return { support, png: null };
  await loadViewTransformForRendererOptions(options);
  const canvas = document.createElement('canvas');
  canvas.width = width;
  canvas.height = height;
  canvas.style.width = `${width}px`;
  canvas.style.height = `${height}px`;
  document.body.append(canvas);
  const needsObjectMotion = Boolean(patch?.objectShift);
  const needsDepthPass = needsObjectMotion || needsMeshBlend || needsLineArt || needsUserPasses;
  const renderer = backend === 'webgl2'
    ? await createWebGl2Renderer(canvas, parts, options, frame, needsDepthPass)
    : await createGlazeRenderer(canvas, parts, { ...options, backend });
  try {
    if (reflected?.surface) attachWaterReflection(renderer, reflected.surface);
    else if (wetMirrorSurface(parts)) attachWetMirror(renderer, parts);
    if (patch?.meshBlend && renderer.meshBlend) {
      renderer.meshBlend.radii = new Map(Object.entries(patch.meshBlend));
    }
    if (needsUserPasses && renderer.userPasses) {
      renderer.userPasses.setAntialias(patch?.postPassesAntialias ?? scene.postPassesAntialias ?? 'fxaa');
      renderer.userPasses.set(postPasses);
    }
    if (pixelGrid && renderer.pixelGrid) {
      renderer.pixelGrid.set(pixelGrid);
    }
    if (frame.rain || options.environment?.rain) agentSceneModule('rain').installRain(renderer);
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

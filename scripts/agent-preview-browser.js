// Lightweight Glaze preview page bridge.
import { buildWithKernels, forEachDeferring, kernelWorkersAvailable, kernelStats, resetKernelStats } from '../src/kernel-offload.js';
import { createAgentScene, applyCameraFields, loadAllAgentSceneModules, allAgentSceneModulesLoaded, needsMeshBooleans, loadMeshBooleans, meshBooleansLoaded, setManifoldModuleLoader, needsSemanticUv, loadSemanticUv, semanticUvLoaded, needsPhysics, needsBuoyancy, loadPhysicsEngine, physicsEngineLoaded, setPhysicsModuleLoader } from '../src/agent-scene.js';
import { CrucibleRenderer } from '../src/renderer.js';
import { skyOpenness } from '../src/closed-room.js';
import { fogSkyVisibility } from '../src/fog-sky-visibility.js';
import { installCameraEffects, effectsWithFStop } from '../src/camera-effects.js';
import { installRenderPasses } from '../src/render-passes.js';
import { installMeshBlend, normalizeBlend } from '../src/mesh-blend.js';
import { installCoplanarDiagnostics } from '../src/coplanar-overlap.js';
import { applyProjection } from '../src/camera.js';
import { mat4 } from 'gl-matrix';
import { createSceneBvhCache, runSceneGate } from '../packages/linter/index.mjs';
import { environmentPatchWithSetup, fitAgentShadow, resolveAgentShadow } from '../src/agent-look.js';
import { agentLitEnvironment } from '../src/agent-lit-environment.js';
import { encodedColour } from '../src/film-timeline.js';
import { displayExactClear } from '../src/clear-colour.js';
import { carryFrameFlush } from '../src/depth-layer.js';
import { clayPartsFor } from '../src/clay-look.js';
import { agentSceneModule, agentSceneModuleLoaded } from '../src/agent-scene-modules.js';
import { referenceImageParts, referencePartsKey } from '../src/reference-image-parts.js';
import { referenceImageIds, withoutReferenceImages } from '../src/reference-images.js';
import { agentGroundPlacement, createAgentGround, placeAgentGround } from '../src/agent-ground.js';
import { createAgentAssetScene } from '../src/agent-asset.js';
import { parseGltf } from '../src/gltf.js';
import { createPreviewKtx2Decoder } from './agent-preview-ktx2.js';
import { assetCopyKey, recipeAssetNeeds } from '../src/agent-scene-assets.js';
import { clipDisplayName, resolveClipIndex } from '../src/clip-name.js';
import { exportGlb } from '../src/export.js';
import { filterGlbRenderOptions } from '../src/export-glb-render.js';
import { omittedFromGlb } from '../src/glb-export-omissions.js';
import { addSceneLightsToGlb } from '../src/export-sun-light.js';
import { bakeMovingPartTracks, hasBakedNodeTracks, motionClip } from '../src/glb-export-motion.js';
import { matrixFrame } from '../src/export-skeleton.js';
import '../src/texture-update.js';
import '../src/replace-textured-parts.js';
import { staleRevisionMessage } from '../src/agent-errors.js';
import { defaultMeshExportUnit, writeMeshExport } from '../src/export-format-options.js';
import { resolveSceneExportVariants } from '../src/export-scene-variants.js';
import { compileRecipeToPack } from '../src/scene-pack-core.js';
import { sampleMotionAtZeroForGround } from './motion-ground-sample.js';
import { updatePartVertices } from '../src/update-part-vertices.js';
import { createLoopStepMeter, loopProbeSize } from './render-job-loop.js';
import { isLiveGeometry, isReindexedGeometry } from '../src/live-geometry.js';
import { rasterOptionsFor } from './agent-render-quality.mjs';
import { hasPatternTextures } from './agent-preview-textures.js';
import { TEXTURE_SEQUENCE_LIMITS } from '../src/texture-sequence-limits.js';
import { missingStreamedFrames, supplyStreamedFrame, retainStreamedWindow, sequenceFrameIds as textureFrameIds } from '../src/agent-texture-sequence.js';
import { decodeCatalogImage } from '../src/decode-catalog-image.js';
import { LOOK_VIEW_PASSES, resolveLookView } from '../src/look-views.js';
import { solveNextBestView } from '../src/agent-nbv.js';
import { buildObjectIdLookup, collectVisibleLabels, normalizeOverlays, paintLabels, paintOverlays } from '../src/agent-overlays.js';
import { invalidField } from '../src/field-error.js';
import { registerCatalogEnvironment, registerCatalogLook } from '../src/look-catalog.js';
import { registerVolumeGrid } from '../src/volume-grid.js';
import { parseRadianceHdr } from '../src/hdri.js';
import { registerSkyboxFace } from '../src/skybox.js';
import { registerPuddleMask } from '../src/wetness-puddles.js';
import { parseCube } from '../src/view-transform.js';
import { weightTracksFromGltfAnimation } from '../src/export-skeleton.js';
import { clipFromGltfAnimation } from '../src/skeleton-pose.js';
import { sessionProblem, planSceneEviction } from '../src/agent-errors.js';
import { AGENT_SCENE_DEFAULT_LIMITS, MEMORY_CEILING_MIB, RENDER_PASS_DEPTH_RANGE } from '../src/agent-scene-capabilities.js';
import { describeApplication } from '../src/agent-apply-report.js';
import { framingProblems, placementProblems, textureProblems, exposureProblems, lumaShares, lowSunShadowCascadeWarning } from '../src/frame-checks.js';
import { liftFindings, withFindingContract } from '../src/finding-contract.js';
import { BRANCH_LIMITS, createBranchStore } from '../src/agent-branches.js';
import { wedgeOperation } from '../src/agent-wedge.js';
import { agentAssetDecodeOptions, withCatalogLimitAdvice } from '../src/agent-asset-limits.js';
import { describeMarks, validateMarks } from '../src/agent-annotate.js';
import { createSceneQuery } from '../src/scene-query.js';
import { MOTION_NOT_SET_HINT, recipeMoves, volumeMoves } from '../src/motion-hint.js';
import { blendSnapshotOver, drawOverlayCanvas, mixFrameTowardColour, snapshotFrame } from './frame-compositor.js';
import { auditOverlayLayout, paintOverlayShot, projectWithViewProjection } from '../src/canvas2d-overlay.js';
import { createCalloutCentres } from '../src/film-overlays.js';
import { drawnBoundsOf } from '../src/posed-bounds.js';
import { OVERLAY_FONT_FAMILY, OVERLAY_FONT_WEIGHTS } from '../src/overlay-fonts.js';
import { paintFrameOverlay, frameOverlayImageIds } from '../src/frame-overlay.js';
import { profileFrameCount, profileFrames, heaviestNodes } from '../src/render-profile.js';
import { createWebGpuPreviewRenderer, prepareWebGpuPreview, webGpuFrameRefusal, webGpuMaterialMapKey, webGpuPreviewPrepared, webGpuRendererLost, webGpuSceneRefusal } from './agent-preview-webgpu.js';

// Open scenes by sessionId, least recently used first. One canvas serves them all, so at most one record owns a renderer;
// a call on another scene hands the canvas over (the scene data stays, the renderer is rebuilt).
const records = new Map();
// The scene whose renderer a render job holds; no scene gets a renderer until the job gives it back.
let leasedRecord = null;
const EVICTED_SESSIONS_KEPT = 32;
const evictedSessions = [];
// Why each remembered evicted scene was closed, so a later call with its ID can say it.
const evictionReasons = {};
let canvas = document.querySelector('canvas');
// The kind of context the canvas gave ('webgl2' or 'webgpu'), or null for a fresh canvas.
let canvasContext = null;

function sessionError(sessionId) {
  const openSessionIds = [...records.keys()];
  return new Error(sessionProblem(sessionId, openSessionIds.at(-1), { openSessionIds, evictedSessionIds: evictedSessions, evictionReasons }));
}

// Any operation but the fit's own frames and end puts the live scene back first, so a fit whose fitLookEnd never landed
// cannot leak its scratch copy.
function lookupSession(sessionId, { keepFitScratch = false } = {}) {
  const record = records.get(sessionId);
  if (!record) throw sessionError(sessionId);
  if (!keepFitScratch) fitLookSwapBack(record);
  // Re-insert so the Map order stays least to most recently used.
  records.delete(sessionId);
  records.set(sessionId, record);
  return record;
}

function releaseOtherRenderers(keep) {
  let released = false;
  for (const other of records.values()) {
    if (other === keep || !other.renderer) continue;
    other.renderer.dispose();
    other.renderer = null;
    released = true;
  }
  if (released) resetCanvas();
}

function requireSession(sessionId, options) {
  const record = lookupSession(sessionId, options);
  if (record.renderer || leasedRecord) return record;
  releaseOtherRenderers(record);
  record.renderer = initializeRenderer(record.scene, record.options, record.webGl2Pin);
  record.rendererTopology = record.scene.topologyRevision;
  record.rendererClay = Boolean(record.scene.environment.clay);
  record.rendererTextured = sceneIsTextured(record.scene);
  record.shadowKey = null;
  return record;
}

function requireCheckpoint(record, checkpointId) {
  if (record.checkpoints.has(checkpointId)) return;
  const kept = [...record.checkpoints.keys()];
  const reason = record.evictedCheckpointIds.includes(checkpointId)
    ? `was evicted as the oldest when more than ${AGENT_SCENE_DEFAULT_LIMITS.maxCheckpoints} were saved`
    : 'is unknown or was released';
  throw new Error(`checkpointId ${checkpointId} ${reason}. Pass a checkpointId that scene_checkpoint returned for sessionId ${record.sessionId}${kept.length ? `: ${kept.join(', ')}` : '; this scene has none, so call scene_checkpoint first'}.`);
}

function releaseRecord(record) {
  try {
    record.renderer?.dispose();
  } finally {
    record.asset?.dispose();
    disposePlacedAssets(record.placedAssets);
  }
  record.checkpoints.clear();
  record.branches.clear();
  record.fallbackBvhCache = null;
  record.lastApplyDiff = null;
  records.delete(record.sessionId);
}

function residentBytesOf(record) {
  return record.scene.inspect().residentGeometryBytes;
}

// Close the least recently used scenes until the new scene fits both caps, and name them and the cap to the caller.
function evictForNewScene(incomingBytes) {
  const openScenes = [...records.values()].map(record => ({ sessionId: record.sessionId, bytes: residentBytesOf(record) }));
  const { sessionIds, reason } = planSceneEviction(openScenes, incomingBytes);
  for (const sessionId of sessionIds) {
    releaseRecord(records.get(sessionId));
    evictedSessions.push(sessionId);
    evictionReasons[sessionId] = reason;
  }
  for (const forgottenId of evictedSessions.splice(0, Math.max(0, evictedSessions.length - EVICTED_SESSIONS_KEPT))) {
    delete evictionReasons[forgottenId];
  }
  return { evicted: sessionIds, reason };
}

function bytesFromBase64(data) {
  if (typeof Uint8Array.fromBase64 === 'function') return Uint8Array.fromBase64(data);
  const binary = atob(data);
  const bytes = new Uint8Array(binary.length);
  for (let index = 0; index < binary.length; index++) bytes[index] = binary.charCodeAt(index);
  return bytes;
}

// Other catalog assets whose clips a motion layer retargets: only their clips and nodes are kept, so the decoded
// meshes and textures are released at once.
async function decodeMotionSources(encoded = {}) {
  const decoded = {};
  for (const [assetId, data] of Object.entries(encoded)) {
    const source = await parseCatalogAsset(bytesFromBase64(data).buffer);
    decoded[assetId] = { animations: source.animations, nodes: source.nodes };
    source.dispose();
  }
  return decoded;
}

function validatePreviewCamera(camera) {
  const view = mat4.lookAt(mat4.create(), camera.eye, camera.target, camera.up);
  for (const aspect of [1 / 16, 16]) {
    const projection = applyProjection(mat4.create(), camera, aspect);
    const viewProjection = mat4.multiply(mat4.create(), projection, view);
    if (![projection, viewProjection].every(matrix => matrix.every(Number.isFinite))) {
      throw new RangeError('Camera matrices must remain finite for all supported preview aspect ratios.');
    }
  }
}

function candidateCamera(record, operations) {
  const camera = record.scene.exportRecipe().camera;
  for (const operation of operations) {
    if (operation.type === 'set-camera') {
      applyCameraFields(camera, operation);
    }
  }
  return createAgentScene({ format: 'crucible.scene', schemaVersion: 1, geometries: [], materials: [], nodes: [], camera }).camera;
}

const EXPOSURE_PROBE_SIZE = 64;
let exposureProbe;

/** Luma shares of a 64 by 64 copy of the frame just drawn; the copy is a read of the drawing buffer, so call it in the draw's task. */
function sampleFrameShares() {
  exposureProbe ??= Object.assign(document.createElement('canvas'), { width: EXPOSURE_PROBE_SIZE, height: EXPOSURE_PROBE_SIZE });
  const context = exposureProbe.getContext('2d', { willReadFrequently: true });
  context.drawImage(canvas, 0, 0, EXPOSURE_PROBE_SIZE, EXPOSURE_PROBE_SIZE);
  return lumaShares(context.getImageData(0, 0, EXPOSURE_PROBE_SIZE, EXPOSURE_PROBE_SIZE).data);
}

let loopProbe;

/** How far the frame just drawn moved from the frame before and from the first of its clip, on a small copy; call it in the draw's task. */
function sampleLoopSteps(meter) {
  const size = loopProbeSize(canvas.width, canvas.height);
  loopProbe ??= document.createElement('canvas');
  if (loopProbe.width !== size.width || loopProbe.height !== size.height) Object.assign(loopProbe, size);
  const context = loopProbe.getContext('2d', { willReadFrequently: true });
  context.imageSmoothingQuality = 'high';
  context.drawImage(canvas, 0, 0, size.width, size.height);
  return meter.add(context.getImageData(0, 0, size.width, size.height).data);
}

function shadowBoxesFor(record, boxes) {
  if (!boxes) return undefined;
  const nonCasters = new Set(record.scene.parts.filter(part => part.castShadow === false).map(part => part.name));
  return nonCasters.size > 0 ? boxes.filter(box => !nonCasters.has(box.name)) : boxes;
}

function lowSunCascadeDiagnostic(record, boxes = record.scene.worldBounds?.()) {
  const environment = record.scene.environment;
  if (!environment) return undefined;
  const shadow = boxes ? record.scene.shadow : fitAgentShadow(record.scene.shadow, record.scene.parts);
  return lowSunShadowCascadeWarning({ environment, boxes: shadowBoxesFor(record, boxes), shadow });
}

/**
 * Warnings about the frame just drawn from `camera`: framing, a stale bake and exposure (when `exposure` is given, the
 * effects.exposure drawn with). Imported assets have no part bounds or bake, so they get the texture and exposure checks only.
 * `placement` adds the floating and intersecting parts, which only scene_look reports: a render job would repeat them
 * for every frame of a moving scene. `shadowCascades` checks raster shadow-map cascade resolution against sun elevation.
 */
function viewProblems(record, camera, exposure, { placement = false, shadowCascades = true } = {}) {
  const problems = [];
  const boxes = record.scene.worldBounds?.();
  if (boxes) {
    problems.push(...framingProblems({ camera, aspect: canvas.width / canvas.height, boxes, reportPartsOutside: placement }));
    if (placement) problems.push(...placementProblems({ boxes, ground: record.scene.environment.ground !== false }));
  }
  if (shadowCascades) {
    const shadowWarning = lowSunCascadeDiagnostic(record, boxes);
    if (shadowWarning) problems.push(shadowWarning);
  }
  if (record.scene.bakeStaleness) problems.push(...record.scene.bakeStaleness());
  problems.push(...textureProblems({ parts: record.scene.parts }));
  if (record.scene.flushLeftovers) problems.push(...record.scene.flushLeftovers());
  problems.push(...(record.scene.inspect({}).diagnostics ?? []).filter(problem => problem.kind === 'particle-node-transform-ignored'));
  if (exposure !== undefined) problems.push(...exposureProblems({ shares: sampleFrameShares(), exposure, environment: record.scene.environment }));
  return problems;
}

function renderInfo(renderer, viewWarnings = []) {
  const diagnostics = liftFindings([...(renderer.diagnostics ?? []), ...viewWarnings]);
  if (renderer.previewBackend === 'webgpu') return webGpuRenderInfo(renderer, diagnostics);
  const context = renderer.context;
  const debug = context.getExtension('WEBGL_debug_renderer_info');
  return {
    graphics: context.getParameter(debug ? debug.UNMASKED_RENDERER_WEBGL : context.RENDERER),
    estimatedBytes: renderer.memoryPlan.estimatedBytes,
    bloom: renderer.memoryPlan.bloom,
    requiredMemoryMiB: renderer.memoryPlan.requiredMemoryMiB,
    width: canvas.width,
    height: canvas.height,
    samples: renderer.capabilities.samples,
    hdr: renderer.capabilities.hdr,
    depth: renderer.depth,
    geometryBuffers: renderer.geometryBuffers?.size ?? 0,
    materialTextures: renderer.textures ? [...renderer.textures.keys()].filter(Boolean).length : 0,
    skinTextures: renderer.skinTextures?.size ?? 0,
    morphTextures: renderer.morphTextures?.size ?? 0,
    gpuBuffers: renderer.buffers?.length ?? 0,
    drawBatches: renderer.batches?.length ?? 0,
    renderer: 'webgl2',
    ...(renderer.previewFallback ? { rendererFallback: renderer.previewFallback } : {}),
    ...(diagnostics.length ? { diagnostics } : {}),
  };
}

function webGpuRenderInfo(renderer, diagnostics) {
  return {
    graphics: renderer.graphics,
    estimatedBytes: renderer.memoryPlan.estimatedBytes,
    bloom: renderer.memoryPlan.bloom,
    requiredMemoryMiB: renderer.memoryPlan.requiredMemoryMiB,
    width: canvas.width,
    height: canvas.height,
    samples: renderer.samples,
    hdr: renderer.hdr,
    depth: false,
    // The same counts the WebGL2 renderer reports, so a look shows geometry and buffers coming and going on either renderer.
    // Skins and morphs draw on WebGL2 in the preview, so a WebGPU scene has no skin or morph textures.
    geometryBuffers: new Set(renderer.sceneParts.map(part => part.geometry)).size,
    materialTextures: renderer.gpuTextures?.length ?? 0,
    skinTextures: 0,
    morphTextures: 0,
    gpuBuffers: renderer.gpuBuffers?.length ?? 0,
    drawBatches: renderer.batches?.length ?? 0,
    renderer: 'webgpu',
    ...(diagnostics.length ? { diagnostics } : {}),
  };
}

// Sequence frames arrive as catalog image bytes keyed by asset id; decodeCatalogImage turns each into pixels.
async function decodeSequenceFrame(id, base64) {
  return decodeCatalogImage(id, bytesFromBase64(base64));
}

// HDRI and .cube files a recipe names, by bundled name or catalog ID: { kind: 'environment', base64 } or { kind: 'look', text }.
function registerLookData(lookData) {
  for (const [reference, entry] of Object.entries(lookData ?? {})) {
    if (entry.kind === 'environment') registerCatalogEnvironment(reference, parseRadianceHdr(bytesFromBase64(entry.base64)));
    else registerCatalogLook(reference, parseCube(entry.text));
  }
}

// Grid files (.67vg) a recipe's grid volumes name, base64 by file name. The page has no file access, so the server reads them and names them here;
// registering decodes each one and refuses a file over the grid byte limit.
function registerGridData(gridData) {
  for (const [name, base64] of Object.entries(gridData ?? {})) registerVolumeGrid(name, bytesFromBase64(base64));
}

async function loadSequenceFrames(pool, sequenceData) {
  for (const [id, base64] of Object.entries(sequenceData ?? {})) {
    if (pool.has(id)) continue;
    try {
      pool.set(id, await decodeSequenceFrame(id, base64));
      registerSkyboxFace(id, pool.get(id));
      registerPuddleMask(id, pool.get(id));
    } catch (error) {
      if (error instanceof RangeError) throw error;
      throw new Error(`Sequence frame ${id.slice(0, 12)} is not a PNG, JPEG or WebP image the browser can decode.`);
    }
    const decodedBytes = [...pool.values()].reduce((total, frame) => total + frame.data.length, 0);
    if (decodedBytes > TEXTURE_SEQUENCE_LIMITS.maxDecodedBytes) {
      pool.delete(id);
      throw new RangeError(`Sequence frames decode to more than ${TEXTURE_SEQUENCE_LIMITS.maxDecodedBytes / 1048576} MiB. Use fewer or smaller frames.`);
    }
  }
  return pool;
}

// A picture that only a reference image or the frame overlay needed stays in the pool for undo and checkpoints until the pool is
// full; then the ones the scene no longer names are dropped, and a restored state that names one draws no plane or overlay image.
function reclaimUnusedReferenceFrames(record) {
  const recipe = record.scene.exportRecipe();
  const needed = new Set([...referenceImageIds(recipe), ...textureFrameIds(recipe), ...frameOverlayImageIds(recipe)]);
  let reclaimed = false;
  for (const id of record.referenceOnlyFrames) {
    if (needed.has(id)) continue;
    record.sequenceFrames.delete(id);
    record.referenceOnlyFrames.delete(id);
    if (record.frameOverlayPicture?.id === id) record.frameOverlayPicture = null;
    reclaimed = true;
  }
  return reclaimed;
}

async function loadFramesForEdit(record, sequenceData, operations) {
  record.referenceOnlyFrames ??= new Set();
  const fresh = Object.keys(sequenceData).filter(id => !record.sequenceFrames.has(id));
  try {
    await loadSequenceFrames(record.sequenceFrames, sequenceData);
  } catch (error) {
    if (!(error instanceof RangeError) || !reclaimUnusedReferenceFrames(record)) throw error;
    await loadSequenceFrames(record.sequenceFrames, sequenceData);
  }
  const textureIds = new Set(textureFrameIds(operations));
  for (const id of record.referenceOnlyFrames) if (textureIds.has(id)) record.referenceOnlyFrames.delete(id);
  const reclaimableIds = new Set([...referenceImageIds(operations), ...frameOverlayImageIds(operations)]);
  for (const id of fresh) if (reclaimableIds.has(id) && !textureIds.has(id)) record.referenceOnlyFrames.add(id);
}

// Each frame change is one updateTexture per renderer. A renderer starts on frame 0, the image its descriptor holds.
const uploadedFrames = new WeakMap();
function syncSequenceTextures(record) {
  const uploaded = uploadedFrames.get(record.renderer) ?? new Map();
  uploadedFrames.set(record.renderer, uploaded);
  for (const { descriptor, index, image } of record.scene.sequenceTextures?.() ?? []) {
    if ((uploaded.get(descriptor) ?? 0) === index) continue;
    if (!record.renderer.textures.has(descriptor)) continue;
    record.renderer.updateTexture(descriptor, { image });
    uploaded.set(descriptor, index);
  }
}

// Decodes the frames the host supplied for a motion time, hands them to their streamed sequences and drops the frames outside
// the window of that time. Returns the decoded bytes that stay.
async function loadStreamedFrames(scene, motionTime, sequenceData) {
  const sequences = scene.sequenceTextures?.() ?? [];
  for (const [id, base64] of Object.entries(sequenceData ?? {})) {
    try {
      supplyStreamedFrame(sequences, id, await decodeSequenceFrame(id, base64));
    } catch (error) {
      if (error instanceof RangeError) throw error;
      throw new Error(`Sequence frame ${id.slice(0, 12)} is not a PNG, JPEG or WebP image the browser can decode.`);
    }
  }
  return retainStreamedWindow(sequences, motionTime, TEXTURE_SEQUENCE_LIMITS.maxDecodedBytes);
}

function drawnSceneParts(scene) {
  return clayPartsFor(scene.parts, Boolean(scene.environment.clay));
}

function sceneIsTextured(scene) {
  // A material snippet adds code to the colour and shadow programs, which only a new renderer compiles.
  const parts = drawnSceneParts(scene);
  return hasPatternTextures(parts) || (!scene.environment.clay && (scene.sequenceTextures?.().length ?? 0) > 0) || parts.some(part => part.material.snippet);
}

// replaceParts streams only untextured parts, so a topology change around pattern textures takes a new renderer.
// A material snippet is compiled alone first, so a compile error names the snippet's own lines and the running renderer stays.
function probeSnippets(scene) {
  if (agentSceneModuleLoaded('materialSnippet')) agentSceneModule('materialSnippet').probeMaterialSnippets(scene.parts);
}

// A frame of a textured scene that changes only a rigid untextured mesh (the sea of an oceanTime track) keeps its renderer:
// replaceParts retains every batch whose parts did not change, textures included, and refuses the rest before it touches a
// batch, so the caller rebuilds. A material snippet or a texture sequence needs a program or texture state only a new renderer has.
function replacedBesideTextures(record) {
  if (record.asset || record.scene.parts.some(part => part.material.snippet) || (record.scene.sequenceTextures?.().length ?? 0) > 0) return false;
  try {
    record.renderer.replaceParts(drawnSceneParts(record.scene));
    return true;
  } catch {
    return false;
  }
}

function hasDeformingOrMorphChange(renderer, renderParts) {
  const incoming = new Set(renderParts);
  const locations = renderer.partLocations;
  if (renderParts.some(part => !locations?.has(part) && (part.skin || part.morph || part.geometry?.morphTargets || part.geometry?.skinIndices))) {
    return true;
  }
  for (const [part, location] of locations ?? []) {
    if (!incoming.has(part) && (location.skin || location.morph || location.morphTargets || location.skinIndices)) {
      return true;
    }
  }
  return false;
}

function rebuildRenderer(record) {
  probeSnippets(record.scene);
  record.renderer.dispose();
  record.renderer = null;
  resetCanvas();
  record.renderer = initializeRenderer(record.scene, record.options, record.webGl2Pin);
  record.shadowKey = null;
}

// While a motion time is sampled (a render job, a look at a time), the automatic floor is fixed by the pose at time 0, so
// shards flying out of a physics bake or a part driving away never resize it, flip it on or off, or move the horizon.
// A scene with no motion time reads its own pose each draw, as before.
const motionGrounds = new WeakMap();

function automaticGroundPlacement(scene) {
  const frozen = motionGrounds.get(scene);
  if (scene.motionTime != null && frozen?.revision === scene.revision) {
    return frozen.placement;
  }
  return agentGroundPlacement(scene.parts, scene.environment);
}

function sampleMotionTime(scene, time) {
  if (motionGrounds.get(scene)?.revision !== scene.revision) {
    sampleMotionAtZeroForGround(scene, time);
    motionGrounds.set(scene, { revision: scene.revision, placement: agentGroundPlacement(scene.parts, scene.environment) });
  }
  scene.sampleMotion(time);
}

// The automatic floor (src/agent-ground.js) follows the scene's lowest geometry. A renderer gains or loses it only
// through a new renderer, so a floor that appears or disappears (a part now forms one, or environment.ground changed) rebuilds.
function syncAutomaticGround(record) {
  const placement = automaticGroundPlacement(record.scene);
  if (Boolean(placement) !== Boolean(record.renderer.groundPart)) {
    rebuildRenderer(record);
    record.renderer.resize();
    return;
  }
  if (placement) {
    placeAgentGround(record.renderer.groundPart, placement);
    record.renderer.updateParts([...drawnSceneParts(record.scene), record.renderer.groundPart]);
  }
}

// A renderer takes its cascades at construction, so a change of the count (or of the extent that picks it) rebuilds.
function syncShadowCascades(record) {
  const count = cascadeCountFor(record.scene);
  if (count !== (record.renderer.shadowCascades?.count ?? 0)) {
    rebuildRenderer(record);
    record.renderer.resize();
  }
}

// A textured scene took a new renderer for every pose that moved its sea, so each frame fitted its shadow cascades exactly. The
// kept renderer holds the wider fits of a moving camera (cascaded-shadows.js chooseFit), which shade the textured land
// differently, so it forgets them when the sea moves to a new time (#3038).
function forgetShadowFitsOfMovedSea(record) {
  const { scene, renderer } = record;
  if (!record.rendererTextured || !renderer.shadowCascades || scene.motionTime === record.seaFitTime) return;
  record.seaFitTime = scene.motionTime;
  if (scene.parts.some(part => isReindexedGeometry(part.geometry))) renderer.shadowCascades.forgetFits();
}

// Reference images (src/reference-images.js) are planes the renderer gets beside the scene parts, never inside them. A preview draw
// asks for them (referenceImages: true), a render job frame says false, and any other draw keeps what the renderer holds.
// A renderer takes its parts at construction, so a change of the planes builds a new one, and a final render never carries them.
function syncReferenceImages(record, shown) {
  const entries = shown ? record.scene.environment.referenceImages : null;
  const parts = referenceImageParts(entries, record.sequenceFrames, record.scene.parts);
  const key = referencePartsKey(entries, parts);
  if (key === (record.referenceKey ?? referencePartsKey(null, []))) return;
  const previous = { key: record.referenceKey, options: record.options };
  record.referenceKey = key;
  record.options = { ...record.options, referenceParts: parts };
  try {
    rebuildRenderer(record);
  } catch (error) {
    // The next call rebuilds the renderer from these options, so a plane set the budget refuses must not stay in them.
    record.referenceKey = previous.key;
    record.options = previous.options;
    throw error;
  }
  record.renderer.resize();
  record.rendererTopology = record.scene.topologyRevision;
  record.rendererClay = Boolean(record.scene.environment.clay);
  record.rendererTextured = sceneIsTextured(record.scene);
}

function prepareDraw(record, time = 0, camera = record.scene.camera, frameOptions = {}) {
  // A heavy edit ranks its coplanar triangles right after it returns (#2905); a frame never draws them unranked.
  record.scene.settleFlush?.();
  if (!record.renderer) throw new Error('The scene renderer is leased to a render job.');
  if (record.renderer.previewBackend === 'webgpu' && webGpuRendererLost(record.renderer)) {
    pinWebGl2(record, 'the WebGPU device was lost');
  } else if (record.renderer.previewBackend !== 'webgpu' && record.renderer.context.isContextLost()) {
    throw new Error('The render context was lost. Export the recipe and dispose this session.');
  }
  syncPreviewRenderer(record, frameOptions);
  // Shrink the existing target first so a smaller look can recover a staging-budget failure.
  record.renderer.resize();
  if (frameOptions.referenceImages !== undefined) syncReferenceImages(record, frameOptions.referenceImages);
  const clayActive = Boolean(record.scene.environment.clay);
  const renderParts = drawnSceneParts(record.scene);
  if (record.rendererTopology !== record.scene.topologyRevision || record.rendererClay !== clayActive) {
    const textured = sceneIsTextured(record.scene);
    // replaceParts refuses skinned and morphed parts, so an edited imported part takes a new renderer as well.
    const replacedInPlace = textured && record.rendererTextured && replacedBesideTextures(record);
    // The WebGPU renderer takes its parts at construction, so a new layout builds a new one.
    const rebuilds = textured || record.rendererTextured || record.asset || record.options.referenceParts?.length || record.renderer.previewBackend === 'webgpu';
    if (!replacedInPlace && (rebuilds || hasDeformingOrMorphChange(record.renderer, renderParts))) {
      rebuildRenderer(record);
    } else if (!replacedInPlace) {
      record.renderer.replaceParts(renderParts);
    }
    record.rendererTextured = textured;
    record.rendererTopology = record.scene.topologyRevision;
    record.rendererClay = clayActive;
    record.renderer.resize();
  } else if (record.renderer.previewBackend === 'webgpu' && record.renderer.materialMapKey !== webGpuMaterialMapKey(renderParts, record.scene.environment.viewTransform)) {
    rebuildRenderer(record);
    record.renderer.resize();
  } else {
    try {
      record.renderer.updateParts(renderParts);
    } catch (error) {
      // A material-only edit can change WebGL texture bindings without a topology change.
      if (error.code !== 'RENDERER_REBUILD_REQUIRED') throw error;
      rebuildRenderer(record);
      record.rendererTextured = sceneIsTextured(record.scene);
      record.renderer.resize();
    }
  }
  // Cloth and a sea driven by an ocean time track rewrite their geometry in place, so a seek only uploads the new values.
  for (const part of record.scene.parts) {
    if (!isLiveGeometry(part.geometry)) continue;
    const { positions, normals, skyVisibility, indices } = part.geometry;
    updatePartVertices(record.renderer, part, positions, normals, { skyVisibility, ...(isReindexedGeometry(part.geometry) && { indices }) });
  }
  forgetShadowFitsOfMovedSea(record);
  syncAutomaticGround(record);
  syncShadowCascades(record);
  syncSequenceTextures(record);
  const { stage } = frameOptions;
  // A shot's stage override (src/film-timeline.js resolveShotStage): its lighting setup, display look and sky replace the scene's for this frame.
  const environment = stage?.environment ? { ...record.scene.environment, ...environmentPatchWithSetup(stage.environment) } : record.scene.environment;
  // A scene that is not a world draws no sky, so the stage colour behind the frame is the clear colour; every draw sets or clears it.
  // A flat backdrop (a background the shot sets itself) goes to the renderer as frame.flatBackground, which draws that colour exactly.
  const stageClearColour = stage?.background && !stage.flatBackground && !record.options.transparent ? encodedColour(stage.background) : null;
  if (stageClearColour || record.stageBackgroundSet) {
    record.renderer.setBackground(stageClearColour);
    record.stageBackgroundSet = Boolean(stageClearColour);
  }
  const effects = record.scene.effects;
  const shadow = fitAgentShadow(record.scene.shadow, record.scene.parts);
  const shadowKey = JSON.stringify([environment.lightDirection, shadow]);
  if (record.shadowKey !== shadowKey) {
    record.renderer.shadowBounds = resolveAgentShadow(shadow, environment.lightDirection);
    record.renderer.shadowsDirty = true;
    record.shadowKey = shadowKey;
  }
  if (record.renderer.previewBackend !== 'webgpu') record.renderer.world = environment.world;
  syncMeshBlend(record);
  const postPasses = record.scene.postPasses ?? [];
  record.renderer.userPasses?.set(postPasses);
  record.renderer.userPasses?.setAntialias(record.scene.postPassesAntialias);
  record.renderer.pixelGrid?.set(record.scene.pixelGrid);
  applyRecipeWindHeading(record.renderer, environment);
  const { objectMotion, referenceImages: _referenceImages, stage: _stage, ...renderOptions } = frameOptions;
  const drawnEffects = renderOptions.effects ?? effects;
  const stagedEffects = stage?.exposure === undefined ? drawnEffects : { ...drawnEffects, exposure: stage.exposure };
  const frame = { ...camera, environment: agentLitEnvironment(renderParts, environment, Boolean(record.renderer.groundPart)), effects, exposure: stage?.exposure ?? effects.exposure, ...(stage?.flatBackground ? { flatBackground: displayExactClear(stage.flatBackground, record.renderer.hdr).slice(0, 3) } : {}), time, lines: environment.lines, ...windFrame(environment), ...renderOptions, effects: effectsWithFStop(stagedEffects, camera) };
  // passTime only sets the clock of user passes, which a WebGPU scene never has, so it does not hold the frame back.
  const frameRefusal = record.renderer.previewBackend === 'webgpu' ? webGpuFrameRefusal({ ...frame, passTime: undefined }, record.renderer) : null;
  if (frameRefusal) {
    pinWebGl2(record, frameRefusal);
    return prepareDraw(record, time, camera, frameOptions);
  }
  return { frame, objectMotion, postPasses };
}

// What a draw asks for that only the WebGL2 renderer has, known before the frame is built.
function webGl2OnlyDrawRequest({ stage, objectMotion, pass }) {
  if (pass) return `the ${pass} view draws on WebGL2`;
  if (stage) return 'a timeline shot draws on WebGL2';
  if (objectMotion) return 'object motion blur draws on WebGL2';
  return null;
}

// A frame WebGPU cannot draw keeps the scene on WebGL2 until its next edit, so the looks between two edits match.
function pinWebGl2(record, reason) {
  record.webGl2Pin = { revision: record.scene.revision, reason };
}

function cachedRendererChoice(record) {
  const { scene, options, webGl2Pin } = record;
  const cached = record.rendererChoice;
  if (cached && cached.revision === scene.revision && cached.topology === scene.topologyRevision && cached.options === options && cached.pin === webGl2Pin) {
    return cached.choice;
  }
  const choice = previewRendererChoice(scene, options, webGl2Pin);
  record.rendererChoice = { revision: scene.revision, topology: scene.topologyRevision, options, pin: webGl2Pin, choice };
  return choice;
}

// Under `auto` an edit can move a scene between WebGPU and WebGL2. The WebGPU renderer also takes `world` at construction.
function syncPreviewRenderer(record, frameOptions) {
  if (record.options.renderer !== 'auto') return;
  const drawRefusal = record.renderer.previewBackend === 'webgpu' ? webGl2OnlyDrawRequest(frameOptions) : null;
  if (drawRefusal) pinWebGl2(record, drawRefusal);
  const choice = cachedRendererChoice(record);
  const current = record.renderer.previewBackend ?? 'webgl2';
  if (choice.renderer === 'webgl2' && current === 'webgl2') {
    record.renderer.previewFallback = choice.reason;
    return;
  }
  if (choice.renderer === 'webgpu' && current === 'webgpu' && record.renderer.world === Boolean(record.scene.environment.world)) return;
  rebuildRenderer(record);
  record.rendererTopology = record.scene.topologyRevision;
  record.rendererClay = Boolean(record.scene.environment.clay);
  record.rendererTextured = sceneIsTextured(record.scene);
}

function renderPreparedFrame(record, { frame, objectMotion, postPasses }) {
  const effects = record.scene.effects;
  // Object motion blur, a mask by parts and a user pass with `objects` all read the object ID pass.
  let needsObjectIds = Boolean(objectMotion) || postPasses.some(pass => pass.objects);
  if (effects.colorBalance || effects.colorCorrection || effects.sunRays || effects.glare || effects.lensDistortion || effects.chromaticAberration || effects.scanlines || effects.stylize || effects.composite || effects.localToneMapping) {
    const postSteps = agentSceneModule('postSteps');
    postSteps.installPostSteps(record.renderer);
    needsObjectIds ||= postSteps.usesObjectMask(postSteps.resolvePostSteps(frame.effects));
  }
  if (objectMotion) {
    // Object motion blur reads each pixel's part from the object ID pass, drawn first; the lit frame then smears along each part's motion.
    const { installObjectMotionBlur, packObjectMotion } = agentSceneModule('objectMotionBlur');
    if (!frame.pass) installObjectMotionBlur(record.renderer);
    if (!frame.pass) record.renderer.render({ ...frame, pass: 'objectId', previousCamera: undefined });
    frame.objectMotion = packObjectMotion(record.renderer, objectMotion.current, objectMotion.previous);
  } else if (needsObjectIds && !frame.pass) {
    // A mask by parts reads the same pass.
    record.renderer.render({ ...frame, pass: 'objectId', previousCamera: undefined });
  }
  record.renderer.render(frame);
  // WebGPU reports a bad draw through the device's error scopes and its lost promise, not a polled code.
  const error = record.renderer.previewBackend === 'webgpu' ? 0 : record.renderer.context.getError();
  if (error !== 0) {
    throw new Error(`WebGL render failed with error ${error}.`);
  }
  drawFrameOverlay(record, frame);
}

// The frame overlay of the scene (src/frame-overlay.js): type and a catalog image painted on a 2D canvas and laid over the lit
// 8-bit frame, after the grade, grain and scanlines. A pass, float output and a transparent frame keep their exact values, so
// they draw none. In a fade the overlay dims with the frame.
let frameOverlaySurfaces = null;
// One picture is kept, the one the overlay draws now, so swapping images never piles up canvases. Null when the pool dropped it.
function frameOverlayPicture(record, id) {
  const cached = record.frameOverlayPicture;
  const frame = record.sequenceFrames?.get(id);
  if (!frame) return null;
  if (cached?.id === id && cached.frame === frame) return cached.picture;
  const picture = document.createElement('canvas');
  picture.width = frame.width;
  picture.height = frame.height;
  const pixels = new Uint8ClampedArray(frame.data.buffer, frame.data.byteOffset, frame.data.byteLength);
  picture.getContext('2d').putImageData(new ImageData(pixels, frame.width, frame.height), 0, 0);
  record.frameOverlayPicture = { id, frame, picture };
  return picture;
}

function compositeOverlay(record, surface, options) {
  if (record.renderer.previewBackend === 'webgpu') {
    record.renderer.drawOverlayCanvas(surface, options);
  } else {
    drawOverlayCanvas(canvas, surface, options);
  }
}

function drawFrameOverlay(record, frame) {
  const overlay = record.scene.environment.frameOverlay;
  if (!overlay || frame.pass || frame.outputFramebuffer || record.options.transparent) return;
  frameOverlaySurfaces ??= { surface: document.createElement('canvas'), scratch: document.createElement('canvas') };
  const { surface, scratch } = frameOverlaySurfaces;
  const { width, height } = canvas;
  if (surface.width !== width || surface.height !== height) {
    surface.width = width;
    surface.height = height;
  }
  const picture = overlay.image ? frameOverlayPicture(record, overlay.image.image) : null;
  const drawn = picture ? overlay : { ...overlay, image: undefined };
  paintFrameOverlay(surface.getContext('2d'), drawn, { width, height, picture, scratch });
  compositeOverlay(record, surface, { brightness: 1 - (frame.fade ?? 0) });
}

function draw(record, time = 0, camera = record.scene.camera, frameOptions = {}) {
  renderPreparedFrame(record, prepareDraw(record, time, camera, frameOptions));
}

// Timeline overlays (#4355): painted on one 2D canvas the size of the drawing buffer, then laid over the frame by the compositor.
let overlayRuntime = null;

function decodeBase64(base64) {
  const text = atob(base64);
  const bytes = new Uint8Array(text.length);
  for (let index = 0; index < text.length; index++) bytes[index] = text.charCodeAt(index);
  return bytes.buffer;
}

async function createOverlayRuntime(fonts) {
  for (const font of fonts) {
    const face = new FontFace(OVERLAY_FONT_FAMILY, decodeBase64(font.data), { weight: OVERLAY_FONT_WEIGHTS, unicodeRange: font.unicodeRange });
    await face.load();
    if (face.status !== 'loaded') throw new Error(`The overlay font ${OVERLAY_FONT_FAMILY} did not load (status ${face.status}), so text would draw in a fallback font. Reinstall the package.`);
    document.fonts.add(face);
  }
  await document.fonts.ready;
  const surface = document.createElement('canvas');
  return { surface, context: surface.getContext('2d') };
}

// A group aims at the combined bounds of the visible mesh parts below it; a node with none (an empty, a hidden mesh) has no centre, so its callout is hidden, as one behind the camera is.
// A mesh node can hold children too (a decal sign is a plane under a part), so every target reads the node tree. Exporting the
// recipe is the costly step, so the list is kept per scene revision rather than read each frame.
function recipeNodesOf(record) {
  const { scene } = record;
  if (record.overlayNodes?.revision !== scene.revision || record.overlayNodes.scene !== scene) {
    record.overlayNodes = { scene, revision: scene.revision, nodes: scene.exportRecipe().nodes ?? [] };
  }
  return record.overlayNodes.nodes;
}

// One measurement per frame serves every callout, and a skinned or morphed target is measured as drawn, not at rest (#4414).
function calloutCentresOf(record, overlays) {
  return createCalloutCentres({ nodes: recipeNodesOf(record), targets: overlays.map(overlay => overlay.target), measureParts: names => drawnBoundsOf(record.scene, names) });
}

function drawTimelineOverlays(record, overlays, shotName, dip) {
  if (!overlayRuntime) throw new Error('A frame with overlays needs prepareOverlays before the first frame.');
  const { surface, context } = overlayRuntime;
  const { width, height } = canvas;
  if (surface.width !== width || surface.height !== height) {
    surface.width = width;
    surface.height = height;
  }
  const viewProjection = record.renderer.viewProjection;
  const nodeCentreOf = calloutCentresOf(record, overlays);
  const projectTarget = target => {
    const worldPoint = Array.isArray(target) ? target : nodeCentreOf(target);
    return worldPoint ? projectWithViewProjection(viewProjection, worldPoint, width, height) : null;
  };
  const layers = overlays.map(overlay => ({ ...overlay, id: `${shotName}/${overlay.id}` }));
  const evaluated = paintOverlayShot(context, { overlays: layers }, 0, { width, height, projectTarget });
  compositeOverlay(record, surface, dip);
  return auditOverlayLayout(evaluated, { width, height }).findings;
}

// The outgoing shot of a crossfade: the scene at that shot's own clock, camera and depth of field, drawn as a still of the lit image.
function drawTimelineShot(record, { motionTime, cameraOverrides, depthOfFieldOverrides, rendererTime, stage }) {
  record.scene.setStageHiddenNodes(stage?.hiddenNodes ?? []);
  if (motionTime !== undefined) {
    if (record.asset) record.scene.sampleFrame({ motionTime });
    else sampleMotionTime(record.scene, motionTime);
  }
  const camera = cameraOverrides ? withCameraOverrides(record.scene.camera, cameraOverrides) : undefined;
  const effects = depthOfFieldOverrides
    ? { ...record.scene.effects, depthOfField: { ...record.scene.effects.depthOfField, ...depthOfFieldOverrides } }
    : undefined;
  draw(record, rendererTime, camera, { referenceImages: false, ...(motionTime === undefined ? {} : { passTime: motionTime }), ...(effects ? { effects } : {}), ...(stage ? { stage } : {}) });
}

// The radius of each node's `blend`, by part name. Checked again only when the scene revision changes; a bad value throws here
// with the field's message, which the render reports.
function syncMeshBlend(record) {
  // Mesh blend is installed on the WebGL2 renderer only; a scene that blends draws there (webGl2OnlyPreviewFeature).
  if (!record.renderer.meshBlend) return;
  if (record.blendRevision === record.scene.revision && record.blendRenderer === record.renderer) return;
  record.blendRevision = record.scene.revision;
  record.blendRenderer = record.renderer;
  const radii = new Map();
  for (const node of record.scene.exportRecipe().nodes ?? []) {
    if (node.blend !== undefined) radii.set(node.id, normalizeBlend(node.blend).radius);
  }
  record.renderer.meshBlend.radii = radii;
}

const PROFILE_FRAME_SECONDS = 1 / 60;

// effects.autoExposure picks its exposure from a drawn frame, so scene_inspect draws one at time 0 and reports what the meter chose.
// The WebGPU meter runs on the GPU and answers only through an asynchronous read, so this synchronous report measures on WebGL2 until the next edit.
function reportChosenExposure(record, inspection) {
  const autoExposure = inspection.look?.autoExposure;
  if (!autoExposure || !record.renderer) return;
  if (record.renderer.previewBackend === 'webgpu') pinWebGl2(record, 'the chosen exposure is read from the WebGL2 meter');
  draw(record, 0);
  const chosen = record.renderer.autoExposure;
  if (chosen) autoExposure.chosen = { exposure: chosen.exposure, target: chosen.target, meteredLuminance: chosen.luminance };
}

// What the scene costs to draw as it stands: frame time over real frames at the preview size, the draw calls and triangles
// the GPU receives in one frame, the texture memory the renderer holds and the nodes with the most triangles.
function profileScene(record, frames) {
  // The frame timer reads WebGL2 queries, so a profile measures the scene on WebGL2 until its next edit.
  if (record.renderer.previewBackend === 'webgpu') {
    pinWebGl2(record, 'a profile measures the WebGL2 renderer');
    draw(record, 0);
  }
  const { renderer } = record;
  const measured = profileFrames({ context: renderer.context, frames, drawFrame: index => draw(record, index * PROFILE_FRAME_SECONDS) });
  return {
    ...measured,
    textureBytes: renderer.textureBytes ?? 0,
    splatBytes: renderer.splatBytes ?? 0,
    width: canvas.width,
    height: canvas.height,
    heaviestNodes: heaviestNodes(record.scene.parts),
  };
}

function renderStatus(record) {
  const render = renderInfo(record.renderer);
  record.lastRender = render;
  return {
    sessionId: record.sessionId,
    revision: record.scene.revision,
    topologyRevision: record.scene.topologyRevision,
    render,
  };
}

function bvhCacheFor(record) {
  return record.scene?.bvhCache ?? (record.fallbackBvhCache ??= createSceneBvhCache());
}

function sceneGateFindings(record, maxFindings = 16) {
  if (!record || record.asset || typeof record.scene?.exportRecipe !== 'function') {
    return [];
  }
  const report = runSceneGate({
    recipe: record.scene.exportRecipe(),
    parts: record.scene.parts,
    revision: record.scene.revision,
    bvhCache: bvhCacheFor(record),
  }, { maxFindings });
  return report.findings ?? [];
}

function sceneLint(record) {
  if (!record || record.asset || typeof record.scene?.exportRecipe !== 'function') {
    return {};
  }
  const report = runSceneGate({
    recipe: record.scene.exportRecipe(),
    parts: record.scene.parts,
    revision: record.scene.revision,
    bvhCache: bvhCacheFor(record),
  }, { maxFindings: 5 });
  return report.findings.length > 0 ? { lint: report } : {};
}

function status(record) {
  const { sessionId, revision, topologyRevision, render } = renderStatus(record);
  return { sessionId, revision, topologyRevision, inspection: record.scene.inspect(), render, ...sceneLint(record) };
}

// The answer to an edit stays short: it holds no node list, because every answer stays in the agent's context.
// An agent that needs the node list calls scene_inspect. The scene's own warnings (closed room without a bake, stale bake,
// coplanar overlap, ignored material fields) still ride along, only when there are any.
function sceneDiagnostics(record) {
  return record.scene.editDiagnostics();
}

// An edit that released old undo steps to fit the vertex budget says so, so the agent does not rely on them.
function undoReleaseNote(record) {
  const released = record.scene.releasedRevisions ?? 0;
  return released > 0 ? { undoNote: `Released ${released} oldest undo revision${released === 1 ? '' : 's'} to fit maxVertices; newer ones still undo.` } : {};
}

function mutationStatus(record) {
  try {
    draw(record);
    return { ...renderStatus(record), ...sceneDiagnostics(record), ...sceneLint(record), ...undoReleaseNote(record), committed: true, renderSucceeded: true };
  } catch (error) {
    return {
      sessionId: record.sessionId,
      revision: record.scene.revision,
      render: record.lastRender ?? null,
      ...sceneDiagnostics(record),
      ...sceneLint(record),
      ...undoReleaseNote(record),
      committed: true,
      renderSucceeded: false,
      renderError: error.message,
    };
  }
}

// Draw the overlays and visible part labels onto an offscreen 2D copy so the WebGL canvas stays unmarked.
function composeAnnotatedPng({ labels, overlays, width, height, camera, viewProjection, nodes, parts, findings, objectIdPixels, idToNodeId }) {
  if (!labels && (!overlays || overlays.length === 0)) {
    return { data: canvas.toDataURL('image/png').split(',')[1], overlayReport: undefined };
  }
  const composed = document.createElement('canvas');
  composed.width = canvas.width;
  composed.height = canvas.height;
  const context = composed.getContext('2d');
  context.drawImage(canvas, 0, 0);
  let overlayReport;
  if (overlays && overlays.length > 0) {
    overlayReport = paintOverlays(context, {
      overlays,
      width,
      height,
      offsetX: 0,
      offsetY: 0,
      camera,
      viewProjection,
      nodes,
      parts,
      findings,
      objectIdPixels,
      idToNodeId,
    });
  }
  if (labels) {
    paintLabels(context, labels, 0, 0);
  }
  return {
    data: composed.toDataURL('image/png').split(',')[1],
    overlayReport,
  };
}

// A canvas keeps the first kind of context it gave, so a swap between WebGL2 and WebGPU takes a new canvas.
function resetCanvas() {
  if (canvasContext !== 'webgpu') canvas.getContext('webgl2')?.getExtension('WEBGL_lose_context')?.loseContext();
  canvasContext = null;
  const replacement = document.createElement('canvas');
  canvas.replaceWith(replacement);
  canvas = replacement;
}

// The cascade code is a loaded module, so a scene with one shadow map never runs it.
function cascadeCountFor(scene) {
  return agentSceneModule('cascades').effectiveShadowCascades(scene.environment, fitAgentShadow(scene.shadow, scene.parts));
}

// Wind strength of the recipe; absent keeps the renderer default. The heading is applied by applyRecipeWindHeading.
function windFrame(environment) {
  if (!environment.wind) return {};
  return { wind: environment.wind.strength };
}

// The heading lives in the on-demand world material code, so the core renderer carries nothing for it.
function applyRecipeWindHeading(renderer, environment) {
  if (!agentSceneModuleLoaded('worldMaterials') || (!environment.wind && !renderer.windHeading)) return;
  agentSceneModule('worldMaterials').applyWindHeading(renderer, (environment.wind?.direction ?? 0) * Math.PI / 180);
}

function cascadesFor(scene) {
  const count = cascadeCountFor(scene);
  return count > 0 ? agentSceneModule('cascades').createCascadedShadows({ count }) : null;
}

// The coplanar warnings of a scene stand for its recipe, not for the pose of one frame: while a motion time is sampled, a renderer
// built for another frame (or a layout swapped by replaceParts) reuses them until an edit changes the revision.
const coplanarHeldByScene = new WeakMap();

function coplanarCarryFor(scene) {
  if (!coplanarHeldByScene.has(scene)) coplanarHeldByScene.set(scene, {});
  return { held: coplanarHeldByScene.get(scene), key: () => (scene.motionTime == null ? undefined : scene.revision) };
}

// Probed reflections can round to different blue levels in packed HDR. Keep both backends at half precision.
function previewColorOptions(parts) {
  const hasBlendedWater = parts.some(part => part.material.tag === 'water' && part.material.alphaMode === 'blend');
  return { compactColor: !hasBlendedWater && !parts.some(part => part.material.environmentProbe) };
}

// The options both renderers take for a scene. The WebGL2 renderer adds a readable depth target for its depth effects and passes.
function sceneRendererOptions(scene, { memoryBudgetMiB, backend, transparent = false, tier = 'realtime' }) {
  const placement = automaticGroundPlacement(scene);
  const renderParts = drawnSceneParts(scene);
  return {
    ground: placement ? createAgentGround(placement) : false,
    hdr: true,
    ...previewColorOptions(renderParts),
    world: scene.environment.world,
    environment: agentLitEnvironment(renderParts, scene.environment, Boolean(placement)),
    shadowBounds: resolveAgentShadow(fitAgentShadow(scene.shadow, scene.parts), scene.environment.lightDirection),
    shadowCascades: cascadesFor(scene),
    skyOpenness,
    fogSkyVisibility,
    pixelRatio: 1,
    ...rasterOptionsFor(tier, backend),
    memoryBudgetMiB,
    maximumMemoryBudgetMiB: MEMORY_CEILING_MIB,
    transparent,
    // Every preview and job frame is read back or exported, so none may draw with the fallback post program of a build in flight (#1767).
    exactFrames: true,
  };
}

// The preview wires these into the WebGL2 renderer only, so a scene that uses one draws on WebGL2 under `auto` (#4364). What a
// frame asks for (a pass, a post effect, line art, rain) is judged per frame by webGpuFrameRefusal instead.
function webGl2OnlyPreviewFeature(scene, { transparent = false, referenceParts = [], importedAsset = false }) {
  if (transparent) return 'a transparent preview grades its alpha on WebGL2';
  if (referenceParts.length) return 'reference images draw on WebGL2';
  if (!scene.environment.clay && (scene.sequenceTextures?.().length ?? 0) > 0) return 'image sequences draw on WebGL2';
  if (scene.parts.some(part => isLiveGeometry(part.geometry))) return 'geometry that changes every frame draws on WebGL2';
  if (scene.environment.wind) return 'wind draws on WebGL2';
  if (scene.environment.rain) return 'rain draws on WebGL2';
  if (scene.environment.lines) return 'line art draws on WebGL2';
  if (scene.postPasses?.length) return 'user passes run on WebGL2';
  if (scene.pixelGrid) return 'the pixel grid draws on WebGL2';
  if (agentSceneModuleLoaded('waterReflection') && agentSceneModule('waterReflection').wetMirrorSurface(scene.parts)) return 'the wet-ground mirror draws on WebGL2';
  if (scene.exportRecipe?.().nodes?.some(node => node.blend !== undefined)) return 'mesh blend draws on WebGL2';
  return null;
}

// Which renderer draws the scene: WebGL2 unless the page asked for `auto`, and under `auto` WebGPU when nothing above or in the
// WebGPU support check holds it back. A frame WebGPU refused pins the scene to WebGL2 until its next edit (`pin`).
function previewRendererChoice(scene, options, pin = null) {
  if (options.renderer !== 'auto') return { renderer: 'webgl2' };
  if (pin && pin.revision === scene.revision) return { renderer: 'webgl2', reason: pin.reason };
  const reason = webGl2OnlyPreviewFeature(scene, options)
    ?? webGpuSceneRefusal(carryFrameFlush(scene.parts, [...drawnSceneParts(scene), ...placedGroundParts(scene)]), sceneRendererOptions(scene, options));
  return reason ? { renderer: 'webgl2', reason } : { renderer: 'webgpu' };
}

// The automatic floor is a part like any other, so the support check judges its material too.
function placedGroundParts(scene) {
  const placement = automaticGroundPlacement(scene);
  return placement ? [createAgentGround(placement)] : [];
}

function initializeRenderer(scene, options, pin = null) {
  probeSnippets(scene);
  const choice = previewRendererChoice(scene, options, pin);
  if (choice.renderer === 'webgpu') {
    try {
      return initializeWebGpuRenderer(scene, options);
    } catch (error) {
      resetCanvas();
      choice.renderer = 'webgl2';
      choice.reason = `the WebGPU renderer failed to start: ${error.message}`;
    }
  }
  const renderer = initializeWebGl2Renderer(scene, options);
  if (choice.reason) renderer.previewFallback = choice.reason;
  return renderer;
}

function initializeWebGpuRenderer(scene, options) {
  if (canvasContext && canvasContext !== 'webgpu') resetCanvas();
  canvasContext = 'webgpu';
  const renderer = createWebGpuPreviewRenderer(canvas, drawnSceneParts(scene), { ...sceneRendererOptions(scene, options), viewTransform: scene.environment.viewTransform });
  return installCoplanarDiagnostics(renderer, null, coplanarCarryFor(scene));
}

function initializeWebGl2Renderer(scene, options) {
  if (canvasContext && canvasContext !== 'webgl2') resetCanvas();
  canvasContext = 'webgl2';
  const { referenceParts = [] } = options;
  const renderParts = drawnSceneParts(scene);
  const renderer = installCoplanarDiagnostics(installRenderPasses(installCameraEffects(new CrucibleRenderer(canvas, referenceParts.length ? carryFrameFlush(renderParts, [...renderParts, ...referenceParts]) : renderParts, {
    ...sceneRendererOptions(scene, options),
    depth: true,
  }))), null, coplanarCarryFor(scene));
  // Wet ground with puddles mirrors the scene in them: the parts the scene flagged get the mirror picture (src/water-reflection.js).
  if (agentSceneModuleLoaded('waterReflection')) {
    const water = agentSceneModule('waterReflection');
    water.attachWetMirror(renderer, scene.parts);
  }
  // Outlines, toon light and polylines draw only for a frame that carries environment.lines; user passes run last, on the finished frame.
  // Mesh blend installs before line art, so its stage runs first and the lines draw over the blended colour; it blends only the
  // parts whose nodes carry `blend` (syncMeshBlend), so a recipe without it draws as before.
  // The pixel grid installs last: its blit must follow the user passes.
  return agentSceneModule('pixelGrid').installPixelGrid(agentSceneModule('userPass').installUserPasses(agentSceneModule('lineArt').installLineArt(agentSceneModule('rain').installRain(installMeshBlend(renderer)))));
}

function fitLookSwapBack(record) {
  if (!record.fitLookOriginalScene) return false;
  record.scene = record.fitLookOriginalScene;
  record.fitLookOriginalScene = null;
  forceRendererResync(record);
  return true;
}

// A swapped-in scene can share a topology number with the one it replaces, so the renderer is told to take the new parts.
function forceRendererResync(record) {
  record.rendererTopology = -1;
  record.fallbackBvhCache = null;
  record.lastApplyDiff = null;
}

// Every scene edit an agent tool makes carries this marker, so a part a person locked refuses it (src/agent-locks.js). An imported asset scene cannot carry a lock (its recipe has no node properties), so it skips the marker.
function asAgent(record, options) {
  return record.asset ? options : { ...options, actor: 'agent' };
}

// Camera fields from a timeline shot on top of the sampled camera, checked with the scene's own camera rules.
// A fov override replaces the lens of a focalLength camera (applyCameraFields drops focalLength and sensorWidth), as scene_apply does.
function withCameraOverrides(camera, overrides) {
  const merged = createAgentScene({ format: 'crucible.scene', schemaVersion: 1,
    geometries: [], materials: [], nodes: [], camera: applyCameraFields({ ...camera }, overrides) }).camera;
  validatePreviewCamera(merged);
  return merged;
}

// The camera at the start of the shutter interval, sampled from time so the same seek always gives the same blur.
function previousCameraFor(record, motionTime, forVelocity = false) {
  const shutter = record.scene.effects.motionBlur.shutter || (forVelocity ? 1 / 24 : 0);
  if (shutter <= 0 || motionTime === undefined || record.asset) return undefined;
  record.scene.sampleMotion(Math.max(0, motionTime - shutter));
  const previousCamera = record.scene.camera;
  record.scene.sampleMotion(motionTime);
  return previousCamera;
}

// The parts' world matrices now and at the start of the shutter, sampled from time like the previous camera. Only a scene that
// asks for object blur (and has motion to sample) pays for it; an imported asset animates by skin, which this does not follow.
function objectMotionFor(record, motionTime, forVelocity = false) {
  const { shutter: blurShutter, objects } = record.scene.effects.motionBlur;
  const shutter = blurShutter || (forVelocity ? 1 / 24 : 0);
  if (!(shutter > 0 && (objects > 0 || forVelocity)) || motionTime === undefined || record.asset) return undefined;
  const { sampleWorldMatrices } = agentSceneModule('objectMotionBlur');
  const current = sampleWorldMatrices(record.scene.parts);
  record.scene.sampleMotion(Math.max(0, motionTime - shutter));
  const previous = sampleWorldMatrices(record.scene.parts);
  record.scene.sampleMotion(motionTime);
  return { current, previous };
}

function createPreview(scene, { sessionId, memoryBudgetMiB, backend, transparent = false, tier = 'realtime', lastApplyDiff = null, renderer: requestedRenderer = 'webgl2' }, asset, placedAssets, sequenceFrames) {
  if (leasedRecord) throw new Error('The scene renderer is leased to a render job.');
  validatePreviewCamera(scene.camera);
  const options = { memoryBudgetMiB, backend, transparent, tier, renderer: requestedRenderer, importedAsset: Boolean(asset) || Boolean(placedAssets?.size ?? placedAssets?.length) };
  let renderer;
  try {
    releaseOtherRenderers(null);
    renderer = initializeRenderer(scene, options);
    const record = { scene, renderer, asset, placedAssets, sessionId, options,
      checkpoints: new Map(), evictedCheckpointIds: [], branches: createBranchStore(), rendererTopology: scene.topologyRevision, rendererClay: Boolean(scene.environment.clay), rendererTextured: sceneIsTextured(scene), sequenceFrames,
      fallbackBvhCache: null, lastApplyDiff };
    draw(record);
    const result = status(record);
    if (backend === 'gpu' && /swiftshader|llvmpipe|software/i.test(result.render.graphics)) {
      throw new Error('Hardware GPU rendering was requested, but the browser selected a software renderer.');
    }
    const { evicted, reason } = evictForNewScene(result.inspection.residentGeometryBytes);
    records.set(sessionId, record);
    return evicted.length ? { ...result, evictedSessions: evicted, evictionReason: reason } : result;
  } catch (error) {
    renderer?.dispose();
    // A throwing constructor may already own GPU objects without returning an instance.
    resetCanvas();
    throw error;
  }
}

// Manifold is an optional peer dependency; the runtime serves it from the host's node_modules on this origin.
setManifoldModuleLoader(() => import(/* @vite-ignore */ new URL('/vendor/manifold.js', location.href).href));
// Rapier is the same kind of optional peer: its WASM travels inside the module served from /vendor/rapier.js.
setPhysicsModuleLoader(() => import(/* @vite-ignore */ new URL('/vendor/rapier.js', location.href).href));

// The preview bundle is one file, so the on-demand scene modules load together on the first call and later calls stay
// synchronous. The boolean engine is WebAssembly and loads asynchronously, once, only for calls that need it.

let queryOnly;
let gpuKtx2Decoder = null;
let rgbaKtx2Decoder = null;
const ASSET_DECODE_LIMITS = agentAssetDecodeOptions();
const ASSET_DECODE_LIMITS_WITH_MESH_CHECKS = agentAssetDecodeOptions({ checkMesh: true });

function previewKtx2Decoder(preferRgba = false) {
  if (preferRgba) return (rgbaKtx2Decoder ??= createPreviewKtx2Decoder({ preferRgba: true }));
  return (gpuKtx2Decoder ??= createPreviewKtx2Decoder());
}

// An agent cannot pass loadGltf options, so a limit error names the catalog limits instead of "Fix: pass { ... }".
async function parseCatalogAsset(buffer, { checkMesh = false, largeScene = false } = {}) {
  const defaults = checkMesh ? ASSET_DECODE_LIMITS_WITH_MESH_CHECKS : ASSET_DECODE_LIMITS;
  const options = largeScene ? { ...defaults, maxVertices: 3000000, maxBytes: 256 * 1024 * 1024 } : defaults;
  try {
    try {
      return await parseGltf(buffer, { ...options, decoders: { ktx2: previewKtx2Decoder() } });
    } catch (error) {
      if (!/cannot be resampled to a shared KHR_texture_transform/.test(String(error?.message))) throw error;
      return await parseGltf(buffer, { ...options, decoders: { ktx2: previewKtx2Decoder(true) } });
    }
  } catch (error) {
    throw withCatalogLimitAdvice(error);
  }
}

function disposePlacedAssets(pool) {
  for (const asset of pool?.values() ?? []) asset.dispose();
  pool?.clear();
}

// A recipe that places catalog assets arrives with their bytes, keyed by asset id. Copy 0 serves every still placement and
// each placement that plays a clip takes a copy of its own, since a pose is state of one decoded asset.
async function loadPlacedAssets(pool, value, assetData, largeScene = false) {
  for (const { id, copies } of recipeAssetNeeds(value)) {
    for (let copy = 0; copy < copies; copy++) {
      const key = assetCopyKey(id, copy);
      if (pool.has(key)) continue;
      if (!assetData?.[id]) throw new Error(`Asset ${id.slice(0, 12)} was not supplied. Check asset_catalog for its id.`);
      pool.set(key, await parseCatalogAsset(bytesFromBase64(assetData[id]).buffer, { largeScene }));
    }
  }
}

// A scene created without placed assets gets its pool the first time an edit places one; later edits reuse what is decoded.
async function loadPlacedAssetsIntoSession(record, value, assetData) {
  if (!record.placedAssets) {
    if (typeof record.scene.provideAssets !== 'function') {
      throw new Error('This session holds an imported asset, which cannot place other assets. Create a scene with scene_create, then add the asset node with scene_apply.');
    }
    record.placedAssets = new Map();
    record.scene.provideAssets(record.placedAssets);
  }
  await loadAllAgentSceneModules();
  await loadPlacedAssets(record.placedAssets, value, assetData);
}

// The 331 KB semantic unwrap kernel is fetched from the preview server only for a build that names it.
async function loadSemanticUvFromServer() {
  const response = await fetch(new URL('/vendor/foil_wasm.wasm', location.href));
  if (!response.ok) throw new Error(`The semantic uv_unwrap kernel could not be fetched (HTTP ${response.status}). Use method "conformal" or "angle_based", or reinstall the package so assets/wasm/foil_wasm.wasm exists.`);
  await loadSemanticUv({ wasmBinary: new Uint8Array(await response.arrayBuffer()) });
}

function afterMeshBooleans(value, run) {
  if (!allAgentSceneModulesLoaded()) return loadAllAgentSceneModules().then(() => afterMeshBooleans(value, run));
  const loads = [];
  if (!meshBooleansLoaded() && needsMeshBooleans(value)) loads.push(loadMeshBooleans());
  if (!semanticUvLoaded() && needsSemanticUv(value)) loads.push(loadSemanticUvFromServer());
  if (needsPhysics(value) && (!physicsEngineLoaded() || needsBuoyancy(value))) loads.push(loadPhysicsEngine({ buoyancy: needsBuoyancy(value) }));
  if (!loads.length) return run();
  return Promise.all(loads).then(run);
}

// Heavy kernels (light bake, uv_unwrap, pattern textures) compute on a worker while the page stays responsive;
// the scene is built from the same bytes as on one thread. Reading each part's maps here makes pattern bakes run in the
// same pass, so the renderer later finds them baked.
// Where the work ran, for scene_inspect: kernels served by the worker and run inline (with the reason for any
// fallback), the time of the last scene build, and the longest main-thread task the browser reported since then.
// Long tasks are those over 50 ms, so 0 means none that long.
const longTaskObserver = typeof PerformanceObserver === 'function' && PerformanceObserver.supportedEntryTypes?.includes('longtask')
  ? new PerformanceObserver(() => {})
  : null;
longTaskObserver?.observe({ type: 'longtask' });
const buildReport = { buildMilliseconds: 0, longestBlockMilliseconds: 0, longestLongTaskMilliseconds: 0, longTasks: 0 };

// The long task API skips work run by a remote-debugging call, so a timer also measures how long the page stayed
// unresponsive: the longest delay of a 20 ms tick is the longest stretch the main thread was busy.
const HEARTBEAT_MILLISECONDS = 20;
let lastHeartbeat = performance.now();
setInterval(() => {
  const now = performance.now();
  buildReport.longestBlockMilliseconds = Math.max(buildReport.longestBlockMilliseconds, Math.round(now - lastHeartbeat - HEARTBEAT_MILLISECONDS));
  lastHeartbeat = now;
}, HEARTBEAT_MILLISECONDS);

function drainLongTasks() {
  for (const entry of longTaskObserver?.takeRecords() ?? []) {
    buildReport.longTasks++;
    buildReport.longestLongTaskMilliseconds = Math.max(buildReport.longestLongTaskMilliseconds, Math.round(entry.duration));
  }
}

function startBuildReport() {
  drainLongTasks();
  Object.assign(buildReport, { buildMilliseconds: 0, longestBlockMilliseconds: 0, longestLongTaskMilliseconds: 0, longTasks: 0 });
  lastHeartbeat = performance.now();
  resetKernelStats();
}

function finishBuildReport(startedAt) {
  buildReport.buildMilliseconds = Math.round(performance.now() - startedAt);
}

function kernelReport() {
  drainLongTasks();
  return { ...kernelStats(), ...buildReport };
}

// The runtime can switch workers off (createAgentRuntime kernelWorkers: false) to measure what they buy.
function useKernelWorkers() {
  return kernelWorkersAvailable() && globalThis.__crucibleKernelWorkers !== 'off';
}

async function buildSceneOffMainThread(recipe, options) {
  // A pass that stops at a missing bake keeps the scene it built: the next pass reads the finished bakes from it.
  let built;
  return buildWithKernels(() => {
    built ??= createAgentScene(recipe, {}, options);
    forEachDeferring(built.parts, part => void part.material.map);
    return built;
  });
}

function seekForExport(record, motionTime) {
  if (record.asset) record.scene.sampleFrame({ motionTime });
  else record.scene.sampleMotion(motionTime);
}

// The sun and the area lights go into the file after the export (export-sun-light.js), so the exporter itself stays small.
function sceneLightsOf(recipe) {
  const { lightDirection, keyColor, keyIntensity, sunAngularRadius, areaLights = [] } = recipe.environment ?? {};
  const sun = lightDirection && (keyIntensity ?? 1) > 0 ? { direction: lightDirection, color: keyColor, intensity: keyIntensity, angularRadius: sunAngularRadius } : undefined;
  return { sun, areaLights };
}

// The scene's parts already carry the current pose, including IK and node overrides, so skinned parts export it as is.
// Without a motionTime the recipe's node tracks are baked into one clip with the bone clip, and the camera and the point
// and spot lights are written beside the parts. `written` tells omittedFromGlb what the file now carries.
function posedExport(record, { bakeMotion }) {
  const { scene } = record;
  const recipe = scene.exportRecipe();
  const rig = scene.rigExport?.() ?? { nodes: [], clips: [] };
  const options = rig.nodes.length ? { ...rig } : {};
  const written = { boneIds: rig.clips.length ? rig.nodes.map(node => node.id) : [] };
  if (bakeMotion && hasBakedNodeTracks(recipe)) {
    const clip = motionClip(recipe.motion, bakeMovingPartTracks(scene, recipe.motion), rig.clips[0]);
    if (clip) options.clips = [clip];
    written.nodeTracks = true;
  }
  if (recipe.camera) {
    options.camera = scene.camera;
    written.camera = true;
  }
  const { pointLights = [], spotLights = [] } = recipe.environment ?? {};
  const { sun, areaLights } = sceneLightsOf(recipe);
  if (pointLights.length || spotLights.length) options.lights = { pointLights, spotLights };
  written.lights = Boolean(options.lights || sun);
  written.areaLights = true;
  return { sun, areaLights, parts: scene.parts.map(withoutRoundoffShear), options: { ...options, nodePaths: nodePathsOf(recipe.nodes) }, written };
}

/** "parent > child" for each node that has a parent, so an export error says where the node sits. */
function nodePathsOf(nodes = []) {
  const parentOf = new Map(nodes.map(node => [node.id, node.parent]));
  const paths = {};
  for (const node of nodes) {
    const chain = [node.id];
    for (let parent = node.parent; parent && chain.length <= nodes.length; parent = parentOf.get(parent)) chain.unshift(parent);
    if (chain.length > 1) paths[node.id] = chain.join(' > ');
  }
  return paths;
}

// Chains of bone transforms leave world matrices with Float32 roundoff that the exporter reads as shear. Real shear
// (dot products above the tolerance) still reaches the exporter and fails there.
const ROUNDOFF_SHEAR_LIMIT = 1e-3;

function withoutRoundoffShear(part) {
  if (part.skin) return part;
  const columns = [0, 4, 8].map(offset => {
    const column = [part.matrix[offset], part.matrix[offset + 1], part.matrix[offset + 2]];
    const length = Math.hypot(...column);
    return length === 0 ? column : column.map(value => value / length);
  });
  const dots = [[0, 1], [0, 2], [1, 2]].map(([first, second]) => Math.abs(columns[first].reduce((sum, value, axis) => sum + value * columns[second][axis], 0)));
  if (Math.max(...dots) > ROUNDOFF_SHEAR_LIMIT) return part;
  const { translation, rotation, scale } = matrixFrame(part.matrix);
  return { ...part, matrix: mat4.fromRotationTranslationScale(mat4.create(), rotation, translation, scale) };
}

// A source clip animates the source skeleton, so the scene must not carry a pose of its own that the clip would fight.
function clipExport(record, clipReference) {
  const { asset, scene } = record;
  if (!asset) throw new Error('clip needs an imported asset scene. Recipe scenes export their current pose.');
  const clipIndex = resolveClipIndex(asset.animations, clipReference);
  const animation = asset.animations[clipIndex];
  const recipe = scene.exportRecipe();
  if (recipe.animation || recipe.nodeOverrides.length || recipe.motion) {
    throw new Error('Exporting a clip needs the unposed asset: remove animation, node overrides and motion first, or export without clip for the current pose.');
  }
  const sourceClip = clipFromGltfAnimation(animation);
  const name = clipDisplayName(animation, clipIndex);
  const clip = { ...sourceClip, name, tracks: [...sourceClip.tracks, ...weightTracksFromGltfAnimation(animation)] };
  // Edited parts export their edited geometry on the source part's own matrix, skin and morph, plus current render flags.
  const parts = asset.parts.map((part, index) => {
    const scenePart = scene.parts[index];
    const base = scenePart.geometry === part.geometry ? part : { ...part, geometry: scenePart.geometry };
    if (scenePart.properties === undefined && scenePart.collectionRender === undefined) return base;
    return {
      ...base,
      ...(scenePart.properties ? { properties: scenePart.properties } : {}),
      ...(scenePart.collectionRender === false ? { collectionRender: false } : {}),
    };
  });
  const { sun, areaLights } = sceneLightsOf(recipe);
  return { sun, areaLights, parts, options: { nodes: scene.exportNodes(), clips: [clip] }, written: { boneIds: asset.nodes.map(node => node.id), areaLights: true } };
}

function bytesToBase64(bytes) {
  if (typeof bytes.toBase64 === 'function') return bytes.toBase64();
  const chunkSize = 0x8000;
  let binary = '';
  for (let offset = 0; offset < bytes.length; offset += chunkSize) {
    binary += String.fromCharCode(...bytes.subarray(offset, offset + chunkSize));
  }
  return btoa(binary);
}

// The review grid outlives the private scenes drawn into it, because each branch in a review is its own scene.
let reviewGrid;

function meshProblemsByGeometry(scene, geometryIds) {
  const result = new Map();
  if (typeof scene.inspectMeshes !== 'function' || geometryIds.length === 0) return result;
  const { meshes } = scene.inspectMeshes({ geometries: geometryIds.slice(0, 16) });
  for (const mesh of meshes) {
    const faceTags = Array.isArray(mesh.tags) ? mesh.tags : Object.keys(mesh.tags ?? {});
    result.set(mesh.geometry, { problems: mesh.problems.map(problem => problem.kind), faceTags: faceTags.slice(0, 6) });
  }
  return result;
}

// Both renderers read ids the same way (#4364): the bytes of the object ID image and the parts it numbers. Read them
// before the beauty draw, and draw and copy the beauty frame with no await in between, so the canvas still holds it.
async function readFrameObjectIds(renderer, frame) {
  if (typeof renderer?.readObjectIds !== 'function') {
    return null;
  }
  const pixels = await renderer.readObjectIds(frame);
  const { parts } = await renderer.objectIdTable();
  return { pixels, parts };
}

function inspectVisualNodes(record) {
  const limit = record.asset ? 256 : 512;
  return record.scene.inspect({ includeBounds: true, limit }).nodes;
}

function nbvNodesFor(record, inspectedNodes) {
  if (record.asset || typeof record.scene.exportRecipe !== 'function') {
    return inspectedNodes;
  }
  const recipe = record.scene.exportRecipe();
  const geometryTypes = new Map((recipe.geometries ?? []).map(geometry => [geometry.id, geometry.type]));
  const recipeNodesById = new Map((recipe.nodes ?? []).map(node => [node.id, node]));
  return inspectedNodes.map(node => {
    const recipeNode = recipeNodesById.get(node.id);
    const geometryType = geometryTypes.get(node.geometry) ?? recipeNode?.geo?.type;
    return {
      ...node,
      ...(recipeNode?.geo ? { geo: recipeNode.geo } : {}),
      ...(geometryType ? { geometryType } : {}),
    };
  });
}

function collectOcclusionLabels(record, { camera, viewProjection, width, height, inspectedNodes, objectIdPixels, idToNodeId, watch }) {
  const meshKeyOf = node => (record.asset ? node.id : node.geometry);
  const watched = watch && new Set(watch);
  const labelNodes = inspectedNodes.filter(node => node.bounds && (record.asset || node.geometry !== null)
    && (!watched || watched.has(node.id)));
  const materialTags = new Map((record.scene.exportRecipe().materials ?? []).map(material => [material.id, material.tag]));
  const geometryIds = [...new Set(labelNodes.map(meshKeyOf))];
  const meshInfo = meshProblemsByGeometry(record.scene, geometryIds);
  return collectVisibleLabels({
    nodes: labelNodes,
    objectIdPixels,
    idToNodeId,
    viewProjection,
    camera,
    width,
    height,
    materialTags,
    meshInfo,
    maxLabels: BRANCH_LIMITS.maximumLabels,
    watched,
  });
}

function computeSceneWorldAabb(record) {
  const boxes = record.scene.worldBounds?.();
  const min = [Infinity, Infinity, Infinity];
  const max = [-Infinity, -Infinity, -Infinity];
  let hasBounds = false;
  if (Array.isArray(boxes) && boxes.length > 0) {
    for (const box of boxes) {
      if (!box?.min || !box?.max) continue;
      hasBounds = true;
      for (let axis = 0; axis < 3; axis++) {
        min[axis] = Math.min(min[axis], box.min[axis]);
        max[axis] = Math.max(max[axis], box.max[axis]);
      }
    }
  } else if (typeof record.scene.inspect === 'function') {
    for (const node of inspectVisualNodes(record)) {
      if (!node?.bounds?.min || !node?.bounds?.max) continue;
      hasBounds = true;
      for (let axis = 0; axis < 3; axis++) {
        min[axis] = Math.min(min[axis], node.bounds.min[axis]);
        max[axis] = Math.max(max[axis], node.bounds.max[axis]);
      }
    }
  }
  return hasBounds ? { min, max } : null;
}

function computeDepthPassRange(record, camera) {
  const aabb = computeSceneWorldAabb(record);
  if (!aabb) {
    return RENDER_PASS_DEPTH_RANGE;
  }
  const [eyeX, eyeY, eyeZ] = camera.eye;
  let maxCornerDistanceFromEye = 0;
  for (let corner = 0; corner < 8; corner++) {
    const cornerX = corner & 1 ? aabb.max[0] : aabb.min[0];
    const cornerY = corner & 2 ? aabb.max[1] : aabb.min[1];
    const cornerZ = corner & 4 ? aabb.max[2] : aabb.min[2];
    const distance = Math.hypot(cornerX - eyeX, cornerY - eyeY, cornerZ - eyeZ);
    if (distance > maxCornerDistanceFromEye) {
      maxCornerDistanceFromEye = distance;
    }
  }
  return Math.min(RENDER_PASS_DEPTH_RANGE, Math.max(2, maxCornerDistanceFromEye * 1.1));
}

function filterObjectNodes(renderer) {
  const raw = renderer?.passSupport?.objectNodes?.();
  if (!raw) return {};
  return Object.fromEntries(Object.entries(raw).filter(([key]) => key !== 'Automatic floor'));
}

function resolveLookCameraRequest(cameraInput, nbvEnabled) {
  if (cameraInput === undefined || cameraInput === null) {
    return { usesNbv: false, focus: undefined };
  }
  if (cameraInput === 'auto') {
    if (!nbvEnabled) {
      throw invalidField('camera', cameraInput, 'omitted (NBV is disabled via --nbv off)');
    }
    return { usesNbv: true, focus: undefined };
  }
  if (typeof cameraInput === 'object' && !Array.isArray(cameraInput) && cameraInput.mode === 'nbv') {
    const unknown = Object.keys(cameraInput).filter(key => key !== 'mode' && key !== 'focus');
    if (unknown.length > 0) {
      throw invalidField(`camera.${unknown[0]}`, cameraInput[unknown[0]], 'mode or focus');
    }
    if (!nbvEnabled) {
      throw invalidField('camera', cameraInput, 'omitted (NBV is disabled via --nbv off)');
    }
    return { usesNbv: true, focus: cameraInput.focus };
  }
  throw invalidField('camera', cameraInput, '"auto" or { mode: "nbv", focus?: [nodeIds] }');
}

function computeLastApplyDiff(record, diff, afterRecipe, operations) {
  const filterRealIds = list => (list ?? []).filter(id => typeof id === 'string' && !id.startsWith('+'));
  const addedNodes = filterRealIds(diff?.nodes?.added);
  const removedNodes = filterRealIds(diff?.nodes?.removed);
  const changedNodes = new Set(filterRealIds(diff?.nodes?.changed));
  const changedGeometries = new Set(filterRealIds(diff?.geometries?.changed));
  for (const operation of operations ?? []) {
    if ((operation?.type === 'edit-mesh' || operation?.type === 'set-mesh-stack') && typeof operation.geometry === 'string') {
      changedGeometries.add(operation.geometry);
    }
  }
  if (record.asset) {
    for (const operation of operations ?? []) {
      if (operation?.type === 'edit-mesh' && typeof operation.geometry === 'string') {
        changedNodes.add(operation.geometry);
      }
      if (operation?.type === 'set-asset-node' && typeof operation.id === 'string') {
        changedNodes.add(operation.id);
      }
    }
  } else if (changedGeometries.size > 0 && Array.isArray(afterRecipe?.nodes)) {
    for (const node of afterRecipe.nodes) {
      if (typeof node?.id === 'string' && typeof node.geometry === 'string' && changedGeometries.has(node.geometry)) {
        changedNodes.add(node.id);
      }
    }
  }
  if (addedNodes.length === 0 && changedNodes.size === 0 && removedNodes.length === 0) {
    return null;
  }
  return {
    addedNodes,
    changedNodes: [...changedNodes],
    removedNodes,
  };
}

function matrixChecksum(parts) {
  let total = 0;
  for (const part of parts) {
    for (let index = 0; index < 16; index++) total += part.matrix[index] * (index + 1);
  }
  return total;
}

function queryPartsOf(scene) {
  if (typeof scene.queryParts === 'function') return scene.queryParts();
  return scene.parts.map(part => ({ id: part.name, geometry: part.geometry, matrix: part.matrix, material: part.material?.id }));
}

function partMaterialsFor(record) {
  const materials = {};
  for (const part of queryPartsOf(record.scene)) {
    if (part.material !== undefined && part.material !== null) materials[part.id] = part.material;
  }
  return materials;
}

function sceneQueryFor(record) {
  const parts = queryPartsOf(record.scene);
  const key = `${record.scene.revision}:${parts.length}:${matrixChecksum(parts)}`;
  if (record.sceneQueryKey !== key) {
    record.sceneQuery?.dispose();
    record.sceneQuery = createSceneQuery(parts);
    record.sceneQueryKey = key;
  }
  return record.sceneQuery;
}

async function loadAddonModule({ url, name, extensionPoints }) {
  try {
    const entry = await import(/* @vite-ignore */ url);
    if (typeof entry.registerAddon !== 'function') {
      throw new TypeError(`${name} does not export a registerAddon function. Export registerAddon() that registers its kinds (docs/addons.md).`);
    }
    entry.registerAddon();
  } catch (error) {
    throw error;
  }
  return {};
}

window.__agentPreview = {
  loadAddon: loadAddonModule,
  reviewBegin({ width, height }) {
    reviewGrid = document.createElement('canvas');
    reviewGrid.width = width;
    reviewGrid.height = height;
    const context = reviewGrid.getContext('2d');
    context.fillStyle = '#202428';
    context.fillRect(0, 0, width, height);
    return { width, height };
  },
  reviewShot({ sessionId, shot, index, width, height, columns, watch, labels: withLabels = false, overlays: overlaysInput = false, nbvEnabled = true }) {
    const record = requireSession(sessionId);
    const activeOverlays = normalizeOverlays(overlaysInput);
    const recipe = record.scene.exportRecipe();
    const animation = shot.animation ?? recipe.animation ?? null;
    if (record.asset) {
      record.scene.sampleFrame({ animation, motionTime: shot.motionTime });
    } else {
      if (shot.animation !== undefined) throw new RangeError('Imported animation requires an asset scene.');
      // The same sampling a look and a render job use, so a camera track gives the same pose here as there.
      if (shot.motionTime === null) record.scene.sampleMotion(null);
      else sampleMotionTime(record.scene, shot.motionTime);
    }
    const usesNbv = Boolean(shot.nbv) || shot.camera === 'auto' || shot.camera?.mode === 'nbv';
    if (usesNbv && !nbvEnabled) {
      throw invalidField('nbv', shot.nbv ?? shot.camera, 'omitted (NBV is disabled via --nbv off)');
    }
    const needsFindings = usesNbv || activeOverlays.includes('penetration') || activeOverlays.includes('floating');
    const findings = needsFindings ? sceneGateFindings(record) : [];
    let inspectedNodes;
    let camera;
    let nbvResult;
    if (usesNbv) {
      record.renderer.resize();
      inspectedNodes = inspectVisualNodes(record);
      nbvResult = solveNextBestView({
        parts: record.scene.parts,
        nodes: nbvNodesFor(record, inspectedNodes),
        camera: record.scene.camera,
        width: canvas.width || width,
        height: canvas.height || height,
        focus: shot.nbv?.focus ?? shot.camera?.focus,
        findings,
        applyDiff: record.lastApplyDiff ?? null,
        bvhCache: bvhCacheFor(record),
        revision: record.scene.revision,
      });
      camera = nbvResult.camera;
      validatePreviewCamera(camera);
    } else {
      camera = withCameraOverrides(record.scene.camera, shot.camera ?? {});
    }
    // The post pass clock is the pose's motion time, as in a look and a render job frame, so a pass anchored to a moving
    // part stays on it.
    const poseTime = record.scene.motionTime ?? undefined;
    const needsObjectIdReadback = Boolean(withLabels) || activeOverlays.includes('penetration') || activeOverlays.includes('floating');
    const prepared = prepareDraw(record, shot.rendererTime, camera, { referenceImages: true, ...(poseTime === undefined ? {} : { passTime: poseTime }) });
    // The checks above throw at once; the rest waits for the object ids, which WebGPU reads asynchronously (#4364).
    return (async () => {
      const objectIds = needsObjectIdReadback ? await readFrameObjectIds(record.renderer, prepared.frame) : null;
      const objectIdPixels = objectIds?.pixels ?? null;
      renderPreparedFrame(record, prepared);
      const render = renderInfo(record.renderer, viewProblems(record, camera, record.scene.effects.exposure));
      if (render.width < 64 || render.height < 64) throw new Error('Render budget reduced review below its minimum output size.');
      const context = reviewGrid.getContext('2d');
      const x = index % columns * width;
      const y = Math.floor(index / columns) * (height + 24);
      context.drawImage(canvas, x, y + 24, width, height);
      context.fillStyle = '#e4e7e9';
      context.font = '12px sans-serif';
      context.textBaseline = 'middle';
      context.fillText(shot.label.replace(/[\r\n\t]/g, ' '), x + 8, y + 12, width - 16);
      if ((withLabels || activeOverlays.length > 0) && !inspectedNodes) {
        inspectedNodes = inspectVisualNodes(record);
      }
      const idLookup = objectIds
        ? buildObjectIdLookup(objectIds.parts, {
          groundPart: record.renderer.groundPart ?? null,
          assetNodes: record.asset ? inspectedNodes : null,
        })
        : null;
      const readWidth = objectIdPixels ? canvas.width : width;
      const readHeight = objectIdPixels ? canvas.height : height;
      let overlayReport;
      if (activeOverlays.length > 0) {
        overlayReport = paintOverlays(context, {
          overlays: activeOverlays,
          width,
          height,
          offsetX: x,
          offsetY: y + 24,
          camera,
          viewProjection: record.renderer.viewProjection ?? null,
          nodes: inspectedNodes,
          parts: record.scene.parts,
          findings,
          objectIdPixels: canvas.width === width && canvas.height === height ? objectIdPixels : null,
          idToNodeId: idLookup,
        });
      }
      const labels = withLabels
        ? collectOcclusionLabels(record, {
          camera,
          viewProjection: record.renderer.viewProjection ?? null,
          width: readWidth,
          height: readHeight,
          watch,
          inspectedNodes,
          objectIdPixels,
          idToNodeId: idLookup,
        })
        : undefined;
      if (labels) {
        const scaledLabels = objectIdPixels && (readWidth !== width || readHeight !== height)
          ? labels.map(entry => (entry.visible
            ? { ...entry, x: Math.round(entry.x * (width / readWidth)), y: Math.round(entry.y * (height / readHeight)) }
            : entry))
          : labels;
        paintLabels(context, scaledLabels, x, y + 24);
      }
      return { label: shot.label, camera, animation: record.asset ? animation : null,
        motionTime: record.scene.motionTime ?? null, rendererTime: shot.rendererTime,
        requestedWidth: width, requestedHeight: height, ...render,
        ...(nbvResult ? { nbv: nbvResult } : {}),
        ...(overlayReport ? { overlays: overlayReport } : {}),
        ...(labels ? { labels } : {}) };
    })();
  },
  reviewResult() {
    return { data: reviewGrid.toDataURL('image/png').split(',')[1], mimeType: 'image/png' };
  },
  snapshot({ sessionId, expectedRevision, keepReferenceImages = false }) {
    const record = requireSession(sessionId);
    if (record.scene.revision !== expectedRevision) throw new Error(staleRevisionMessage('render snapshot', expectedRevision, record.scene.revision));
    return { sourceRevision: record.scene.revision, recipe: keepReferenceImages ? record.scene.exportRecipe() : withoutReferenceImages(record.scene.exportRecipe()),
      clips: record.asset ? record.asset.animations.map(clip => ({ duration: clip.duration })) : record.scene.placedClipEnds().map(duration => ({ duration })),
      lastApplyDiff: record.lastApplyDiff ?? null };
  },
  // The part and material names an ID matte can name, read from the loaded scene so a job submit can refuse a name no frame will contain.
  matteTargets({ sessionId }) {
    const record = requireSession(sessionId);
    // The pass tables live on the WebGL2 renderer, which every render job draws with.
    if (record.renderer?.previewBackend === 'webgpu') {
      pinWebGl2(record, 'a render job reads its ID matte names from the WebGL2 renderer');
      draw(record);
    }
    const { passSupport } = record.renderer;
    return { objectNames: passSupport.objectNames(), materialNames: Object.keys(passSupport.cryptomatteManifest().materials) };
  },
  suspend({ sessionId }) {
    const record = lookupSession(sessionId);
    if (leasedRecord) throw new Error('Scene renderer is already suspended.');
    releaseOtherRenderers(null);
    resetCanvas();
    leasedRecord = record;
    return { sessionId, revision: record.scene.revision, suspended: true };
  },
  resume({ sessionId }) {
    const record = lookupSession(sessionId);
    if (leasedRecord !== record) throw new Error('Scene renderer is already active.');
    leasedRecord = null;
    try {
      record.renderer = initializeRenderer(record.scene, record.options, record.webGl2Pin);
      record.rendererTopology = record.scene.topologyRevision;
      record.rendererTextured = sceneIsTextured(record.scene);
      record.shadowKey = null;
      draw(record);
      return status(record);
    } catch (error) {
      record.renderer?.dispose();
      record.renderer = null;
      resetCanvas();
      throw error;
    }
  },
  // Streamed texture sequences: the catalog IDs of the frames a motion time still needs, and the frames the host sends for it.
  sequenceFramesNeeded({ sessionId, motionTime }) {
    return missingStreamedFrames(requireSession(sessionId).scene.sequenceTextures?.() ?? [], motionTime);
  },
  async loadSequenceFrames({ sessionId, motionTime, sequenceData }) {
    return { decodedBytes: await loadStreamedFrames(requireSession(sessionId).scene, motionTime, sequenceData) };
  },
  // `pass` draws one render pass instead of the lit image. Object ID frames also list the part behind each ID.
  // `camera` overrides camera fields and `depthOfField` the blur and focus distance (a timeline shot); `brightness` dims the finished frame for a dip through black (the post pass fade, so fog and glow go dark too).
  frame({ sessionId, animation, motionTime, rendererTime = 0, pass, passDepthRange, passFloat = false, floatOutput = false, camera: cameraOverrides, depthOfField: depthOfFieldOverrides, brightness = 1, dipColor, blend, stage, overlays, shotName, loop, loopStart = false, diagnose = false }) {
    const record = requireSession(sessionId);
    if (overlays && (pass || floatOutput || record.options.transparent)) {
      throw new RangeError('A frame with overlays cannot be a render pass, float output or transparent: the text is drawn over the 8-bit display frame. Render the lit image, or remove the overlays.');
    }
    if (blend && (pass || floatOutput || record.options.transparent)) {
      throw new RangeError('A crossfade frame cannot be a render pass, float output or transparent: the mix would not hold exact values or alpha. Render the lit image, or use a cut or dip.');
    }
    if (dipColor && (pass || floatOutput)) throw new RangeError('A dip through a colour needs the lit 8-bit image, not a pass or float output. Dip through black, or render the lit image.');
    if (blend && !(Number.isFinite(blend.mix) && blend.mix >= 0 && blend.mix <= 1)) throw new RangeError('Invalid crossfade mix.');
    if (!Number.isFinite(brightness) || brightness < 0 || brightness > 1) throw new RangeError('Invalid frame brightness.');
    if (!Number.isFinite(rendererTime) || rendererTime < 0 || rendererTime > 3600) throw new RangeError('Invalid render time.');
    if (blend) {
      // The outgoing shot keeps running on its own clock; its frame is saved, then the incoming shot is drawn over it.
      drawTimelineShot(record, { motionTime: blend.motionTime ?? undefined, cameraOverrides: blend.camera ?? undefined, depthOfFieldOverrides: blend.depthOfField ?? undefined, rendererTime, stage: blend.stage });
      snapshotFrame(canvas);
    }
    // Every frame sets the nodes its shot hides, so a shot without a stage override shows what an earlier shot hid.
    record.scene.setStageHiddenNodes(stage?.hiddenNodes ?? []);
    if (record.asset && (animation !== undefined || motionTime !== undefined)) {
      record.scene.sampleFrame({ ...(animation === undefined ? {} : { animation }),
        ...(motionTime === undefined ? {} : { motionTime }) });
    } else if (motionTime !== undefined) {
      sampleMotionTime(record.scene, motionTime);
    }
    const shotCamera = cameraOverrides ? withCameraOverrides(record.scene.camera, cameraOverrides) : undefined;
    const forVelocity = pass === 'velocity';
    const sampledPreviousCamera = (!pass || forVelocity) ? previousCameraFor(record, motionTime, forVelocity) : undefined;
    const previousCamera = sampledPreviousCamera && cameraOverrides ? withCameraOverrides(sampledPreviousCamera, cameraOverrides) : sampledPreviousCamera;
    const objectMotion = (!pass || forVelocity) ? objectMotionFor(record, motionTime, forVelocity) : undefined;
    const shotEffects = depthOfFieldOverrides
      ? { ...record.scene.effects, depthOfField: { ...record.scene.effects.depthOfField, ...depthOfFieldOverrides } }
      : undefined;
    const outputFramebuffer = floatOutput && !pass ? record.floatModule.outputFor(record, canvas).framebuffer : undefined;
    const drawFrame = () => draw(record, rendererTime, shotCamera, { referenceImages: false, pass, passDepthRange, ...(passFloat ? { passFloat } : {}), previousCamera, outputFramebuffer, ...(motionTime === undefined ? {} : { passTime: motionTime }), ...(objectMotion ? { objectMotion } : {}),
      ...(brightness === 1 || dipColor ? {} : { fade: 1 - brightness }), ...(shotEffects ? { effects: shotEffects } : {}), ...(loop ? { loop } : {}), ...(stage ? { stage } : {}) });
    const wireframe = pass === 'wireframe' ? record.wireframeModule.withWireframe(record.renderer, drawFrame) : drawFrame();
    // One composite point: the saved outgoing frame goes over the incoming one, then a coloured dip mixes toward its colour.
    if (blend) blendSnapshotOver(canvas, 1 - blend.mix);
    if (dipColor && brightness < 1) mixFrameTowardColour(canvas, dipColor, 1 - brightness);
    // Overlays go last, over the finished frame, and dip with it; a frame with none never reaches this.
    const overlayFindings = overlays?.length ? drawTimelineOverlays(record, overlays, shotName, { brightness, ...(dipColor ? { dipColour: dipColor } : {}) }) : [];
    // The first lit frame of a job is checked; a pass or a fade has no exposure to judge.
    const checkLitFrame = diagnose && !pass && !floatOutput && brightness === 1;
    const info = renderInfo(record.renderer, pass ? [] : [...viewProblems(record, shotCamera ?? record.scene.camera, checkLitFrame ? (stage?.exposure ?? record.scene.effects.exposure) : undefined), ...overlayFindings]);
    if (loop && !pass) {
      // Read in the draw's own task, before the browser presents the canvas and clears its drawing buffer.
      if (loopStart || !record.loopMeter) record.loopMeter = createLoopStepMeter();
      info.loopSteps = sampleLoopSteps(record.loopMeter);
    }
    return pass === 'wireframe' ? { ...info, wireframe }
      : pass === 'objectId' ? { ...info, objectNames: record.renderer.passSupport.objectNames(), objectNodes: record.renderer.passSupport.objectNodes() }
      : pass === 'cryptomatte' ? { ...info, cryptomatte: record.renderer.passSupport.cryptomatteManifest() }
      : info;
  },
  // Reads the last frame as RGBA float32, rows bottom to top, cropped to `region` (pixels from the top left): the lit image
  // when it was drawn with floatOutput, a pass when it was drawn with passFloat. Base64 of the float bytes.
  // 16-bit PNG and EXR output load their module here, so a scene that never asks for them does not carry it.
  // Overlays load their painter and the bundled Inter faces here, before the first frame, so frame() stays one synchronous task
  // and the first overlay frame is measured with the real font. `fonts` is [{ data (base64), unicodeRange }] in OVERLAY_FONT_FILES order.
  async prepareOverlays({ fonts }) {
    overlayRuntime = await createOverlayRuntime(fonts);
  },
  // The faces of the frame overlay fonts, sent once per family by the host before a recipe that draws in them: [{ family, weights, unicodeRange, data (base64) }].
  async prepareFrameOverlayFonts({ fonts }) {
    for (const font of fonts) {
      const face = new FontFace(font.family, decodeBase64(font.data), { weight: font.weights, unicodeRange: font.unicodeRange });
      await face.load();
      if (face.status !== 'loaded') throw new Error(`The frame overlay font ${font.family} did not load (status ${face.status}). Reinstall the package.`);
      document.fonts.add(face);
    }
    await document.fonts.ready;
  },
  async prepareFloatOutput({ sessionId }) {
    requireSession(sessionId).floatModule = await import('../src/float-output.js');
  },
  // The wireframe pass draws its edges with this module, loaded here so a scene that never asks for it does not carry it.
  async prepareWireframe({ sessionId }) {
    requireSession(sessionId).wireframeModule = await import('../src/wireframe-pass.js');
  },
  readFloat({ sessionId, source, region }) {
    const record = requireSession(sessionId);
    return record.floatModule.readFrame(record, canvas, source, region);
  },
  async createWithAssets(input) {
    const pool = new Map();
    try {
      await loadAllAgentSceneModules();
      await loadPlacedAssets(pool, input.recipe, input.assetData, input.largeScene);
      const sequenceFrames = await loadSequenceFrames(new Map(), input.sequenceData);
      // Placed assets are decoded on this thread, so the scene is built here and not on the kernel worker.
      return await afterMeshBooleans(input.recipe, () => {
        startBuildReport();
        const startedAt = performance.now();
        const scene = createAgentScene(input.recipe, {}, { assets: pool, largeScene: input.largeScene, sequenceFrames, bvhCache: createSceneBvhCache() });
        finishBuildReport(startedAt);
        return createPreview(scene, input, undefined, pool, sequenceFrames);
      });
    } catch (error) {
      disposePlacedAssets(pool);
      throw error;
    }
  },
  create(input) {
    // The first `auto` scene opens WebGPU (or learns why it cannot), once per page; later scenes choose without waiting.
    if (input.renderer === 'auto' && !webGpuPreviewPrepared()) return prepareWebGpuPreview().then(() => this.create(input));
    registerLookData(input.lookData);
    registerGridData(input.gridData);
    if (recipeAssetNeeds(input.recipe).length) return this.createWithAssets(input);
    // Only a recipe with image sequences waits for its frames to decode; any other create stays synchronous.
    const build = sequenceFrames => {
      startBuildReport();
      const startedAt = performance.now();
      if (input.largeScene || !useKernelWorkers()) {
        const scene = createAgentScene(input.recipe, {}, { largeScene: input.largeScene, sequenceFrames, bvhCache: createSceneBvhCache() });
        finishBuildReport(startedAt);
        return createPreview(scene, input, undefined, undefined, sequenceFrames);
      }
      return buildSceneOffMainThread(input.recipe, { sequenceFrames }, input.backend).then(scene => {
        finishBuildReport(startedAt);
        return createPreview(scene, input, undefined, undefined, sequenceFrames);
      });
    };
    return afterMeshBooleans(input.recipe, () => (input.sequenceData ? loadSequenceFrames(new Map(), input.sequenceData).then(build) : build(new Map())));
  },
  async createAsset(input) {
    // An asset scene asks the page for WebGPU like any other `auto` scene (#4350).
    if (input.renderer === 'auto') await prepareWebGpuPreview();
    const bytes = bytesFromBase64(input.data);
    let asset;
    try {
      // Labels, mesh reports and motion read the on-demand modules on any asset, not only one with mesh edits.
      await loadAllAgentSceneModules();
      asset = await parseCatalogAsset(bytes.buffer, { checkMesh: input.checkMesh === true });
      const sequenceFrames = await loadSequenceFrames(new Map(), input.sequenceData);
      const preview = createPreview(createAgentAssetScene(asset, input.recipe, { sources: await decodeMotionSources(input.sources) }), input, asset, undefined, sequenceFrames);
      // The decoder's warnings, with the mesh-check counts among them, come back only when the caller asked for the checks.
      return input.checkMesh === true ? { ...preview, assetWarnings: asset.warnings } : preview;
    } catch (error) {
      asset?.dispose();
      throw error;
    }
  },
  inspect({ sessionId, profile, profileFrames: requestedFrames, ...options }) {
    const frames = profileFrameCount({ profile, profileFrames: requestedFrames });
    const record = requireSession(sessionId);
    const inspection = { sessionId, ...record.scene.inspect(options), kernels: kernelReport() };
    const shadowWarning = lowSunCascadeDiagnostic(record);
    if (shadowWarning) inspection.diagnostics = [...(inspection.diagnostics ?? []), withFindingContract(shadowWarning)];
    reportChosenExposure(record, inspection);
    return profile ? { ...inspection, profile: profileScene(record, frames) } : inspection;
  },
  inspectMeshes({ sessionId, ...options }) {
    const scene = requireSession(sessionId).scene;
    if (typeof scene.inspectMeshes !== 'function') {
      throw new TypeError('mesh_inspect needs a procedural recipe scene or an imported asset scene.');
    }
    if (!allAgentSceneModulesLoaded()) return loadAllAgentSceneModules().then(() => this.inspectMeshes({ sessionId, ...options }));
    return { sessionId, ...scene.inspectMeshes(options) };
  },
  apply(input) {
    registerLookData(input.lookData);
    registerGridData(input.gridData);
    if (input.sequenceData) {
      const record = requireSession(input.sessionId);
      if (!record.sequenceFrames) throw new Error('This scene was created from an imported asset and has no image sequences.');
      return loadFramesForEdit(record, input.sequenceData, input.operations).then(() => this.apply({ ...input, sequenceData: undefined }));
    }
    if (input.sources) {
      const { scene } = requireSession(input.sessionId);
      return decodeMotionSources(input.sources).then(decoded => {
        scene.provideMotionSources?.(decoded);
        return afterMeshBooleans(input.operations, () => this.applyLoaded(input));
      });
    }
    if (input.assetNeeds || recipeAssetNeeds(input.operations).length) return this.applyWithAssets(input);
    return afterMeshBooleans(input.operations, () => this.applyLoaded(input));
  },
  async applyWithAssets(input) {
    const record = requireSession(input.sessionId);
    await loadPlacedAssetsIntoSession(record, input.assetNeeds ?? input.operations, input.assetData);
    return afterMeshBooleans(input.operations, () => this.applyLoaded(input));
  },
  applyLoaded({ sessionId, operations, expectedRevision }) {
    const record = requireSession(sessionId);
    validatePreviewCamera(candidateCamera(record, operations));
    let fogDensity = record.scene.environment.volumeFog.density;
    for (const operation of operations) {
      if (operation.type === 'set-environment' && Object.hasOwn(operation.environment?.volumeFog ?? {}, 'density')) {
        fogDensity = operation.environment.volumeFog.density;
      }
    }
    if (fogDensity > 0 && !record.renderer.capabilities.hdr) {
      throw new Error('Volumetric fog requires HDR support; this preview cannot enable it.');
    }
    const before = typeof record.scene.exportRecipe === 'function' ? record.scene.exportRecipe() : null;
    record.scene.apply(operations, asAgent(record, { expectedRevision }));
    const after = typeof record.scene.exportRecipe === 'function' ? record.scene.exportRecipe() : null;
    const report = before && after ? describeApplication(before, after, operations) : {};
    record.lastApplyDiff = computeLastApplyDiff(record, report.diff, after, operations);
    return { ...mutationStatus(record), ...report };
  },
  editMesh({ sessionId, expectedRevision, geometry, edits, replace }) {
    const record = requireSession(sessionId);
    if (typeof record.scene.inspectMeshes !== 'function') {
      throw new TypeError('mesh_edit needs a procedural recipe scene or an imported asset scene.');
    }
    const operation = { type: 'edit-mesh', geometry, edits, ...(replace === undefined ? {} : { replace }) };
    return afterMeshBooleans(edits, () => {
      const status = this.applyLoaded({ sessionId, operations: [operation], expectedRevision });
      const [mesh] = record.scene.inspectMeshes({ geometries: [geometry] }).meshes;
      return { ...status, mesh };
    });
  },
  setMeshStack({ sessionId, expectedRevision, geometry, stack, apply }) {
    const record = requireSession(sessionId);
    if (typeof record.scene.inspectMeshes !== 'function' || record.asset) {
      throw new TypeError('mesh_stack supports procedural recipe scenes. Imported parts take mesh_edit with a mesh ID such as mesh-0.');
    }
    const operation = { type: 'set-mesh-stack', geometry, ...(stack === undefined ? {} : { stack }), ...(apply === undefined ? {} : { apply }) };
    const status = this.applyLoaded({ sessionId, operations: [operation], expectedRevision });
    const [mesh] = record.scene.inspectMeshes({ geometries: [geometry] }).meshes;
    return { ...status, mesh };
  },
  look({ sessionId, motionTime, labels: withLabels = false, view, camera: cameraInput, overlays: overlaysInput, nbvEnabled = true }) {
    const record = requireSession(sessionId);
    const viewName = resolveLookView(view);
    const activeOverlays = normalizeOverlays(overlaysInput);
    const cameraRequest = resolveLookCameraRequest(cameraInput, nbvEnabled);
    if (viewName === 'wireframe' && !record.wireframeModule) {
      return import('../src/wireframe-pass.js').then(module => {
        record.wireframeModule = module;
        return this.executeLook(record, { sessionId, motionTime, labels: withLabels, viewName, activeOverlays, cameraRequest });
      });
    }
    return this.executeLook(record, { sessionId, motionTime, labels: withLabels, viewName, activeOverlays, cameraRequest });
  },
  executeLook(record, { sessionId, motionTime, labels: withLabels = false, viewName, activeOverlays = [], cameraRequest = { usesNbv: false } }) {
    const viewPass = LOOK_VIEW_PASSES[viewName];
    if (motionTime !== undefined) {
      if (typeof record.scene.sampleMotion !== 'function') {
        throw new RangeError('Procedural motion time is unavailable for imported assets.');
      }
      sampleMotionTime(record.scene, motionTime);
    }
    const needsFindings = cameraRequest.usesNbv || activeOverlays.includes('penetration') || activeOverlays.includes('floating');
    const findings = needsFindings ? sceneGateFindings(record) : [];
    let inspectedNodes;
    let activeCamera = record.scene.camera;
    let nbvResult;
    if (cameraRequest.usesNbv) {
      record.renderer.resize();
      inspectedNodes = inspectVisualNodes(record);
      nbvResult = solveNextBestView({
        parts: record.scene.parts,
        nodes: nbvNodesFor(record, inspectedNodes),
        camera: record.scene.camera,
        width: canvas.width || 768,
        height: canvas.height || 512,
        focus: cameraRequest.focus,
        findings,
        applyDiff: record.lastApplyDiff ?? null,
        bvhCache: bvhCacheFor(record),
        revision: record.scene.revision,
      });
      activeCamera = nbvResult.camera;
    }
    const passDepthRange = viewName === 'depth' ? computeDepthPassRange(record, activeCamera) : undefined;
    // The post pass clock is the pose's motion time, as in a render job frame, so a pass anchored to a moving part stays on it.
    const poseTime = record.scene.motionTime ?? undefined;
    const frameOptions = {
      referenceImages: !viewPass,
      ...(poseTime === undefined ? {} : { passTime: poseTime }),
      ...(viewPass ? { pass: viewPass } : {}),
      ...(passDepthRange === undefined ? {} : { passDepthRange }),
    };
    const needsObjectIdReadback = Boolean(withLabels) || activeOverlays.includes('penetration') || activeOverlays.includes('floating');
    const prepared = prepareDraw(record, 0, activeCamera, frameOptions);
    // The checks above throw at once; the rest waits for the object ids, which WebGPU reads asynchronously (#4364).
    return (async () => {
      const objectIds = needsObjectIdReadback ? await readFrameObjectIds(record.renderer, prepared.frame) : null;
      const objectIdPixels = objectIds?.pixels ?? null;
      const wireframeReport = viewName === 'wireframe'
        ? record.wireframeModule.withWireframe(record.renderer, () => renderPreparedFrame(record, prepared))
        : (renderPreparedFrame(record, prepared), undefined);
      const objectNodes = viewName === 'objectId' ? filterObjectNodes(record.renderer) : undefined;
      // The exposure findings read the lit frame, so a channel view leaves them out.
      const render = renderInfo(record.renderer, viewProblems(record, activeCamera, viewPass ? undefined : record.scene.effects.exposure, { placement: true }));
      record.lastRender = render;
      if ((withLabels || activeOverlays.length > 0) && !inspectedNodes) {
        inspectedNodes = inspectVisualNodes(record);
      }
      const idLookup = objectIds
        ? buildObjectIdLookup(objectIds.parts, {
          groundPart: record.renderer.groundPart ?? null,
          assetNodes: record.asset ? inspectedNodes : null,
        })
        : null;
      const labels = withLabels
        ? collectOcclusionLabels(record, {
          camera: activeCamera,
          viewProjection: record.renderer.viewProjection ?? null,
          width: canvas.width,
          height: canvas.height,
          inspectedNodes,
          objectIdPixels,
          idToNodeId: idLookup,
        })
        : undefined;
      const { data, overlayReport } = composeAnnotatedPng({
        labels,
        overlays: activeOverlays,
        width: canvas.width,
        height: canvas.height,
        camera: activeCamera,
        viewProjection: record.renderer.viewProjection ?? null,
        nodes: inspectedNodes,
        parts: record.scene.parts,
        findings,
        objectIdPixels,
        idToNodeId: idLookup,
      });
      return {
        data,
        mimeType: 'image/png',
        metadata: { sessionId, revision: record.scene.revision, topologyRevision: record.scene.topologyRevision,
          motionTime: record.scene.motionTime ?? null, ...(viewPass ? { view: viewName } : {}), ...render,
          ...(nbvResult ? { nbv: nbvResult } : {}),
          ...(wireframeReport ? { wireframe: wireframeReport } : {}),
          ...(passDepthRange !== undefined ? { depthRangeMetres: passDepthRange } : {}),
          ...(objectNodes !== undefined ? { objectNodes } : {}),
          ...(overlayReport ? { overlays: overlayReport } : {}),
          ...(labels ? { labels } : {}),
          ...(motionTime === undefined && recipeMoves(record.scene.exportRecipe()) ? { hints: [MOTION_NOT_SET_HINT] } : {}) },
      };
    })();
  },
  // The findings of a view without drawing it, for a job whose frames the page does not draw (the path tracer). Exposure is
  // left out because it reads the drawn frame.
  findings({ sessionId, animation, motionTime }) {
    const record = requireSession(sessionId);
    if (record.asset && (animation !== undefined || motionTime !== undefined)) {
      record.scene.sampleFrame({ ...(animation === undefined ? {} : { animation }), ...(motionTime === undefined ? {} : { motionTime }) });
    } else if (motionTime !== undefined) {
      record.scene.sampleMotion(motionTime);
    }
    return { diagnostics: viewProblems(record, record.scene.camera, undefined, { placement: true, shadowCascades: false }), ...sceneLint(record) };
  },
  // scene_fit_look draws its candidate looks on a scratch copy of the scene, so the session's revision, history and recipe stay as
  // they are. fitLookBegin swaps the copy in for drawing, fitLookFrame edits and draws it, and fitLookEnd swaps the scene back.
  fitLookBegin({ sessionId }) {
    const record = requireSession(sessionId);
    if (record.asset) throw new TypeError('scene_fit_look supports procedural recipe scenes, not an imported asset scene.');
    // requireSession already swapped back a scratch scene left by a run that never reached fitLookEnd.
    const scratch = createAgentScene(record.scene.exportRecipe(), {}, { assets: record.placedAssets, sequenceFrames: record.sequenceFrames });
    // A look the caller took earlier left the scene at a motion time; the copy draws the same pose.
    if (record.scene.motionTime !== undefined && record.scene.motionTime !== null) sampleMotionTime(scratch, record.scene.motionTime);
    record.fitLookOriginalScene = record.scene;
    record.scene = scratch;
    forceRendererResync(record);
    return { sessionId };
  },
  fitLookFrame({ sessionId, operations }) {
    const record = requireSession(sessionId, { keepFitScratch: true });
    if (!record.fitLookOriginalScene) throw new Error('Call fitLookBegin before fitLookFrame so candidate looks are drawn on a scratch copy.');
    validatePreviewCamera(candidateCamera(record, operations));
    record.scene.apply(operations, asAgent(record, { expectedRevision: record.scene.revision }));
    return this.executeLook(record, { sessionId, viewName: 'beauty' });
  },
  fitLookEnd({ sessionId }) {
    const record = requireSession(sessionId, { keepFitScratch: true });
    return { sessionId, restored: fitLookSwapBack(record) };
  },
  // One frame for scene_ask_user: the look, plus the camera it was drawn with so the marks can be turned into rays later.
  // An optional camera renders a preview view for camera framing without mutating the scene camera or revision.
  async annotateFrame({ sessionId, motionTime, camera: requestedCamera }) {
    const record = requireSession(sessionId);
    const serializeCamera = sourceCamera => Object.fromEntries(Object.entries(sourceCamera)
      .map(([field, value]) => [field, ArrayBuffer.isView(value) ? Array.from(value) : value]));
    const annotateMotion = () => {
      const recipeMotion = typeof record.scene.exportRecipe === 'function' ? record.scene.exportRecipe().motion : null;
      return recipeMotion ? { duration: recipeMotion.duration, time: record.scene.motionTime ?? 0 } : undefined;
    };
    if (!requestedCamera) {
      const frame = await this.executeLook(record, { sessionId, motionTime, viewName: 'beauty' });
      const motion = annotateMotion();
      return { ...frame, width: canvas.width, height: canvas.height, camera: serializeCamera(record.scene.camera), ...(motion ? { motion } : {}) };
    }
    const overrideCamera = {
      ...record.scene.camera,
      eye: Float32Array.from(requestedCamera.eye),
      target: Float32Array.from(requestedCamera.target),
      fov: requestedCamera.fov,
      ...(requestedCamera.up ? { up: Float32Array.from(requestedCamera.up) } : {}),
    };
    validatePreviewCamera(overrideCamera);
    if (motionTime !== undefined) {
      if (typeof record.scene.sampleMotion !== 'function') {
        throw new RangeError('Procedural motion time is unavailable for imported assets.');
      }
      sampleMotionTime(record.scene, motionTime);
    }
    const poseTime = record.scene.motionTime ?? undefined;
    draw(record, 0, overrideCamera, { referenceImages: true, ...(poseTime === undefined ? {} : { passTime: poseTime }) });
    const dataUrl = canvas.toDataURL('image/png');
    const motion = annotateMotion();
    return {
      data: dataUrl.slice('data:image/png;base64,'.length),
      mimeType: 'image/png',
      width: canvas.width,
      height: canvas.height,
      camera: serializeCamera(overrideCamera),
      ...(motion ? { motion } : {}),
      metadata: {
        sessionId,
        revision: record.scene.revision,
        topologyRevision: record.scene.topologyRevision,
        motionTime: record.scene.motionTime ?? null,
      },
    };
  },
  async pickMarks({ sessionId, camera, marks, width, height, motionTime }) {
    const record = requireSession(sessionId);
    // The marks were made at this time: put the scene back there so a look taken since does not move the parts under the pins.
    if (motionTime !== undefined) sampleMotionTime(record.scene, motionTime);
    if (!allAgentSceneModulesLoaded()) await loadAllAgentSceneModules();
    const clean = validateMarks(marks, { width, height });
    const partMaterials = partMaterialsFor(record);
    const hasPerMarkTime = clean.some(mark => mark.time !== undefined);
    const info = typeof record.scene.inspect === 'function' ? record.scene.inspect() : null;
    const recipe = typeof record.scene.exportRecipe === 'function' ? record.scene.exportRecipe() : null;
    const canSample = typeof record.scene.sampleMotion === 'function' && Boolean(
      info?.motion || info?.physics || info?.particles || info?.billboards || info?.textureSequences?.length
      || recipe?.motion || recipe?.physics || recipe?.particles || recipe?.environment?.localVolumes?.some(volumeMoves),
    );
    if (!hasPerMarkTime || !canSample) {
      const query = sceneQueryFor(record);
      return { revision: record.scene.revision, marks: describeMarks(clean, camera, { width, height, raycast: ray => query.raycast(ray), partMaterials }) };
    }
    const baseTime = motionTime ?? record.scene.motionTime ?? null;
    let activeTime = record.scene.motionTime ?? null;
    let query = sceneQueryFor(record);
    try {
      const described = describeMarks(clean, camera, {
        width,
        height,
        partMaterials,
        raycast: (ray, mark) => {
          const targetTime = mark?.time !== undefined ? mark.time : baseTime;
          if (targetTime !== activeTime) {
            if (targetTime === null) record.scene.sampleMotion(null);
            else sampleMotionTime(record.scene, targetTime);
            activeTime = targetTime;
            query = sceneQueryFor(record);
          }
          return query.raycast(ray);
        },
      });
      return { revision: record.scene.revision, marks: described };
    } finally {
      if (baseTime !== activeTime) {
        if (baseTime === null) record.scene.sampleMotion(null);
        else sampleMotionTime(record.scene, baseTime);
      }
    }
  },
  checkpoint({ sessionId, checkpointId }) {
    const record = requireSession(sessionId);
    // The oldest checkpoint goes first when the scene is at its limit; the answer names it so the agent can drop it from its notes.
    const evictedCheckpointIds = [];
    while (record.checkpoints.size >= AGENT_SCENE_DEFAULT_LIMITS.maxCheckpoints) {
      const [oldestId, oldest] = record.checkpoints.entries().next().value;
      record.scene.releaseCheckpoint(oldest.handle);
      record.checkpoints.delete(oldestId);
      record.evictedCheckpointIds.push(oldestId);
      evictedCheckpointIds.push(oldestId);
    }
    record.evictedCheckpointIds.splice(0, Math.max(0, record.evictedCheckpointIds.length - EVICTED_SESSIONS_KEPT));
    const handle = record.scene.checkpoint();
    record.checkpoints.set(checkpointId, { handle, fogDensity: record.scene.environment.volumeFog.density });
    return { sessionId, checkpointId, revision: record.scene.revision, ...(evictedCheckpointIds.length ? { evictedCheckpointIds } : {}) };
  },
  restore({ sessionId, checkpointId, revision, expectedRevision }) {
    const record = requireSession(sessionId);
    if (revision !== undefined) {
      record.scene.restoreRevision(revision, asAgent(record, { expectedRevision }));
      record.lastApplyDiff = null;
      return mutationStatus(record);
    }
    requireCheckpoint(record, checkpointId);
    const checkpoint = record.checkpoints.get(checkpointId);
    if (checkpoint.fogDensity > 0 && !record.renderer.capabilities.hdr) {
      throw new Error('Volumetric fog requires HDR support; this preview cannot restore it.');
    }
    record.scene.restore(checkpoint.handle, asAgent(record, { expectedRevision }));
    record.lastApplyDiff = null;
    return mutationStatus(record);
  },
  releaseCheckpoint({ sessionId, checkpointId }) {
    const record = requireSession(sessionId);
    requireCheckpoint(record, checkpointId);
    record.scene.releaseCheckpoint(record.checkpoints.get(checkpointId).handle);
    record.checkpoints.delete(checkpointId);
    return { sessionId, checkpointId, released: true };
  },
  /** Apply operations to a scratch copy and store the result as a branch. The source scene and its revision stay as they are. */
  async branchApply({ sessionId, name, operations, expectedRevision, assetData }) {
    const record = requireSession(sessionId);
    if (record.asset) throw new TypeError('Branches support procedural recipe scenes.');
    // The scratch copy places the same catalog assets as the scene, so it shares the scene's decoded pool.
    if (recipeAssetNeeds(operations).length) await loadPlacedAssetsIntoSession(record, operations, assetData);
    return afterMeshBooleans(operations, () => {
      if (record.scene.revision !== expectedRevision) throw new Error(staleRevisionMessage('branch', expectedRevision, record.scene.revision));
      const baseRecipe = record.scene.exportRecipe();
      const scratch = createAgentScene(baseRecipe, {}, { assets: record.placedAssets, sequenceFrames: record.sequenceFrames });
      validatePreviewCamera(candidateCamera(record, operations));
      scratch.apply(operations, asAgent(record, { expectedRevision: scratch.revision }));
      const { shared } = record.branches.fork(name, { recipe: scratch.exportRecipe(), baseRecipe, operations, baseRevision: expectedRevision });
      return { sessionId, branch: name, sourceRevision: record.scene.revision, shared,
        branches: record.branches.names(), snapshots: record.branches.snapshotCount() };
    });
  },
  /** One scratch recipe per value of a field (scene_review wedge). Each copy is built from the scene's own recipe and dropped after export; the scene, its revision and its branches stay as they are. */
  wedgeRecipes({ sessionId, expectedRevision, target, field, values }) {
    const record = requireSession(sessionId);
    if (record.asset) throw new TypeError('scene_review wedge supports procedural recipe scenes, not an imported asset scene.');
    const operations = [];
    return afterMeshBooleans(operations, () => {
      if (record.scene.revision !== expectedRevision) throw new Error(staleRevisionMessage('wedge', expectedRevision, record.scene.revision));
      const baseRecipe = record.scene.exportRecipe();
      const recipes = values.map((value, index) => {
        const operation = wedgeOperation({ target, field, value }, baseRecipe);
        const scratch = createAgentScene(baseRecipe, {}, { assets: record.placedAssets, sequenceFrames: record.sequenceFrames });
        try {
          scratch.apply([operation], asAgent(record, { expectedRevision: scratch.revision }));
        } catch (error) {
          error.message = `values[${index}] (${JSON.stringify(value).slice(0, 80)}) was refused: ${error.message}`;
          throw error;
        }
        return scratch.exportRecipe();
      });
      return { sessionId, sourceRevision: record.scene.revision, recipes };
    });
  },
  branchRecipe({ sessionId, name }) {
    const record = requireSession(sessionId);
    const branch = record.branches.get(name);
    return { recipe: branch.recipe, baseKey: branch.baseKey, stale: branch.baseKey !== JSON.stringify(record.scene.exportRecipe()) };
  },
  /** Keep one branch: replay its operations on the live scene (one revision), then drop every branch. */
  keepBranch({ sessionId, name, expectedRevision }) {
    const record = requireSession(sessionId);
    const branch = record.branches.get(name);
    if (branch.baseKey !== JSON.stringify(record.scene.exportRecipe())) {
      throw new Error(`The scene changed since branch ${name} was forked. Fork it again from the current revision.`);
    }
    const status = this.applyLoaded({ sessionId, operations: branch.operations, expectedRevision });
    record.branches.clear();
    record.lastApplyDiff = null;
    return { ...status, kept: name };
  },
  exportRecipe({ sessionId }) {
    const record = requireSession(sessionId);
    return { sessionId, revision: record.scene.revision, recipe: record.scene.exportRecipe() };
  },
  async exportGlb({ sessionId, clip, motionTime, maxTextureSize, maximumBytes, format = 'glb', unit, up, nodes, compression = 'none', variants }) {
    const record = requireSession(sessionId);
    if (motionTime !== undefined) seekForExport(record, motionTime);
    const recipe = record.scene.exportRecipe();
    if (format !== 'glb') {
      const { bytes, ...facts } = writeMeshExport({ parts: record.scene.parts, recipeNodes: recipe.nodes ?? [], format, unit: unit ?? defaultMeshExportUnit(format, recipe), up, nodes, maximumBytes });
      const unitFrom = unit !== undefined ? 'request' : (recipe.output?.units ? 'recipe' : 'default');
      return { sessionId, revision: record.scene.revision, format, ...facts, unitFrom, bytes: bytes.byteLength, data: bytesToBase64(bytes) };
    }
    const { parts, options, written, sun, areaLights } = clip === undefined ? posedExport(record, { bakeMotion: motionTime === undefined }) : clipExport(record, clip);
    const requestedVariants = variants ?? recipe.output?.variants;
    const resolvedVariants = requestedVariants === undefined
      ? undefined
      : resolveSceneExportVariants(requestedVariants, {
        parts,
        resolveMaterial: (materialId, part) => record.scene.resolveExportMaterial?.(materialId, part),
        materialIds: record.scene.exportMaterialIds?.() ?? [],
      });
    const filtered = filterGlbRenderOptions(parts, {
      ...options,
      ...(maxTextureSize === undefined ? {} : { maxTextureSize }),
      ...(resolvedVariants === undefined ? {} : { variants: resolvedVariants }),
    });
    const skippedParts = parts.length - filtered.parts.length;
    const exportOptions = filtered.options;
    let exported;
    if (compression === 'meshopt') {
      const [{ exportGlbWithMeshopt }, encoderModule] = await Promise.all([
        import('../src/export-meshopt.js'),
        import('meshoptimizer/encoder'),
      ]);
      const encoder = encoderModule.MeshoptEncoder ?? encoderModule.default?.MeshoptEncoder;
      if (!encoder) throw new Error('MeshoptEncoder is unavailable in the preview browser.');
      await encoder.ready;
      exported = await exportGlbWithMeshopt(filtered.parts, { ...exportOptions, encoder });
    } else {
      exported = exportGlb(filtered.parts, exportOptions);
    }
    const binary = addSceneLightsToGlb(exported, { sun, areaLights });
    if (binary.byteLength > maximumBytes) {
      throw new RangeError(`The GLB is ${binary.byteLength} bytes, above the ${maximumBytes} byte limit. Lower maxTextureSize or simplify the scene.`);
    }
    const exportedVariants = exportOptions.variants;
    return {
      sessionId, revision: record.scene.revision, bytes: binary.byteLength,
      parts: filtered.parts.length, clips: exportOptions.clips?.length ?? 0,
      ...(exportedVariants ? { variants: exportedVariants.map(variant => variant.name) } : {}),
      omitted: omittedFromGlb(recipe, { ...written, skippedParts }), data: bytesToBase64(new Uint8Array(binary)),
    };
  },
  async exportPack({ sessionId, poster = true }) {
    const record = requireSession(sessionId);
    if (record.asset) {
      throw new TypeError('scene_export_web pack supports procedural recipe scenes (format crucible.scene), not an imported asset scene.');
    }
    const recipe = withoutReferenceImages(record.scene.exportRecipe());
    const packBytes = await compileRecipeToPack(recipe, {
      catalogImages: record.sequenceFrames?.size ? record.sequenceFrames : null,
      assets: record.placedAssets?.size ? record.placedAssets : null,
    });
    let posterData;
    let posterExtension;
    if (poster) {
      await this.executeLook(record, { sessionId, viewName: 'beauty' });
      const webpBlob = await new Promise(resolve => canvas.toBlob(resolve, 'image/webp', 0.85));
      if (webpBlob && webpBlob.type === 'image/webp') {
        posterData = bytesToBase64(new Uint8Array(await webpBlob.arrayBuffer()));
        posterExtension = '.webp';
      } else {
        const pngBlob = await new Promise(resolve => canvas.toBlob(resolve, 'image/png'));
        if (pngBlob) {
          posterData = bytesToBase64(new Uint8Array(await pngBlob.arrayBuffer()));
          posterExtension = '.png';
        }
      }
    }
    return {
      sessionId,
      revision: record.scene.revision,
      packBytes: bytesToBase64(packBytes),
      bytes: packBytes.byteLength,
      ...(posterData ? { posterData, posterExtension } : {}),
    };
  },
  dispose({ sessionId }) {
    releaseRecord(lookupSession(sessionId));
    return { sessionId, disposed: true };
  },
};

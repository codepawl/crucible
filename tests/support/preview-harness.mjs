import { readFile } from 'node:fs/promises';
import { Script, createContext } from 'node:vm';
import { mat4 } from 'gl-matrix';
import { createAgentScene, applyCameraFields, needsMeshBooleans, loadMeshBooleans, meshBooleansLoaded, needsSemanticUv, loadSemanticUv, semanticUvLoaded, needsPhysics, loadPhysicsEngine, physicsEngineLoaded, loadAllAgentSceneModules, allAgentSceneModulesLoaded } from '../../src/agent-scene.js';
import { normalizeBlend } from '../../src/mesh-blend.js';
import { applyProjection } from '../../src/camera.js';
import { effectsWithFStop } from '../../src/camera-effects.js';
import { fitAgentShadow, resolveAgentShadow, agentEnvironmentMap } from '../../src/agent-look.js';
import { clayPartsFor } from '../../src/clay-look.js';
import { agentSceneModule, agentSceneModuleLoaded } from '../../src/agent-scene-modules.js';
import { createAgentAssetScene } from '../../src/agent-asset.js';
import { parseGltf } from '../../src/gltf.js';
import { createPreviewKtx2Decoder } from '../../scripts/agent-preview-ktx2.js';
import { hasPatternTextures } from '../../scripts/agent-preview-textures.js';
import { rasterOptionsFor } from '../../scripts/agent-render-quality.mjs';
import { assetCopyKey, recipeAssetNeeds } from '../../src/agent-scene-assets.js';
import { BRANCH_LIMITS, createBranchStore, printableLabel } from '../../src/agent-branches.js';
import { sessionProblem, planSceneEviction, SCENE_STORE_LIMITS } from '../../src/agent-errors.js';
import { imageLimitProblem } from '../../src/image-header.js';
import { MOTION_NOT_SET_HINT, recipeMoves, volumeMoves } from '../../src/motion-hint.js';
import { isLiveGeometry, isReindexedGeometry } from '../../src/live-geometry.js';
import { sampleMotionAtZeroForGround } from '../../scripts/motion-ground-sample.js';
import { TEXTURE_SEQUENCE_LIMITS } from '../../src/texture-sequence-limits.js';
import { AGENT_SCENE_DEFAULT_LIMITS, MEMORY_CEILING_MIB, RENDER_PASS_DEPTH_RANGE } from '../../src/agent-scene-capabilities.js';
import { solveNextBestView } from '../../src/agent-nbv.js';
import { buildObjectIdLookup, collectVisibleLabels, normalizeOverlays, paintLabels, paintOverlays } from '../../src/agent-overlays.js';
import { invalidField } from '../../src/field-error.js';
import { describeApplication } from '../../src/agent-apply-report.js';
import { framingProblems, placementProblems, textureProblems, exposureProblems, lumaShares, lowSunShadowCascadeWarning } from '../../src/frame-checks.js';
import { agentAssetDecodeOptions, withCatalogLimitAdvice } from '../../src/agent-asset-limits.js';
import { describeMarks, validateMarks } from '../../src/agent-annotate.js';
import { LOOK_VIEW_PASSES, resolveLookView } from '../../src/look-views.js';
import { profileFrameCount, profileFrames, heaviestNodes } from '../../src/render-profile.js';
import { createSceneQuery } from '../../src/scene-query.js';
import { createSceneBvhCache, runSceneGate } from '../../packages/linter/index.mjs';
import { liftFindings, withFindingContract } from '../../src/finding-contract.js';

// Runs the preview page's adapter code in a VM with a fault-injected renderer, the way the MCP preview runs it in a browser.
// decodeCatalogImage is a src module the page bundles; it runs here in the VM too, so it sees the stubbed createImageBitmap.
const decodeSource = (await readFile(new URL('../../src/decode-catalog-image.js', import.meta.url), 'utf8')).replace(/^import .+;\r?$/gm, '').replace(/^export /gm, '');
const source = (decodeSource + (await readFile(new URL('../../scripts/agent-preview-browser.js', import.meta.url), 'utf8')).replace(/^import .+;\r?$/gm, ''))
  .replaceAll("import('../src/wireframe-pass.js')", 'Promise.resolve(wireframeModuleStub)');

export function previewHarness({ createImageBitmap = async () => { throw new Error('createImageBitmap is not stubbed'); } } = {}) {
  let renderError = 0;
  let lost = false;
  let replacementError = false;
  let replacementCount = 0;
  const vertexUploads = [];
  const fetchedUrls = [];
  let currentRenderer;
  let currentScene;
  const renders = [];
  const rendererOptions = [];
  const tiles = [];
  const makeCanvas = () => ({ width: 768, height: 512,
    replaceWith() {}, toDataURL: () => 'data:image/png;base64,cG5n',
    getContext(kind) { const target = this; return kind === '2d' ? { save() {}, restore() {}, beginPath() {}, closePath() {}, rect() {}, clip() {}, moveTo() {}, lineTo() {}, stroke() {}, fill() {}, fillRect() {}, strokeRect() {}, fillText() {}, strokeText() {}, setLineDash() {}, measureText: text => ({ width: text.length * 6 }),
      drawImage: () => { if (target.width !== 64) tiles.push(renders.at(-1)); },
      getImageData: (x, y, width, height) => ({ data: new Uint8ClampedArray(width * height * 4).fill(128) }) } : { getExtension: () => null }; } });
  const canvas = makeCanvas();
  class FaultInjectedRenderer {
    memoryPlan = { estimatedBytes: 1024 };
    capabilities = { hdr: true, samples: 4 };
    constructor(canvasElement, parts, options = {}) { currentRenderer = this; rendererOptions.push(options); this.shadowCascades = options.shadowCascades ?? null; }
    context = {
      isContextLost: () => lost,
      getError: () => renderError,
      getExtension: () => null,
      getParameter: () => 'Test renderer',
      TRIANGLES: 4, RGBA: 6408, UNSIGNED_BYTE: 5121,
      readPixels: () => {},
      drawElementsInstanced: () => {},
    };
    textureBytes = 4096;
    splatBytes = 1024;
    resize() {}
    updateParts() {}
    drawBlendBatches() {}
    replaceParts() {
      if (replacementError) throw new Error('Injected replacement allocation failure');
      replacementCount++;
    }
    render(camera) {
      // One instanced draw of two triangles stands in for the frame's draws.
      this.context.drawElementsInstanced(4, 6, 5125, 0, 1);
      renders.push({ camera: JSON.parse(JSON.stringify(camera)),
        parts: currentScene.parts.map(part => ({ matrix: Array.from(part.matrix),
          joints: Array.from(part.skin?.jointMatrices ?? []) })) });
    }
    dispose() {}
  }
  const context = createContext({
    window: {},
    document: { querySelector: () => canvas, createElement: makeCanvas },
    // The real browser bundles these functions in one realm. Bridge only the VM realm here.
    createAgentScene: input => {
      const scene = createAgentScene(JSON.parse(JSON.stringify(input)));
      if (scene.parts.length) currentScene = scene;
      return scene;
    },
    createAgentAssetScene: (asset, input) => {
      currentScene = createAgentAssetScene(asset, JSON.parse(JSON.stringify(input)));
      const scene = currentScene;
      const bridgedMethods = new Set(['sampleFrame', 'inspect', 'inspectMeshes']);
      return new Proxy({}, { get: (target, field) => bridgedMethods.has(field)
        ? value => scene[field](JSON.parse(JSON.stringify(value ?? {}))) : scene[field] });
    },
    LOOK_VIEW_PASSES, resolveLookView, liftFindings, withFindingContract,
    needsMeshBooleans, loadMeshBooleans, meshBooleansLoaded, loadAllAgentSceneModules, allAgentSceneModulesLoaded,
    // The page fetches the semantic unwrap kernel from the preview server; the harness serves the packaged file and counts the requests.
    needsSemanticUv, loadSemanticUv, semanticUvLoaded, location: { href: 'http://127.0.0.1/' }, URL,
    fetch: async url => {
      fetchedUrls.push(String(url));
      const bytes = await readFile(new URL('../../assets/wasm/foil_wasm.wasm', import.meta.url));
      return { ok: true, status: 200, arrayBuffer: async () => bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength) };
    },
    // The VM has no Worker, as in Node: builds stay synchronous, the way the preview falls back without workers.
    buildWithKernels: build => build(), kernelWorkersAvailable: () => false,
    kernelStats: () => ({ worker: 0, inline: 0, fallbacks: [] }), resetKernelStats: () => {}, performance, setInterval: () => 0,
    // The harness loads Manifold from node_modules directly, so the preview's served-file loader is ignored.
    setManifoldModuleLoader: () => {},
    needsPhysics, loadPhysicsEngine, physicsEngineLoaded, setPhysicsModuleLoader: () => {},
    createSceneQuery, describeMarks, validateMarks, profileFrameCount, profileFrames, heaviestNodes, createSceneBvhCache, runSceneGate, parseGltf, createPreviewKtx2Decoder, hasPatternTextures, rasterOptionsFor, Uint8Array, atob, sessionProblem, planSceneEviction, SCENE_STORE_LIMITS, AGENT_SCENE_DEFAULT_LIMITS, MEMORY_CEILING_MIB, RENDER_PASS_DEPTH_RANGE, solveNextBestView, buildObjectIdLookup, collectVisibleLabels, normalizeOverlays, paintLabels, paintOverlays, invalidField, imageLimitProblem, MOTION_NOT_SET_HINT, recipeMoves, volumeMoves, sampleMotionAtZeroForGround, TEXTURE_SEQUENCE_LIMITS, Blob, createImageBitmap, describeApplication, framingProblems, placementProblems, textureProblems, exposureProblems, lumaShares, lowSunShadowCascadeWarning, assetCopyKey, recipeAssetNeeds, agentAssetDecodeOptions, withCatalogLimitAdvice,
    applyProjection, applyCameraFields, mat4, fitAgentShadow, resolveAgentShadow, agentEnvironmentMap, clayPartsFor, BRANCH_LIMITS,
    // Line art needs a real renderer with render passes, so the fault-injected one gets a no-op install.
    agentSceneModule: name => (name === 'lineArt' ? { installLineArt: renderer => renderer } : name === 'userPass' ? { ...agentSceneModule(name), installUserPasses: renderer => renderer } : agentSceneModule(name)), agentSceneModuleLoaded, createBranchStore, printableLabel,
    // The fault-injected renderer holds no buffers; an in-place vertex upload is only counted, with the vertex count it wrote.
    isLiveGeometry, isReindexedGeometry,
    updatePartVertices: (renderer, part, positions, normals, { skyVisibility, indices }) => { vertexUploads.push({ part: part.name, vertexCount: positions.length / 3, skyVisibility: Boolean(skyVisibility), indices: Boolean(indices) }); },
    CrucibleRenderer: FaultInjectedRenderer, skyOpenness: () => 1, fogSkyVisibility: () => null,
    // The fault-injected renderer has no floor part; the automatic floor is covered by agent-ground.test.js and the live smokes.
    referenceImageParts: () => [], referencePartsKey: () => "", withoutReferenceImages: recipe => recipe,
    agentGroundPlacement: () => null, createAgentGround: () => null, placeAgentGround: () => {},
    // The sky map and the sun bounce without the floor bounce, which needs a floor part (src/agent-lit-environment.js, ground-bounce.test.js).
    agentLitEnvironment: (parts, environment) => {
      const lit = { ...environment, map: agentEnvironmentMap(environment) };
      return agentSceneModuleLoaded('floorSky') ? agentSceneModule('floorSky').withSunBounce(parts, lit) : lit;
    },
    // The optional addons only plug stages into a real renderer; the fault-injected one needs none.
    installCameraEffects: renderer => renderer, effectsWithFStop, installRenderPasses: renderer => renderer, installCoplanarDiagnostics: renderer => renderer,
    installMeshBlend: renderer => Object.assign(renderer, { meshBlend: { radii: new Map() } }), normalizeBlend,
    wireframeModuleStub: {
      withWireframe: (_renderer, renderFrame) => {
        renderFrame();
        return { edges: { regular: 0, boundary: 0, nonManifold: 0, flipped: 0, degenerate: 0 }, faultyParts: [], faultyPartsOmitted: 0, partsOmitted: 0, partsSkipped: 0, truncated: false };
      },
    },
  });
  // Evaluate only trusted repository adapter code; inject the driver boundary for failure cases.
  new Script(source).runInContext(context);
  return {
    preview: context.window.__agentPreview,
    previewColorOptions: context.previewColorOptions,
    webGl2OnlyPreviewFeature: context.webGl2OnlyPreviewFeature,
    injectError: value => { renderError = value; },
    loseContext: () => { lost = true; },
    rejectReplacement: value => { replacementError = value; },
    replacementCount: () => replacementCount,
    vertexUploads: () => vertexUploads, fetchedUrls: () => fetchedUrls,
    disableHdr: () => { currentRenderer.capabilities.hdr = false; },
    scene: () => currentScene, renderer: () => currentRenderer, canvas, renders, tiles, rendererOptions,
  };
}

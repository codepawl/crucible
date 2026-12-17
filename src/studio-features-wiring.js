// Integration wiring for expanded Studio features: procedural generators, material PBR panel,
// multi-format import/export, path-traced stills, interactive bake jobs, and desktop shell commands.
import { mat3, mat4, vec3 } from 'gl-matrix';
import { sceneOutputOf } from './scene-output.js';
import { partsForTarget } from './part-display-draw.js';
import { mountCollectionsPanel } from './studio-collections-panel.js';
import { formatFileSize, MESH_EXPORT_FORMAT_IDS, VIDEO_CLIP_EXPORT_FORMATS } from './studio-export.js';
import { mountMaterialExtrasPanel } from './studio-material-extras-ui.js';
import { createMeasureTool } from './studio-measure-tool.js';
import { createNoteTool } from './studio-note-tool.js';
import { createPenTool } from './studio-pen-tool.js';
import { createMaterialPbrPanel } from './studio-material-slots.js';
import { mountObjectExtrasPanel } from './studio-object-extras-ui.js';
import {
  captureFloatOutput,
  capturePathTracedOutput,
  captureTurntableOutput,
  captureVideoOutput,
  exportMeshOutput,
} from './studio-output-capture.js';
import './studio-sim-rig-panel.js';
import { STUDIO_GENERATOR_GROUPS, buildGeneratorAddOperations } from './studio-templates.js';
import { mountWorldExtrasPanel } from './studio-world-extras-ui.js';
import { mountPlanBackdropPanel } from './studio-plan-backdrop-ui.js';

export const STUDIO_IMPORT_ACCEPT = '.glb,.obj,.stl,.hdr,.cube,.ply,.spz,.bvh,.png,.jpg,.jpeg,.webp';
export { STUDIO_GENERATOR_GROUPS, buildGeneratorAddOperations };
export { createMeshOverlays } from './studio-mesh-overlays.js';

/**
 * The viewport tools that own the left click: Note (when a host can take it), Measure (both only mark the view) and Pen. Turning one
 * on turns the others off. `options` are the Note tool's, which Measure shares.
 */
export function createViewportMarkTools(options) {
  const { onActiveChange = () => {} } = options;
  let noteTool = null;
  let measureTool = null;
  let penTool = null;
  const showOnly = active => {
    if (active.isActive()) [noteTool, measureTool, penTool].filter(other => other !== active).forEach(other => other?.setActive(false));
    onActiveChange();
  };
  noteTool = createNoteTool({ ...options, onActiveChange: () => showOnly(noteTool) });
  measureTool = createMeasureTool({ ...options, onActiveChange: () => showOnly(measureTool) });
  penTool = createPenTool({ ...options, onActiveChange: () => showOnly(penTool) });
  return { noteTool, measureTool, penTool };
}

/** Builds categorized procedural generators under a grouped Generators submenu for Studio's Add menu. */
export function buildGeneratorAddMenuGroups({
  loadAgentSceneModules,
  controller,
  addPopover,
  announceSuccess,
  announceError,
  selectInspectorTab,
}) {
  return [{
    title: 'Generators',
    icon: 'modifierBuild',
    entries: STUDIO_GENERATOR_GROUPS.flatMap(group => group.generators.map(generatorId => ({
      section: group.label,
      label: buildGeneratorAddOperations({ nodes: [], geometries: [], materials: [] }, generatorId).label,
      icon: group.icon,
      choose: async () => {
        addPopover?.hidePopover?.();
        try {
          const { label, operations } = buildGeneratorAddOperations(controller.exportRecipe(), generatorId);
          const geometries = operations.filter(operation => operation.type === 'add-geometry').map(operation => operation.geometry);
          const materials = operations.filter(operation => operation.type === 'add-material').map(operation => operation.material);
          const nodes = operations.filter(operation => operation.type === 'add-node').map(operation => operation.node);
          await loadAgentSceneModules({ geometries, materials, nodes, operations });
          controller.applyImportOperations(operations);
          selectInspectorTab?.('node');
          announceSuccess(`Added ${label}`);
        } catch (error) {
          announceError(error.message);
        }
      },
    }))),
  }];
}

/** Instantiates and mounts the progressive Material PBR panel inside `materialControls`. */
export function mountMaterialPbrPanel({
  documentReference,
  createElement,
  createIcon,
  createVectorRow,
  controller,
  groups,
  announce,
  announceError,
  activeMaterialIds,
  materialControls,
  catalog,
  prepareRecipe,
  canImport,
  createRenderer,
  onOpenBake = null,
}) {
  const onAddTextureSet = canImport ? async files => {
    try {
      const { addTextureSet } = await import('./studio-texture-set-setup.js');
      const { assigned, message } = await addTextureSet(files, { catalog, controller, prepareRecipe });
      (assigned.length > 0 ? announce : announceError)(message);
    } catch (error) {
      announceError(error.message);
    }
  } : null;
  const panel = createMaterialPbrPanel({
    onAddTextureSet,
    onOpenBake,
    documentReference,
    createElement,
    createIcon,
    createVectorRow,
    controller,
    groups,
    announce,
    announceError,
    getActiveMaterialIds: activeMaterialIds,
  });
  materialControls.append(panel.element);
  return withMaterialPreview({ panel, documentReference, createElement, controller, activeMaterialIds, materialControls, createRenderer });
}

// The sphere preview at the top of the Material tab loads with the first selected material, so a scene without one never fetches it.
function withMaterialPreview({ panel, documentReference, createElement, controller, activeMaterialIds, materialControls, createRenderer }) {
  if (typeof createRenderer !== 'function') return panel;
  let preview = null;
  let loading = false;
  let disposed = false;
  const selectedMaterial = () => {
    const [materialId] = activeMaterialIds();
    return controller.exportRecipe().materials.find(material => material.id === materialId) ?? null;
  };
  async function loadPreview() {
    loading = true;
    try {
      const { createMaterialPreview } = await import('./studio-material-preview.js');
      if (disposed) return;
      preview = createMaterialPreview({
        documentReference,
        createElement,
        controller,
        getMaterial: selectedMaterial,
        createPreviewRenderer: createRenderer,
        isVisible: () => controller.activeTab === 'material' && documentReference.visibilityState !== 'hidden',
      });
      materialControls.prepend(preview.element);
      preview.sync();
    } catch {
      // Without the preview module the panel keeps working.
    }
  }
  return {
    ...panel,
    sync() {
      panel.sync();
      if (preview) preview.sync();
      else if (!loading && !disposed && controller.activeTab === 'material' && selectedMaterial()) loadPreview();
    },
    dispose() {
      disposed = true;
      preview?.dispose();
    },
  };
}

async function defaultAttachGaussianSplats(renderer, data) {
  const { attachGaussianSplats, createGaussianSplats } = await import('./gaussian-splats.js');
  const splats = data?.packed ? data : createGaussianSplats(data);
  attachGaussianSplats(renderer, splats);
}

// The unit and up axis question for mesh files: one dialog for each Studio root, built when the first mesh file arrives.
const meshImportDialogs = new WeakMap();
async function meshImportDialogFor(host) {
  if (!meshImportDialogs.has(host)) {
    const { createMeshImportDialog } = await import('./studio-mesh-import-dialog.js');
    meshImportDialogs.set(host, createMeshImportDialog({ documentReference: host.ownerDocument, host }));
  }
  return meshImportDialogs.get(host);
}

/** Imports one or more picked or dropped files via `studio-import.js`, attaching Gaussian splats to the renderer. */
export async function importStudioFiles({
  files,
  canImport,
  noStoreMessage,
  catalog,
  controller,
  prepareRecipe,
  getRenderer,
  attachSplats = defaultAttachGaussianSplats,
  announce,
  announceWarning,
  announceError,
  statusDurationMs,
  dialogHost,
}) {
  if (!canImport) {
    announceWarning(noStoreMessage);
    return;
  }
  const fileList = Array.from(files ?? []).filter(Boolean);
  if (fileList.length === 0) return;

  const { importFiles, importMessageDuration } = await import('./studio-import.js');
  const chooseMeshOptions = dialogHost ? async request => (await meshImportDialogFor(dialogHost)).ask(request) : undefined;
  const onSplatImported = async ({ data }) => {
    const renderer = getRenderer?.();
    if (!renderer || (!data?.packed && !data?.positions)) return;
    await attachSplats(renderer, data);
  };
  const { messages, errors } = await importFiles(fileList, {
    catalog,
    controller,
    prepareRecipe,
    onSplatImported,
    chooseMeshOptions,
  });
  if (errors.length === 0 && messages.length > 0) {
    const summary = messages.length === 1 ? messages[0] : `Imported ${messages.length} files`;
    announce(summary, importMessageDuration(summary, statusDurationMs));
    return;
  }
  if (errors.length > 0) {
    const firstMessage = errors[0].error?.message ?? String(errors[0].error);
    const summary = errors.length === 1 ? firstMessage : `${errors.length} files failed to import: ${firstMessage}`;
    announceError(summary, importMessageDuration(summary, statusDurationMs));
  }
}

/**
 * The detail source of a high-to-low bake: the other selected mesh, with its positions and smooth normals moved into
 * the local space of the mesh that receives the map. Required for a normal bake (a mesh against itself is flat);
 * optional for AO and curvature (one selected mesh bakes itself, two bake high-to-low).
 */
function highGeometryForMeshBake(controller, parts, targetPart, required) {
  const otherIds = (controller.selectedNodeIds ?? []).filter(nodeId => nodeId !== targetPart.name);
  const highPart = otherIds.map(nodeId => parts.find(part => part.name === nodeId)).find(part => part?.geometry?.positions);
  if (!highPart) {
    if (!required) return undefined;
    throw new Error('A normal bake needs two meshes. Select the detailed mesh, then add the low-poly mesh to the selection (the last one selected receives the map), then bake again.');
  }
  const toTarget = mat4.create();
  if (!mat4.invert(toTarget, targetPart.matrix)) {
    throw new Error(`The low-poly mesh ${targetPart.name} has a zero scale, so nothing can be baked onto it. Give it a scale above zero.`);
  }
  mat4.multiply(toTarget, toTarget, highPart.matrix);
  const source = highPart.geometry.positions;
  const positions = new Float32Array(source.length);
  const point = vec3.create();
  for (let offset = 0; offset < source.length; offset += 3) {
    vec3.transformMat4(point, [source[offset], source[offset + 1], source[offset + 2]], toTarget);
    positions.set(point, offset);
  }
  const result = { positions, indices: highPart.geometry.indices };
  const sourceNormals = highPart.geometry.normals;
  const vertexCount = source.length / 3;
  const normalMatrix = sourceNormals && sourceNormals.length >= source.length ? mat3.normalFromMat4(mat3.create(), toTarget) : null;
  if (normalMatrix) {
    const stride = sourceNormals.length >= vertexCount * 4 ? 4 : 3;
    const normals = new Float32Array(vertexCount * 3);
    const direction = vec3.create();
    for (let vertex = 0; vertex < vertexCount; vertex += 1) {
      vec3.set(direction, sourceNormals[vertex * stride], sourceNormals[vertex * stride + 1], sourceNormals[vertex * stride + 2]);
      vec3.transformMat3(direction, direction, normalMatrix);
      if (vec3.length(direction) > 1e-12) vec3.normalize(direction, direction);
      normals.set(direction, vertex * 3);
    }
    result.normals = normals;
  }
  return result;
}

/** True when every texel of a tangent-space normal map points straight out, which is what a bake that met nothing returns. */
function isFlatNormalMap(pixels) {
  for (let offset = 0; offset < pixels.length; offset += 4) {
    if (Math.abs(pixels[offset] - 128) > 1 || Math.abs(pixels[offset + 1] - 128) > 1) return false;
  }
  return true;
}

/** A scalar mesh map keeps its value in the red channel; a saved image shows it as grey. */
function greyPixels(pixels) {
  const grey = new Uint8ClampedArray(pixels.length);
  for (let offset = 0; offset < pixels.length; offset += 4) {
    grey[offset] = pixels[offset];
    grey[offset + 1] = pixels[offset];
    grey[offset + 2] = pixels[offset];
    grey[offset + 3] = 255;
  }
  return grey;
}

/** The bake counts hit share (0 on an open texel); glTF and the renderer read occlusion as 1 (255) = unoccluded. */
function unoccludedPixels(pixels) {
  const unoccluded = new Uint8ClampedArray(pixels.length);
  for (let offset = 0; offset < pixels.length; offset += 4) {
    const value = 255 - pixels[offset];
    unoccluded[offset] = value;
    unoccluded[offset + 1] = value;
    unoccluded[offset + 2] = value;
    unoccluded[offset + 3] = 255;
  }
  return unoccluded;
}

const STUDIO_BAKE_MATERIAL_SLOTS = Object.freeze({ normal: 'normalMap', ao: 'occlusionMap' });
const GEOMETRY_TYPES_WITH_AUTO_UVS = Object.freeze(['box', 'cylinder', 'cone']);

function materialAttachProblem(controller, recipe, targetPart, kind) {
  const node = recipe.nodes.find(candidate => candidate.id === targetPart.name);
  if (!node || node.geometry === undefined) return 'selected object has no editable recipe node';
  const material = recipe.materials.find(candidate => candidate.id === node.material);
  if (!material) return 'selected object has no editable recipe material';
  if (material.tag !== 'surface') return `material uses the ${material.tag} tag`;
  if (material.pattern !== undefined || material.layers !== undefined) return 'material uses a procedural pattern or layer stack';
  if (material.bakeFrom?.maps?.includes(kind)) return `material already bakes ${kind} through bakeFrom`;
  const geometryIdsByNodeId = new Map(recipe.nodes.map(candidate => [candidate.id, candidate.geometry]));
  const typesByGeometryId = new Map(recipe.geometries.map(definition => [definition.id, definition.type]));
  for (const part of controller.scene?.parts ?? []) {
    if (part.material?.id !== material.id) continue;
    const geometry = part.geometry ?? {};
    if (geometry.uvs || geometry.lightUvs || part.material.boxMapScale) continue;
    if (GEOMETRY_TYPES_WITH_AUTO_UVS.includes(typesByGeometryId.get(geometryIdsByNodeId.get(part.name)))) continue;
    return `${part.name} shares this material and has no UVs`;
  }
  return { material };
}

async function sha256HexBytes(bytes) {
  const digest = await globalThis.crypto.subtle.digest('SHA-256', bytes);
  return Array.from(new Uint8Array(digest), value => value.toString(16).padStart(2, '0')).join('');
}

/**
 * Attaches a baked normal or AO map directly to the target node's recipe material as one undo step and registers the
 * pixels in the Studio catalog so live viewport refresh, undo/redo and reload all see it.
 */
async function attachBakedMeshMap({ result, kind, targetPart, controller, catalog, prepareRecipe, signal }) {
  const slot = STUDIO_BAKE_MATERIAL_SLOTS[kind];
  if (!slot || typeof controller?.exportRecipe !== 'function' || typeof controller?.applyImportOperations !== 'function' || !(catalog?.pool instanceof Map) || !globalThis.crypto?.subtle) {
    return { attached: null, reason: null };
  }
  const recipe = controller.exportRecipe();
  const check = materialAttachProblem(controller, recipe, targetPart, kind);
  if (typeof check === 'string') return { attached: null, reason: check };
  const { material } = check;
  const { encodePng } = await import('./export-png.js');
  if (signal?.aborted) throw new Error(`Baking ${kind} was canceled.`);
  const pixels = kind === 'normal' ? new Uint8ClampedArray(result.map.data) : unoccludedPixels(result.map.data);
  // Catalog images decode with row 0 at v = 0 (flipY: false), matching the baked map and glTF.
  const bytes = encodePng(pixels, result.width, result.height, { flipRows: false });
  const id = await sha256HexBytes(bytes);
  if (signal?.aborted) throw new Error(`Baking ${kind} was canceled.`);
  const fileName = `${targetPart.name}-${kind}.png`;
  if (catalog.canStore && typeof catalog.storeFile === 'function') {
    await catalog.storeFile({ kind: 'image', id, name: fileName, extension: 'png', bytes });
  }
  catalog.pool.set(id, Object.freeze({ width: result.width, height: result.height, data: pixels }));
  if (catalog.names) catalog.names[id] = fileName;
  const change = { [slot]: id, ...(kind === 'normal' && material.normalConvention === 'directx' ? { normalConvention: 'opengl' } : {}) };
  const nextRecipe = { ...recipe, materials: recipe.materials.map(candidate => (candidate.id === material.id ? { ...candidate, ...change } : candidate)) };
  if (typeof prepareRecipe === 'function') await prepareRecipe(nextRecipe);
  if (signal?.aborted) throw new Error(`Baking ${kind} was canceled.`);
  controller.applyImportOperations([{ type: 'set-material', id: material.id, ...change }], { detail: { kind: 'material', materialId: material.id } });
  return { attached: { materialId: material.id, slot, imageId: id, fileName }, reason: null };
}

/** Saves a baked mesh map as a PNG download and returns its file name, or null when the host gives no download. */
async function saveMeshMap({ result, kind, partName, desktop, triggerBlobDownload, signal }) {
  if (typeof triggerBlobDownload !== 'function' && !desktop?.savePng) return null;
  const { encodePng } = await import('./export-png.js');
  if (signal?.aborted) throw new Error(`Baking ${kind} was canceled.`);
  const pixels = kind === 'normal' ? result.map.data : greyPixels(result.map.data);
  const fileName = `${partName}-${kind}.png`;
  // Map row 0 is v = 0, the bottom of the image.
  const bytes = encodePng(pixels, result.width, result.height, { flipRows: true });
  const dataUrl = desktop?.savePng ? bytesToPngDataUrl(bytes) : null;
  return saveBinaryExport({ bytes, fileName, mimeType: 'image/png', desktop, desktopSavePng: true, dataUrl, triggerBlobDownload });
}

/** Creates the `onStartBake` handler for `createBakeMark` delegating lightmap and mesh-map bakes. */
export function createBakeJobStarter({ controller, announce, announceError, desktop, triggerBlobDownload, catalog, prepareRecipe }) {
  return async ({ kind, options, signal, onProgress }) => {
    try {
      const { runLightmapBakeJob, runMeshMapBakeJob } = await import('./studio-bake-popover.js');
      if (kind === 'lightmap') {
        const parts = controller.scene.parts ?? [];
        const result = await runLightmapBakeJob({
          parts,
          lighting: controller.scene.environment ?? {},
          options,
          signal,
          onProgress,
        });
        announce(`Baked lightmap (${result.durationMilliseconds} ms)`);
        return { ...result, summary: `Baked lightmap (${result.durationMilliseconds} ms)` };
      }
      const selectedId = controller.selectedNodeId;
      const parts = controller.scene.parts ?? [];
      const targetPart = (selectedId ? parts.find(part => part.name === selectedId) : null) ?? parts[0] ?? null;
      let geometry = targetPart?.geometry ?? targetPart;
      if (!geometry) {
        throw new Error('Select a mesh object before baking mesh maps.');
      }
      if (!geometry.uvs && typeof controller.exportRecipe === 'function') {
        const recipe = controller.exportRecipe();
        const node = recipe.nodes.find(candidate => candidate.id === targetPart.name);
        const definition = node ? recipe.geometries.find(candidate => candidate.id === node.geometry) : null;
        if (definition && GEOMETRY_TYPES_WITH_AUTO_UVS.includes(definition.type)) {
          const { withPrimitiveUvs } = await import('./primitive-uvs.js');
          geometry = withPrimitiveUvs(definition, geometry);
        }
      }
      const highGeometry = highGeometryForMeshBake(controller, parts, targetPart, kind === 'normal');
      const result = await runMeshMapBakeJob({ kind, geometry, highGeometry, options, signal, onProgress });
      if (kind === 'normal' && isFlatNormalMap(result.map.data)) {
        throw new Error('The normal bake found no detail: the detailed mesh is out of reach of the low-poly mesh. Move the two meshes so they overlap, then bake again.');
      }
      const { attached, reason } = await attachBakedMeshMap({ result, kind, targetPart, controller, catalog, prepareRecipe, signal });
      const baked = `Baked ${kind} map (${result.width}x${result.height})`;
      if (attached) {
        const summary = `${baked} and attached to ${attached.materialId}`;
        announce(summary);
        return { ...result, attached, fileName: attached.fileName, summary };
      }
      const fileName = await saveMeshMap({ result, kind, partName: targetPart.name, desktop, triggerBlobDownload, signal });
      const savedText = fileName ? `${baked}, saved as ${fileName}` : baked;
      const summary = reason ? `${savedText} (not attached: ${reason})` : savedText;
      announce(summary);
      return { ...result, fileName, summary };
    } catch (error) {
      if (!signal?.aborted) {
        announceError(error.message ?? String(error));
      }
      throw error;
    }
  };
}

function bytesToPngDataUrl(bytes) {
  let binary = '';
  for (let index = 0; index < bytes.byteLength; index += 1) {
    binary += String.fromCharCode(bytes[index]);
  }
  const encoded = globalThis.btoa(binary);
  return `data:image/png;base64,${encoded}`;
}

async function saveBinaryExport({ bytes, fileName, mimeType, desktop, desktopSavePng, dataUrl, triggerBlobDownload }) {
  if (desktopSavePng && desktop?.savePng && dataUrl) {
    const response = await desktop.savePng({ dataUrl, suggestedName: fileName });
    return response?.canceled ? null : response.fileName;
  }
  triggerBlobDownload(bytes, fileName, mimeType);
  return fileName;
}

/** Handles Studio image/render exports across raster PNG, path-traced PNG, float PNG16/EXR, turntable, and MP4. */
export async function exportStudioImage({
  options = {},
  activeFileName,
  desktop,
  controller,
  canvas,
  getRenderer,
  captureOutputStill,
  capturePngDataUrl,
  captureRgbaFrame,
  reportExport,
  reportExportFailure,
  announce,
  triggerBlobDownload,
  dataUrlByteLength,
}) {
  try {
    const baseName = activeFileName.replace(/(\.(scene\.)?json|\.cru)$/i, '') || 'crucible-render';
    const output = sceneOutputOf({ output: controller.scene.output });
    const renderer = getRenderer();

    if (options.renderMode === 'pathtraced') {
      const [{ encodePng }, traced] = await Promise.all([
        import('./export-png.js'),
        capturePathTracedOutput({
          parts: controller.scene.parts,
          environment: controller.scene.environment,
          camera: controller.scene.camera,
          output,
          samples: options.samples,
          oidnDenoise: options.oidnDenoise,
          backend: options.pathTracerBackend,
          viewTransform: controller.scene.environment?.viewTransform ?? 'aces',
          look: controller.scene.environment?.look ?? null,
          exposure: controller.scene.effects?.exposure ?? 1,
        }),
      ]);
      const pngBytes = encodePng(traced.rgba, traced.width, traced.height);
      const dataUrl = bytesToPngDataUrl(pngBytes);
      const savedName = await saveBinaryExport({
        bytes: pngBytes,
        fileName: `${baseName}-pathtraced.png`,
        mimeType: 'image/png',
        desktop,
        desktopSavePng: true,
        dataUrl,
        triggerBlobDownload,
      });
      if (!savedName) return;
      const detail = [`${traced.width} × ${traced.height}`, `${traced.denoiserUsed}`, formatFileSize(pngBytes.byteLength)];
      announce(`Saved ${savedName}`, undefined, 'success', { quiet: true });
      reportExport('image', { fileName: savedName, detail });
      return;
    }

    if (options.imageFormat === 'png16' || options.imageFormat === 'exr') {
      const exrPasses = options.imageFormat === 'exr' && Array.isArray(options.exrPasses) ? options.exrPasses : [];
      let renderPass = typeof options.renderExrPass === 'function' ? options.renderExrPass : undefined;
      if (exrPasses.length > 0 && !renderPass && typeof renderer?.draw === 'function') {
        const { installRenderPasses } = await import('./render-passes.js');
        installRenderPasses(renderer);
        renderPass = passName => renderer.draw({
          camera: controller.viewCamera ?? controller.scene.camera,
          parts: partsForTarget(controller.scene.parts, 'render'),
          environment: controller.scene.environment,
          pass: passName,
          passFloat: true,
        });
      }
      const floatResult = await captureFloatOutput({
        record: { renderer, scene: controller.scene },
        canvas,
        format: options.imageFormat,
        passes: exrPasses,
        renderPass,
      });
      const ext = options.imageFormat === 'exr' ? 'exr' : 'png';
      const fileName = `${baseName}.${ext}`;
      triggerBlobDownload(floatResult.bytes, fileName, floatResult.mimeType);
      const detail = [`${floatResult.width} × ${floatResult.height}`, formatFileSize(floatResult.bytes.byteLength)];
      announce(`Saved ${fileName}`, undefined, 'success', { quiet: true });
      reportExport('image', { fileName, detail });
      return;
    }

    if (options.imageFormat === 'turntable') {
      const turntable = await captureTurntableOutput({
        canvas,
        controller,
        renderer,
        output,
        frames: options.turntableFrames,
        angleDegrees: options.turntableAngle,
        captureFrame: capturePngDataUrl,
      });
      const manifest = new TextEncoder().encode(JSON.stringify(turntable, null, 2));
      const fileName = `${baseName}-turntable.json`;
      triggerBlobDownload(manifest, fileName, 'application/json');
      const detail = [`${turntable.frameCount} frames`, `${turntable.width} × ${turntable.height}`];
      announce(`Saved ${fileName}`, undefined, 'success', { quiet: true });
      reportExport('image', { fileName, detail });
      return;
    }

    if (VIDEO_CLIP_EXPORT_FORMATS.includes(options.imageFormat)) {
      const format = options.imageFormat;
      const usesRgba = format === 'webm' || format === 'gif';
      const video = await captureVideoOutput({
        canvas,
        controller,
        renderer,
        output,
        format,
        fps: options.videoFps,
        durationSeconds: options.videoDuration,
        captureFrame: usesRgba && typeof captureRgbaFrame === 'function' ? captureRgbaFrame : capturePngDataUrl,
        ...(typeof options.encodeVideo === 'function' ? { encodeVideo: options.encodeVideo } : {}),
      });
      const payload = video.bytes ?? new TextEncoder().encode(JSON.stringify(video, null, 2));
      const fileName = video.bytes ? `${baseName}.${format}` : `${baseName}-frames.json`;
      const mimeType = video.bytes ? video.mimeType : 'application/json';
      triggerBlobDownload(payload, fileName, mimeType);
      const detail = [`${video.frameCount} frames`, `${video.fps} fps`, formatFileSize(payload.byteLength)];
      announce(`Saved ${fileName}`, undefined, 'success', { quiet: true });
      reportExport('image', { fileName, detail });
      return;
    }

    const { dataUrl, width, height } = captureOutputStill();
    const detail = [`${width} × ${height}`, formatFileSize(dataUrlByteLength(dataUrl))];
    if (desktop?.savePng) {
      const response = await desktop.savePng({ dataUrl, suggestedName: `${baseName}.png` });
      if (!response?.canceled) {
        announce(`Saved ${response.fileName}`, undefined, 'success', { quiet: true });
        reportExport('image', { fileName: response.fileName, detail });
      }
      return;
    }
    const bytes = Uint8Array.from(globalThis.atob(dataUrl.split(',')[1]), character => character.charCodeAt(0));
    triggerBlobDownload(bytes, `${baseName}.png`, 'image/png');
    announce('Saved PNG still', undefined, 'success', { quiet: true });
    reportExport('image', { fileName: `${baseName}.png`, detail });
  } catch (error) {
    reportExportFailure('image', error);
  }
}

/** Handles Studio 3D model exports across GLB, OBJ + MTL, and STL. */
export async function exportStudioModel({
  options = {},
  activeFileName,
  desktop,
  controller,
  exportGlbBytes,
  reportExport,
  reportExportFailure,
  announce,
  triggerBlobDownload,
}) {
  try {
    const baseName = activeFileName.replace(/(\.(scene\.)?json|\.cru)$/i, '') || 'crucible-scene';
    if (MESH_EXPORT_FORMAT_IDS.includes(options.modelFormat)) {
      const unit = options.modelUnit ?? controller.interactionSettings?.lengthUnit;
      const meshResult = await exportMeshOutput({
        parts: controller.scene.parts,
        format: options.modelFormat,
        unit,
        up: options.modelUp,
        mtlFilename: `${baseName}.mtl`,
      });
      const fileName = `${baseName}.${options.modelFormat}`;
      triggerBlobDownload(meshResult.bytes, fileName, meshResult.mimeType);
      if (meshResult.mtlBytes) {
        triggerBlobDownload(meshResult.mtlBytes, `${baseName}.mtl`, 'text/plain');
      }
      const detail = [formatFileSize(meshResult.bytes.byteLength), `${unit ?? 'm'}, ${(options.modelUp ?? 'y').toUpperCase()} up`];
      announce(`Exported ${fileName}`, undefined, 'success', { quiet: true });
      reportExport('model', { fileName, detail });
      return;
    }

    const glbBytes = exportGlbBytes();
    const detail = [formatFileSize(glbBytes.byteLength)];
    if (desktop?.saveGlb) {
      const response = await desktop.saveGlb({ bytes: glbBytes, suggestedName: `${baseName}.glb` });
      if (!response?.canceled) {
        announce(`Exported ${response.fileName}`, undefined, 'success', { quiet: true });
        reportExport('model', { fileName: response.fileName, detail });
      }
      return;
    }
    triggerBlobDownload(glbBytes, `${baseName}.glb`, 'model/gltf-binary');
    announce('Exported GLB mesh', undefined, 'success', { quiet: true });
    reportExport('model', { fileName: `${baseName}.glb`, detail });
  } catch (error) {
    reportExportFailure('model', error);
  }
}

/** Instantiates and mounts Collections, Object Render & Display/Relations, World Skybox/Local Volumes, and Material Stylized/Water UI. */
export function mountStudioCoreExtras({
  documentReference,
  createElement,
  createIcon,
  outlinerDock,
  nodeControls,
  lookPanelBody,
  materialControls,
  controller,
  loadAgentSceneModules,
  catalogNames,
  selectedNodeIds,
  selectedLightKey,
  activeMaterialIds,
  requestFrame,
  announce,
  announceError,
}) {
  const collections = mountCollectionsPanel({
    documentReference,
    createElement,
    createIcon,
    container: outlinerDock,
    controller,
    loadAgentSceneModules,
    selectedNodeIds,
    announce,
    announceError,
  });
  const objectExtras = mountObjectExtrasPanel({
    documentReference,
    createElement,
    createIcon,
    container: nodeControls,
    controller,
    loadAgentSceneModules,
    selectedNodeIds,
    announce,
    announceError,
  });
  const worldExtras = mountWorldExtrasPanel({
    documentReference,
    createElement,
    createIcon,
    container: lookPanelBody,
    controller,
    loadAgentSceneModules,
    catalogNames,
    selectedLightKey,
    announce,
    announceError,
  });
  const planBackdrop = mountPlanBackdropPanel({ documentReference, createElement, createIcon, container: lookPanelBody, requestFrame, announce, announceError }).backdrop;
  const materialExtras = mountMaterialExtrasPanel({
    documentReference,
    createElement,
    createIcon,
    container: materialControls,
    controller,
    loadAgentSceneModules,
    activeMaterialIds,
    announce,
    announceError,
  });
  return {
    collections,
    objectExtras,
    worldExtras,
    materialExtras,
    planBackdrop,
    sync() {
      collections.sync();
      objectExtras.sync();
      worldExtras.sync();
      materialExtras.sync();
    },
  };
}

/** Attaches the `crucible-shell:command` listener for desktop OS menu actions and returns `{ dispose }`. */
export function attachShellCommandBridge({ documentReference, handlers, onError = () => {} }) {
  const onShellCommand = event => {
    const command = event?.detail?.command;
    if (typeof command !== 'string' || !Object.hasOwn(handlers, command)) {
      return;
    }
    event.preventDefault?.();
    try {
      Promise.resolve(handlers[command](event.detail)).catch(onError);
    } catch (error) {
      onError(error);
    }
  };
  documentReference.addEventListener('crucible-shell:command', onShellCommand);
  return {
    dispose() {
      documentReference.removeEventListener('crucible-shell:command', onShellCommand);
    },
  };
}

import { AGENT_ASSET_LIMITS, describeAssetBytes, withCatalogLimitAdvice } from './agent-asset-limits.js';
import { MAXIMUM_CATALOG_ENVIRONMENT_BYTES, MAXIMUM_CATALOG_LOOK_BYTES, registerCatalogLook } from './look-catalog.js';
import { NO_STORE_MESSAGE } from './studio-catalog.js';
import { imageLimitProblem, readImageDimensions } from './image-header.js';
import { TEXTURE_MAP_FIELD_BY_ROLE, TEXTURE_MAP_FIELDS } from './texture-set-fields.js';
import { classifyTextureMapName } from './texture-set-names.js';
import { TEXTURE_SEQUENCE_LIMITS } from './texture-sequence-limits.js';
import { DEFAULT_MESH_IMPORT_UNIT, DEFAULT_MESH_IMPORT_UP, detectMeshFormat, measureMeshParts, meshFileToGlb, plyHasFaces, readMeshFile } from './studio-mesh-files.js';

// Brings files from disk into the scene: a GLB placed at the origin (an OBJ, STL or PLY with faces becomes one after the person picks
// its unit and up axis), a Gaussian splat (.ply or .spz), a Radiance .hdr sky,
// a .cube 3D look LUT, or a PNG, JPEG or WebP texture map (assigned to an explicit PBR slot or auto-detected from its file
// name suffix). The kind comes from the bytes, never the extension. Everything that can be refused is refused before the host
// stores the file, and the scene changes in one batch, so a refusal leaves the recipe, the undo stack and the pool as they were.
// This module loads on the first import, so a Studio nobody imports into never downloads it.

export const STUDIO_IMPORT_ACCEPT = '.glb,.obj,.stl,.hdr,.cube,.ply,.spz,.bvh,.png,.jpg,.jpeg,.webp';
export const IMPORT_PBR_MAP_SLOTS = TEXTURE_MAP_FIELDS;

const IMPORT_FORMATS = 'a .glb, .obj, .stl or .ply model, a Radiance .hdr sky, or a .png, .jpg or .webp image, plus .ply/.spz Gaussian splats, a .cube 3D LUT, or a .bvh motion clip';
const GLB_MAGIC = [0x67, 0x6c, 0x54, 0x46];
const PNG_MAGIC = [0x89, 0x50, 0x4e, 0x47];
const GZIP_MAGIC = [0x1f, 0x8b];
const SPZ_RAW_MAGIC = [0x4e, 0x47, 0x53, 0x50];
const MEBIBYTE = 1024 * 1024;
const MAXIMUM_NODE_ID_LENGTH = 40;
const MAXIMUM_LABEL_LENGTH = 64;
const CUBE_HEADER_SCAN_BYTES = 4096;

const MAP_SLOT_LABELS = Object.freeze({
  colorMap: 'Colour map',
  normalMap: 'Normal map',
  roughnessMap: 'Roughness map',
  metallicMap: 'Metallic map',
  occlusionMap: 'Ambient occlusion map',
  heightMap: 'Height map',
});

const ROLE_BY_MAP_FIELD = Object.freeze(
  Object.fromEntries(Object.entries(TEXTURE_MAP_FIELD_BY_ROLE).map(([role, field]) => [field, role])),
);

function refusal(message) {
  return new Error(message);
}

function hasPrefix(bytes, prefix) {
  return bytes.length >= prefix.length && prefix.every((byte, index) => bytes[index] === byte);
}

function leadingCharacter(bytes) {
  const text = new TextDecoder().decode(bytes.subarray(0, 64)).trimStart();
  return text.charAt(0);
}

function isWebp(bytes) {
  const latin1 = new TextDecoder('latin1');
  return bytes.length >= 12 && latin1.decode(bytes.subarray(0, 4)) === 'RIFF' && latin1.decode(bytes.subarray(8, 12)) === 'WEBP';
}

function isPlySplat(bytes) {
  if (bytes.length < 4) return false;
  const headerPrefix = new TextDecoder('latin1').decode(bytes.subarray(0, 16));
  return /^ply\r?\n/.test(headerPrefix);
}

function isCubeLut(bytes) {
  if (bytes.length < 13) return false;
  const headerSlice = new TextDecoder('latin1').decode(bytes.subarray(0, Math.min(bytes.length, CUBE_HEADER_SCAN_BYTES)));
  return /^\s*LUT_3D_SIZE\s+\d+/m.test(headerSlice);
}

function isBvhMotion(bytes) {
  if (bytes.length < 9) return false;
  const headerPrefix = new TextDecoder('latin1').decode(bytes.subarray(0, Math.min(bytes.length, 64)));
  return /^\s*HIERARCHY\b/i.test(headerPrefix);
}

// 'asset', 'bvh', 'splat', 'environment', 'look' or 'image' with the extension the host stores it under; null when none of those.
function detectKind(bytes) {
  if (hasPrefix(bytes, GLB_MAGIC)) {
    return { kind: 'asset', extension: 'glb' };
  }
  if (/^#\?(?:RADIANCE|RGBE)/.test(new TextDecoder('latin1').decode(bytes.subarray(0, 10)))) {
    return { kind: 'environment', extension: 'hdr' };
  }
  if (readImageDimensions(bytes)) {
    if (hasPrefix(bytes, PNG_MAGIC)) {
      return { kind: 'image', extension: 'png' };
    }
    return { kind: 'image', extension: isWebp(bytes) ? 'webp' : 'jpg' };
  }
  if (plyHasFaces(bytes)) {
    return { kind: 'asset', extension: 'glb', meshFormat: 'ply' };
  }
  if (isPlySplat(bytes)) {
    return { kind: 'splat', extension: 'ply' };
  }
  if (hasPrefix(bytes, GZIP_MAGIC) || hasPrefix(bytes, SPZ_RAW_MAGIC)) {
    return { kind: 'splat', extension: 'spz' };
  }
  if (isCubeLut(bytes)) {
    return { kind: 'look', extension: 'cube' };
  }
  if (isBvhMotion(bytes)) {
    return { kind: 'bvh', extension: 'bvh' };
  }
  const meshFormat = detectMeshFormat(bytes);
  if (meshFormat) {
    return { kind: 'asset', extension: 'glb', meshFormat };
  }
  return null;
}

function megabytes(size) {
  return `${(size / MEBIBYTE).toFixed(1)} MiB`;
}

function limitForKind(kind) {
  if (kind === 'environment') return MAXIMUM_CATALOG_ENVIRONMENT_BYTES;
  if (kind === 'look') return MAXIMUM_CATALOG_LOOK_BYTES;
  return AGENT_ASSET_LIMITS.maxBytes;
}

function sizeProblem(kind, fileName, size) {
  const limit = limitForKind(kind);
  if (size <= limit) {
    return null;
  }
  const advice = kind === 'environment'
    ? 'Use a 2k or smaller HDRI.'
    : kind === 'look'
      ? 'Export a 33-point or 65-point .cube LUT and import that.'
      : kind === 'asset'
        ? 'Simplify it first (fewer vertices, meshopt compression, textures at 1k instead of 4k) and import the smaller file.'
        : kind === 'splat'
          ? 'Prune low-opacity splats or export a compressed .spz file and import that.'
          : 'Save a smaller version of it and import that.';
  return `${fileName} is ${megabytes(size)}; Studio imports files up to ${describeAssetBytes(limit)} of this type. ${advice}`;
}

function unknownTypeMessage(bytes, fileName) {
  if (leadingCharacter(bytes) === '{') {
    return `${fileName} looks like a glTF JSON file, which usually points at separate .bin and image files. Export one self-contained .glb and import that.`;
  }
  return `${fileName} is not a file Studio can import. Import ${IMPORT_FORMATS}; a .cru or .json scene opens with Open.`;
}

function glbProblem(error, fileName) {
  const message = String(error?.message ?? error);
  const compression = /Unsupported glTF extension: (KHR_draco_mesh_compression|KHR_texture_basisu)/.exec(message);
  if (compression) {
    const name = compression[1] === 'KHR_draco_mesh_compression' ? 'Draco mesh compression' : 'KTX2 texture compression';
    return `${fileName} uses ${name}, which Studio has no decoder for. Export it again without that compression, or add it through the MCP asset catalog, which converts it.`;
  }
  if (/External glTF uri/.test(message)) {
    return `${fileName} points at files outside itself. Export one self-contained .glb (every buffer and texture inside the file) and import that.`;
  }
  if (error instanceof RangeError) {
    return withCatalogLimitAdvice(error).message;
  }
  return `${fileName} is not a glTF model Studio can read: ${message}`;
}

async function sha256Hex(bytes) {
  const digest = new Uint8Array(await globalThis.crypto.subtle.digest('SHA-256', bytes));
  return Array.from(digest, byte => byte.toString(16).padStart(2, '0')).join('');
}

async function readBytes(file) {
  // A real File or Blob has a bytes() method, not a bytes property: only an array, buffer or view counts as the bytes themselves.
  const held = file.bytes;
  if (held instanceof Uint8Array) return held;
  if (ArrayBuffer.isView(held)) return new Uint8Array(held.buffer, held.byteOffset, held.byteLength);
  if (held instanceof ArrayBuffer) return new Uint8Array(held);
  return new Uint8Array(await file.arrayBuffer());
}

function baseName(fileName) {
  return fileName.replace(/^.*[\\/]/, '').replace(/\.[^.]*$/, '');
}

function uniqueNodeId(fileName, existingIds) {
  const stem = baseName(fileName).toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, MAXIMUM_NODE_ID_LENGTH).replace(/-+$/, '');
  const base = stem || 'import';
  if (!existingIds.has(base)) {
    return base;
  }
  let counter = 2;
  while (existingIds.has(`${base}-${counter}`)) {
    counter += 1;
  }
  return `${base}-${counter}`;
}

/**
 * Infers the target PBR material slot from a texture file name (such as `brick_normal.png` -> `normalMap`,
 * `metal_roughness.png` -> `roughnessMap`, `wall_ao.png` -> `occlusionMap`). Unrecognised names default to `colorMap`.
 */
export function detectTextureMapSlot(fileName) {
  const classified = classifyTextureMapName(String(fileName ?? ''));
  if (!classified) {
    return { field: 'colorMap', role: 'color' };
  }
  const field = TEXTURE_MAP_FIELD_BY_ROLE[classified.role];
  return classified.convention ? { field, role: classified.role, convention: classified.convention } : { field, role: classified.role };
}

/**
 * Resolves an explicit `mapSlot` override (either a recipe field such as `'normalMap'` or a role such as `'normal'`)
 * or auto-detects from `fileName` when omitted.
 */
export function resolveRequestedMapSlot(mapSlot, fileName) {
  if (mapSlot === undefined || mapSlot === null || mapSlot === 'auto') {
    return detectTextureMapSlot(fileName);
  }
  if (typeof mapSlot !== 'string') {
    throw new TypeError(`Texture mapSlot must be one of ${TEXTURE_MAP_FIELDS.join(', ')} (or "auto").`);
  }
  if (Object.hasOwn(ROLE_BY_MAP_FIELD, mapSlot)) {
    const detected = detectTextureMapSlot(fileName);
    const role = ROLE_BY_MAP_FIELD[mapSlot];
    return role === 'normal' && detected.convention ? { field: mapSlot, role, convention: detected.convention } : { field: mapSlot, role };
  }
  if (Object.hasOwn(TEXTURE_MAP_FIELD_BY_ROLE, mapSlot)) {
    const field = TEXTURE_MAP_FIELD_BY_ROLE[mapSlot];
    const detected = detectTextureMapSlot(fileName);
    return mapSlot === 'normal' && detected.convention ? { field, role: mapSlot, convention: detected.convention } : { field, role: mapSlot };
  }
  throw new RangeError(`Unknown texture map slot "${mapSlot}". Use one of ${TEXTURE_MAP_FIELDS.join(', ')}.`);
}

// The material of the selected object, or a sentence saying what to do when it cannot take a texture image.
function selectedMaterialOrProblem(controller, fileName) {
  const recipe = controller.exportRecipe();
  const node = recipe.nodes.find(candidate => candidate.id === controller.selectedNodeId);
  if (!node || node.geometry === undefined) {
    return { problem: `Select the object that should wear ${fileName} first, then import it again.` };
  }
  const material = recipe.materials.find(candidate => candidate.id === node.material);
  if (!material) {
    return { problem: `${node.label ?? node.id} has no material to put ${fileName} on. Give it one in the Material tab, then import again.` };
  }
  if (material.tag !== 'surface') {
    return { problem: `${node.label ?? node.id} uses a ${material.tag} material, and only surface materials take an image. Pick another object, or give this one a surface material.` };
  }
  if (material.map !== undefined) {
    return { problem: `The material of ${node.label ?? node.id} already plays a map sequence as its colour, and an image cannot share it. Select an object with a plain material.` };
  }
  if (material.pattern !== undefined) {
    return { problem: `The material of ${node.label ?? node.id} is made from a procedural pattern, and an image cannot share it. Select an object with a plain material.` };
  }
  const unmappedProblem = unmappedUsersProblem(controller, recipe, material, fileName);
  if (unmappedProblem) return { problem: unmappedProblem };
  return { material };
}

const MILLISECONDS_PER_CHARACTER = 60;
const MAXIMUM_MESSAGE_MILLISECONDS = 12000;

/** How long the status line keeps an import message up: about 60 ms a character, never under the usual time, at most 12 s. */
export function importMessageDuration(message, minimumMilliseconds) {
  const proportional = message.length * MILLISECONDS_PER_CHARACTER;
  return Math.min(MAXIMUM_MESSAGE_MILLISECONDS, Math.max(minimumMilliseconds, proportional));
}

const MAXIMUM_NAMED_OBJECTS = 3;

// The renderer pauses the picture when a material map lands on geometry without UV coordinates, and the edit is in place,
// so every object that wears this material counts. A box, cylinder or cone gets its UVs once the map is on, so the recipe
// decides for those; the built geometry decides for everything else (docs/agent-scene.md, "Which geometries have UVs").
const GEOMETRY_TYPES_THAT_GAIN_UVS = ['box', 'cylinder', 'cone'];

function unmappedUsersProblem(controller, recipe, material, fileName) {
  const labelsByNodeId = new Map(recipe.nodes.map(node => [node.id, node.label ?? node.id]));
  const geometryIdsByNodeId = new Map(recipe.nodes.map(node => [node.id, node.geometry]));
  const typesByGeometryId = new Map(recipe.geometries.map(definition => [definition.id, definition.type]));
  const unmappedLabels = [];
  for (const part of controller.scene?.parts ?? []) {
    if (part.material?.id !== material.id) continue;
    const geometry = part.geometry ?? {};
    if (geometry.uvs || geometry.lightUvs || part.material.boxMapScale) continue;
    if (GEOMETRY_TYPES_THAT_GAIN_UVS.includes(typesByGeometryId.get(geometryIdsByNodeId.get(part.name)))) continue;
    const label = labelsByNodeId.get(part.name) ?? part.name;
    if (!unmappedLabels.includes(label)) unmappedLabels.push(label);
  }
  if (unmappedLabels.length === 0) return null;
  const shown = unmappedLabels.slice(0, MAXIMUM_NAMED_OBJECTS).join(', ');
  const hidden = unmappedLabels.length - MAXIMUM_NAMED_OBJECTS;
  const names = hidden > 0 ? `${shown} and ${hidden} more` : shown;
  return `${fileName} cannot go on this material: ${names} ${unmappedLabels.length === 1 ? 'has' : 'have'} no UV coordinates, so the picture would stop the viewport. Only sphere, box, cylinder, cone, torus, plane, grid and unwrapped mesh objects take an image. Select one of those, or give ${unmappedLabels.length === 1 ? 'that object its' : 'those objects their'} own material first.`;
}

function placeModel({ controller, fileName, id }) {
  const recipe = controller.exportRecipe();
  const nodeId = uniqueNodeId(fileName, new Set(recipe.nodes.map(node => node.id)));
  const node = { id: nodeId, label: baseName(fileName).slice(0, MAXIMUM_LABEL_LENGTH) || nodeId, translation: [0, 0, 0], asset: { id } };
  return {
    nextRecipe: { ...recipe, nodes: [...recipe.nodes, node] },
    operations: [{ type: 'add-node', node }],
    options: { selectNodeId: nodeId, detail: { kind: 'topology' } },
    message: `Placed ${fileName}`,
  };
}

function placeGaussianSplat({ controller, fileName, id, extension, decodedSplat }) {
  const recipe = controller.exportRecipe();
  const nodeId = uniqueNodeId(fileName, new Set(recipe.nodes.map(node => node.id)));
  const node = {
    id: nodeId,
    label: baseName(fileName).slice(0, MAXIMUM_LABEL_LENGTH) || nodeId,
    translation: [0, 0, 0],
    properties: {
      kind: 'gaussian-splat',
      splatId: id,
      splatFormat: extension,
      splatCount: decodedSplat.count,
    },
  };
  return {
    nodeId,
    nextRecipe: { ...recipe, nodes: [...recipe.nodes, node] },
    operations: [{ type: 'add-node', node }],
    options: { selectNodeId: nodeId, detail: { kind: 'topology' } },
    message: `Placed Gaussian splat ${fileName} (${decodedSplat.count} splats)`,
  };
}

function setSky({ controller, fileName, id }) {
  const recipe = controller.exportRecipe();
  return {
    nextRecipe: { ...recipe, environment: { ...recipe.environment, hdri: id } },
    operations: [{ type: 'set-environment', environment: { hdri: id } }],
    options: { detail: { kind: 'look' } },
    message: `Sky set to ${fileName}`,
  };
}

function setLookLut({ controller, fileName, id }) {
  const recipe = controller.exportRecipe();
  return {
    nextRecipe: { ...recipe, environment: { ...recipe.environment, look: id } },
    operations: [{ type: 'set-environment', environment: { look: id } }],
    options: { detail: { kind: 'look' } },
    message: `Look LUT set to ${fileName}`,
  };
}

// Each PBR texture slot adjusts its matching scalar factor to neutral where needed so the map drives the surface directly.
function setTextureMap({ controller, fileName, id, resolvedSlot }) {
  const recipe = controller.exportRecipe();
  const { material, problem } = selectedMaterialOrProblem(controller, fileName);
  if (problem) {
    throw refusal(problem);
  }
  const change = { [resolvedSlot.field]: id };
  if (resolvedSlot.field === 'colorMap') {
    change.color = [1, 1, 1];
  } else if (resolvedSlot.field === 'roughnessMap') {
    change.roughness = 1;
  } else if (resolvedSlot.field === 'metallicMap') {
    change.metallic = 1;
  } else if (resolvedSlot.field === 'normalMap' && resolvedSlot.convention === 'directx') {
    change.normalConvention = 'directx';
  }
  const slotLabel = MAP_SLOT_LABELS[resolvedSlot.field];
  return {
    nextRecipe: { ...recipe, materials: recipe.materials.map(candidate => (candidate.id === material.id ? { ...candidate, ...change } : candidate)) },
    operations: [{ type: 'set-material', id: material.id, ...change }],
    options: { detail: { kind: 'material', materialId: material.id } },
    message: `${slotLabel} of ${material.id} set from ${fileName}`,
  };
}

const PLANNERS = Object.freeze({
  asset: placeModel,
  splat: placeGaussianSplat,
  environment: setSky,
  look: setLookLut,
  image: setTextureMap,
});

async function defaultLoadGaussianSplats(extension) {
  return extension === 'ply' ? import('./gaussian-splat-ply.js') : import('./gaussian-splat-spz.js');
}

async function stageSplat(catalog, { id, bytes, fileName, extension, loadGaussianSplats }) {
  try {
    const splatsModule = await loadGaussianSplats(extension);
    const decodedSplat = extension === 'ply'
      ? await splatsModule.parseGaussianSplatPlyAsync(bytes)
      : await splatsModule.parseGaussianSplatSpzAsync(bytes);
    return {
      decodedSplat,
      register: () => catalog.pool.set(`splat:${id}`, decodedSplat),
    };
  } catch (error) {
    throw refusal(`${fileName} could not be read as a Gaussian splat (.${extension}): ${error.message}`);
  }
}

async function stageLookLut({ id, bytes, fileName, loadViewTransform }) {
  try {
    const { parseCube } = await loadViewTransform();
    const text = new TextDecoder('utf-8').decode(bytes);
    const parsedLook = parseCube(text);
    return {
      register: () => registerCatalogLook(id, parsedLook),
    };
  } catch (error) {
    throw refusal(`${fileName} could not be read as a .cube 3D LUT: ${error.message}`);
  }
}

async function stageOrRefuse(catalog, { kind, id, bytes, fileName, extension, loadGaussianSplats, loadViewTransform }) {
  if (kind === 'splat') {
    return stageSplat(catalog, { id, bytes, fileName, extension, loadGaussianSplats });
  }
  if (kind === 'look') {
    return stageLookLut({ id, bytes, fileName, loadViewTransform });
  }
  try {
    const register = await catalog.stageFile(kind, id, bytes);
    return { register };
  } catch (error) {
    if (kind === 'asset') {
      throw refusal(glbProblem(error, fileName));
    }
    throw refusal(`${fileName} could not be read as ${kind === 'environment' ? 'a Radiance .hdr' : 'an image'}: ${error.message}`);
  }
}

// A mesh file as the bytes of a GLB in meters with Y up, which then goes down the GLB path. The library reader runs once on the defaults
// first, so a malformed or too large file is refused with its own error before any question is asked. Null when the person cancels.
async function meshFileAsGlbBytes({ bytes, fileName, format, chooseMeshOptions, lengthUnit }) {
  const name = baseName(fileName) || 'mesh';
  const defaults = { unit: DEFAULT_MESH_IMPORT_UNIT, up: DEFAULT_MESH_IMPORT_UP };
  let initial;
  try {
    initial = measureMeshParts(readMeshFile(bytes, { format, name, ...defaults }));
  } catch (error) {
    throw refusal(`${fileName} could not be read as a ${format.toUpperCase()} mesh: ${error.message}`);
  }
  const choice = chooseMeshOptions ? await chooseMeshOptions({ fileName, format, bytes, name, lengthUnit, initial }) : defaults;
  if (!choice) return null;
  try {
    return { glb: meshFileToGlb(bytes, { format, name, ...choice }), choice };
  } catch (error) {
    throw refusal(`${fileName} could not be read as a ${format.toUpperCase()} mesh: ${error.message}`);
  }
}

function hintedSizeKind(fileName) {
  if (/\.hdr$/i.test(fileName)) return 'environment';
  if (/\.cube$/i.test(fileName)) return 'look';
  if (/\.(?:ply|spz)$/i.test(fileName)) return 'splat';
  return 'asset';
}

/**
 * Imports `file` ({ name, bytes } or a File) into the scene of `controller` and resolves with the sentence to show. A refusal throws an
 * Error whose message says what to do. `catalog` is the Studio catalog, `prepareRecipe` loads the code and files a recipe needs.
 * Optional `mapSlot` overrides auto-detected PBR map slot for images; optional `onSplatImported` receives decoded splat data.
 * Optional `collectPlan` takes an image's plan instead of applying it, so a caller can apply several images as one undo step.
 */
export async function importFile(file, {
  catalog,
  controller,
  prepareRecipe,
  mapSlot,
  collectPlan,
  onSplatImported,
  loadGaussianSplats = defaultLoadGaussianSplats,
  loadViewTransform = () => import('./view-transform.js'),
  loadBvhConverter = () => import('./bvh-gltf.js'),
  chooseMeshOptions,
}) {
  if (!catalog.canStore || !globalThis.crypto?.subtle) {
    throw refusal(NO_STORE_MESSAGE);
  }
  const fileName = String(file.name || 'file').replace(/^.*[\\/]/, '');
  const knownSize = file.size ?? (typeof file.bytes === 'function' ? undefined : file.bytes?.byteLength);
  if (knownSize !== undefined && !/\.bvh$/i.test(fileName)) {
    const problem = sizeProblem(hintedSizeKind(fileName), fileName, knownSize);
    if (problem) {
      throw refusal(problem);
    }
  }
  let bytes = await readBytes(file);
  const detected = detectKind(bytes);
  if (!detected) {
    throw refusal(unknownTypeMessage(bytes, fileName));
  }
  let { kind, extension } = detected;
  let storedName = fileName;
  let customMessage = null;
  let meshChoice = null;
  if (kind === 'bvh') {
    const { bvhToGlb } = await loadBvhConverter();
    const bvhText = new TextDecoder('utf-8').decode(bytes);
    const converted = bvhToGlb(bvhText, { name: baseName(fileName) || 'BVH motion' });
    bytes = converted.glb instanceof Uint8Array ? converted.glb : new Uint8Array(converted.glb);
    kind = 'asset';
    extension = 'glb';
    storedName = `${baseName(fileName) || 'motion'}.glb`;
    customMessage = `Placed BVH motion ${fileName} (${converted.joints} joints, ${converted.frameCount} frames)`;
  } else if (detected.meshFormat) {
    const lengthUnit = controller.interactionSettings?.lengthUnit ?? 'm';
    const converted = await meshFileAsGlbBytes({ bytes, fileName, format: detected.meshFormat, chooseMeshOptions, lengthUnit });
    if (!converted) {
      return `Import of ${fileName} cancelled`;
    }
    bytes = converted.glb;
    meshChoice = converted.choice;
  }
  const problem = sizeProblem(kind, fileName, bytes.byteLength);
  if (problem) {
    throw refusal(problem);
  }
  if (collectPlan && kind !== 'image') {
    throw refusal(`${fileName} is not a PNG, JPEG or WebP image, so it cannot be part of a texture set.`);
  }
  let resolvedSlot = null;
  if (kind === 'image') {
    resolvedSlot = resolveRequestedMapSlot(mapSlot, fileName);
    const headerProblem = imageLimitProblem(bytes, fileName, TEXTURE_SEQUENCE_LIMITS, 'Resize it and import the smaller picture.');
    const { problem: selectionProblem } = selectedMaterialOrProblem(controller, fileName);
    if (headerProblem ?? selectionProblem) {
      throw refusal(headerProblem ?? selectionProblem);
    }
  }
  const id = await sha256Hex(bytes);
  const staged = await stageOrRefuse(catalog, { kind, id, bytes, fileName: storedName, extension, loadGaussianSplats, loadViewTransform });
  await catalog.storeFile({ kind, id, name: storedName, extension, bytes });
  staged.register();
  const plan = PLANNERS[kind]({
    controller,
    fileName,
    id,
    extension,
    decodedSplat: staged.decodedSplat,
    resolvedSlot,
  });
  await prepareRecipe(plan.nextRecipe);
  if (collectPlan) {
    collectPlan(plan);
    return plan.message;
  }
  controller.applyImportOperations(plan.operations, plan.options);
  if (kind === 'splat' && typeof onSplatImported === 'function') {
    onSplatImported({ nodeId: plan.nodeId, id, fileName, extension, data: staged.decodedSplat });
  }
  if (customMessage) {
    return customMessage;
  }
  return meshChoice ? `${plan.message}, read as ${meshChoice.unit} with ${meshChoice.up.toUpperCase()} up` : plan.message;
}

/**
 * Imports a batch of dropped or picked files sequentially (such as a multi-slot PBR texture set) and returns
 * `{ messages, errors }` so one failed file does not block the rest.
 */
export async function importFiles(files, context) {
  const messages = [];
  const errors = [];
  for (const entry of files) {
    const file = entry?.file ?? entry;
    const slotOverride = entry?.mapSlot ?? context.mapSlot;
    try {
      const message = await importFile(file, { ...context, mapSlot: slotOverride });
      messages.push(message);
    } catch (error) {
      errors.push({ fileName: String(file?.name || 'file'), error });
    }
  }
  return { messages, errors };
}

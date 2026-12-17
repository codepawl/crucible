// GLB export with vertex-cache optimization and EXT_meshopt_compression.
// Kept outside src/export.js and src/index.js so entry:core grows by 0 B.
import { mat4 } from 'gl-matrix';
import { rejectThreeObject } from './field-error.js';
import { filterGlbRenderOptions } from './export-glb-render.js';
import { gltfExtensionsFromLayers, LAYER_TEXTURE_SLOTS } from './gltf-layers.js';
import { validateMorphGeometry, validateMorphPose } from './morph.js';
import { validateSkinGeometry } from './skinning.js';
import { boxProjectedGeometry, columnLengths } from './export-box-uv.js';
import { createTextureWriter } from './export-textures.js';
import { writeLodNodes } from './export-lods.js';
import { MATERIAL_VARIANTS_EXTENSION, mappingsForNode, planMaterialVariants } from './export-material-variants.js';
import { writeCamera, writeLights } from './export-scene-extras.js';
import { buildHierarchy, decomposeMatrix, hierarchyNodeFields, hostOfPart, normalizedWeights, relativeMatrix, writeAnimations, writeSkin } from './export-skeleton.js';

const MESHOPT_EXTENSION = 'EXT_meshopt_compression';
const QUANTIZATION_EXTENSION = 'KHR_mesh_quantization';
const EMISSIVE_STRENGTH = 'KHR_materials_emissive_strength';
const UNREFERENCED_VERTEX = 0xffffffff;
const MAX_U16_INDEX = 65534;
const GLTF_ALPHA_MODES = { mask: 'MASK', blend: 'BLEND', add: 'BLEND' };
const TEXTURE_CHANNELS = ['map', 'normalMap', 'metallicRoughnessMap', 'occlusionMap', 'emissiveMap'];
const OPTION_NAMES = ['clips', 'nodes', 'maxTextureSize', 'nodePaths', 'camera', 'lights', 'variants', 'quantize', 'reorder', 'compression', 'encoder'];
const COMPONENT_COUNTS = { SCALAR: 1, VEC2: 2, VEC3: 3, VEC4: 4, MAT4: 16 };
const COMPONENT_TYPES = [[Float32Array, 5126], [Uint32Array, 5125], [Uint16Array, 5123], [Uint8Array, 5121], [Int16Array, 5122], [Int8Array, 5120]];
const ARRAY_BUFFER_TARGET = 34962;
const ELEMENT_ARRAY_BUFFER_TARGET = 34963;
const DEFAULT_EXP_BITS = 24;
const QUANTIZE_SHORT_MAX = 32767;
const PACK_FLAG_VERTEX_CACHE = 1;
const PACK_FLAG_VERTEX_FETCH = 2;
const PACK_FLAG_ENCODE_ATTRIBUTES = 4;
const PACK_FLAG_ENCODE_INDICES = 8;

let meshPackOptAccelerator = null;
let nodeEncoderPromise = null;

/**
 * Registers an optional async or sync meshopt optimizer/encoder (`pool`, `pool.packOptimize`, or a function).
 * Pass `null` to clear and fall back to the optional Node `meshoptimizer` package when available.
 */
export function setMeshPackOptAccelerator(accelerator) {
  if (accelerator !== null && typeof accelerator !== 'function' && typeof accelerator?.packOptimize !== 'function') {
    throw new TypeError('setMeshPackOptAccelerator: accelerator must be a function, an object with packOptimize(), or null.');
  }
  meshPackOptAccelerator = accelerator;
}

function paddedLength(length) {
  return Math.ceil(length / 4) * 4;
}

function bytesOf(typedArray) {
  return new Uint8Array(typedArray.buffer, typedArray.byteOffset, typedArray.byteLength);
}

function componentTypeOf(data) {
  const match = COMPONENT_TYPES.find(([type]) => data instanceof type);
  if (!match) throw new TypeError('GLB accessors require Float32, Uint32, Uint16, Uint8, Int16 or Int8 arrays.');
  return match[1];
}

function componentBounds(data, componentCount, storedStride = componentCount) {
  if (!data.length) return {};
  const minimum = new Array(componentCount).fill(Infinity);
  const maximum = new Array(componentCount).fill(-Infinity);
  const count = Math.floor(data.length / storedStride);
  for (let element = 0; element < count; element++) {
    const base = element * storedStride;
    for (let component = 0; component < componentCount; component++) {
      const value = data[base + component];
      minimum[component] = Math.min(minimum[component], value);
      maximum[component] = Math.max(maximum[component], value);
    }
  }
  if (![...minimum, ...maximum].every(Number.isFinite)) throw new RangeError('GLB data must be finite.');
  return { min: minimum, max: maximum };
}

function createMeshoptGlbWriter() {
  const document = {
    asset: { version: '2.0', generator: 'crucible' },
    scene: 0,
    scenes: [{ nodes: [] }],
    nodes: [],
    meshes: [],
    materials: [],
    accessors: [],
    bufferViews: [],
    buffers: [],
  };
  const chunks = [];
  let byteLength = 0;
  let fallbackByteLength = 0;

  function addBufferView(bytes, target, byteStride) {
    const view = { buffer: 0, byteOffset: byteLength, byteLength: bytes.byteLength };
    if (byteStride !== undefined) view.byteStride = byteStride;
    if (target !== undefined) view.target = target;
    document.bufferViews.push(view);
    chunks.push({ offset: byteLength, data: bytes });
    byteLength += paddedLength(bytes.byteLength);
    return document.bufferViews.length - 1;
  }

  function addCompressedBufferView({ encodedBytes, count, byteStride, mode, filter = 'NONE', target }) {
    if (mode === 'ATTRIBUTES' && (!Number.isSafeInteger(byteStride) || byteStride < 4 || byteStride > 256 || byteStride % 4 !== 0)) {
      throw new RangeError(`EXT_meshopt_compression ATTRIBUTES byteStride must be a multiple of 4 in [4, 256]; got ${byteStride}.`);
    }
    if (mode !== 'ATTRIBUTES' && byteStride !== 2 && byteStride !== 4) {
      throw new RangeError(`EXT_meshopt_compression ${mode} byteStride must be 2 or 4; got ${byteStride}.`);
    }
    const compressedOffset = byteLength;
    chunks.push({ offset: compressedOffset, data: encodedBytes });
    byteLength += paddedLength(encodedBytes.byteLength);
    const decodedLength = count * byteStride;
    const fallbackOffset = fallbackByteLength;
    fallbackByteLength += paddedLength(decodedLength);
    const extension = {
      buffer: 0,
      byteOffset: compressedOffset,
      byteLength: encodedBytes.byteLength,
      byteStride,
      mode,
      count,
      ...(filter && filter !== 'NONE' ? { filter } : {}),
    };
    const view = {
      buffer: 1,
      byteOffset: fallbackOffset,
      byteLength: decodedLength,
      ...(mode === 'ATTRIBUTES' ? { byteStride } : {}),
      ...(target !== undefined ? { target } : {}),
      extensions: { [MESHOPT_EXTENSION]: extension },
    };
    document.bufferViews.push(view);
    addExtension(MESHOPT_EXTENSION, { required: true });
    return document.bufferViews.length - 1;
  }

  function addAccessor(data, type, target, { bounds = type === 'VEC3', normalized = false, elementStride, byteStride, customBounds } = {}) {
    const bytes = bytesOf(data);
    const componentCount = COMPONENT_COUNTS[type];
    const stride = elementStride ?? componentCount;
    if (data.length % stride) throw new RangeError(`${type} data needs a multiple of ${stride} values.`);
    const viewStride = stride !== componentCount ? byteStride : undefined;
    const entry = {
      bufferView: addBufferView(bytes, target, viewStride),
      componentType: componentTypeOf(data),
      count: data.length / stride,
      type,
      ...(normalized ? { normalized: true } : {}),
    };
    if (customBounds) {
      Object.assign(entry, customBounds);
    } else if (bounds) {
      Object.assign(entry, componentBounds(data, componentCount, stride));
    }
    document.accessors.push(entry);
    return document.accessors.length - 1;
  }

  function addCompressedAccessor({ encodedBytes, componentType, type, count, byteStride, mode, filter, target, normalized = false, bounds = null }) {
    const viewIndex = addCompressedBufferView({ encodedBytes, count, byteStride, mode, filter, target });
    const entry = {
      bufferView: viewIndex,
      componentType,
      count,
      type,
      ...(normalized ? { normalized: true } : {}),
      ...(bounds ?? {}),
    };
    document.accessors.push(entry);
    return document.accessors.length - 1;
  }

  function addExtension(name, { required = false } = {}) {
    document.extensionsUsed = [...new Set([...document.extensionsUsed ?? [], name])];
    if (required) document.extensionsRequired = [...new Set([...document.extensionsRequired ?? [], name])];
  }

  function finish() {
    document.buffers.push({ byteLength });
    if (fallbackByteLength > 0) {
      document.buffers.push({
        byteLength: fallbackByteLength,
        extensions: { [MESHOPT_EXTENSION]: { fallback: true } },
      });
    }
    for (const key of ['skins', 'animations', 'images', 'samplers', 'textures']) {
      if (document[key]?.length === 0) delete document[key];
    }
    const json = new TextEncoder().encode(JSON.stringify(document));
    const jsonLength = paddedLength(json.length);
    const result = new ArrayBuffer(12 + 8 + jsonLength + 8 + byteLength);
    const header = new DataView(result);
    header.setUint32(0, 0x46546c67, true);
    header.setUint32(4, 2, true);
    header.setUint32(8, result.byteLength, true);
    header.setUint32(12, jsonLength, true);
    header.setUint32(16, 0x4e4f534a, true);
    const bytes = new Uint8Array(result);
    bytes.fill(32, 20, 20 + jsonLength);
    bytes.set(json, 20);
    const binaryHeader = 20 + jsonLength;
    header.setUint32(binaryHeader, byteLength, true);
    header.setUint32(binaryHeader + 4, 0x004e4942, true);
    for (const chunk of chunks) bytes.set(chunk.data, binaryHeader + 8 + chunk.offset);
    return result;
  }

  return { document, addBufferView, addCompressedBufferView, addAccessor, addCompressedAccessor, addExtension, finish };
}

function validateFloatChannel(values, length, label, bounded = false) {
  if (!(values instanceof Float32Array) || values.length !== length) {
    throw new TypeError(`${label} requires a Float32Array matching the vertex count.`);
  }
  for (const value of values) {
    if (!Number.isFinite(value) || (bounded && (value < 0 || value > 1))) {
      throw new RangeError(`${label} requires finite values${bounded ? ' within [0,1]' : ''}.`);
    }
  }
}

function validateFactor(value, label, maximum = 1) {
  if (!Number.isFinite(value) || !Number.isFinite(Math.fround(value)) || value < 0 || value > maximum) {
    throw new RangeError(`${label} requires a finite nonnegative Float32 value${maximum === 1 ? ' within [0,1]' : ''}.`);
  }
}

function validateColor(values, label) {
  if (!values || values.length !== 3) throw new TypeError(`${label} requires three linear RGB components.`);
  for (const value of values) validateFactor(value, label);
}

function validateGeometry(geometry, partName) {
  const count = geometry?.positions?.length;
  if (!Number.isSafeInteger(count) || count < 3 || count % 3 !== 0) {
    throw new TypeError('GLB positions require a nonempty array of XYZ vertices.');
  }
  validateFloatChannel(geometry.positions, count, 'GLB positions');
  validateFloatChannel(geometry.normals, count, 'GLB normals');
  for (let offset = 0; offset < count; offset += 3) {
    const length = Math.hypot(geometry.normals[offset], geometry.normals[offset + 1], geometry.normals[offset + 2]);
    if (Math.abs(length - 1) > 0.001) throw new RangeError('GLB normals require unit vectors.');
  }
  if (geometry.colors !== undefined) validateFloatChannel(geometry.colors, count, 'GLB colors', true);
  if (geometry.uvs !== undefined) validateFloatChannel(geometry.uvs, count / 3 * 2, 'GLB UVs');
  if (geometry.lightUvs !== undefined) validateFloatChannel(geometry.lightUvs, count / 3 * 2, 'GLB lightUvs');
  if (geometry.indices instanceof Uint32Array && geometry.indices.length === 0) {
    throw new RangeError(`GLB part ${partName} has no triangles. Terrain holes may cover the whole ground: lower a radius or move a center.`);
  }
  if (!(geometry.indices instanceof Uint32Array) || geometry.indices.length % 3 !== 0) {
    throw new TypeError('GLB indices require a nonempty Uint32Array of triangles.');
  }
  for (const index of geometry.indices) {
    if (index >= count / 3) throw new RangeError('GLB index exceeds the vertex count.');
  }
}

function partLabel(part, nodePaths) {
  const path = nodePaths?.[part.name];
  return `part "${part.name}"${path && path !== part.name ? ` (${path})` : ''}`;
}

function validateTransformColumns(matrix, part, nodePaths) {
  const columns = [0, 4, 8].map(offset => {
    const values = [Math.fround(matrix[offset]), Math.fround(matrix[offset + 1]), Math.fround(matrix[offset + 2])];
    const length = Math.hypot(...values);
    if (length === 0) throw new RangeError('GLB matrix requires nonzero scales.');
    return values.map(value => value / length);
  });
  const tolerance = 8 * 2 ** -23;
  for (let first = 0; first < 3; first++) {
    for (let second = first + 1; second < 3; second++) {
      let dot = 0;
      for (let axis = 0; axis < 3; axis++) dot += columns[first][axis] * columns[second][axis];
      if (Math.abs(dot) > tolerance) {
        throw new RangeError(`GLB ${partLabel(part, nodePaths)} cannot preserve shear: its world transform stretches along axes that are not at right angles, which a glTF node cannot hold. Put the stretch on the node that holds the mesh (the child), or give its parents a uniform scale.`);
      }
    }
  }
}

function validateMatrix(matrix, part, nodePaths) {
  if (!matrix || matrix.length !== 16 || Array.from(matrix).some(value => !Number.isFinite(value) || !Number.isFinite(Math.fround(value)))) {
    throw new RangeError('GLB matrix requires 16 finite components.');
  }
  if (matrix[3] !== 0 || matrix[7] !== 0 || matrix[11] !== 0 || matrix[15] !== 1) {
    throw new RangeError('GLB matrix requires an affine transform.');
  }
  validateTransformColumns(matrix, part, nodePaths);
}

function materialLabel(part) {
  return part.material.id ? `material "${part.material.id}" of ${part.name}` : `material of part "${part.name}"`;
}

function validateEmissiveColor(part) {
  const color = part.material.emissiveColor ?? part.material.color;
  if (!color || color.length !== 3 || Array.from(color).some(value => !Number.isFinite(Math.fround(value)) || value < 0)) {
    throw new RangeError(`GLB ${materialLabel(part)} needs emissiveColor as three finite numbers of 0 or more, such as [1, 0.5, 0.1].`);
  }
}

function validatePart(part) {
  const material = part.material;
  if (!material || typeof material !== 'object') throw new TypeError('GLB parts require a material.');
  validateColor(material.color, 'GLB base color');
  validateEmissiveColor(part);
  validateFactor(material.metallic, 'GLB metallic factor');
  validateFactor(material.roughness, 'GLB roughness factor');
  validateFactor(material.emission ?? 0, 'GLB emission', Infinity);
}

function validateOptions(options) {
  if (!options || typeof options !== 'object') throw new TypeError('GLB export options must be an object.');
  for (const name of Object.keys(options)) {
    if (!OPTION_NAMES.includes(name)) throw new TypeError(`GLB export does not take ${name}. Options: ${OPTION_NAMES.join(', ')}.`);
  }
  if (options.clips !== undefined && !Array.isArray(options.clips)) throw new TypeError('GLB export clips must be an array.');
  if (options.nodes !== undefined && !Array.isArray(options.nodes)) throw new TypeError('GLB export nodes must be an array.');
  if (options.quantize !== undefined && typeof options.quantize !== 'boolean') throw new TypeError('GLB export quantize must be a boolean.');
  if (options.reorder !== undefined && typeof options.reorder !== 'boolean') throw new TypeError('GLB export reorder must be a boolean.');
  if (options.encoder !== undefined && options.encoder !== null) {
    if (typeof options.encoder?.reorderMesh !== 'function' || typeof options.encoder?.encodeGltfBuffer !== 'function') {
      throw new TypeError('GLB export encoder must expose reorderMesh() and encodeGltfBuffer().');
    }
  }
}

function validateJointIndices({ name, geometry: { skinIndices, skinWeights }, skin }) {
  const count = skin?.joints?.length;
  skinIndices?.forEach((joint, slot) => {
    if (count && skinWeights[slot] > 0 && !(joint < count)) {
      throw new RangeError(`GLB part ${name} vertex ${slot >> 2} has joint index ${joint}, but its skin has ${count} joints.`);
    }
  });
}

function validateSkinnedPart(part) {
  validateJointIndices(part);
  validateSkinGeometry(part.geometry, part.skin);
}

function usesSecondUvSet(material) {
  const descriptors = [...TEXTURE_CHANNELS.map(channel => material[channel]), ...Object.values(material.layerMaps ?? {})];
  const lightMapWritten = Boolean(material.lightMap) && !material.emissiveMap && (material.emission ?? 0) === 0;
  return lightMapWritten || descriptors.some(descriptor => descriptor?.uvChannel === 1);
}

function requireUvsForTextures(part) {
  const textured = TEXTURE_CHANNELS.some(channel => part.material[channel]);
  const boxMapped = (part.material.boxMapScale ?? 0) > 0;
  if (textured && !boxMapped && !part.geometry.uvs) {
    throw new RangeError(`GLB part ${part.name} has textures but its geometry has no uvs. Add a uv_unwrap node to the mesh stack, or set geometry.uvs.`);
  }
  if (usesSecondUvSet(part.material) && !part.geometry.lightUvs) {
    throw new RangeError(`GLB part ${part.name} has a lightMap or a map with uvChannel 1 but its geometry has no lightUvs. Set geometry.lightUvs, or use uvChannel 0 and remove the lightMap.`);
  }
}

function createIdentityTracker() {
  const identities = new WeakMap();
  let next = 0;
  return object => {
    if (!identities.has(object)) identities.set(object, next++);
    return identities.get(object);
  };
}

function materialKeyOf(material, identify) {
  const textures = [...TEXTURE_CHANNELS, 'lightMap'].map(channel => material[channel] ? identify(material[channel]) : null);
  const layerTextures = Object.entries(material.layerMaps ?? {}).map(([name, descriptor]) => [name, identify(descriptor)]);
  const fields = { ...material };
  for (const channel of [...TEXTURE_CHANNELS, 'lightMap', 'layerMaps', 'pattern', 'boxMapScale', 'boxMapAxis']) delete fields[channel];
  return JSON.stringify([fields, textures, layerTextures, material.boxMapScale ?? 0, material.boxMapAxis ?? 1]);
}

function textureReference(textureWriter, descriptor, channel) {
  const reference = { index: textureWriter.textureIndex(descriptor, channel) };
  if (descriptor.uvChannel === 1) reference.texCoord = 1;
  return reference;
}

function writeLayerTextures(writer, textureWriter, material, layerExtensions) {
  for (const [extensionName, property] of LAYER_TEXTURE_SLOTS) {
    const descriptor = material.layerMaps?.[property];
    if (!descriptor) continue;
    if (!layerExtensions[extensionName]) {
      layerExtensions[extensionName] = {};
      writer.addExtension(extensionName);
    }
    layerExtensions[extensionName][property] = textureReference(textureWriter, descriptor, property);
  }
}

function writeLightMap(writer, textureWriter, material, gltfMaterial) {
  if (!material.lightMap || material.emissiveMap || (material.emission ?? 0) !== 0) return;
  const tint = Array.from(material.color, channel => channel * (1 - material.metallic));
  gltfMaterial.emissiveFactor = tint;
  gltfMaterial.emissiveTexture = { index: textureWriter.textureIndex(material.lightMap, 'lightMap'), texCoord: 1 };
  const strength = material.lightMapScale ?? 1;
  if (strength !== 1) {
    gltfMaterial.extensions = { ...gltfMaterial.extensions, [EMISSIVE_STRENGTH]: { emissiveStrength: strength } };
    writer.addExtension(EMISSIVE_STRENGTH, { required: true });
  }
}

function foldEmissiveExcess(gltfMaterial, strength) {
  const peak = Math.max(...gltfMaterial.emissiveFactor);
  if (strength === 0 || peak <= 1) return strength;
  gltfMaterial.emissiveFactor = gltfMaterial.emissiveFactor.map(channel => channel / peak);
  return strength * peak;
}

function writeMaterial(writer, textureWriter, material) {
  const pbr = { baseColorFactor: [...material.color, 1], metallicFactor: material.metallic, roughnessFactor: material.roughness };
  const gltfMaterial = {
    pbrMetallicRoughness: pbr,
    emissiveFactor: (material.emission ?? 0) === 0 ? [0, 0, 0] : Array.from(material.emissiveColor ?? material.color),
  };
  const alphaMode = material.alphaMode ?? 'opaque';
  if (alphaMode !== 'opaque') {
    if (!Object.hasOwn(GLTF_ALPHA_MODES, alphaMode)) throw new Error("alphaMode must be 'opaque', 'mask', 'blend' or 'add'.");
    gltfMaterial.alphaMode = GLTF_ALPHA_MODES[alphaMode];
    validateFactor(material.opacity ?? 1, 'opacity');
    gltfMaterial.pbrMetallicRoughness.baseColorFactor[3] = material.opacity ?? 1;
  }
  if (alphaMode === 'mask') {
    validateFactor(material.alphaCutoff ?? 0.5, 'alphaCutoff');
    gltfMaterial.alphaCutoff = material.alphaCutoff ?? 0.5;
  }
  if (material.doubleSided === true) gltfMaterial.doubleSided = true;
  const layerExtensions = gltfExtensionsFromLayers(material);
  for (const extensionName of Object.keys(layerExtensions)) writer.addExtension(extensionName);
  writeLayerTextures(writer, textureWriter, material, layerExtensions);
  if (Object.keys(layerExtensions).length > 0) gltfMaterial.extensions = layerExtensions;
  const strength = foldEmissiveExcess(gltfMaterial, material.emission ?? 0);
  if (strength > 0 && strength < 1) {
    gltfMaterial.emissiveFactor = gltfMaterial.emissiveFactor.map(channel => channel * strength);
  } else if (strength > 1) {
    gltfMaterial.extensions = { ...gltfMaterial.extensions, [EMISSIVE_STRENGTH]: { emissiveStrength: strength } };
    writer.addExtension(EMISSIVE_STRENGTH, { required: true });
  }
  const textureOf = channel => textureReference(textureWriter, material[channel], channel);
  if (material.map) pbr.baseColorTexture = textureOf('map');
  if (material.metallicRoughnessMap) pbr.metallicRoughnessTexture = textureOf('metallicRoughnessMap');
  if (material.normalMap) gltfMaterial.normalTexture = { ...textureOf('normalMap'), scale: material.normalScale?.[0] ?? 1 };
  if (material.occlusionMap) gltfMaterial.occlusionTexture = { ...textureOf('occlusionMap'), strength: material.occlusionStrength ?? 1 };
  if (material.emissiveMap) gltfMaterial.emissiveTexture = textureOf('emissiveMap');
  writeLightMap(writer, textureWriter, material, gltfMaterial);
  return gltfMaterial;
}

function withoutGrassLengthCode(uvs) {
  const side = Float32Array.from(uvs);
  for (let index = 0; index < side.length; index += 2) side[index] %= 2;
  return side;
}

function withNodeProperties(target, properties) {
  if (properties && Object.keys(properties).length) target.extras = { ...target.extras, properties };
}

async function loadNodeEncoder() {
  if (typeof process === 'undefined' || !process.versions?.node) return null;
  if (!nodeEncoderPromise) {
    const packageName = 'meshoptimizer';
    nodeEncoderPromise = import(/* @vite-ignore */ packageName).then(async loaded => {
      const encoder = loaded.MeshoptEncoder ?? loaded.default?.MeshoptEncoder;
      if (!encoder) return null;
      await encoder.ready;
      return encoder;
    }).catch(() => null);
  }
  return nodeEncoderPromise;
}

function countRemappedVertices(vertexRemap, sourceVertexCount) {
  let highest = -1;
  for (let vertex = 0; vertex < sourceVertexCount; vertex++) {
    const mapped = vertex < vertexRemap.length ? vertexRemap[vertex] : UNREFERENCED_VERTEX;
    if (mapped !== UNREFERENCED_VERTEX && mapped > highest) highest = mapped;
  }
  return highest + 1;
}

function remapVertexChannel(source, perVertex, vertexRemap, uniqueCount, sourceVertexCount) {
  const target = new source.constructor(uniqueCount * perVertex);
  for (let oldVertex = 0; oldVertex < sourceVertexCount; oldVertex++) {
    const newVertex = oldVertex < vertexRemap.length ? vertexRemap[oldVertex] : UNREFERENCED_VERTEX;
    if (newVertex === UNREFERENCED_VERTEX || newVertex >= uniqueCount) continue;
    for (let component = 0; component < perVertex; component++) {
      target[newVertex * perVertex + component] = source[oldVertex * perVertex + component];
    }
  }
  return target;
}

function remapMorphTargets(morphTargets, vertexRemap, uniqueCount, sourceVertexCount) {
  if (!morphTargets?.length) return undefined;
  return morphTargets.map(target => ({
    ...(target.positions ? { positions: remapVertexChannel(target.positions, 3, vertexRemap, uniqueCount, sourceVertexCount) } : {}),
    ...(target.normals ? { normals: remapVertexChannel(target.normals, 3, vertexRemap, uniqueCount, sourceVertexCount) } : {}),
  }));
}

function remapGeometryByTable(geometry, vertexRemap, uniqueCount, overrides = {}) {
  const sourceVertexCount = geometry.positions.length / 3;
  const remapped = {
    positions: overrides.positions ?? remapVertexChannel(geometry.positions, 3, vertexRemap, uniqueCount, sourceVertexCount),
    normals: overrides.normals ?? remapVertexChannel(geometry.normals, 3, vertexRemap, uniqueCount, sourceVertexCount),
    indices: overrides.indices ?? Uint32Array.from(geometry.indices, oldIndex => vertexRemap[oldIndex]),
  };
  if (geometry.uvs) remapped.uvs = overrides.uvs ?? remapVertexChannel(geometry.uvs, 2, vertexRemap, uniqueCount, sourceVertexCount);
  if (geometry.colors) remapped.colors = remapVertexChannel(geometry.colors, 3, vertexRemap, uniqueCount, sourceVertexCount);
  if (geometry.colorAlpha) remapped.colorAlpha = remapVertexChannel(geometry.colorAlpha, 1, vertexRemap, uniqueCount, sourceVertexCount);
  if (geometry.lightUvs) remapped.lightUvs = remapVertexChannel(geometry.lightUvs, 2, vertexRemap, uniqueCount, sourceVertexCount);
  if (geometry.skinIndices) remapped.skinIndices = remapVertexChannel(geometry.skinIndices, 4, vertexRemap, uniqueCount, sourceVertexCount);
  if (geometry.skinWeights) remapped.skinWeights = remapVertexChannel(geometry.skinWeights, 4, vertexRemap, uniqueCount, sourceVertexCount);
  if (geometry.morphTargets) remapped.morphTargets = remapMorphTargets(geometry.morphTargets, vertexRemap, uniqueCount, sourceVertexCount);
  if (geometry.grassLengthUvs) remapped.grassLengthUvs = true;
  if (geometry.morphTargetNames) remapped.morphTargetNames = geometry.morphTargetNames;
  return remapped;
}

async function invokePackOptAccelerator(payload) {
  if (!meshPackOptAccelerator) return null;
  if (typeof meshPackOptAccelerator === 'function') return meshPackOptAccelerator(payload);
  return meshPackOptAccelerator.packOptimize(payload);
}

function quantizePositionsShort(positions) {
  const count = positions.length / 3;
  const bounds = componentBounds(positions, 3);
  const center = [0, 1, 2].map(axis => (bounds.min[axis] + bounds.max[axis]) / 2);
  const halfExtent = [0, 1, 2].map(axis => (bounds.max[axis] - bounds.min[axis]) / 2);
  const scale = [0, 1, 2].map(axis => (halfExtent[axis] > 0 ? halfExtent[axis] / QUANTIZE_SHORT_MAX : 1));
  const quantized = new Int16Array(count * 4);
  for (let vertex = 0; vertex < count; vertex++) {
    for (let axis = 0; axis < 3; axis++) {
      const value = positions[vertex * 3 + axis];
      const scaled = halfExtent[axis] > 0 ? Math.round(((value - center[axis]) / halfExtent[axis]) * QUANTIZE_SHORT_MAX) : 0;
      quantized[vertex * 4 + axis] = Math.max(-QUANTIZE_SHORT_MAX, Math.min(QUANTIZE_SHORT_MAX, scaled));
    }
    quantized[vertex * 4 + 3] = 0;
  }
  const transform = mat4.fromRotationTranslationScale(mat4.create(), [0, 0, 0, 1], center, scale);
  return { quantized, transform, bounds: componentBounds(quantized, 3, 4) };
}

function quantizeNormalsByte(normals) {
  const count = normals.length / 3;
  const quantized = new Int8Array(count * 4);
  for (let vertex = 0; vertex < count; vertex++) {
    for (let axis = 0; axis < 3; axis++) {
      const clamped = Math.max(-1, Math.min(1, normals[vertex * 3 + axis]));
      quantized[vertex * 4 + axis] = Math.round(clamped * 127);
    }
  }
  return quantized;
}

function padNormalsToVec4(normals) {
  const count = normals.length / 3;
  const padded = new Float32Array(count * 4);
  for (let vertex = 0; vertex < count; vertex++) {
    padded[vertex * 4] = normals[vertex * 3];
    padded[vertex * 4 + 1] = normals[vertex * 3 + 1];
    padded[vertex * 4 + 2] = normals[vertex * 3 + 2];
  }
  return padded;
}

function encodeAttributesWithEncoder(encoder, data, count, byteStride, filter) {
  if (filter === 'EXPONENTIAL') {
    const filtered = encoder.encodeFilterExp(data, count, byteStride, DEFAULT_EXP_BITS, 'Separate');
    return encoder.encodeGltfBuffer(filtered, count, byteStride, 'ATTRIBUTES');
  }
  if (filter === 'OCTAHEDRAL') {
    const padded = padNormalsToVec4(data);
    const filtered = encoder.encodeFilterOct(padded, count, 4, 8);
    return encoder.encodeGltfBuffer(filtered, count, 4, 'ATTRIBUTES');
  }
  return encoder.encodeGltfBuffer(bytesOf(data), count, byteStride, 'ATTRIBUTES');
}

async function prepareOptimizedGeometry(source, { reorder, quantize, encoder: suppliedEncoder = null }) {
  const baseUvs = source.uvs ? (source.grassLengthUvs ? withoutGrassLengthCode(source.uvs) : source.uvs) : undefined;
  const preparedSource = baseUvs ? { ...source, uvs: baseUvs } : source;
  let optimized = preparedSource;
  let acceleratedBlocks = null;
  if (suppliedEncoder?.ready) await suppliedEncoder.ready;

  if (meshPackOptAccelerator) {
    const flags = (reorder ? PACK_FLAG_VERTEX_CACHE | PACK_FLAG_VERTEX_FETCH : 0)
      | PACK_FLAG_ENCODE_ATTRIBUTES
      | PACK_FLAG_ENCODE_INDICES;
    const accelerated = await invokePackOptAccelerator({
      positions: preparedSource.positions,
      normals: preparedSource.normals,
      uvs: preparedSource.uvs,
      indices: preparedSource.indices,
      flags,
      filter: quantize ? 1 : 3,
      quantBits: DEFAULT_EXP_BITS,
      reorder,
      quantize,
    });
    if (accelerated) {
      acceleratedBlocks = accelerated.blocks ?? accelerated.compressedBlocks ?? null;
      const vertexRemap = accelerated.vertex_remap ?? accelerated.vertexRemap;
      if (vertexRemap) {
        const uniqueCount = accelerated.positions ? accelerated.positions.length / 3 : countRemappedVertices(vertexRemap, preparedSource.positions.length / 3);
        optimized = remapGeometryByTable(preparedSource, vertexRemap, uniqueCount, {
          positions: accelerated.positions,
          normals: accelerated.normals,
          uvs: accelerated.uvs,
          indices: accelerated.indices,
        });
      } else if (accelerated.positions && accelerated.indices) {
        optimized = { ...preparedSource, positions: accelerated.positions, normals: accelerated.normals ?? preparedSource.normals, uvs: accelerated.uvs ?? preparedSource.uvs, indices: accelerated.indices };
      }
      return { optimized, acceleratedBlocks, ...(suppliedEncoder ? { encoder: suppliedEncoder } : {}) };
    }
  }

  const encoder = suppliedEncoder ?? await loadNodeEncoder();
  if (encoder?.ready) await encoder.ready;
  if (!encoder) {
    throw new Error('Meshopt GLB export requires registering a meshopt accelerator via setMeshPackOptAccelerator(), passing options.encoder, or installing meshoptimizer in Node.');
  }
  if (reorder) {
    const indicesCopy = new Uint32Array(preparedSource.indices);
    const [vertexRemap, uniqueCount] = encoder.reorderMesh(indicesCopy, indicesCopy.length % 3 === 0, true);
    optimized = remapGeometryByTable(preparedSource, vertexRemap, uniqueCount, { indices: indicesCopy });
  }
  return { optimized, acceleratedBlocks, encoder };
}

function writeAttributeAccessor(writer, encoder, { data, type, componentType, byteStride, filter, normalized = false, bounds = null, preEncoded = null }) {
  const componentCount = COMPONENT_COUNTS[type];
  const elementStride = data instanceof Int16Array && type === 'VEC3' ? 4 : componentCount;
  const count = data.length / elementStride;
  if (preEncoded && preEncoded.byteStride === byteStride && (preEncoded.filter ?? 'NONE') === filter) {
    return writer.addCompressedAccessor({
      encodedBytes: preEncoded.bytes,
      componentType,
      type,
      count,
      byteStride,
      mode: 'ATTRIBUTES',
      filter,
      target: ARRAY_BUFFER_TARGET,
      normalized,
      bounds,
    });
  }
  if (encoder) {
    const encodedBytes = encodeAttributesWithEncoder(encoder, data, count, byteStride, filter);
    return writer.addCompressedAccessor({
      encodedBytes,
      componentType,
      type,
      count,
      byteStride,
      mode: 'ATTRIBUTES',
      filter,
      target: ARRAY_BUFFER_TARGET,
      normalized,
      bounds,
    });
  }
  if (componentType === 5120 && data instanceof Float32Array && type === 'VEC3') {
    return writer.addAccessor(quantizeNormalsByte(data), 'VEC3', ARRAY_BUFFER_TARGET, {
      bounds: false,
      normalized: true,
      elementStride: 4,
      byteStride: 4,
    });
  }
  return writer.addAccessor(data, type, ARRAY_BUFFER_TARGET, {
    bounds: Boolean(bounds),
    normalized,
    elementStride,
    byteStride,
    customBounds: bounds,
  });
}

function writeCompressedGeometry(writer, prepared, { canQuantize }) {
  const { optimized, acceleratedBlocks, encoder } = prepared;
  const vertexCount = optimized.positions.length / 3;
  const attributes = {};
  let quantizeTransform = null;

  if (canQuantize) {
    const { quantized, transform, bounds } = quantizePositionsShort(optimized.positions);
    quantizeTransform = transform;
    writer.addExtension(QUANTIZATION_EXTENSION, { required: true });
    attributes.POSITION = writeAttributeAccessor(writer, encoder, {
      data: quantized,
      type: 'VEC3',
      componentType: 5122,
      byteStride: 8,
      filter: 'NONE',
      bounds,
      preEncoded: acceleratedBlocks?.quantizedPositions ?? (acceleratedBlocks?.positions?.byteStride === 8 ? acceleratedBlocks.positions : null),
    });
    attributes.NORMAL = writeAttributeAccessor(writer, encoder, {
      data: optimized.normals,
      type: 'VEC3',
      componentType: 5120,
      byteStride: 4,
      filter: 'OCTAHEDRAL',
      normalized: true,
      preEncoded: acceleratedBlocks?.normals,
    });
  } else {
    attributes.POSITION = writeAttributeAccessor(writer, encoder, {
      data: optimized.positions,
      type: 'VEC3',
      componentType: 5126,
      byteStride: 12,
      filter: 'EXPONENTIAL',
      bounds: componentBounds(optimized.positions, 3),
      preEncoded: acceleratedBlocks?.positions,
    });
    attributes.NORMAL = writeAttributeAccessor(writer, encoder, {
      data: optimized.normals,
      type: 'VEC3',
      componentType: 5126,
      byteStride: 12,
      filter: 'EXPONENTIAL',
      preEncoded: acceleratedBlocks?.normals,
    });
  }

  if (optimized.colors) {
    attributes.COLOR_0 = writeAttributeAccessor(writer, encoder, {
      data: optimized.colors,
      type: 'VEC3',
      componentType: 5126,
      byteStride: 12,
      filter: 'EXPONENTIAL',
    });
  }
  if (optimized.uvs) {
    attributes.TEXCOORD_0 = writeAttributeAccessor(writer, encoder, {
      data: optimized.uvs,
      type: 'VEC2',
      componentType: 5126,
      byteStride: 8,
      filter: canQuantize && acceleratedBlocks?.uvs ? (acceleratedBlocks.uvs.filter ?? 'NONE') : 'EXPONENTIAL',
      preEncoded: acceleratedBlocks?.uvs,
    });
  }
  if (optimized.lightUvs) {
    attributes.TEXCOORD_1 = writeAttributeAccessor(writer, encoder, {
      data: optimized.lightUvs,
      type: 'VEC2',
      componentType: 5126,
      byteStride: 8,
      filter: 'EXPONENTIAL',
    });
  }
  if (optimized.skinIndices) {
    attributes.JOINTS_0 = writeAttributeAccessor(writer, encoder, {
      data: Uint16Array.from(optimized.skinIndices),
      type: 'VEC4',
      componentType: 5123,
      byteStride: 8,
      filter: 'NONE',
    });
    attributes.WEIGHTS_0 = writeAttributeAccessor(writer, encoder, {
      data: normalizedWeights(optimized.skinWeights),
      type: 'VEC4',
      componentType: 5126,
      byteStride: 16,
      filter: 'EXPONENTIAL',
    });
  }

  const useU16Indices = vertexCount <= MAX_U16_INDEX + 1;
  const indexArray = useU16Indices ? Uint16Array.from(optimized.indices) : Uint32Array.from(optimized.indices);
  const indexByteStride = useU16Indices ? 2 : 4;
  const indexMode = indexArray.length % 3 === 0 ? 'TRIANGLES' : 'INDICES';
  const indexComponentType = useU16Indices ? 5123 : 5125;
  const preEncodedIndices = acceleratedBlocks?.indices;
  let indicesAccessor;
  if (preEncodedIndices && preEncodedIndices.byteStride === indexByteStride && preEncodedIndices.mode === indexMode) {
    indicesAccessor = writer.addCompressedAccessor({
      encodedBytes: preEncodedIndices.bytes,
      componentType: indexComponentType,
      type: 'SCALAR',
      count: indexArray.length,
      byteStride: indexByteStride,
      mode: indexMode,
      filter: 'NONE',
      target: ELEMENT_ARRAY_BUFFER_TARGET,
    });
  } else if (encoder) {
    const encodedIndices = encoder.encodeGltfBuffer(bytesOf(indexArray), indexArray.length, indexByteStride, indexMode);
    indicesAccessor = writer.addCompressedAccessor({
      encodedBytes: encodedIndices,
      componentType: indexComponentType,
      type: 'SCALAR',
      count: indexArray.length,
      byteStride: indexByteStride,
      mode: indexMode,
      filter: 'NONE',
      target: ELEMENT_ARRAY_BUFFER_TARGET,
    });
  } else {
    indicesAccessor = writer.addAccessor(indexArray, 'SCALAR', ELEMENT_ARRAY_BUFFER_TARGET, { bounds: false });
  }

  const primitive = { attributes, indices: indicesAccessor };
  if (optimized.morphTargets) {
    primitive.targets = optimized.morphTargets.map(target => {
      const channels = {};
      if (target.positions) {
        channels.POSITION = writeAttributeAccessor(writer, encoder, {
          data: target.positions,
          type: 'VEC3',
          componentType: 5126,
          byteStride: 12,
          filter: 'EXPONENTIAL',
          bounds: componentBounds(target.positions, 3),
        });
      }
      if (target.normals) {
        channels.NORMAL = writeAttributeAccessor(writer, encoder, {
          data: target.normals,
          type: 'VEC3',
          componentType: 5126,
          byteStride: 12,
          filter: 'EXPONENTIAL',
        });
      }
      return channels;
    });
  }
  return { primitive, quantizeTransform };
}

/**
 * Exports parts as a self-contained GLB using vertex-cache reordering and `EXT_meshopt_compression`.
 * By default encodes Float32 attributes with the `EXPONENTIAL` filter (preserving exact meter coordinates and safe for
 * skins and morphs); pass `{ quantize: true }` to emit `KHR_mesh_quantization` `SHORT` positions + `OCTAHEDRAL` normals
 * on static non-skinned, non-morphed parts.
 */
export async function exportGlbWithMeshopt(parts, options = {}) {
  rejectThreeObject(parts, 'GLB export parts');
  if (!Array.isArray(parts) || parts.length === 0) throw new TypeError('GLB export requires a nonempty parts array.');
  validateOptions(options);
  rejectThreeObject(options.camera, 'GLB export camera');
  rejectThreeObject(options.lights, 'GLB export lights');
  ({ parts, options } = filterGlbRenderOptions(parts, options));
  const quantize = options.quantize === true;
  const reorder = options.reorder !== false;
  const validatedGeometries = new Set();
  const morphMetadata = new Map();
  for (const part of parts) {
    rejectThreeObject(part, 'GLB export part');
    const label = part?.name ? `GLB part ${part.name}` : 'GLB part';
    rejectThreeObject(part?.geometry, `${label} geometry`);
    rejectThreeObject(part?.material, `${label} material`);
    rejectThreeObject(part?.matrix, `${label} matrix`);
    if (!validatedGeometries.has(part?.geometry)) {
      validateGeometry(part?.geometry, part?.name);
      validatedGeometries.add(part.geometry);
    }
    validatePart(part);
    const metadata = morphMetadata.get(part.geometry);
    if (metadata) {
      validateMorphPose(part.morph, metadata);
    } else {
      morphMetadata.set(part.geometry, validateMorphGeometry(part.geometry, part.morph));
    }
    validateSkinnedPart(part);
    requireUvsForTextures(part);
  }
  const variantPlan = options.variants === undefined ? null : planMaterialVariants(options.variants, parts);
  for (const [nodeId, choices] of variantPlan?.choices ?? []) {
    const part = parts.find(candidate => candidate.name === nodeId);
    for (const { material } of choices) requireUvsForTextures({ name: nodeId, geometry: part.geometry, material });
  }
  const slotParts = new Map();
  for (const part of parts) {
    if (part.materialSlot !== undefined) slotParts.set(part.name, [...(slotParts.get(part.name) ?? []), part]);
  }
  const nodeParts = parts.filter(part => part.materialSlot === undefined || slotParts.get(part.name)[0] === part);
  const hierarchy = buildHierarchy(nodeParts, options.nodes);
  const worldCache = new Map();
  nodeParts.forEach((part, partIndex) => {
    if (part.skin) return;
    const host = part.matrix?.length === 16 ? hostOfPart(partIndex, hierarchy, worldCache) : null;
    validateMatrix(host ? relativeMatrix(part.matrix, host.world) : part.matrix, part, options.nodePaths);
  });
  const animatedNodes = new Set((options.clips ?? []).flatMap(clip => (clip?.tracks ?? []).map(track => track.target)));
  const writer = createMeshoptGlbWriter();
  const { document } = writer;
  const textureWriter = createTextureWriter(writer, options.maxTextureSize);
  const nodeIndexByName = new Map(hierarchy.map((node, index) => [node.name, index]));
  const geometries = new Map();
  const materials = new Map();
  const meshes = new Map();
  const skins = new Map();
  const identify = createIdentityTracker();

  async function geometryFor(part, canQuantize) {
    const boxMapped = (part.material.boxMapScale ?? 0) > 0;
    const scale = columnLengths(part.matrix);
    const variant = `${boxMapped ? `box:${part.material.boxMapScale}:${part.material.boxMapAxis ?? 1}:${scale.join(',')}` : 'authored'}:${canQuantize ? 'q' : 'f'}`;
    if (!geometries.has(part.geometry)) geometries.set(part.geometry, new Map());
    const variants = geometries.get(part.geometry);
    if (!variants.has(variant)) {
      const source = boxMapped ? boxProjectedGeometry(part.geometry, scale, part.material.boxMapScale, part.material.boxMapAxis ?? 1) : part.geometry;
      const prepared = await prepareOptimizedGeometry(source, { reorder, quantize: canQuantize, encoder: options.encoder });
      variants.set(variant, writeCompressedGeometry(writer, prepared, { canQuantize }));
    }
    return variants.get(variant);
  }

  for (const node of hierarchy) {
    const exportedNode = { name: node.name, ...hierarchyNodeFields(node) };
    withNodeProperties(exportedNode, node.properties);
    document.nodes.push(exportedNode);
  }
  hierarchy.forEach((node, index) => {
    if (node.parent >= 0) (document.nodes[node.parent].children ??= []).push(index);
  });
  const sceneRoots = hierarchy.flatMap((node, index) => node.parent < 0 ? [index] : []);
  function materialIndexFor(part) {
    const materialKey = materialKeyOf(part.material, identify);
    if (!materials.has(materialKey)) {
      materials.set(materialKey, document.materials.length);
      document.materials.push(writeMaterial(writer, textureWriter, part.material));
    }
    return materials.get(materialKey);
  }

  for (let partIndex = 0; partIndex < nodeParts.length; partIndex++) {
    const part = nodeParts[partIndex];
    const siblings = slotParts.get(part.name) ?? [part];
    const hasSkinOrMorph = Boolean(part.skin) || siblings.some(sibling => Boolean(sibling.geometry.morphTargets?.length || sibling.geometry.exportLods));
    const canQuantize = quantize && !hasSkinOrMorph && !animatedNodes.has(part.name) && siblings.length === 1;
    let quantizeTransform = null;
    const primitives = [];
    for (const sibling of siblings) {
      const built = await geometryFor(sibling, canQuantize);
      quantizeTransform = built.quantizeTransform;
      const primitive = { ...built.primitive, material: materialIndexFor(sibling) };
      const mappings = variantPlan ? mappingsForNode(variantPlan, sibling.name, material => materialIndexFor({ material }), index => variantPlan.names[index]) : [];
      if (mappings.length) primitive.extensions = { [MATERIAL_VARIANTS_EXTENSION]: { mappings } };
      primitives.push(primitive);
    }
    const meshKey = primitives.map(primitive => `${primitive.indices}:${primitive.material}:${JSON.stringify(primitive.extensions ?? '')}`).join('|');
    if (!meshes.has(meshKey)) {
      meshes.set(meshKey, document.meshes.length);
      const targetNames = part.geometry.morphTargetNames;
      document.meshes.push({ primitives, ...(targetNames ? { extras: { targetNames } } : {}) });
    }
    const host = part.skin ? null : hostOfPart(partIndex, hierarchy, worldCache);
    const mergeIntoHost = host && hierarchy[host.index].name === part.name && hierarchy[host.index].meshIds.length === 1;
    const meshNodeName = nodeIndexByName.has(part.name) ? `${part.name} mesh` : part.name;
    const node = mergeIntoHost ? document.nodes[host.index] : { name: meshNodeName };
    node.mesh = meshes.get(meshKey);
    withNodeProperties(node, part.properties);
    if (part.morph) node.weights = Array.from(part.morph.weights);
    if (part.skin) {
      node.skin = writeSkin(writer, part.skin, nodeIndexByName, skins);
    } else if (!mergeIntoHost) {
      const baseMatrix = host ? relativeMatrix(part.matrix, host.world) : part.matrix;
      node.matrix = Array.from(quantizeTransform ? mat4.multiply(mat4.create(), baseMatrix, quantizeTransform) : baseMatrix);
    } else if (quantizeTransform) {
      const baseMatrix = mat4.fromRotationTranslationScale(mat4.create(), node.rotation ?? [0, 0, 0, 1], node.translation ?? [0, 0, 0], node.scale ?? [1, 1, 1]);
      node.matrix = Array.from(mat4.multiply(mat4.create(), baseMatrix, quantizeTransform));
      delete node.translation;
      delete node.rotation;
      delete node.scale;
    }
    if (mergeIntoHost) continue;
    document.nodes.push(node);
    const nodeIndex = document.nodes.length - 1;
    if (host) (document.nodes[host.index].children ??= []).push(nodeIndex);
    else sceneRoots.push(nodeIndex);
    if (part.geometry.exportLods && !part.skin && !slotParts.has(part.name)) {
      const lodPrimitives = new Map();
      for (const level of part.geometry.exportLods) {
        const built = await geometryFor({ ...part, geometry: level.geometry }, false);
        lodPrimitives.set(level.geometry, built.primitive);
      }
      writeLodNodes({
        document,
        writer,
        node,
        part,
        geometryFor: candidate => lodPrimitives.get(candidate.geometry),
        materialIndexFor,
        identify,
      });
    }
  }
  if (options.camera) sceneRoots.push(writeCamera(writer, options.camera));
  if (options.lights) sceneRoots.push(...writeLights(writer, options.lights));
  document.scenes[0].nodes = sceneRoots;
  if (variantPlan) {
    document.extensions = { ...document.extensions, [MATERIAL_VARIANTS_EXTENSION]: { variants: variantPlan.names.map(name => ({ name })) } };
    writer.addExtension(MATERIAL_VARIANTS_EXTENSION);
  }
  if (options.clips?.length) {
    for (const [index, node] of document.nodes.entries()) {
      if (!nodeIndexByName.has(node.name)) nodeIndexByName.set(node.name, index);
    }
    writeAnimations(writer, options.clips, nodeIndexByName, nodeIndex => {
      const node = document.nodes[nodeIndex];
      if (!node.matrix) return;
      Object.assign(node, decomposeMatrix(node.matrix));
      delete node.matrix;
    });
  }
  return writer.finish();
}

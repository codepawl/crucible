// The options scene_export_glb takes beyond GLB: OBJ, STL or PLY with a unit and up axis, optionally for some nodes only.
// The checks run before the scene is touched, so a bad request fails with what to pass instead.

import { exportObj, exportPly, exportStl, MAX_MESH_EXPORT_TRIANGLES } from './export-mesh.js';
import { filterRenderableParts } from './export-render-filter.js';
import { normalizeExportVariants } from './export-scene-variants.js';

export const MAXIMUM_EXPORT_NODES = 256;
export const EXPORT_UNITS = Object.freeze(['m', 'cm', 'mm', 'in', 'ft']);
export const EXPORT_UP_AXES = Object.freeze(['y', 'z']);
export const EXPORT_COMPRESSIONS = Object.freeze(['none', 'meshopt']);
// ktx2-download makes a light file to download; ktx2-hero keeps colour detail sharp for an asset seen close up.
export const EXPORT_TEXTURE_COMPRESSIONS = Object.freeze(['none', 'ktx2-download', 'ktx2-hero']);
export const EXPORT_NORMAL_TEXTURE_SIZE_RANGE = Object.freeze([4, 4096]);

const textEncoder = new TextEncoder();

// PLY has no registered media type of its own, so it travels as plain bytes.
export const MESH_EXPORT_FORMATS = Object.freeze({
  obj: Object.freeze({ extension: 'obj', mimeType: 'model/obj', write: (parts, options) => textEncoder.encode(exportObj(parts, { ...options, mtlFilename: null }).obj) }),
  stl: Object.freeze({ extension: 'stl', mimeType: 'model/stl', write: (parts, options) => new Uint8Array(exportStl(parts, options)) }),
  ply: Object.freeze({ extension: 'ply', mimeType: 'application/octet-stream', write: (parts, options) => new Uint8Array(exportPly(parts, options)) }),
});

export const MAXIMUM_EXPORT_FILE_NAME_LENGTH = 64;
const EXPORT_FILE_NAME = /^[A-Za-z0-9_][A-Za-z0-9_.-]*$/;
const WINDOWS_DEVICE_STEM = /^(CON|PRN|AUX|NUL|COM[1-9]|LPT[1-9])$/i;

/**
 * Validates a caller-chosen export file name and returns it with the format's extension. It is a bare name written in the jobs
 * folder: letters, digits, "_", "-" and "." only, no leading dot, no "..", at most 64 characters with the extension.
 */
export function checkExportFileName(fileName, extension = 'glb') {
  if (typeof fileName !== 'string' || fileName.length === 0) throw new RangeError(`fileName must be a non-empty string. Pass a bare file name such as model.${extension}, or omit it for a server-chosen name.`);
  const suffix = `.${extension}`;
  if (/[/\\:]/.test(fileName)) throw new RangeError(`fileName ${JSON.stringify(fileName)} has a path separator or drive letter. Pass a bare file name such as model${suffix}; the file is always written in the jobs folder.`);
  if (fileName.endsWith('.')) throw new RangeError(`fileName ${JSON.stringify(fileName)} ends with a dot. Pass a plain name such as model${suffix}.`);
  // The extension is written in lower case so the startup scan always recognises the file.
  const hasExtension = fileName.toLowerCase().endsWith(suffix);
  const finalName = hasExtension ? `${fileName.slice(0, -suffix.length)}${suffix}` : `${fileName}${suffix}`;
  if (finalName.length > MAXIMUM_EXPORT_FILE_NAME_LENGTH) throw new RangeError(`fileName is ${finalName.length} characters with its ${suffix} extension; the limit is ${MAXIMUM_EXPORT_FILE_NAME_LENGTH}. Pass a shorter name.`);
  if (finalName.includes('..') || finalName.startsWith('.')) throw new RangeError(`fileName ${JSON.stringify(fileName)} starts with a dot or holds "..". Pass a plain name such as model${suffix}.`);
  if (!EXPORT_FILE_NAME.test(finalName)) throw new RangeError(`fileName ${JSON.stringify(fileName)} holds characters other than letters, digits, "_", "-" and ".". Pass a name such as model${suffix}.`);
  if (WINDOWS_DEVICE_STEM.test(finalName.split('.')[0])) throw new RangeError(`fileName ${JSON.stringify(fileName)} is a reserved device name on Windows. Pass another file name such as model${suffix}.`);
  return finalName;
}

/** The unit a mesh export writes when the caller names none: the recipe's `output.units`, else metres. */
export function defaultMeshExportUnit(format, recipe) {
  return recipe?.output?.units ?? 'm';
}

function checkNormalTextureSize(maxNormalTextureSize, textureCompression) {
  if (maxNormalTextureSize === undefined) return;
  const [smallest, largest] = EXPORT_NORMAL_TEXTURE_SIZE_RANGE;
  if (!Number.isInteger(maxNormalTextureSize) || maxNormalTextureSize < smallest || maxNormalTextureSize > largest) {
    throw new RangeError(`maxNormalTextureSize is ${maxNormalTextureSize}; pass a whole number of pixels from ${smallest} to ${largest}, or omit it for 1024.`);
  }
  if (textureCompression === undefined || textureCompression === 'none') {
    throw new RangeError('maxNormalTextureSize applies to KTX2 textures only. Pass textureCompression: \'ktx2-download\' or \'ktx2-hero\' with it, or omit it.');
  }
}

/** Validates the format options of one export request and returns `{ format, unit, up, nodes, compression, textureCompression, maxNormalTextureSize, variants }`; unit and up are set for the mesh formats only. */
export function checkExportFormatOptions({ format = 'glb', unit, up, nodes, clip, maxTextureSize, compression, variants, textureCompression, maxNormalTextureSize } = {}) {
  if (compression !== undefined && !EXPORT_COMPRESSIONS.includes(compression)) {
    throw new RangeError(`compression is ${compression}; use ${EXPORT_COMPRESSIONS.join(' or ')}.`);
  }
  if (textureCompression !== undefined && !EXPORT_TEXTURE_COMPRESSIONS.includes(textureCompression)) {
    throw new RangeError(`textureCompression is ${textureCompression}; use ${EXPORT_TEXTURE_COMPRESSIONS.join(', ')}.`);
  }
  checkNormalTextureSize(maxNormalTextureSize, textureCompression);
  if (format === 'glb') {
    for (const [name, value] of [['unit', unit], ['up', up], ['nodes', nodes]]) {
      if (value !== undefined) throw new RangeError(`${name} applies to format obj, stl or ply. Pass format: 'obj', 'stl' or 'ply' with it, or omit ${name} for a GLB.`);
    }
    const normalizedVariants = variants === undefined ? undefined : normalizeExportVariants(variants);
    return {
      format,
      ...(compression === undefined ? {} : { compression }),
      ...(textureCompression === undefined ? {} : { textureCompression }),
      ...(maxNormalTextureSize === undefined ? {} : { maxNormalTextureSize }),
      ...(normalizedVariants === undefined ? {} : { variants: normalizedVariants }),
    };
  }
  if (!Object.hasOwn(MESH_EXPORT_FORMATS, format)) throw new RangeError(`format is ${format}; use glb, obj, stl or ply.`);
  if (compression === 'meshopt') {
    throw new RangeError('compression applies to format glb only. Omit compression, or pass format: \'glb\'.');
  }
  if (variants !== undefined) {
    throw new RangeError('variants applies to format glb only (KHR_materials_variants). Omit variants, or pass format: \'glb\'.');
  }
  for (const [name, value] of [['clip', clip], ['maxTextureSize', maxTextureSize], ['textureCompression', textureCompression]]) {
    if (value !== undefined) throw new RangeError(`${name} applies to format glb only. Omit ${name}, or pass format: 'glb'.`);
  }
  const resolvedUnit = unit ?? 'm';
  const resolvedUp = up ?? 'y';
  if (!EXPORT_UNITS.includes(resolvedUnit)) throw new RangeError(`unit is ${resolvedUnit}; use ${EXPORT_UNITS.join(', ')}.`);
  if (!EXPORT_UP_AXES.includes(resolvedUp)) throw new RangeError(`up is ${resolvedUp}; use ${EXPORT_UP_AXES.join(' or ')}.`);
  if (nodes !== undefined && (!Array.isArray(nodes) || nodes.length === 0 || nodes.length > MAXIMUM_EXPORT_NODES)) {
    throw new RangeError(`nodes must list 1 to ${MAXIMUM_EXPORT_NODES} node IDs. Pass fewer IDs, or omit nodes to export every part.`);
  }
  return { format, unit: resolvedUnit, up: resolvedUp, nodes };
}

/** The parts of the named nodes and of everything below them, in scene order. `recipeNodes` are the recipe's `{ id, parent }` records. */
export function partsOfNodes(parts, recipeNodes, nodeIds) {
  if (recipeNodes.length === 0) throw new RangeError('nodes names recipe nodes, and an imported asset scene has none. Omit nodes to export the whole asset.');
  const known = new Set(recipeNodes.map(node => node.id));
  const missing = nodeIds.filter(id => !known.has(id));
  if (missing.length) throw new RangeError(`Unknown node ${missing.slice(0, 5).join(', ')}. Pass IDs that scene_inspect lists.`);
  const { parentOf, childrenOf } = nodeLinks(recipeNodes);
  const owners = new Set(parts.map(ownerOf));
  const selected = new Set();
  const silent = [];
  for (const id of nodeIds) {
    const subtree = subtreeOf(childrenOf, id);
    for (const below of subtree) selected.add(below);
    if (!owners.has(id) && !subtree.some(below => owners.has(below))) silent.push(id);
  }
  if (silent.length) throw new RangeError(`Node ${silent.slice(0, 5).join(', ')} has no geometry. Pass a mesh node, an asset placement, or a group with mesh children.`);
  return parts.filter(part => selected.has(ownerOf(part)));
}

// A placed asset's parts are named "<id>/<index>" and carry group: <id>; an ordinary mesh is its own owner, so ids such as "a" and "a/b" never mix.
function ownerOf(part) {
  return part.group ?? part.name;
}

function nodeLinks(recipeNodes) {
  const parentOf = new Map();
  const childrenOf = new Map();
  for (const node of recipeNodes) {
    parentOf.set(node.id, node.parent);
    if (node.parent === undefined) continue;
    if (!childrenOf.has(node.parent)) childrenOf.set(node.parent, []);
    childrenOf.get(node.parent).push(node.id);
  }
  return { parentOf, childrenOf };
}

function subtreeOf(childrenOf, rootId) {
  const found = [rootId];
  for (let index = 0; index < found.length; index++) found.push(...(childrenOf.get(found[index]) ?? []));
  return found;
}

function hasHiddenAncestor(parentOf, hiddenIds, id) {
  const seen = new Set();
  for (let cursor = id; cursor !== undefined && !seen.has(cursor); cursor = parentOf.get(cursor)) {
    if (hiddenIds.has(cursor)) return true;
    seen.add(cursor);
  }
  return false;
}


function triangleCountOf(parts) {
  return parts.reduce((total, part) => total + part.geometry.indices.length / 3, 0);
}

// A part under a hidden node carries visibility.visible false for the current pose, ancestors and motion included.
const isHidden = part => part.visibility?.visible === false;

// A node the caller names is refused when hidden, since writing a part the scene does not show would surprise a slicer user.
function checkNamedNodesShown(parts, recipeNodes, nodeIds) {
  const { parentOf } = nodeLinks(recipeNodes);
  const hiddenIds = new Set(recipeNodes.filter(node => node.visible === false).map(node => node.id));
  const hiddenGroups = nodeIds.filter(id => hasHiddenAncestor(parentOf, hiddenIds, id));
  const hiddenParts = parts.filter(part => nodeIds.includes(ownerOf(part)) && isHidden(part)).map(ownerOf);
  const hidden = [...new Set([...hiddenGroups, ...hiddenParts])];
  if (hidden.length) throw new RangeError(`Node ${hidden.slice(0, 5).join(', ')} is hidden, so it would not be written. Show it with visible: true, or leave it out of nodes.`);
}

function omittedFromMesh(hiddenCount, chosen, renderOffCount = 0) {
  const omitted = [];
  if (renderOffCount) omitted.push(`${renderOffCount} unrendered part${renderOffCount === 1 ? '' : 's'}`);
  if (hiddenCount) omitted.push(`${hiddenCount} hidden part${hiddenCount === 1 ? '' : 's'}`);
  const deformed = chosen.filter(part => part.skin || part.morph).length;
  if (deformed) omitted.push(`${deformed} skinned or morphed part${deformed === 1 ? '' : 's'} written in the rest shape`);
  return omitted;
}

/** Writes the visible chosen parts as one mesh file: `{ bytes, triangles, parts, unit, up, omitted }`. Refuses past the triangle and byte caps. */
export function writeMeshExport({ parts, recipeNodes, format, unit, up, nodes, maximumBytes }) {
  const named = nodes ? partsOfNodes(parts, recipeNodes, nodes) : parts;
  if (nodes) checkNamedNodesShown(named, recipeNodes, nodes);
  const renderable = filterRenderableParts(named, format.toUpperCase());
  const renderOffCount = named.length - renderable.length;
  const chosen = renderable.filter(part => !isHidden(part));
  if (chosen.length === 0) throw new RangeError('The scene has no visible geometry to export. Add a mesh node, or show a hidden one.');
  const triangles = triangleCountOf(chosen);
  if (triangles > MAX_MESH_EXPORT_TRIANGLES) {
    throw new RangeError(`The scene has ${triangles} triangles, above the ${MAX_MESH_EXPORT_TRIANGLES} limit. Pass nodes for fewer parts, or simplify the scene.`);
  }
  const bytes = MESH_EXPORT_FORMATS[format].write(chosen, { unit, up });
  if (bytes.byteLength > maximumBytes) {
    throw new RangeError(`The ${format.toUpperCase()} file is ${bytes.byteLength} bytes, above the ${maximumBytes} byte limit. Pass nodes for fewer parts, or simplify the scene.`);
  }
  return { bytes, triangles, parts: chosen.length, unit, up, omitted: omittedFromMesh(renderable.length - chosen.length, chosen, renderOffCount) };
}

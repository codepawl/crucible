// The options scene_export_glb takes beyond GLB: OBJ, STL or PLY with a unit and up axis, optionally for some nodes only.
// The checks run before the scene is touched, so a bad request fails with what to pass instead.

import { exportObj, exportPly, exportStl, MAX_MESH_EXPORT_TRIANGLES } from './export-mesh.js';

export const MAXIMUM_EXPORT_NODES = 256;
export const EXPORT_UNITS = Object.freeze(['m', 'cm', 'mm', 'in', 'ft']);
export const EXPORT_UP_AXES = Object.freeze(['y', 'z']);

const textEncoder = new TextEncoder();

// PLY has no registered media type of its own, so it travels as plain bytes.
export const MESH_EXPORT_FORMATS = Object.freeze({
  obj: Object.freeze({ extension: 'obj', mimeType: 'model/obj', write: (parts, options) => textEncoder.encode(exportObj(parts, { ...options, mtlFilename: null }).obj) }),
  stl: Object.freeze({ extension: 'stl', mimeType: 'model/stl', write: (parts, options) => new Uint8Array(exportStl(parts, options)) }),
  ply: Object.freeze({ extension: 'ply', mimeType: 'application/octet-stream', write: (parts, options) => new Uint8Array(exportPly(parts, options)) }),
});

/** Validates the format options of one export request and returns `{ format, unit, up, nodes }`; unit and up are set for the mesh formats only. */
export function checkExportFormatOptions({ format = 'glb', unit, up, nodes, clip, maxTextureSize } = {}) {
  if (format === 'glb') {
    for (const [name, value] of [['unit', unit], ['up', up], ['nodes', nodes]]) {
      if (value !== undefined) throw new RangeError(`${name} applies to format obj, stl or ply. Pass format: 'obj', 'stl' or 'ply' with it, or omit ${name} for a GLB.`);
    }
    return { format };
  }
  if (!Object.hasOwn(MESH_EXPORT_FORMATS, format)) throw new RangeError(`format is ${format}; use glb, obj, stl or ply.`);
  for (const [name, value] of [['clip', clip], ['maxTextureSize', maxTextureSize]]) {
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
  const selected = new Set(nodeIds);
  // A recipe may list a child before its parent, so repeat until no node joins.
  let grew = true;
  while (grew) {
    grew = false;
    for (const node of recipeNodes) {
      if (!selected.has(node.id) && selected.has(node.parent)) {
        selected.add(node.id);
        grew = true;
      }
    }
  }
  // An asset placement expands to parts named "<id>/<index>", so a node owns the parts named after it too.
  const ownedBy = (part, id) => part.name === id || part.name.startsWith(`${id}/`);
  const ownsPart = id => parts.some(part => ownedBy(part, id));
  const nodesBelow = id => recipeNodes.filter(node => selected.has(node.id) && isBelow(recipeNodes, node.id, id)).map(node => node.id);
  const silent = nodeIds.filter(id => ![id, ...nodesBelow(id)].some(ownsPart));
  if (silent.length) throw new RangeError(`Node ${silent.slice(0, 5).join(', ')} has no geometry. Pass a mesh node, an asset placement, or a group with mesh children.`);
  return parts.filter(part => [...selected].some(id => ownedBy(part, id)));
}

function isBelow(recipeNodes, id, ancestorId) {
  const parentOf = new Map(recipeNodes.map(node => [node.id, node.parent]));
  for (let cursor = id, steps = 0; cursor !== undefined && steps <= recipeNodes.length; cursor = parentOf.get(cursor), steps++) {
    if (cursor === ancestorId) return true;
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
  const hiddenGroups = nodeIds.filter(id => recipeNodes.some(node => node.visible === false && isBelow(recipeNodes, id, node.id)));
  const hiddenParts = parts.filter(part => nodeIds.includes(part.name) && isHidden(part)).map(part => part.name);
  const hidden = [...new Set([...hiddenGroups, ...hiddenParts])];
  if (hidden.length) throw new RangeError(`Node ${hidden.slice(0, 5).join(', ')} is hidden, so it would not be written. Show it with visible: true, or leave it out of nodes.`);
}

function omittedFromMesh(hiddenCount, chosen) {
  const omitted = [];
  if (hiddenCount) omitted.push(`${hiddenCount} hidden part${hiddenCount === 1 ? '' : 's'}`);
  const deformed = chosen.filter(part => part.skin || part.morph).length;
  if (deformed) omitted.push(`${deformed} skinned or morphed part${deformed === 1 ? '' : 's'} written in the rest shape`);
  return omitted;
}

/** Writes the visible chosen parts as one mesh file: `{ bytes, triangles, parts, unit, up, omitted }`. Refuses past the triangle and byte caps. */
export function writeMeshExport({ parts, recipeNodes, format, unit, up, nodes, maximumBytes }) {
  const named = nodes ? partsOfNodes(parts, recipeNodes, nodes) : parts;
  if (nodes) checkNamedNodesShown(named, recipeNodes, nodes);
  const chosen = named.filter(part => !isHidden(part));
  if (chosen.length === 0) throw new RangeError('The scene has no visible geometry to export. Add a mesh node, or show a hidden one.');
  const triangles = triangleCountOf(chosen);
  if (triangles > MAX_MESH_EXPORT_TRIANGLES) {
    throw new RangeError(`The scene has ${triangles} triangles, above the ${MAX_MESH_EXPORT_TRIANGLES} limit. Pass nodes for fewer parts, or simplify the scene.`);
  }
  const bytes = MESH_EXPORT_FORMATS[format].write(chosen, { unit, up });
  if (bytes.byteLength > maximumBytes) {
    throw new RangeError(`The ${format.toUpperCase()} file is ${bytes.byteLength} bytes, above the ${maximumBytes} byte limit. Pass nodes for fewer parts, or simplify the scene.`);
  }
  return { bytes, triangles, parts: chosen.length, unit, up, omitted: omittedFromMesh(named.length - chosen.length, chosen) };
}

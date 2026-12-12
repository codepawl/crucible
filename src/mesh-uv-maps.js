import { createMeshData, DOMAINS } from './mesh-data.js';

// Several named uv maps on one mesh (#3752). The active map is the corner attribute `uv`, the one every uv operation
// (unwrap, project, pack, the uv edits) reads and writes. Every other map is a corner attribute `uvmap:<name>`, two
// floats per corner, so each edit that carries corner attributes through a change carries the maps too.
// The active map's own name is not stored while it is the default "UVMap". After another map becomes active, the
// corner attribute `uvmap_active:<name>` (one byte per corner, always 0) holds the name. A mesh with a single uv map
// has neither, so it is byte-identical to a mesh from before this module existed.

export const MAX_UV_MAPS = 8;
export const MAX_UV_MAP_NAME_LENGTH = 64;
export const DEFAULT_UV_MAP_NAME = 'UVMap';
export const UV_MAP_PREFIX = 'uvmap:';
export const UV_MAP_ACTIVE_PREFIX = 'uvmap_active:';

function requireName(name, functionName, role = 'name') {
  if (typeof name !== 'string' || name.length === 0 || name.length > MAX_UV_MAP_NAME_LENGTH) {
    throw new TypeError(`${functionName}: ${role} must be a string of 1 to ${MAX_UV_MAP_NAME_LENGTH} characters; got ${JSON.stringify(name)}.`);
  }
  return name;
}

function activeNameOf(mesh) {
  const marker = Object.keys(mesh.attributes.corner).find(key => key.startsWith(UV_MAP_ACTIVE_PREFIX));
  return marker ? marker.slice(UV_MAP_ACTIVE_PREFIX.length) : DEFAULT_UV_MAP_NAME;
}

function extraMaps(mesh) {
  const extras = new Map();
  for (const key of Object.keys(mesh.attributes.corner)) {
    if (key.startsWith(UV_MAP_PREFIX)) extras.set(key.slice(UV_MAP_PREFIX.length), mesh.attributes.corner[key]);
  }
  return extras;
}

function allNames(mesh) {
  const names = [...extraMaps(mesh).keys()];
  if (mesh.attributes.corner.uv) names.push(activeNameOf(mesh));
  return names.sort();
}

function describeKnown(mesh) {
  return allNames(mesh).map(name => JSON.stringify(name)).join(', ') || 'none';
}

function requireExisting(mesh, name, functionName) {
  requireName(name, functionName);
  if (!allNames(mesh).includes(name)) {
    throw new RangeError(`${functionName}: the mesh has no uv map named ${JSON.stringify(name)}. Known maps: ${describeKnown(mesh)}. List them with listUvMaps.`);
  }
}

function withCorner(mesh, change) {
  const attributes = Object.fromEntries(DOMAINS.map(domain => [domain, { ...mesh.attributes[domain] }]));
  change(attributes.corner);
  return createMeshData({
    positions: mesh.positions, faceOffsets: mesh.faceOffsets, cornerVertices: mesh.cornerVertices,
    edgeVertices: mesh.edgeVertices, cornerEdges: mesh.cornerEdges, attributes,
  });
}

function writeActiveName(corner, mesh, name) {
  for (const key of Object.keys(corner)) {
    if (key.startsWith(UV_MAP_ACTIVE_PREFIX)) delete corner[key];
  }
  if (name !== DEFAULT_UV_MAP_NAME) corner[UV_MAP_ACTIVE_PREFIX + name] = { data: new Uint8Array(mesh.cornerCount), size: 1 };
}

function mapData(mesh, name) {
  if (mesh.attributes.corner.uv && name === activeNameOf(mesh)) return mesh.attributes.corner.uv;
  return extraMaps(mesh).get(name);
}

/** Every uv map as { name, active, count } sorted by name. `count` is the corner count; the mesh's `uv` is the active map. */
export function listUvMaps(mesh) {
  const active = mesh.attributes.corner.uv ? activeNameOf(mesh) : null;
  return allNames(mesh).map(name => ({ name, active: name === active, count: mesh.cornerCount }));
}

/** One map as { name, active, data }: a copy of its two floats per corner. */
export function getUvMap(mesh, name) {
  requireExisting(mesh, name, 'getUvMap');
  return { name, active: mesh.attributes.corner.uv !== undefined && name === activeNameOf(mesh), data: Float32Array.from(mapData(mesh, name).data) };
}

/**
 * A copy of the mesh with one more uv map. `copyFrom` names the map to copy (it may be the active one); without it the
 * new map starts at (0, 0) on every corner. At most 8 maps, names of 1 to 64 characters, each name once.
 */
export function addUvMap(mesh, name, { copyFrom } = {}) {
  requireName(name, 'addUvMap');
  if (allNames(mesh).includes(name)) throw new RangeError(`addUvMap: the mesh already has a uv map named ${JSON.stringify(name)}. Pick another name or remove it first.`);
  if (allNames(mesh).length >= MAX_UV_MAPS) {
    throw new RangeError(`addUvMap: a mesh holds at most ${MAX_UV_MAPS} uv maps (it has ${allNames(mesh).length}); remove one with removeUvMap first.`);
  }
  let data = new Float32Array(mesh.cornerCount * 2);
  if (copyFrom !== undefined) {
    requireExisting(mesh, copyFrom, 'addUvMap');
    data = Float32Array.from(mapData(mesh, copyFrom).data);
  }
  return withCorner(mesh, corner => {
    corner[UV_MAP_PREFIX + name] = { data, size: 2 };
  });
}

/** A copy without the map. The active map stays: make another one active first. */
export function removeUvMap(mesh, name) {
  requireExisting(mesh, name, 'removeUvMap');
  if (mesh.attributes.corner.uv && name === activeNameOf(mesh)) {
    throw new RangeError(`removeUvMap: ${JSON.stringify(name)} is the active uv map, which the uv operations use. Call setActiveUvMap with another map first.`);
  }
  return withCorner(mesh, corner => {
    delete corner[UV_MAP_PREFIX + name];
  });
}

/** A copy with the map under a new name; the active map keeps being active. */
export function renameUvMap(mesh, from, to) {
  requireExisting(mesh, from, 'renameUvMap');
  requireName(to, 'renameUvMap', 'the new name');
  if (from === to) return mesh;
  if (allNames(mesh).includes(to)) throw new RangeError(`renameUvMap: the mesh already has a uv map named ${JSON.stringify(to)}. Pick another name.`);
  const isActive = mesh.attributes.corner.uv !== undefined && from === activeNameOf(mesh);
  return withCorner(mesh, corner => {
    if (isActive) {
      writeActiveName(corner, mesh, to);
      return;
    }
    corner[UV_MAP_PREFIX + to] = corner[UV_MAP_PREFIX + from];
    delete corner[UV_MAP_PREFIX + from];
  });
}

/**
 * A copy where the named map is the one stored as `uv`, so unwrap, project, pack and the uv edits work on it. The map
 * that was active moves to its own `uvmap:` entry; nothing else changes. Naming the active map returns the mesh.
 */
export function setActiveUvMap(mesh, name) {
  requireExisting(mesh, name, 'setActiveUvMap');
  const previous = mesh.attributes.corner.uv ? activeNameOf(mesh) : null;
  if (name === previous) return mesh;
  return withCorner(mesh, corner => {
    const chosen = corner[UV_MAP_PREFIX + name];
    if (previous !== null) corner[UV_MAP_PREFIX + previous] = corner.uv;
    delete corner[UV_MAP_PREFIX + name];
    corner.uv = chosen;
    writeActiveName(corner, mesh, name);
  });
}

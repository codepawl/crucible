import { createMeshData, DOMAINS } from './mesh-data.js';
import { joinMeshes } from './mesh-join.js';

// Several named uv maps on one mesh (#3752). The active map is the corner attribute `uv`, the one every uv operation
// (unwrap, project, pack, the uv edits) reads and writes. Every other map is a corner attribute `uvmap:<name>`, two
// floats per corner, so each edit that carries corner attributes through a change carries the maps too.
// The active map's own name is not stored while it is the default "UVMap". After another map becomes active, the
// corner attribute `uvmap_active:<name>` (one byte per corner, always 0) holds the name. A mesh with a single uv map
// has neither, so it is byte-identical to a mesh from before this module existed.
// Every edit carries the marker like data, so a plain `joinMeshes` of two meshes with different active maps leaves a wrong
// state. Every function here refuses such a mesh and names the fix: `joinMeshesWithUvMaps` to join, `repairUvMaps` to mend.

export const MAX_UV_MAPS = 8;
export const MAX_UV_MAP_NAME_LENGTH = 64;
export const DEFAULT_UV_MAP_NAME = 'UVMap';
export const UV_MAP_PREFIX = 'uvmap:';
export const UV_MAP_ACTIVE_PREFIX = 'uvmap_active:';

function requireName(name, functionName, role = 'name') {
  if (typeof name !== 'string' || name.length === 0 || name.length > MAX_UV_MAP_NAME_LENGTH) {
    throw new TypeError(`${functionName}: ${role} must be a string of 1 to ${MAX_UV_MAP_NAME_LENGTH} characters; got ${JSON.stringify(name)}.`);
  }
  if (name.includes(':') || name === 'uv') {
    throw new RangeError(`${functionName}: ${role} ${JSON.stringify(name)} cannot contain ":" or be "uv", which the mesh stores its maps under. Pick a name such as "detail".`);
  }
  return name;
}

const REPAIR_HINT = 'Join meshes with joinMeshesWithUvMaps, or call repairUvMaps(mesh, { active }) to fix this one.';

function markerNames(mesh) {
  return Object.keys(mesh.attributes.corner).filter(key => key.startsWith(UV_MAP_ACTIVE_PREFIX)).map(key => key.slice(UV_MAP_ACTIVE_PREFIX.length));
}

function isWellFormedMap(mesh, attribute) {
  return attribute.size === 2 && attribute.data.length === mesh.cornerCount * 2;
}

function activeNameOf(mesh) {
  return markerNames(mesh)[0] ?? DEFAULT_UV_MAP_NAME;
}

function extraMaps(mesh) {
  const extras = new Map();
  for (const key of Object.keys(mesh.attributes.corner)) {
    if (key.startsWith(UV_MAP_PREFIX)) extras.set(key.slice(UV_MAP_PREFIX.length), mesh.attributes.corner[key]);
  }
  return extras;
}

function assertConsistent(mesh, functionName) {
  const markers = markerNames(mesh);
  const extras = extraMaps(mesh);
  const problems = [];
  if (markers.length > 1) problems.push(`it has ${markers.length} active uv map markers (${markers.map(name => JSON.stringify(name)).join(', ')})`);
  const active = activeNameOf(mesh);
  if (mesh.attributes.corner.uv && extras.has(active)) problems.push(`the active map ${JSON.stringify(active)} also exists as an extra map`);
  for (const [name, attribute] of extras) {
    if (!isWellFormedMap(mesh, attribute)) {
      problems.push(`the map ${JSON.stringify(name)} has size ${attribute.size} and ${attribute.data.length} values, but needs size 2 and ${mesh.cornerCount * 2} values`);
    }
  }
  if (problems.length > 0) throw new RangeError(`${functionName}: the uv maps of this mesh are inconsistent: ${problems.join('; ')}. ${REPAIR_HINT}`);
}

function allNames(mesh, functionName) {
  assertConsistent(mesh, functionName);
  const names = [...extraMaps(mesh).keys()];
  if (mesh.attributes.corner.uv) names.push(activeNameOf(mesh));
  return names.sort();
}

function describeKnown(mesh, functionName) {
  return allNames(mesh, functionName).map(name => JSON.stringify(name)).join(', ') || 'none';
}

function requireExisting(mesh, name, functionName) {
  requireName(name, functionName);
  if (!allNames(mesh, functionName).includes(name)) {
    throw new RangeError(`${functionName}: the mesh has no uv map named ${JSON.stringify(name)}. Known maps: ${describeKnown(mesh, functionName)}. List them with listUvMaps.`);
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
  const names = allNames(mesh, 'listUvMaps');
  const active = mesh.attributes.corner.uv ? activeNameOf(mesh) : null;
  return names.map(name => ({ name, active: name === active, count: mesh.cornerCount }));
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
  const known = allNames(mesh, 'addUvMap');
  if (known.includes(name)) throw new RangeError(`addUvMap: the mesh already has a uv map named ${JSON.stringify(name)}. Pick another name or remove it first.`);
  if (known.length >= MAX_UV_MAPS) {
    throw new RangeError(`addUvMap: a mesh holds at most ${MAX_UV_MAPS} uv maps (it has ${known.length}); remove one with removeUvMap first.`);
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
  if (allNames(mesh, 'renameUvMap').includes(to)) throw new RangeError(`renameUvMap: the mesh already has a uv map named ${JSON.stringify(to)}. Pick another name.`);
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

// The map's data on `mesh`, or the mesh's own active uv (zeros without one) when it has no map of that name.
function dataOrActive(mesh, name) {
  const own = mapData(mesh, name);
  if (own) return own.data;
  return mesh.attributes.corner.uv ? mesh.attributes.corner.uv.data : new Float32Array(mesh.cornerCount * 2);
}

function withCommonMaps(mesh, active, names) {
  return withCorner(mesh, corner => {
    for (const key of Object.keys(corner)) {
      if (key.startsWith(UV_MAP_PREFIX)) delete corner[key];
    }
    for (const name of names) {
      if (name !== active) corner[UV_MAP_PREFIX + name] = { data: Float32Array.from(dataOrActive(mesh, name)), size: 2 };
    }
    corner.uv = { data: Float32Array.from(dataOrActive(mesh, active)), size: 2 };
    writeActiveName(corner, mesh, active);
  });
}

/**
 * The meshes joined into one, in order, with `joinMeshes` (mesh k is placed by `matrices[k - 1]`, identity by default;
 * `slotMap` is passed on). Plain `joinMeshes` is not supported for meshes whose active uv maps differ. The rule here: the
 * first mesh's active map name is the result's active map, and the result holds every map name any mesh has. Each mesh
 * contributes its own map of a name, and its own `uv` for a name it lacks.
 */
export function joinMeshesWithUvMaps(meshes, { matrices = [], slotMap = null } = {}) {
  if (!Array.isArray(meshes) || meshes.length < 2) {
    throw new TypeError(`joinMeshesWithUvMaps: pass an array of at least 2 meshes; got ${Array.isArray(meshes) ? meshes.length : typeof meshes}.`);
  }
  const identity = [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1];
  const active = activeNameOf(meshes[0]);
  const names = [...new Set([active, ...meshes.flatMap(mesh => allNames(mesh, 'joinMeshesWithUvMaps'))])].sort();
  if (names.length > MAX_UV_MAPS) {
    throw new RangeError(`joinMeshesWithUvMaps: the joined mesh would hold ${names.length} uv maps (${names.map(name => JSON.stringify(name)).join(', ')}), at most ${MAX_UV_MAPS} fit. Remove some with removeUvMap first.`);
  }
  const unified = meshes.map(mesh => withCommonMaps(mesh, active, names));
  return unified.slice(1).reduce((joined, next, index) => joinMeshes(joined, next, matrices[index] ?? identity, slotMap), unified[0]);
}

/**
 * A copy with one consistent set of maps: one active marker, no name stored twice and no extra map of the wrong size
 * (those are dropped). The active name is `active`, else the first marker, else "UVMap". When `active` names an extra
 * map, that map becomes `uv` and the old `uv` stays under its old name if that is free; any other name just renames.
 */
export function repairUvMaps(mesh, { active } = {}) {
  if (active !== undefined) requireName(active, 'repairUvMaps', 'active');
  const oldName = activeNameOf(mesh);
  const wanted = active ?? oldName;
  return withCorner(mesh, corner => {
    for (const key of Object.keys(corner)) {
      if (key.startsWith(UV_MAP_PREFIX) && !isWellFormedMap(mesh, corner[key])) delete corner[key];
    }
    const chosen = corner[UV_MAP_PREFIX + wanted];
    if (chosen) {
      delete corner[UV_MAP_PREFIX + wanted];
      if (corner.uv && wanted !== oldName && !corner[UV_MAP_PREFIX + oldName]) corner[UV_MAP_PREFIX + oldName] = corner.uv;
      corner.uv = chosen;
    }
    writeActiveName(corner, mesh, wanted);
  });
}

const MATERIAL_UV_SLOTS = Object.freeze(['map', 'normalMap', 'metallicRoughnessMap', 'occlusionMap', 'emissiveMap']);

/**
 * Binds a material's texture slots to named UV maps extracted by `extractRender(mesh)` (which populates `geometry.uvMaps`
 * and `geometry.lightUvs`). Pass either one UV map name (string, applied to every texture slot on the material) or a map
 * of `{ slotName: uvMapName }`. Returns `{ geometry, material }` without mutating inputs, setting `uvChannel: 0` for
 * maps matching `geometry.uvs` and `uvChannel: 1` (backed by `geometry.lightUvs`) for the secondary UV map.
 */
export function bindMaterialUvMaps(material, geometry, uvMapsBySlot) {
  if (!material || typeof material !== 'object') {
    throw new TypeError('bindMaterialUvMaps: material must be an object.');
  }
  if (!geometry || typeof geometry !== 'object' || !geometry.positions) {
    throw new TypeError('bindMaterialUvMaps: geometry must come from extractRender(mesh).');
  }
  const available = geometry.uvMaps ?? (geometry.uvs ? { [DEFAULT_UV_MAP_NAME]: geometry.uvs } : {});
  const knownNames = Object.keys(available);
  const slotTargets = {};
  if (typeof uvMapsBySlot === 'string') {
    requireName(uvMapsBySlot, 'bindMaterialUvMaps', 'uvMap');
    for (const slot of MATERIAL_UV_SLOTS) {
      if (material[slot]) slotTargets[slot] = uvMapsBySlot;
    }
  } else if (uvMapsBySlot && typeof uvMapsBySlot === 'object' && !Array.isArray(uvMapsBySlot)) {
    for (const [slot, mapName] of Object.entries(uvMapsBySlot)) {
      if (!MATERIAL_UV_SLOTS.includes(slot)) {
        throw new RangeError(`bindMaterialUvMaps: unknown texture slot ${JSON.stringify(slot)}. Use one of ${MATERIAL_UV_SLOTS.join(', ')}.`);
      }
      requireName(mapName, 'bindMaterialUvMaps', slot);
      slotTargets[slot] = mapName;
    }
  } else {
    throw new TypeError('bindMaterialUvMaps: pass a UV map name or an object mapping texture slots to UV map names.');
  }
  let secondUvName = null;
  for (const [slot, mapName] of Object.entries(slotTargets)) {
    if (!Object.hasOwn(available, mapName)) {
      throw new RangeError(`bindMaterialUvMaps: geometry has no UV map named ${JSON.stringify(mapName)} for ${slot}. Known maps: ${knownNames.map(name => JSON.stringify(name)).join(', ') || 'none'}.`);
    }
    if (available[mapName] !== geometry.uvs) {
      if (secondUvName !== null && secondUvName !== mapName) {
        throw new RangeError(`bindMaterialUvMaps: one material can bind at most two UV maps (channel 0 and channel 1); got both ${JSON.stringify(secondUvName)} and ${JSON.stringify(mapName)}.`);
      }
      secondUvName = mapName;
    }
  }
  const boundMaterial = { ...material };
  for (const [slot, mapName] of Object.entries(slotTargets)) {
    if (!boundMaterial[slot]) continue;
    const uvChannel = available[mapName] === geometry.uvs ? 0 : 1;
    boundMaterial[slot] = { ...boundMaterial[slot], uvChannel };
  }
  const boundGeometry = secondUvName && geometry.lightUvs !== available[secondUvName]
    ? { ...geometry, lightUvs: available[secondUvName] }
    : geometry;
  return { geometry: boundGeometry, material: boundMaterial };
}

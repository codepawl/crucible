// Game-ready packaging helpers: a packed occlusion/roughness/metallic image, collision meshes with a naming rule and
// export flags, and a texel density report and target. Pure functions; no input is changed.
import { createMeshData } from './mesh-data.js';
import { boundingBoxMesh, convexHullMesh } from './mesh-hull-modifiers.js';
import { decimateMesh, MIN_DECIMATED_TRIANGLES } from './mesh-decimate.js';
import { uvIslands } from './mesh-uv-edit.js';
import { texelDensityOfFaces } from './mesh-uv-density.js';

export const MAX_ORM_SIZE = 8192;
export const COLLISION_KINDS = Object.freeze(['box', 'hull', 'simplified']);
export const COLLISION_SUFFIX = '_collision';
export const MAX_COLLISION_PARTS = 99;
const DEFAULT_TEXTURE_SIZE = 1024;

function requireSide(name, value) {
  if (!Number.isInteger(value) || value < 1 || value > MAX_ORM_SIZE) {
    throw new RangeError(`packOrmTexture: ${name} was ${String(value)}; pass a whole number of pixels from 1 to ${MAX_ORM_SIZE}.`);
  }
}

function channelBytes(label, channel, pixelCount) {
  const bytes = new Uint8Array(pixelCount);
  if (typeof channel === 'number') {
    if (!Number.isFinite(channel) || channel < 0 || channel > 1) {
      throw new RangeError(`packOrmTexture: ${label} was ${channel}; a constant must be from 0 to 1. Pass an image for per-pixel values.`);
    }
    bytes.fill(Math.round(channel * 255));
    return bytes;
  }
  const isBytes = channel instanceof Uint8Array;
  if (!isBytes && !(channel instanceof Float32Array)) {
    throw new TypeError(`packOrmTexture: ${label} must be a Uint8Array (0 to 255), a Float32Array (0 to 1) or a constant number from 0 to 1.`);
  }
  if (channel.length !== pixelCount) {
    throw new RangeError(`packOrmTexture: ${label} has ${channel.length} values but width times height is ${pixelCount}. Pass one value per pixel.`);
  }
  for (let index = 0; index < pixelCount; index++) {
    const value = channel[index];
    if (isBytes) {
      bytes[index] = value;
    } else {
      if (!Number.isFinite(value)) throw new RangeError(`packOrmTexture: ${label} has a value that is not finite at pixel ${index}.`);
      bytes[index] = Math.round(Math.min(1, Math.max(0, value)) * 255);
    }
  }
  return bytes;
}

/**
 * Packs three single-channel images into one RGBA Uint8Array: occlusion in R, roughness in G, metallic in B, alpha 255.
 * Each channel is a Uint8Array (0 to 255), a Float32Array (0 to 1, clamped) or a constant number from 0 to 1.
 */
export function packOrmTexture(options = {}) {
  const { occlusion, roughness, metallic, width, height } = options ?? {};
  requireSide('width', width);
  requireSide('height', height);
  const pixelCount = width * height;
  const red = channelBytes('occlusion', occlusion, pixelCount);
  const green = channelBytes('roughness', roughness, pixelCount);
  const blue = channelBytes('metallic', metallic, pixelCount);
  const pixels = new Uint8Array(pixelCount * 4);
  for (let index = 0; index < pixelCount; index++) {
    pixels[index * 4] = red[index];
    pixels[index * 4 + 1] = green[index];
    pixels[index * 4 + 2] = blue[index];
    pixels[index * 4 + 3] = 255;
  }
  return { pixels, width, height };
}

function requireName(name) {
  if (typeof name !== 'string' || name.length === 0 || name.length > 128) {
    throw new TypeError(`collision name was ${JSON.stringify(name)}; pass the name of the visible mesh, 1 to 128 characters.`);
  }
}

/**
 * The naming rule: one collision mesh is `<name>_collision`; several are `<name>_collision_01`, `<name>_collision_02`, and so on
 * (two digits, from 01, at most 99). Returns the names in order.
 */
export function collisionNames(name, count = 1) {
  requireName(name);
  if (!Number.isInteger(count) || count < 1 || count > MAX_COLLISION_PARTS) {
    throw new RangeError(`collisionNames: count was ${String(count)}; pass a whole number from 1 to ${MAX_COLLISION_PARTS}.`);
  }
  if (count === 1) return [`${name}${COLLISION_SUFFIX}`];
  return Array.from({ length: count }, (unused, index) => `${name}${COLLISION_SUFFIX}_${String(index + 1).padStart(2, '0')}`);
}

function triangleCountOf(mesh) {
  return mesh.cornerCount - mesh.faceCount * 2;
}

function positionsOnly(mesh) {
  return createMeshData({ positions: mesh.positions, faceOffsets: mesh.faceOffsets, cornerVertices: mesh.cornerVertices });
}

function limitTriangles(mesh, maxTriangles) {
  const before = triangleCountOf(mesh);
  if (before <= maxTriangles) return { mesh, reachedTarget: true };
  const ratio = Math.max(MIN_DECIMATED_TRIANGLES, maxTriangles) / before;
  const { mesh: reduced, reachedTarget } = decimateMesh(mesh, { ratio });
  return { mesh: reduced, reachedTarget };
}

/**
 * A collision mesh for `mesh`: `kind` 'box' (axis-aligned bounding box), 'hull' (convex hull) or 'simplified' (the mesh reduced to
 * `maxTriangles`, required for this kind). A hull also honours `maxTriangles` when given. Returns
 * { mesh, name, extras: { collision: true, collisionKind }, triangles, reachedTarget }. Write `extras` on the exported node and
 * `name` as its node name. Collision meshes carry no uv or other attributes.
 */
export function collisionMeshFor(mesh, options = {}) {
  const { kind, name, maxTriangles } = options ?? {};
  if (!COLLISION_KINDS.includes(kind)) {
    throw new RangeError(`collisionMeshFor: kind was ${JSON.stringify(kind)}; pass one of ${COLLISION_KINDS.join(', ')}.`);
  }
  requireName(name);
  if (!mesh?.positions || !mesh.faceCount) throw new TypeError('collisionMeshFor needs a mesh with faces.');
  if (maxTriangles !== undefined && (!Number.isInteger(maxTriangles) || maxTriangles < MIN_DECIMATED_TRIANGLES)) {
    throw new RangeError(`collisionMeshFor: maxTriangles was ${String(maxTriangles)}; pass a whole number of at least ${MIN_DECIMATED_TRIANGLES}.`);
  }
  if (kind === 'simplified' && maxTriangles === undefined) {
    throw new RangeError(`collisionMeshFor: kind simplified needs maxTriangles, such as 64 (at least ${MIN_DECIMATED_TRIANGLES}).`);
  }
  let result = { mesh: null, reachedTarget: true };
  if (kind === 'box') result.mesh = boundingBoxMesh(mesh);
  if (kind === 'hull') result = maxTriangles === undefined ? { mesh: convexHullMesh(mesh), reachedTarget: true } : limitTriangles(convexHullMesh(mesh), maxTriangles);
  if (kind === 'simplified') result = limitTriangles(mesh, maxTriangles);
  const collision = positionsOnly(result.mesh);
  return {
    mesh: collision,
    name: collisionNames(name)[0],
    extras: { collision: true, collisionKind: kind },
    triangles: triangleCountOf(collision),
    reachedTarget: result.reachedTarget,
  };
}

function requireTextureSize(functionName, textureSize) {
  if (!Number.isFinite(textureSize) || textureSize < 1 || textureSize > MAX_ORM_SIZE) {
    throw new RangeError(`${functionName}: textureSize was ${String(textureSize)}; pass the texture side in pixels from 1 to ${MAX_ORM_SIZE}.`);
  }
}

function requireUvMesh(functionName, mesh) {
  if (!mesh?.attributes?.corner?.uv?.data) {
    throw new RangeError(`${functionName}: the mesh has no corner uv. Run uv_unwrap or uv_project first.`);
  }
}

function medianOf(sorted) {
  const middle = sorted.length >> 1;
  return sorted.length % 2 ? sorted[middle] : (sorted[middle - 1] + sorted[middle]) / 2;
}

/**
 * Texel density in pixels per model unit (metre when the mesh is in metres): sqrt(uv area * textureSize^2 / surface area).
 * Returns { textureSize, overall, islands: [{ faces, density }], min, max, median }; min, max and median run over the islands that
 * have surface area, and the median is the plain middle of the island densities (islands are not weighted by size).
 */
export function texelDensityReport(mesh, options = {}) {
  const { textureSize = DEFAULT_TEXTURE_SIZE } = options ?? {};
  requireTextureSize('texelDensityReport', textureSize);
  requireUvMesh('texelDensityReport', mesh);
  const allFaces = Array.from({ length: mesh.faceCount }, (unused, face) => face);
  const islands = uvIslands(mesh).islands.map(faces => ({ faces, density: texelDensityOfFaces(mesh, faces, textureSize) }));
  const measured = islands.map(island => island.density).filter(density => density > 0).sort((a, b) => a - b);
  if (measured.length === 0) throw new RangeError('texelDensityReport: no face has surface area and uv area. Unwrap the mesh first.');
  return {
    textureSize,
    overall: texelDensityOfFaces(mesh, allFaces, textureSize),
    islands,
    min: measured[0],
    max: measured[measured.length - 1],
    median: medianOf(measured),
  };
}

/**
 * Scales every corner uv about the centre of the uv bounds so the median island density equals `target` pixels per unit.
 * It does not repack: the layout may leave the 0 to 1 square, and `bounds` says where it ended. Returns
 * { mesh, scale, before, after, bounds: { min, max }, insideUnitSquare }. `before` and `after` are the median densities.
 */
export function scaleUvToTexelDensity(mesh, options = {}) {
  const { target, textureSize = DEFAULT_TEXTURE_SIZE } = options ?? {};
  if (!Number.isFinite(target) || target <= 0) {
    throw new RangeError(`scaleUvToTexelDensity: target was ${String(target)}; pass pixels per metre above 0, such as 512.`);
  }
  const report = texelDensityReport(mesh, { textureSize });
  const scale = target / report.median;
  const source = mesh.attributes.corner.uv.data;
  const low = [Infinity, Infinity];
  const high = [-Infinity, -Infinity];
  for (let corner = 0; corner < source.length; corner += 2) {
    for (let axis = 0; axis < 2; axis++) {
      low[axis] = Math.min(low[axis], source[corner + axis]);
      high[axis] = Math.max(high[axis], source[corner + axis]);
    }
  }
  const centre = [(low[0] + high[0]) / 2, (low[1] + high[1]) / 2];
  const scaled = new Float32Array(source.length);
  for (let corner = 0; corner < source.length; corner += 2) {
    scaled[corner] = centre[0] + (source[corner] - centre[0]) * scale;
    scaled[corner + 1] = centre[1] + (source[corner + 1] - centre[1]) * scale;
  }
  const attributes = { ...mesh.attributes, corner: { ...mesh.attributes.corner, uv: { data: scaled, size: 2 } } };
  const next = createMeshData({
    positions: mesh.positions, faceOffsets: mesh.faceOffsets, cornerVertices: mesh.cornerVertices,
    edgeVertices: mesh.edgeVertices, cornerEdges: mesh.cornerEdges, attributes,
  });
  const bounds = {
    min: [centre[0] + (low[0] - centre[0]) * scale, centre[1] + (low[1] - centre[1]) * scale],
    max: [centre[0] + (high[0] - centre[0]) * scale, centre[1] + (high[1] - centre[1]) * scale],
  };
  const insideUnitSquare = bounds.min[0] >= 0 && bounds.min[1] >= 0 && bounds.max[0] <= 1 && bounds.max[1] <= 1;
  return { mesh: next, scale, before: report.median, after: target, bounds, insideUnitSquare };
}

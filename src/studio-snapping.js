// Snapping in Studio is a state: a magnet toggle, a target (what to snap to) and Ctrl to flip it for one
// transform. This file holds the pure parts. The controller feeds it world-space numbers, so a node move, a key-driven
// move and an edit-mode element move all snap the same way.
import { createSceneQuery } from './scene-query.js';
import { SNAP_LIMITS, buildSnapIndex, listSnapPoints } from './snap-targets.js';

export const SNAP_TARGETS = Object.freeze([
  Object.freeze({ id: 'increment', label: 'Increment', icon: 'grid' }),
  Object.freeze({ id: 'vertex', label: 'Vertex', icon: 'meshVertex' }),
  Object.freeze({ id: 'edge', label: 'Edge', icon: 'meshEdge' }),
  Object.freeze({ id: 'edge-center', label: 'Edge centre', icon: 'meshEdge' }),
  Object.freeze({ id: 'face', label: 'Face', icon: 'meshFace' }),
  Object.freeze({ id: 'face-center', label: 'Face centre', icon: 'meshFace' }),
]);

/** Targets that land one of the moved object's own vertices on a point, so the move samples those vertices first. */
export function usesOwnPoints(target) {
  return target === 'vertex' || target === 'edge' || target === 'edge-center' || target === 'face-center';
}

const CENTRE_POINT_KINDS = Object.freeze(['edge-center', 'face-center']);

function sameParts(first, second) {
  return Boolean(first) && first.length === second.length && first.every((part, position) => part === second[position]);
}

// One index per drag, rebuilt only when the searched parts change, so each pointer move only projects the points.
function centreIndexFor(parts, queryCache) {
  const cache = queryCache ?? {};
  if (!sameParts(cache.centreIndexParts, parts)) {
    const meshes = parts.slice(0, SNAP_LIMITS.meshes).map(part => ({
      positions: part.geometry.positions,
      indices: part.geometry.indices,
      edgeVertices: part.geometry.edgeVertices,
      matrix: part.matrix,
    }));
    try {
      cache.centreIndex = buildSnapIndex(meshes);
    } catch (error) {
      if (!(error instanceof RangeError)) {
        throw error;
      }
      cache.centreIndex = null;
    }
    cache.centreIndexParts = parts;
  }
  return cache.centreIndex;
}

function findCentreUnderPointer({ kind, parts, queryCache, project, pointer }) {
  const index = centreIndexFor(usableParts(parts), queryCache);
  if (!index) {
    return null;
  }
  const entries = listSnapPoints(index, kind);
  let best = null;
  for (const position of evenIndices(entries.length, VERTEX_SNAP_MAX_VERTICES)) {
    const screen = project(entries[position].point);
    const distance = screen ? Math.hypot(screen.x - pointer.x, screen.y - pointer.y) : Infinity;
    const depth = screen?.depth ?? 0;
    if (distance <= VERTEX_SNAP_RADIUS_PIXELS && (!best || isBetterCandidate(distance, depth, best))) {
      best = { point: entries[position].point, distance, depth };
    }
  }
  return best;
}

export const SNAP_TARGET_IDS = Object.freeze(SNAP_TARGETS.map(target => target.id));

/** A scale drag lands on multiples of this factor of the size it started from. */
export const SCALE_SNAP_STEP = 0.1;

/** A vertex target catches the pointer inside this many pixels. */
export const VERTEX_SNAP_RADIUS_PIXELS = 12;

const SAME_SPOT_PIXELS = 2;

/** The most vertices one search projects in all, taken evenly from each searched part, so a heavy scene stays responsive. */
export const VERTEX_SNAP_MAX_VERTICES = 20000;

/** The most parts one search searches: the ones whose centre lies nearest the pointer on screen. */
export const VERTEX_SNAP_MAX_PARTS = 48;

/** The most parts one search ranks by distance to the pointer, picked evenly from the scene; the rest are not looked at. */
export const VERTEX_SNAP_MAX_RANKED_PARTS = 512;

/** Each ranked part has its centre guessed from this many of its vertices. */
const CENTRE_SAMPLE_VERTICES = 8;

/** The most vertices of the moved object, over all its parts, that are tried for the one that lands on the target. */
export const OWN_VERTEX_LIMIT = 512;

// Up to `wanted` indices from 0 to count - 1, spread evenly: all of them when there are no more than wanted.
function evenIndices(count, wanted) {
  if (count <= wanted) {
    return Array.from({ length: count }, (_, index) => index);
  }
  return Array.from({ length: wanted }, (_, step) => Math.floor((step * count) / wanted));
}

/** Snapping is on when the toggle says so, flipped while Ctrl is held. */
export function snapIsActive(enabled, ctrlHeld) {
  return Boolean(enabled) !== Boolean(ctrlHeld);
}

export function snapToStep(value, step) {
  return Math.round(value / step) * step;
}

export function snapDegrees(degrees, stepDegrees) {
  return snapToStep(degrees, stepDegrees);
}

/** A scale factor on the step, never below one step, so a snapped scale cannot collapse an object to nothing. */
export function snapScaleFactor(factor, step = SCALE_SNAP_STEP) {
  return Math.max(step, snapToStep(factor, step));
}

function transformedPoint(matrix, positions, vertex) {
  const x = positions[vertex * 3];
  const y = positions[vertex * 3 + 1];
  const z = positions[vertex * 3 + 2];
  return [
    matrix[0] * x + matrix[4] * y + matrix[8] * z + matrix[12],
    matrix[1] * x + matrix[5] * y + matrix[9] * z + matrix[13],
    matrix[2] * x + matrix[6] * y + matrix[10] * z + matrix[14],
  ];
}

function usableParts(parts) {
  return parts.filter(part => part.matrix && part.geometry?.positions?.length >= 3);
}

function partCentre(part) {
  const positions = part.geometry.positions;
  const sum = [0, 0, 0];
  const sampled = evenIndices(positions.length / 3, CENTRE_SAMPLE_VERTICES);
  for (const vertex of sampled) {
    const point = transformedPoint(part.matrix, positions, vertex);
    sum[0] += point[0];
    sum[1] += point[1];
    sum[2] += point[2];
  }
  return sum.map(component => component / sampled.length);
}

// The nearer to the pointer wins; two within a pixel or two of each other on screen go to the one nearer the camera,
// so a vertex in front is taken over one hidden behind it on the same line of sight. There is no occlusion test beyond that.
function isBetterCandidate(distance, depth, best) {
  if (Math.abs(distance - best.distance) <= SAME_SPOT_PIXELS) {
    return depth < best.depth;
  }
  return distance < best.distance;
}

/**
 * The world vertex of `parts` nearest the pointer on screen, within `radiusPixels`, or null. `project` maps a world point
 * to `{ x, y, depth }` pixels, or to null when it is behind the camera. At most `maxParts` parts are searched (those whose centre
 * lies nearest the pointer) and at most `maxVertices` vertices are projected, taken evenly from each part.
 */
export function findVertexUnderPointer({
  parts,
  project,
  pointer,
  radiusPixels = VERTEX_SNAP_RADIUS_PIXELS,
  maxVertices = VERTEX_SNAP_MAX_VERTICES,
  maxParts = VERTEX_SNAP_MAX_PARTS,
  maxRankedParts = VERTEX_SNAP_MAX_RANKED_PARTS,
}) {
  const usable = usableParts(parts);
  const ranked = evenIndices(usable.length, maxRankedParts)
    .map(index => usable[index])
    .map(part => {
      const screen = project(partCentre(part));
      return { part, distance: screen ? Math.hypot(screen.x - pointer.x, screen.y - pointer.y) : Infinity };
    })
    .filter(entry => Number.isFinite(entry.distance))
    .sort((first, second) => first.distance - second.distance)
    .slice(0, maxParts);
  const verticesPerPart = Math.max(1, Math.floor(maxVertices / Math.max(1, ranked.length)));
  let best = null;
  for (const { part } of ranked) {
    const positions = part.geometry.positions;
    for (const vertex of evenIndices(positions.length / 3, verticesPerPart)) {
      const world = transformedPoint(part.matrix, positions, vertex);
      const screen = project(world);
      if (!screen) {
        continue;
      }
      const distance = Math.hypot(screen.x - pointer.x, screen.y - pointer.y);
      const depth = screen.depth ?? 0;
      if (distance <= radiusPixels && (!best || isBetterCandidate(distance, depth, best))) {
        best = { point: world, distance, depth };
      }
    }
  }
  return best;
}

function edgePairsFromGeometry(geometry) {
  if (geometry.edgeVertices?.length >= 2) {
    const count = Math.floor(geometry.edgeVertices.length / 2);
    return {
      count,
      endpoints: index => [geometry.edgeVertices[index * 2], geometry.edgeVertices[index * 2 + 1]],
    };
  }
  const indices = geometry.indices;
  if (indices?.length >= 3) {
    const count = Math.floor(indices.length / 3) * 3;
    return {
      count,
      endpoints: index => {
        const triBase = Math.floor(index / 3) * 3;
        const corner = index % 3;
        return [indices[triBase + corner], indices[triBase + ((corner + 1) % 3)]];
      },
    };
  }
  const vertexCount = Math.floor(geometry.positions.length / 3);
  const count = Math.floor(vertexCount / 3) * 3;
  return {
    count,
    endpoints: index => {
      const triBase = Math.floor(index / 3) * 3;
      const corner = index % 3;
      return [triBase + corner, triBase + ((corner + 1) % 3)];
    },
  };
}

/**
 * Nearest world point along an edge of `parts` within `radiusPixels` of `pointer` on screen, or null.
 * Samples up to `maxParts` parts ranked by projected centre and up to `maxEdges` total edges evenly across them.
 */
export function findEdgePointUnderPointer({
  parts,
  project,
  pointer,
  radiusPixels = VERTEX_SNAP_RADIUS_PIXELS,
  maxEdges = VERTEX_SNAP_MAX_VERTICES,
  maxParts = VERTEX_SNAP_MAX_PARTS,
  maxRankedParts = VERTEX_SNAP_MAX_RANKED_PARTS,
}) {
  const usable = usableParts(parts);
  const ranked = evenIndices(usable.length, maxRankedParts)
    .map(index => usable[index])
    .map(part => {
      const screen = project(partCentre(part));
      return { part, distance: screen ? Math.hypot(screen.x - pointer.x, screen.y - pointer.y) : Infinity };
    })
    .filter(entry => Number.isFinite(entry.distance))
    .sort((first, second) => first.distance - second.distance)
    .slice(0, maxParts);
  const edgesPerPart = Math.max(1, Math.floor(maxEdges / Math.max(1, ranked.length)));
  let best = null;
  for (const { part } of ranked) {
    const positions = part.geometry.positions;
    const { count, endpoints } = edgePairsFromGeometry(part.geometry);
    for (const edgeIndex of evenIndices(count, edgesPerPart)) {
      const [firstVertex, secondVertex] = endpoints(edgeIndex);
      const startWorld = transformedPoint(part.matrix, positions, firstVertex);
      const endWorld = transformedPoint(part.matrix, positions, secondVertex);
      const startScreen = project(startWorld);
      const endScreen = project(endWorld);
      if (!startScreen || !endScreen) continue;
      const segmentX = endScreen.x - startScreen.x;
      const segmentY = endScreen.y - startScreen.y;
      const lengthSquared = segmentX * segmentX + segmentY * segmentY;
      const factor = lengthSquared > 1e-6
        ? Math.max(0, Math.min(1, ((pointer.x - startScreen.x) * segmentX + (pointer.y - startScreen.y) * segmentY) / lengthSquared))
        : 0;
      const closestX = startScreen.x + segmentX * factor;
      const closestY = startScreen.y + segmentY * factor;
      const distance = Math.hypot(pointer.x - closestX, pointer.y - closestY);
      const depth = (startScreen.depth ?? 0) + ((endScreen.depth ?? 0) - (startScreen.depth ?? 0)) * factor;
      if (distance <= radiusPixels && (!best || isBetterCandidate(distance, depth, best))) {
        best = {
          point: [
            startWorld[0] + (endWorld[0] - startWorld[0]) * factor,
            startWorld[1] + (endWorld[1] - startWorld[1]) * factor,
            startWorld[2] + (endWorld[2] - startWorld[2]) * factor,
          ],
          distance,
          depth,
        };
      }
    }
  }
  return best;
}

/** Up to `limit` world points of `parts`' vertices, taken evenly: the moved object's own candidates for the one that lands. */
export function sampleVertices(parts, limit = OWN_VERTEX_LIMIT) {
  const usable = usableParts(parts);
  const chosenParts = evenIndices(usable.length, limit).map(index => usable[index]);
  const verticesPerPart = Math.max(1, Math.floor(limit / Math.max(1, chosenParts.length)));
  const points = [];
  for (const part of chosenParts) {
    for (const vertex of evenIndices(part.geometry.positions.length / 3, verticesPerPart)) {
      points.push(transformedPoint(part.matrix, part.geometry.positions, vertex));
    }
  }
  return points;
}

/**
 * The move that puts the moved object's vertex nearest `target` onto it. `ownPoints` are the object's vertices where the
 * drag began and `offset` is the free move so far; the result is the whole move from the start, or null without vertices.
 */
export function moveToLandVertex(ownPoints, offset, target) {
  let bestPoint = null;
  let bestDistance = Infinity;
  for (const point of ownPoints) {
    const distance = Math.hypot(point[0] + offset[0] - target[0], point[1] + offset[1] - target[1], point[2] + offset[2] - target[2]);
    if (distance < bestDistance) {
      bestDistance = distance;
      bestPoint = point;
    }
  }
  return bestPoint ? [target[0] - bestPoint[0], target[1] - bestPoint[1], target[2] - bestPoint[2]] : null;
}

/**
 * Builds world-space moved vertex candidates and synthetic parts for the unmoved vertices and unmoved faces of an edited mesh,
 * so edit-mode Vertex and Face snapping can snap onto the rest of the mesh without snapping a moved element onto itself.
 */
export function buildEditSnapSources({ mesh, positions, basePositions = null, movedVertices, seedVertices, matrix, ownLimit = OWN_VERTEX_LIMIT }) {
  const movedSlotByVertex = new Map();
  movedVertices.forEach((vertex, slot) => {
    movedSlotByVertex.set(vertex, slot);
  });
  const seeds = [...new Set(seedVertices)];
  const ownPoints = evenIndices(seeds.length, ownLimit).map(index => {
    const vertex = seeds[index];
    const movedSlot = basePositions ? movedSlotByVertex.get(vertex) : undefined;
    const source = movedSlot === undefined ? positions : basePositions;
    const slot = movedSlot === undefined ? vertex : movedSlot;
    return transformedPoint(matrix, source, slot);
  });
  const unmovedCoords = [];
  for (let vertex = 0; vertex < mesh.vertexCount; vertex += 1) {
    if (!movedSlotByVertex.has(vertex)) {
      const offset = vertex * 3;
      unmovedCoords.push(positions[offset], positions[offset + 1], positions[offset + 2]);
    }
  }
  const unmovedVertexPart = unmovedCoords.length >= 3 ? { matrix, geometry: { positions: Float32Array.from(unmovedCoords) } } : null;
  const unmovedIndices = [];
  for (let face = 0; face < mesh.faceCount; face += 1) {
    const first = mesh.faceOffsets[face];
    const end = mesh.faceOffsets[face + 1];
    if (end - first < 3) {
      continue;
    }
    let touchesMoved = false;
    for (let corner = first; corner < end; corner += 1) {
      if (movedSlotByVertex.has(mesh.cornerVertices[corner])) {
        touchesMoved = true;
        break;
      }
    }
    if (touchesMoved) {
      continue;
    }
    const anchor = mesh.cornerVertices[first];
    for (let corner = first + 1; corner + 1 < end; corner += 1) {
      unmovedIndices.push(anchor, mesh.cornerVertices[corner], mesh.cornerVertices[corner + 1]);
    }
  }
  const unmovedEdgePairs = [];
  for (let edge = 0; edge < mesh.edgeCount; edge += 1) {
    const first = mesh.edgeVertices[edge * 2];
    const second = mesh.edgeVertices[edge * 2 + 1];
    if (!movedSlotByVertex.has(first) && !movedSlotByVertex.has(second)) {
      unmovedEdgePairs.push(first, second);
    }
  }
  const sharedPositions = Float32Array.from(positions);
  const unmovedEdgePart = unmovedEdgePairs.length >= 2
    ? { matrix, geometry: { positions: sharedPositions, edgeVertices: Uint32Array.from(unmovedEdgePairs) } }
    : null;
  const unmovedFacePart = unmovedIndices.length >= 3
    ? { matrix, geometry: { positions: sharedPositions, indices: Uint32Array.from(unmovedIndices) } }
    : null;
  return { ownPoints, unmovedVertexPart, unmovedEdgePart, unmovedFacePart };
}

/** Raycasts `parts` for surface snapping, reusing a cached query on `queryCache` while `cacheKey` stays the same. */
export function raycastSnapSurface({ parts, ray, queryCache = null, cacheKey = null }) {
  if (!parts || parts.length === 0) {
    return null;
  }
  if (!queryCache) {
    const query = createSceneQuery(parts);
    try {
      return query.raycast(ray);
    } finally {
      query.dispose();
    }
  }
  if (queryCache.snapQuery && queryCache.snapQueryKey !== cacheKey) {
    queryCache.snapQuery.dispose();
    queryCache.snapQuery = null;
  }
  if (!queryCache.snapQuery) {
    queryCache.snapQuery = createSceneQuery(parts);
    queryCache.snapQueryKey = cacheKey;
  }
  return queryCache.snapQuery.raycast(ray);
}

/** Resolves a Vertex, Edge or Face snap delta and optional marker for a move, or `{ delta: null, marker: null }`. */
export function resolvePointerSnapDelta({ target, pointer, ray, freeWorldDelta, basePivot, ownPoints, candidateParts, projectPoint, queryCache, cacheKey }) {
  if (target === 'vertex') {
    const found = findVertexUnderPointer({
      parts: candidateParts,
      pointer,
      project: worldPoint => {
        const projected = projectPoint(worldPoint);
        return projected.visible ? projected : null;
      },
    });
    return {
      delta: found ? moveToLandVertex(ownPoints, freeWorldDelta, found.point) : null,
      marker: found ? found.point : null,
    };
  }
  if (CENTRE_POINT_KINDS.includes(target)) {
    const found = findCentreUnderPointer({
      kind: target,
      parts: candidateParts,
      queryCache,
      pointer,
      project: worldPoint => {
        const projected = projectPoint(worldPoint);
        return projected.visible ? projected : null;
      },
    });
    return {
      delta: found ? moveToLandVertex(ownPoints, freeWorldDelta, found.point) : null,
      marker: found ? found.point : null,
    };
  }
  if (target === 'edge') {
    const found = findEdgePointUnderPointer({
      parts: candidateParts,
      pointer,
      project: worldPoint => {
        const projected = projectPoint(worldPoint);
        return projected.visible ? projected : null;
      },
    });
    return {
      delta: found ? moveToLandVertex(ownPoints, freeWorldDelta, found.point) : null,
      marker: found ? found.point : null,
    };
  }
  const hit = raycastSnapSurface({ parts: candidateParts, ray, queryCache, cacheKey });
  return {
    delta: hit ? [hit.point[0] - basePivot[0], hit.point[1] - basePivot[1], hit.point[2] - basePivot[2]] : null,
    marker: null,
  };
}

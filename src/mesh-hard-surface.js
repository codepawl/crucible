import { createMeshData } from './mesh-data.js';
import { splitPolygon } from './mesh-bisect.js';
import { checkPickedVertices } from './mesh-merge.js';
import { faceNormals, vertexNormals } from './mesh-normals.js';
import { buildPolygonMesh, facePolygons } from './mesh-polygons.js';
import { MAX_CREASE_SHARPNESS } from './mesh-subdivide.js';
import { UnionFind } from './mesh-topology.js';
import { requireFiniteInRange } from './modeling-limits.js';

const POSITION_EPSILON = 1e-9;

function vertexPosition(mesh, vertex) {
  const base = vertex * 3;
  return [mesh.positions[base], mesh.positions[base + 1], mesh.positions[base + 2]];
}

function subtractVector(first, second) {
  return [first[0] - second[0], first[1] - second[1], first[2] - second[2]];
}

function addVector(first, second) {
  return [first[0] + second[0], first[1] + second[1], first[2] + second[2]];
}

function scaleVector(vector, factor) {
  return [vector[0] * factor, vector[1] * factor, vector[2] * factor];
}

function dotVector(first, second) {
  return first[0] * second[0] + first[1] * second[1] + first[2] * second[2];
}

function crossVector(first, second) {
  return [
    first[1] * second[2] - first[2] * second[1],
    first[2] * second[0] - first[0] * second[2],
    first[0] * second[1] - first[1] * second[0],
  ];
}

function normalizeVector(vector) {
  const length = Math.hypot(vector[0], vector[1], vector[2]);
  if (length <= 1e-12) return null;
  return [vector[0] / length, vector[1] / length, vector[2] / length];
}

function rotateAboutAxis(point, center, unitAxis, radians) {
  const offset = subtractVector(point, center);
  const cosine = Math.cos(radians);
  const sine = Math.sin(radians);
  const crossed = crossVector(unitAxis, offset);
  const projected = dotVector(unitAxis, offset);
  const rotated = addVector(
    addVector(scaleVector(offset, cosine), scaleVector(crossed, sine)),
    scaleVector(unitAxis, projected * (1 - cosine)),
  );
  return addVector(center, rotated);
}

function cloneAttributeColumn(existingColumn, count, Constructor, value) {
  const data = existingColumn ? new Constructor(existingColumn.data) : new Constructor(count);
  return { data, size: 1, value };
}

/**
 * Write persistent edge attributes (`seam`, `sharp`, `crease`, `bevelWeight`) onto selected edges.
 * Keeps existing edge columns intact for unselected edges and updates `smooth` when `sharp` changes if `smooth` exists.
 */
export function markEdges(mesh, edgeMask, { seam, sharp, crease, bevelWeight } = {}) {
  if (seam === undefined && sharp === undefined && crease === undefined && bevelWeight === undefined) {
    throw new TypeError('markEdges: provide at least one of seam, sharp, crease, or bevelWeight.');
  }
  if (seam !== undefined && typeof seam !== 'boolean') {
    throw new TypeError('markEdges: seam must be true or false.');
  }
  if (sharp !== undefined && typeof sharp !== 'boolean') {
    throw new TypeError('markEdges: sharp must be true or false.');
  }
  if (crease !== undefined) {
    requireFiniteInRange('markEdges', 'crease', crease, 0, MAX_CREASE_SHARPNESS);
  }
  if (bevelWeight !== undefined) {
    requireFiniteInRange('markEdges', 'bevelWeight', bevelWeight, 0, 1);
  }

  let markedEdges = 0;
  for (let edge = 0; edge < mesh.edgeCount; edge++) {
    if (edgeMask[edge]) markedEdges++;
  }
  if (markedEdges === 0) {
    throw new RangeError('The edge rule selects no edges. Check tags with mesh_inspect or pick a broader rule.');
  }

  const nextEdgeAttributes = { ...mesh.attributes.edge };
  const seamColumn = seam === undefined ? null : cloneAttributeColumn(nextEdgeAttributes.seam, mesh.edgeCount, Uint8Array, seam ? 1 : 0);
  const sharpColumn = sharp === undefined ? null : cloneAttributeColumn(nextEdgeAttributes.sharp, mesh.edgeCount, Uint8Array, sharp ? 1 : 0);
  const smoothColumn = (sharp !== undefined && nextEdgeAttributes.smooth)
    ? cloneAttributeColumn(nextEdgeAttributes.smooth, mesh.edgeCount, Uint8Array, sharp ? 0 : 1)
    : null;
  const creaseColumn = crease === undefined ? null : cloneAttributeColumn(nextEdgeAttributes.crease, mesh.edgeCount, Float32Array, crease);
  const weightColumn = bevelWeight === undefined ? null : cloneAttributeColumn(nextEdgeAttributes.bevel_weight, mesh.edgeCount, Float32Array, bevelWeight);

  for (let edge = 0; edge < mesh.edgeCount; edge++) {
    if (!edgeMask[edge]) continue;
    if (seamColumn) seamColumn.data[edge] = seamColumn.value;
    if (sharpColumn) sharpColumn.data[edge] = sharpColumn.value;
    if (smoothColumn) smoothColumn.data[edge] = smoothColumn.value;
    if (creaseColumn) creaseColumn.data[edge] = creaseColumn.value;
    if (weightColumn) weightColumn.data[edge] = weightColumn.value;
  }

  if (seamColumn) nextEdgeAttributes.seam = { data: seamColumn.data, size: 1 };
  if (sharpColumn) nextEdgeAttributes.sharp = { data: sharpColumn.data, size: 1 };
  if (smoothColumn) nextEdgeAttributes.smooth = { data: smoothColumn.data, size: 1 };
  if (creaseColumn) nextEdgeAttributes.crease = { data: creaseColumn.data, size: 1 };
  if (weightColumn) nextEdgeAttributes.bevel_weight = { data: weightColumn.data, size: 1 };

  const updated = createMeshData({
    positions: mesh.positions,
    faceOffsets: mesh.faceOffsets,
    cornerVertices: mesh.cornerVertices,
    edgeVertices: mesh.edgeVertices,
    cornerEdges: mesh.cornerEdges,
    attributes: {
      ...mesh.attributes,
      edge: nextEdgeAttributes,
    },
  });
  return { mesh: updated, markedEdges };
}

function buildIncidentEdgeList(mesh) {
  const incident = Array.from({ length: mesh.vertexCount }, () => []);
  for (let edge = 0; edge < mesh.edgeCount; edge++) {
    const first = mesh.edgeVertices[edge * 2];
    const second = mesh.edgeVertices[edge * 2 + 1];
    const delta = subtractVector(vertexPosition(mesh, second), vertexPosition(mesh, first));
    const length = Math.hypot(delta[0], delta[1], delta[2]);
    const direction = length > POSITION_EPSILON ? scaleVector(delta, 1 / length) : [0, 0, 0];
    incident[first].push({ edge, other: second, length, direction });
    incident[second].push({ edge, other: first, length, direction: scaleVector(direction, -1) });
  }
  return incident;
}

/**
 * Slide selected edges or vertices along adjacent rail edges (`factor` in -1..1 when `clamp: true`).
 * Preserves face topology, tags, and attributes; returns `{ mesh, movedVertices }`.
 */
export function slideElements(mesh, { edgeMask, vertexMask, factor, clamp = true, even = false, flipped = false } = {}) {
  if (Boolean(edgeMask) === Boolean(vertexMask)) {
    throw new TypeError('slideElements: pass exactly one of edgeMask or vertexMask.');
  }
  if (typeof clamp !== 'boolean' || typeof even !== 'boolean' || typeof flipped !== 'boolean') {
    throw new TypeError('slideElements: clamp, even, and flipped must be booleans.');
  }
  const bound = clamp ? 1 : 10;
  requireFiniteInRange('slideElements', 'factor', factor, -bound, bound);

  const incident = buildIncidentEdgeList(mesh);
  const normals = vertexNormals(mesh);
  const slideTarget = new Map();
  let minimumRailLength = Infinity;

  if (edgeMask) {
    const selectedVertices = new Set();
    for (let edge = 0; edge < mesh.edgeCount; edge++) {
      if (!edgeMask[edge]) continue;
      selectedVertices.add(mesh.edgeVertices[edge * 2]);
      selectedVertices.add(mesh.edgeVertices[edge * 2 + 1]);
    }
    if (selectedVertices.size === 0) {
      throw new RangeError('The edge rule selects no edges to slide.');
    }
    for (const vertex of selectedVertices) {
      const rails = incident[vertex].filter(entry => !edgeMask[entry.edge] && entry.length > POSITION_EPSILON);
      if (rails.length === 0) continue;
      const selectedDirs = incident[vertex].filter(entry => edgeMask[entry.edge] && entry.length > POSITION_EPSILON);
      let tangent = [0, 0, 0];
      for (let index = 0; index < selectedDirs.length; index++) {
        const direction = selectedDirs[index].direction;
        if (index === 0 || dotVector(tangent, direction) >= 0) {
          tangent = addVector(tangent, direction);
        } else {
          tangent = subtractVector(tangent, direction);
        }
      }
      const vertexNormal = normalizeVector([
        normals[vertex * 3],
        normals[vertex * 3 + 1],
        normals[vertex * 3 + 2],
      ]) ?? [0, 1, 0];
      const unitTangent = normalizeVector(tangent);
      const sideReference = unitTangent
        ? (normalizeVector(crossVector(unitTangent, vertexNormal)) ?? rails[0].direction)
        : rails[0].direction;

      const positiveRails = [];
      const negativeRails = [];
      for (const rail of rails) {
        if (dotVector(rail.direction, sideReference) >= 0) {
          positiveRails.push(rail);
        } else {
          negativeRails.push(rail);
        }
      }
      const wantPositive = factor >= 0;
      const sideA = flipped ? negativeRails : positiveRails;
      const sideB = flipped ? positiveRails : negativeRails;
      const candidates = wantPositive ? sideA : sideB;
      const chosen = candidates[0] ?? (wantPositive ? sideB[0] : sideA[0]);
      if (!chosen) continue;
      if (chosen.length < minimumRailLength) minimumRailLength = chosen.length;
      slideTarget.set(vertex, chosen);
    }
  } else {
    let selectedCount = 0;
    for (let vertex = 0; vertex < mesh.vertexCount; vertex++) {
      if (!vertexMask[vertex]) continue;
      selectedCount++;
      const rails = incident[vertex].filter(entry => entry.length > POSITION_EPSILON);
      if (rails.length === 0) continue;
      const referenceAxis = rails[0].direction;
      const opposing = rails.slice(1).find(entry => dotVector(entry.direction, referenceAxis) < -0.25);
      const chosen = factor < 0 && opposing ? opposing : rails[0];
      const signScale = factor < 0 && opposing ? -1 : 1;
      if (chosen.length < minimumRailLength) minimumRailLength = chosen.length;
      slideTarget.set(vertex, { ...chosen, signScale });
    }
    if (selectedCount === 0) {
      throw new RangeError('The vertex rule selects no vertices to slide.');
    }
  }

  const nextPositions = new Float32Array(mesh.positions);
  let movedVertices = 0;
  for (const [vertex, rail] of slideTarget.entries()) {
    const signedFactor = rail.signScale !== undefined ? factor * rail.signScale : Math.abs(factor);
    const effectiveFactor = edgeMask ? Math.abs(factor) : signedFactor;
    const distance = even
      ? Math.sign(effectiveFactor) * Math.min(clamp ? rail.length : Infinity, Math.abs(effectiveFactor) * minimumRailLength)
      : effectiveFactor * rail.length;
    const clampedDistance = clamp ? Math.min(rail.length, Math.max(-rail.length, distance)) : distance;
    const base = vertex * 3;
    nextPositions[base] += rail.direction[0] * clampedDistance;
    nextPositions[base + 1] += rail.direction[1] * clampedDistance;
    nextPositions[base + 2] += rail.direction[2] * clampedDistance;
    movedVertices++;
  }

  const moved = createMeshData({
    positions: nextPositions,
    faceOffsets: mesh.faceOffsets,
    cornerVertices: mesh.cornerVertices,
    edgeVertices: mesh.edgeVertices,
    cornerEdges: mesh.cornerEdges,
    attributes: mesh.attributes,
  });
  return { mesh: moved, movedVertices };
}

function faceCentroid(mesh, face) {
  const start = mesh.faceOffsets[face];
  const end = mesh.faceOffsets[face + 1];
  const count = end - start;
  const sum = [0, 0, 0];
  for (let corner = start; corner < end; corner++) {
    const point = vertexPosition(mesh, mesh.cornerVertices[corner]);
    sum[0] += point[0] / count;
    sum[1] += point[1] / count;
    sum[2] += point[2] / count;
  }
  return sum;
}

function ripEdgeGroups(mesh, edgeMask, polygons, offset) {
  const cornersByEdge = Array.from({ length: mesh.edgeCount }, () => []);
  const edgeFaceList = Array.from({ length: mesh.edgeCount }, () => []);
  for (let face = 0; face < mesh.faceCount; face++) {
    const start = mesh.faceOffsets[face];
    const end = mesh.faceOffsets[face + 1];
    for (let corner = start; corner < end; corner++) {
      const edge = mesh.cornerEdges[corner];
      cornersByEdge[edge].push({ face, from: corner, to: corner + 1 === end ? start : corner + 1 });
      edgeFaceList[edge].push(face);
    }
  }

  let interiorRips = 0;
  const groups = new UnionFind(mesh.cornerCount);
  for (let edge = 0; edge < mesh.edgeCount; edge++) {
    if (!edgeMask[edge]) {
      const corners = cornersByEdge[edge];
      if (corners.length >= 2) {
        const first = corners[0];
        for (const other of corners.slice(1)) {
          const sameDirection = mesh.cornerVertices[first.from] === mesh.cornerVertices[other.from];
          groups.union(first.from, sameDirection ? other.from : other.to);
          groups.union(first.to, sameDirection ? other.to : other.from);
        }
      }
    } else if (edgeFaceList[edge].length > 1) {
      interiorRips++;
    }
  }
  if (interiorRips === 0) {
    throw new RangeError('The edge rule selects no interior edge with two faces to rip.');
  }

  const cornerGroupsByVertex = new Map();
  for (let face = 0; face < polygons.length; face++) {
    for (const corner of polygons[face].sourceCorners) {
      const vertex = mesh.cornerVertices[corner];
      const group = groups.find(corner);
      if (!cornerGroupsByVertex.has(vertex)) cornerGroupsByVertex.set(vertex, new Map());
      const vertexGroups = cornerGroupsByVertex.get(vertex);
      if (!vertexGroups.has(group)) vertexGroups.set(group, []);
      vertexGroups.get(group).push(face);
    }
  }

  const offsetLength = Math.hypot(offset[0], offset[1], offset[2]);
  const detachedGroupOfCorner = new Map();
  const extraPositions = [];
  const extraSources = [];
  const tornTwins = new Map();

  for (const [vertex, vertexGroups] of cornerGroupsByVertex.entries()) {
    if (vertexGroups.size <= 1) continue;
    const basePosition = vertexPosition(mesh, vertex);
    const orderedGroups = [...vertexGroups.entries()].map(([groupId, faces]) => {
      let alignment = 0;
      if (offsetLength > POSITION_EPSILON) {
        for (const face of faces) {
          alignment += dotVector(subtractVector(faceCentroid(mesh, face), basePosition), offset);
        }
      }
      return { groupId, alignment };
    });
    orderedGroups.sort((first, second) => first.alignment - second.alignment);
    const keepGroup = orderedGroups[0].groupId;
    const twins = [];
    for (let index = 1; index < orderedGroups.length; index++) {
      extraPositions.push(addVector(basePosition, offset));
      extraSources.push(vertex);
      const created = mesh.vertexCount + extraPositions.length - 1;
      detachedGroupOfCorner.set(orderedGroups[index].groupId, created);
      twins.push(created);
    }
    tornTwins.set(vertex, twins[0]);
    void keepGroup;
  }

  for (const polygon of polygons) {
    polygon.vertices = polygon.sourceCorners.map(corner => {
      const detached = detachedGroupOfCorner.get(groups.find(corner));
      return detached ?? mesh.cornerVertices[corner];
    });
  }
  return { extraPositions, extraSources, tornTwins, polygons };
}

function ripVertexGroups(mesh, vertexMask, polygons, offset) {
  const facesOfVertex = Array.from({ length: mesh.vertexCount }, () => []);
  for (let face = 0; face < mesh.faceCount; face++) {
    for (let corner = mesh.faceOffsets[face]; corner < mesh.faceOffsets[face + 1]; corner++) {
      facesOfVertex[mesh.cornerVertices[corner]].push(face);
    }
  }

  const extraPositions = [];
  const extraSources = [];
  const tornTwins = new Map();
  const offsetLength = Math.hypot(offset[0], offset[1], offset[2]);
  let selectedCount = 0;
  let rippedCount = 0;

  for (let vertex = 0; vertex < mesh.vertexCount; vertex++) {
    if (!vertexMask[vertex]) continue;
    selectedCount++;
    const faces = facesOfVertex[vertex];
    if (faces.length < 2) continue;
    const basePosition = vertexPosition(mesh, vertex);
    const sortedFaces = [...faces].sort((first, second) => {
      if (offsetLength <= POSITION_EPSILON) return first - second;
      const firstScore = dotVector(subtractVector(faceCentroid(mesh, first), basePosition), offset);
      const secondScore = dotVector(subtractVector(faceCentroid(mesh, second), basePosition), offset);
      return firstScore - secondScore;
    });
    const splitAt = Math.ceil(sortedFaces.length / 2);
    const detachedFaces = new Set(sortedFaces.slice(splitAt));
    extraPositions.push(addVector(basePosition, offset));
    extraSources.push(vertex);
    const created = mesh.vertexCount + extraPositions.length - 1;
    tornTwins.set(vertex, created);
    rippedCount++;
    for (const face of detachedFaces) {
      const polygon = polygons[face];
      const slot = polygon.vertices.indexOf(vertex);
      if (slot >= 0) polygon.vertices[slot] = created;
    }
  }

  if (selectedCount === 0) {
    throw new RangeError('The vertex rule selects no vertices to rip.');
  }
  if (rippedCount === 0) {
    throw new RangeError('Selected vertices touch fewer than two faces and cannot be ripped.');
  }
  return { extraPositions, extraSources, tornTwins, polygons };
}

/**
 * Tear open selected edges or vertices and shift the detached side by `offset`.
 * When `fill: true` and `offset` is nonzero, bridges the gap with faces tagged `<name>.fill`.
 */
export function ripElements(mesh, { edgeMask, vertexMask, offset = [0, 0, 0], fill = false, name = 'rip' } = {}) {
  if (Boolean(edgeMask) === Boolean(vertexMask)) {
    throw new TypeError('ripElements: pass exactly one of edgeMask or vertexMask.');
  }
  if (!Array.isArray(offset) || offset.length !== 3 || !offset.every(Number.isFinite)) {
    throw new TypeError('ripElements: offset must be [x, y, z].');
  }
  if (typeof fill !== 'boolean') {
    throw new TypeError('ripElements: fill must be true or false.');
  }

  const basePolygons = facePolygons(mesh);
  const { extraPositions, extraSources, tornTwins, polygons } = edgeMask
    ? ripEdgeGroups(mesh, edgeMask, basePolygons, offset)
    : ripVertexGroups(mesh, vertexMask, basePolygons, offset);

  let addedFaces = 0;
  if (fill && Math.hypot(offset[0], offset[1], offset[2]) > POSITION_EPSILON) {
    const fillTag = `${name}.fill`;
    const emittedPairs = new Set();
    for (let edge = 0; edge < mesh.edgeCount; edge++) {
      if (edgeMask && !edgeMask[edge]) continue;
      const first = mesh.edgeVertices[edge * 2];
      const second = mesh.edgeVertices[edge * 2 + 1];
      const twinFirst = tornTwins.get(first);
      const twinSecond = tornTwins.get(second);
      if (twinFirst === undefined && twinSecond === undefined) continue;
      const destFirst = twinFirst ?? first;
      const destSecond = twinSecond ?? second;
      const pairKey = `${Math.min(first, second)}:${Math.max(first, second)}`;
      if (emittedPairs.has(pairKey)) continue;
      emittedPairs.add(pairKey);

      const bridgeVertices = destFirst === first
        ? [first, second, destSecond]
        : destSecond === second
          ? [first, second, destFirst]
          : [second, first, destFirst, destSecond];
      polygons.push({
        vertices: bridgeVertices,
        sourceFace: 0,
        sourceCorners: bridgeVertices.map(() => -1),
        sourceEdges: bridgeVertices.map(() => -1),
        keepTags: false,
        tags: [fillTag],
      });
      addedFaces++;
    }
  }

  return {
    mesh: buildPolygonMesh(mesh, polygons, extraPositions, extraSources),
    rippedVertices: extraPositions.length,
    addedFaces,
  };
}

/**
 * Revolve selected faces or edges around `(center, axis)` over `angle` degrees in `steps` increments.
 * Supports `dupli: true` (duplicate copies) and `autoMerge: true` (welds 360-degree full revolutions cleanly).
 */
export function spinGeometry(mesh, {
  faceMask,
  edgeMask,
  center = [0, 0, 0],
  axis = [0, 1, 0],
  angle = 360,
  steps = 12,
  dupli = false,
  autoMerge = true,
  name = 'spin',
  maxVertices = 250_000,
  maxFaces = 250_000,
} = {}) {
  if (Boolean(faceMask) === Boolean(edgeMask)) {
    throw new TypeError('spinGeometry: pass exactly one of faceMask or edgeMask.');
  }
  if (!Array.isArray(center) || center.length !== 3 || !center.every(Number.isFinite)) {
    throw new TypeError('spinGeometry: center must be [x, y, z].');
  }
  const unitAxis = normalizeVector(axis);
  if (!unitAxis) {
    throw new RangeError('spinGeometry: axis cannot be zero.');
  }
  requireFiniteInRange('spinGeometry', 'angle', angle, -3600, 3600);
  if (Math.abs(angle) <= 1e-9) {
    throw new RangeError('spinGeometry: angle must be non-zero.');
  }
  requireFiniteInRange('spinGeometry', 'steps', steps, 1, 256, true);
  if (typeof dupli !== 'boolean' || typeof autoMerge !== 'boolean') {
    throw new TypeError('spinGeometry: dupli and autoMerge must be booleans.');
  }

  const basePolygons = facePolygons(mesh);
  const extraPositions = [];
  const extraSources = [];
  const output = [];
  const spinTag = `${name}.spin`;
  const capTag = `${name}.cap`;
  const totalRadians = (angle * Math.PI) / 180;
  const fullTurn = Math.abs(Math.abs(angle) - 360) <= 1e-3;
  const closeFullTurn = fullTurn && autoMerge;

  const ensureBudget = (estimatedVertices, estimatedFaces) => {
    if (estimatedVertices > maxVertices || estimatedFaces > maxFaces) {
      throw new RangeError(`spinGeometry would make ${estimatedVertices} vertices and ${estimatedFaces} faces, over the limit of ${maxVertices} vertices or ${maxFaces} faces.`);
    }
  };

  if (edgeMask) {
    const selectedEdges = [];
    const selectedVertSet = new Set();
    for (let edge = 0; edge < mesh.edgeCount; edge++) {
      if (!edgeMask[edge]) continue;
      selectedEdges.push(edge);
      selectedVertSet.add(mesh.edgeVertices[edge * 2]);
      selectedVertSet.add(mesh.edgeVertices[edge * 2 + 1]);
    }
    if (selectedEdges.length === 0) {
      throw new RangeError('The edge rule selects no edges to spin.');
    }
    const ringCount = closeFullTurn ? steps : steps + 1;
    ensureBudget(mesh.vertexCount + selectedVertSet.size * (ringCount - 1), mesh.faceCount + selectedEdges.length * steps);

    output.push(...basePolygons);
    const rings = [new Map()];
    for (const vertex of selectedVertSet) rings[0].set(vertex, vertex);
    for (let step = 1; step < ringCount; step++) {
      const radians = (totalRadians * step) / steps;
      const ring = new Map();
      for (const vertex of selectedVertSet) {
        extraPositions.push(rotateAboutAxis(vertexPosition(mesh, vertex), center, unitAxis, radians));
        extraSources.push(vertex);
        ring.set(vertex, mesh.vertexCount + extraPositions.length - 1);
      }
      rings.push(ring);
    }

    let addedFaces = 0;
    for (let step = 0; step < steps; step++) {
      const firstRing = rings[step];
      const secondRing = rings[(step + 1) % rings.length];
      for (const edge of selectedEdges) {
        const first = mesh.edgeVertices[edge * 2];
        const second = mesh.edgeVertices[edge * 2 + 1];
        const startFirst = firstRing.get(first);
        const startSecond = firstRing.get(second);
        const endSecond = secondRing.get(second);
        const endFirst = secondRing.get(first);
        const vertices = angle < 0 ? [startSecond, startFirst, endFirst, endSecond] : [startFirst, startSecond, endSecond, endFirst];
        output.push({
          vertices,
          sourceFace: 0,
          sourceCorners: vertices.map(() => -1),
          sourceEdges: vertices.map(() => -1),
          keepTags: false,
          tags: [spinTag],
        });
        addedFaces++;
      }
    }
    return {
      mesh: buildPolygonMesh(mesh, output, extraPositions, extraSources),
      steps,
      addedFaces,
    };
  }

  const selectedFaces = [];
  const unselectedFaces = [];
  for (let face = 0; face < mesh.faceCount; face++) {
    if (faceMask[face]) selectedFaces.push(face);
    else unselectedFaces.push(face);
  }
  if (selectedFaces.length === 0) {
    throw new RangeError('No faces match the spin selection rule.');
  }

  const selectedVerts = new Set();
  for (const face of selectedFaces) {
    for (const vertex of basePolygons[face].vertices) selectedVerts.add(vertex);
  }

  if (dupli) {
    ensureBudget(mesh.vertexCount + selectedVerts.size * steps, mesh.faceCount + selectedFaces.length * steps);
    output.push(...basePolygons);
    let addedFaces = 0;
    for (let step = 1; step <= steps; step++) {
      const radians = (totalRadians * step) / steps;
      const remap = new Map();
      for (const vertex of selectedVerts) {
        extraPositions.push(rotateAboutAxis(vertexPosition(mesh, vertex), center, unitAxis, radians));
        extraSources.push(vertex);
        remap.set(vertex, mesh.vertexCount + extraPositions.length - 1);
      }
      for (const face of selectedFaces) {
        const source = basePolygons[face];
        output.push({
          vertices: source.vertices.map(vertex => remap.get(vertex)),
          sourceFace: source.sourceFace,
          sourceCorners: [...source.sourceCorners],
          sourceEdges: source.sourceEdges.map(() => -1),
          keepTags: false,
          tags: [spinTag],
        });
        addedFaces++;
      }
    }
    return {
      mesh: buildPolygonMesh(mesh, output, extraPositions, extraSources),
      steps,
      addedFaces,
    };
  }

  // Swept region spin: bridge the boundary half-edges of the selected face region across `steps`.
  const directedSelectedEdges = new Set();
  const boundaryHalfEdges = [];
  for (const face of selectedFaces) {
    const verts = basePolygons[face].vertices;
    for (let index = 0; index < verts.length; index++) {
      const startVertex = verts[index];
      const endVertex = verts[(index + 1) % verts.length];
      directedSelectedEdges.add(`${startVertex},${endVertex}`);
    }
  }
  for (const face of selectedFaces) {
    const polygon = basePolygons[face];
    const verts = polygon.vertices;
    for (let index = 0; index < verts.length; index++) {
      const startVertex = verts[index];
      const endVertex = verts[(index + 1) % verts.length];
      if (!directedSelectedEdges.has(`${endVertex},${startVertex}`)) {
        boundaryHalfEdges.push({ start: startVertex, end: endVertex, sourceFace: polygon.sourceFace, corner: polygon.sourceCorners[index] });
      }
    }
  }

  const boundaryVerts = new Set();
  for (const halfEdge of boundaryHalfEdges) {
    boundaryVerts.add(halfEdge.start);
    boundaryVerts.add(halfEdge.end);
  }
  const interiorSelectedVerts = [...selectedVerts].filter(vertex => !boundaryVerts.has(vertex));
  const mergeLoop = closeFullTurn && unselectedFaces.length === 0;
  const ringCount = mergeLoop ? steps : steps + 1;

  ensureBudget(
    mesh.vertexCount + boundaryVerts.size * (ringCount - 1) + (!mergeLoop ? interiorSelectedVerts.length : 0),
    unselectedFaces.length + boundaryHalfEdges.length * steps + (mergeLoop ? 0 : selectedFaces.length * 2),
  );

  for (const face of unselectedFaces) output.push(basePolygons[face]);

  const boundaryRings = [new Map()];
  for (const vertex of boundaryVerts) boundaryRings[0].set(vertex, vertex);
  for (let step = 1; step < ringCount; step++) {
    const radians = (totalRadians * step) / steps;
    const ring = new Map();
    for (const vertex of boundaryVerts) {
      extraPositions.push(rotateAboutAxis(vertexPosition(mesh, vertex), center, unitAxis, radians));
      extraSources.push(vertex);
      ring.set(vertex, mesh.vertexCount + extraPositions.length - 1);
    }
    boundaryRings.push(ring);
  }

  const { normals: faceNormalList } = faceNormals(mesh);
  let sweepAlignment = 0;
  const sampleRadians = Math.sign(totalRadians) * Math.min(Math.abs(totalRadians) / steps, 0.05);
  for (const face of selectedFaces) {
    const centroid = faceCentroid(mesh, face);
    const rotated = rotateAboutAxis(centroid, center, unitAxis, sampleRadians);
    const tangent = subtractVector(rotated, centroid);
    const base = face * 3;
    sweepAlignment += (
      faceNormalList[base] * tangent[0]
      + faceNormalList[base + 1] * tangent[1]
      + faceNormalList[base + 2] * tangent[2]
    );
  }
  const reverseSweepWinding = Math.abs(sweepAlignment) > POSITION_EPSILON
    ? sweepAlignment < 0
    : angle < 0;

  let addedFaces = 0;
  for (let step = 0; step < steps; step++) {
    const currentRing = boundaryRings[step];
    const nextRing = boundaryRings[(step + 1) % boundaryRings.length];
    for (const halfEdge of boundaryHalfEdges) {
      const startFirst = currentRing.get(halfEdge.start);
      const startSecond = currentRing.get(halfEdge.end);
      const endSecond = nextRing.get(halfEdge.end);
      const endFirst = nextRing.get(halfEdge.start);
      const vertices = reverseSweepWinding
        ? [startSecond, startFirst, endFirst, endSecond]
        : [startFirst, startSecond, endSecond, endFirst];
      output.push({
        vertices,
        sourceFace: halfEdge.sourceFace,
        sourceCorners: [halfEdge.corner, halfEdge.corner, halfEdge.corner, halfEdge.corner],
        sourceEdges: [-1, -1, -1, -1],
        keepTags: false,
        tags: [spinTag],
      });
      addedFaces++;
    }
  }

  if (!mergeLoop) {
    if (unselectedFaces.length === 0) {
      // Closed wedge start cap keeps opposite winding of the swept region.
      for (const face of selectedFaces) {
        const source = basePolygons[face];
        const vertices = reverseSweepWinding ? [...source.vertices] : [...source.vertices].reverse();
        const corners = reverseSweepWinding ? [...source.sourceCorners] : [...source.sourceCorners].reverse();
        output.push({
          vertices,
          sourceFace: source.sourceFace,
          sourceCorners: corners,
          sourceEdges: source.sourceEdges.map(() => -1),
          keepTags: false,
          tags: [capTag],
        });
        addedFaces++;
      }
    }
    const finalRing = boundaryRings[boundaryRings.length - 1];
    for (const vertex of interiorSelectedVerts) {
      extraPositions.push(rotateAboutAxis(vertexPosition(mesh, vertex), center, unitAxis, totalRadians));
      extraSources.push(vertex);
      finalRing.set(vertex, mesh.vertexCount + extraPositions.length - 1);
    }
    for (const face of selectedFaces) {
      const source = basePolygons[face];
      const mapped = source.vertices.map(vertex => finalRing.get(vertex));
      const vertices = reverseSweepWinding ? mapped.reverse() : mapped;
      const corners = reverseSweepWinding ? [...source.sourceCorners].reverse() : [...source.sourceCorners];
      output.push({
        vertices,
        sourceFace: source.sourceFace,
        sourceCorners: corners,
        sourceEdges: source.sourceEdges.map(() => -1),
        keepTags: false,
        tags: [capTag],
      });
      addedFaces++;
    }
  }

  return {
    mesh: buildPolygonMesh(mesh, output, extraPositions, extraSources),
    steps,
    addedFaces,
  };
}

function pointToSegmentDistance(point, start, end) {
  const span = subtractVector(end, start);
  const lengthSq = dotVector(span, span);
  if (lengthSq <= POSITION_EPSILON) return Math.hypot(...subtractVector(point, start));
  const t = Math.min(1, Math.max(0, dotVector(subtractVector(point, start), span) / lengthSq));
  const closest = addVector(start, scaleVector(span, t));
  return Math.hypot(...subtractVector(point, closest));
}

function edgeSegmentFraction(pointA, pointB, segStart, segEnd) {
  const edgeVec = subtractVector(pointB, pointA);
  const edgeLenSq = dotVector(edgeVec, edgeVec);
  if (edgeLenSq <= POSITION_EPSILON) return 0.5;
  const mid = addVector(pointA, scaleVector(edgeVec, 0.5));
  const segVec = subtractVector(segEnd, segStart);
  const segLenSq = dotVector(segVec, segVec);
  if (segLenSq <= POSITION_EPSILON) return 0.5;
  const closestSegT = Math.min(1, Math.max(0, dotVector(subtractVector(mid, segStart), segVec) / segLenSq));
  const target = addVector(segStart, scaleVector(segVec, closestSegT));
  const edgeT = dotVector(subtractVector(target, pointA), edgeVec) / edgeLenSq;
  return Math.min(0.95, Math.max(0.05, edgeT));
}

function connectVertexPair(mesh, startVertex, endVertex, cutTag) {
  for (let edge = 0; edge < mesh.edgeCount; edge++) {
    const a = mesh.edgeVertices[edge * 2];
    const b = mesh.edgeVertices[edge * 2 + 1];
    if ((a === startVertex && b === endVertex) || (a === endVertex && b === startVertex)) {
      return { mesh, splitFaces: 0, insertedVertices: 0 };
    }
  }

  const polygons = facePolygons(mesh);
  let sharedCount = 0;
  const directOutput = [];
  for (const polygon of polygons) {
    const firstIdx = polygon.vertices.indexOf(startVertex);
    const secondIdx = polygon.vertices.indexOf(endVertex);
    if (firstIdx >= 0 && secondIdx >= 0) {
      const [firstHalf, secondHalf] = splitPolygon(polygon, firstIdx, secondIdx, [], polygon.sourceCorners[firstIdx]);
      firstHalf.tags = [...polygon.tags, cutTag];
      secondHalf.tags = [...polygon.tags, cutTag];
      directOutput.push(firstHalf, secondHalf);
      sharedCount++;
    } else {
      directOutput.push(polygon);
    }
  }
  if (sharedCount > 0) {
    return { mesh: buildPolygonMesh(mesh, directOutput), splitFaces: sharedCount, insertedVertices: 0 };
  }

  // Dijkstra across face adjacency weighted by edge midpoint distance to the straight chord `startVertex -> endVertex`.
  const edgeFacesMap = Array.from({ length: mesh.edgeCount }, () => []);
  const startFaces = [];
  const endFaceSet = new Set();
  for (let face = 0; face < polygons.length; face++) {
    const verts = polygons[face].vertices;
    if (verts.includes(startVertex)) startFaces.push(face);
    if (verts.includes(endVertex)) endFaceSet.add(face);
    for (const edge of polygons[face].sourceEdges) {
      if (edge >= 0) edgeFacesMap[edge].push(face);
    }
  }
  if (startFaces.length === 0 || endFaceSet.size === 0) {
    throw new RangeError(`Cannot connect vertices ${startVertex} and ${endVertex}: no faces touch both vertices.`);
  }

  const startPos = vertexPosition(mesh, startVertex);
  const endPos = vertexPosition(mesh, endVertex);
  const distance = new Float64Array(polygons.length).fill(Infinity);
  const previousFace = new Int32Array(polygons.length).fill(-1);
  const previousEdge = new Int32Array(polygons.length).fill(-1);
  const queue = [];

  for (const face of startFaces) {
    distance[face] = 0;
    queue.push(face);
  }

  let targetFace = -1;
  while (queue.length > 0) {
    queue.sort((first, second) => distance[first] - distance[second]);
    const current = queue.shift();
    if (endFaceSet.has(current)) {
      targetFace = current;
      break;
    }
    const faceEdges = polygons[current].sourceEdges;
    for (const edge of faceEdges) {
      if (edge < 0) continue;
      const neighbors = edgeFacesMap[edge];
      if (neighbors.length !== 2) continue;
      const neighbor = neighbors[0] === current ? neighbors[1] : neighbors[0];
      const edgeA = vertexPosition(mesh, mesh.edgeVertices[edge * 2]);
      const edgeB = vertexPosition(mesh, mesh.edgeVertices[edge * 2 + 1]);
      const mid = scaleVector(addVector(edgeA, edgeB), 0.5);
      const stepCost = 1e-4 + pointToSegmentDistance(mid, startPos, endPos);
      const nextDist = distance[current] + stepCost;
      if (nextDist < distance[neighbor]) {
        distance[neighbor] = nextDist;
        previousFace[neighbor] = current;
        previousEdge[neighbor] = edge;
        queue.push(neighbor);
      }
    }
  }

  if (targetFace < 0) {
    throw new RangeError(`Vertices ${startVertex} and ${endVertex} lie on disconnected shells and cannot be connected across faces.`);
  }

  const faceChain = [];
  const crossedEdges = [];
  for (let cursor = targetFace; cursor !== -1; cursor = previousFace[cursor]) {
    faceChain.push(cursor);
    if (previousEdge[cursor] >= 0) crossedEdges.push(previousEdge[cursor]);
  }
  faceChain.reverse();
  crossedEdges.reverse();

  const extraPositions = [];
  const extraSources = [];
  const edgeSplitVertex = new Map();
  for (const edge of crossedEdges) {
    const first = mesh.edgeVertices[edge * 2];
    const second = mesh.edgeVertices[edge * 2 + 1];
    const t = edgeSegmentFraction(vertexPosition(mesh, first), vertexPosition(mesh, second), startPos, endPos);
    extraPositions.push(addVector(vertexPosition(mesh, first), scaleVector(subtractVector(vertexPosition(mesh, second), vertexPosition(mesh, first)), t)));
    extraSources.push({ from: first, to: second, t });
    edgeSplitVertex.set(edge, { vertex: mesh.vertexCount + extraPositions.length - 1, from: first, to: second, t });
  }

  const chainSet = new Set(faceChain);
  const splitOutput = [];
  let splitFaces = 0;

  for (let face = 0; face < polygons.length; face++) {
    const source = polygons[face];
    const expandedVertices = [];
    const expandedCorners = [];
    const expandedEdges = [];
    const size = source.vertices.length;
    for (let index = 0; index < size; index++) {
      const vertex = source.vertices[index];
      expandedVertices.push(vertex);
      expandedCorners.push(source.sourceCorners[index]);
      const edge = source.sourceEdges[index];
      expandedEdges.push(edge);
      const splitInfo = edgeSplitVertex.get(edge);
      if (splitInfo) {
        const nextCorner = source.sourceCorners[(index + 1) % size];
        const forward = vertex === splitInfo.from;
        expandedVertices.push(splitInfo.vertex);
        expandedCorners.push({ from: source.sourceCorners[index], to: nextCorner, t: forward ? splitInfo.t : 1 - splitInfo.t });
        expandedEdges.push(-1);
      }
    }
    const expanded = {
      ...source,
      vertices: expandedVertices,
      sourceCorners: expandedCorners,
      sourceEdges: expandedEdges,
    };

    if (!chainSet.has(face)) {
      splitOutput.push(expanded);
      continue;
    }

    const chainIndex = faceChain.indexOf(face);
    const entryVertex = chainIndex === 0 ? startVertex : edgeSplitVertex.get(crossedEdges[chainIndex - 1]).vertex;
    const exitVertex = chainIndex === faceChain.length - 1 ? endVertex : edgeSplitVertex.get(crossedEdges[chainIndex]).vertex;
    const entryIdx = expanded.vertices.indexOf(entryVertex);
    const exitIdx = expanded.vertices.indexOf(exitVertex);
    if (entryIdx >= 0 && exitIdx >= 0 && entryIdx !== exitIdx) {
      const [firstHalf, secondHalf] = splitPolygon(expanded, entryIdx, exitIdx, [], expanded.sourceCorners[entryIdx]);
      if (firstHalf.vertices.length >= 3 && secondHalf.vertices.length >= 3) {
        firstHalf.tags = [...source.tags, cutTag];
        secondHalf.tags = [...source.tags, cutTag];
        splitOutput.push(firstHalf, secondHalf);
        splitFaces++;
        continue;
      }
    }
    splitOutput.push(expanded);
  }

  return {
    mesh: buildPolygonMesh(mesh, splitOutput, extraPositions, extraSources),
    splitFaces,
    insertedVertices: extraPositions.length,
  };
}

/**
 * Connect picked vertices in order, splitting faces directly or walking across intermediate faces along the surface.
 * Returns `{ mesh, splitFaces, insertedVertices }`.
 */
export function connectVertices(mesh, vertices, { name = 'connect' } = {}) {
  checkPickedVertices(mesh, vertices);
  const cutTag = `${name}.cut`;
  let current = mesh;
  let totalSplitFaces = 0;
  let totalInserted = 0;
  for (let index = 0; index + 1 < vertices.length; index++) {
    const step = connectVertexPair(current, vertices[index], vertices[index + 1], cutTag);
    current = step.mesh;
    totalSplitFaces += step.splitFaces;
    totalInserted += step.insertedVertices;
  }
  return { mesh: current, splitFaces: totalSplitFaces, insertedVertices: totalInserted };
}

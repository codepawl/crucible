import { createMeshData, deriveEdges } from './mesh-data.js';
import { selectEdges, edgeFaces } from './mesh-bevel.js';
import { UnionFind } from './mesh-topology.js';
import { requireFiniteInRange } from './modeling-limits.js';

// Catmull-Clark and Simple subdivision with semi-sharp creases, optional boundary smoothing (`keep_corners` / `all`),
// and UV smoothing modes (`linear` / `keep_corners` / `all`). Each level turns every n-gon into n quads, so the new
// face k is the old corner k.

export const MAX_SUBDIVISION_LEVELS = 4;
export const MAX_CREASE_SHARPNESS = 10;
export const SUBDIVIDE_MODES = Object.freeze(['catmull_clark', 'simple']);
export const SUBDIVIDE_BOUNDARY_SMOOTH = Object.freeze(['keep_corners', 'all']);
export const SUBDIVIDE_UV_SMOOTH = Object.freeze(['linear', 'keep_corners', 'all']);


/** Counts after `levels` levels, from counts alone, so a budget can be checked before anything is allocated. */
export function subdivisionSize(mesh, levels) {
  let vertices = mesh.vertexCount;
  let edges = mesh.edgeCount;
  let faces = mesh.faceCount;
  let corners = mesh.cornerCount;
  for (let level = 0; level < levels; level++) {
    vertices += edges + faces;
    edges = 2 * edges + corners;
    faces = corners;
    corners *= 4;
  }
  return { vertices, edges, faces, corners };
}

export function creaseSharpness(mesh, creaseRule, sharpness) {
  const edgeSharpness = new Float64Array(mesh.edgeCount);
  const creaseAttribute = mesh.attributes.edge.crease?.data;
  if (creaseAttribute) {
    for (let edge = 0; edge < mesh.edgeCount; edge++) {
      edgeSharpness[edge] = Math.min(MAX_CREASE_SHARPNESS, Math.max(0, creaseAttribute[edge] || 0));
    }
  }
  if (!creaseRule) return edgeSharpness;
  const selected = selectEdges(mesh, creaseRule, edgeFaces(mesh));
  if (!selected.includes(1)) throw new RangeError('The crease rule selects no edges with two faces. Check tags with mesh_inspect, or lower angle.');
  for (let edge = 0; edge < mesh.edgeCount; edge++) {
    if (selected[edge]) edgeSharpness[edge] = Math.max(edgeSharpness[edge], sharpness);
  }
  return edgeSharpness;
}

function nextCornerOf(corner, faceStart, faceEnd) {
  return corner + 1 === faceEnd ? faceStart : corner + 1;
}

function facePoints(level) {
  const { positions, faceOffsets, cornerVertices, faceCount } = level;
  const points = new Float64Array(faceCount * 3);
  for (let face = 0; face < faceCount; face++) {
    const start = faceOffsets[face];
    const end = faceOffsets[face + 1];
    for (let corner = start; corner < end; corner++) {
      const vertex = cornerVertices[corner] * 3;
      points[face * 3] += positions[vertex];
      points[face * 3 + 1] += positions[vertex + 1];
      points[face * 3 + 2] += positions[vertex + 2];
    }
    const size = end - start;
    points[face * 3] /= size;
    points[face * 3 + 1] /= size;
    points[face * 3 + 2] /= size;
  }
  return points;
}

// Per edge: the two adjacent faces (-1 when absent) and how many faces use it.
function edgeAdjacency(level) {
  const { faceOffsets, cornerEdges, edgeCount, faceCount } = level;
  const firstFace = new Int32Array(edgeCount).fill(-1);
  const secondFace = new Int32Array(edgeCount).fill(-1);
  const faceUses = new Uint32Array(edgeCount);
  for (let face = 0; face < faceCount; face++) {
    for (let corner = faceOffsets[face]; corner < faceOffsets[face + 1]; corner++) {
      const edge = cornerEdges[corner];
      if (faceUses[edge] === 0) firstFace[edge] = face;
      if (faceUses[edge] === 1) secondFace[edge] = face;
      faceUses[edge]++;
    }
  }
  return { firstFace, secondFace, faceUses };
}

function effectiveSharpness(level, adjacency) {
  const sharpness = new Float64Array(level.edgeCount);
  for (let edge = 0; edge < level.edgeCount; edge++) {
    sharpness[edge] = adjacency.faceUses[edge] === 2 ? level.edgeSharpness[edge] : Infinity;
  }
  return sharpness;
}

function edgePoints(level, faceCentroids, adjacency, sharpness) {
  const { positions, edgeVertices, edgeCount } = level;
  const points = new Float64Array(edgeCount * 3);
  for (let edge = 0; edge < edgeCount; edge++) {
    const first = edgeVertices[edge * 2] * 3;
    const second = edgeVertices[edge * 2 + 1] * 3;
    const sharpWeight = Math.min(1, sharpness[edge]);
    const faceA = adjacency.firstFace[edge] * 3;
    const faceB = adjacency.secondFace[edge] * 3;
    for (let axis = 0; axis < 3; axis++) {
      const midpoint = (positions[first + axis] + positions[second + axis]) / 2;
      if (sharpWeight >= 1) {
        points[edge * 3 + axis] = midpoint;
        continue;
      }
      const smooth = (positions[first + axis] + positions[second + axis] + faceCentroids[faceA + axis] + faceCentroids[faceB + axis]) / 4;
      points[edge * 3 + axis] = smooth + (midpoint - smooth) * sharpWeight;
    }
  }
  return points;
}

// Sums over what touches each vertex, from which the smooth, crease and corner positions follow.
function vertexNeighborhoods(level, faceCentroids, sharpness) {
  const { positions, vertexCount, edgeVertices, edgeCount, faceOffsets, cornerVertices, faceCount } = level;
  const faceSum = new Float64Array(vertexCount * 3);
  const midpointSum = new Float64Array(vertexCount * 3);
  const sharpNeighborSum = new Float64Array(vertexCount * 3);
  const faceTotal = new Uint32Array(vertexCount);
  const edgeTotal = new Uint32Array(vertexCount);
  const sharpTotal = new Uint32Array(vertexCount);
  const sharpnessSum = new Float64Array(vertexCount);
  for (let face = 0; face < faceCount; face++) {
    for (let corner = faceOffsets[face]; corner < faceOffsets[face + 1]; corner++) {
      const vertex = cornerVertices[corner];
      faceTotal[vertex]++;
      for (let axis = 0; axis < 3; axis++) faceSum[vertex * 3 + axis] += faceCentroids[face * 3 + axis];
    }
  }
  for (let edge = 0; edge < edgeCount; edge++) {
    const isSharp = sharpness[edge] > 0;
    for (let end = 0; end < 2; end++) {
      const vertex = edgeVertices[edge * 2 + end];
      const other = edgeVertices[edge * 2 + 1 - end];
      edgeTotal[vertex]++;
      for (let axis = 0; axis < 3; axis++) {
        midpointSum[vertex * 3 + axis] += (positions[vertex * 3 + axis] + positions[other * 3 + axis]) / 2;
        if (isSharp) sharpNeighborSum[vertex * 3 + axis] += positions[other * 3 + axis];
      }
      if (isSharp) {
        sharpTotal[vertex]++;
        sharpnessSum[vertex] += Math.min(1, sharpness[edge]);
      }
    }
  }
  return { faceSum, midpointSum, sharpNeighborSum, faceTotal, edgeTotal, sharpTotal, sharpnessSum };
}

function vertexPoints(level, faceCentroids, sharpness, boundarySmoothAll = false) {
  const { positions, vertexCount } = level;
  const sums = vertexNeighborhoods(level, faceCentroids, sharpness);
  const points = new Float64Array(vertexCount * 3);
  for (let vertex = 0; vertex < vertexCount; vertex++) {
    const sharpCount = sums.sharpTotal[vertex];
    const valence = sums.edgeTotal[vertex];
    if (valence === 0) {
      // A loose vertex has no faces to average; it stays where it is.
      points.set(positions.subarray(vertex * 3, vertex * 3 + 3), vertex * 3);
      continue;
    }
    const isCorner = sharpCount >= 3 || (!boundarySmoothAll && sharpCount === 2 && sums.faceTotal[vertex] === 1 && valence === 2);
    const isCrease = sharpCount === 2 && !isCorner;
    const blend = sharpCount >= 2 ? sums.sharpnessSum[vertex] / sharpCount : 0;
    for (let axis = 0; axis < 3; axis++) {
      const position = positions[vertex * 3 + axis];
      const facesAverage = sums.faceSum[vertex * 3 + axis] / Math.max(sums.faceTotal[vertex], 1);
      const edgesAverage = sums.midpointSum[vertex * 3 + axis] / Math.max(valence, 1);
      const smooth = (facesAverage + 2 * edgesAverage + (valence - 3) * position) / valence;
      let sharp = smooth;
      if (isCorner) sharp = position;
      if (isCrease) sharp = (6 * position + sums.sharpNeighborSum[vertex * 3 + axis]) / 8;
      const semiSharp = smooth + (sharp - smooth) * Math.min(1, blend);
      const pin = Math.min(1, level.vertexSharpness?.[vertex] ?? 0);
      points[vertex * 3 + axis] = pin === 1 ? position : semiSharp + (position - semiSharp) * pin;
    }
  }
  return points;
}

function sameUvCorner(source, first, second) {
  return Math.abs(source[first * 2] - source[second * 2]) <= 1e-6 && Math.abs(source[first * 2 + 1] - source[second * 2 + 1]) <= 1e-6;
}

function refineUvSmoothColumn(level, source, uvSmooth) {
  const { cornerCount, faceCount, faceOffsets, cornerVertices, cornerEdges, edgeCount } = level;
  const nextCorner = new Uint32Array(cornerCount);
  const previousCorner = new Uint32Array(cornerCount);
  for (let face = 0; face < faceCount; face++) {
    const start = faceOffsets[face];
    const end = faceOffsets[face + 1];
    for (let corner = start; corner < end; corner++) {
      nextCorner[corner] = corner + 1 === end ? start : corner + 1;
      previousCorner[corner] = corner === start ? end - 1 : corner - 1;
    }
  }
  const edgeCorners = Array.from({ length: edgeCount }, () => []);
  for (let corner = 0; corner < cornerCount; corner++) edgeCorners[cornerEdges[corner]].push(corner);
  const groups = new UnionFind(cornerCount);
  for (const cornersOnEdge of edgeCorners) {
    if (cornersOnEdge.length !== 2) continue;
    const [first, second] = cornersOnEdge;
    if (cornerVertices[first] === cornerVertices[second]) continue;
    if (sameUvCorner(source, first, nextCorner[second]) && sameUvCorner(source, nextCorner[first], second)) {
      groups.union(first, nextCorner[second]);
      groups.union(nextCorner[first], second);
    }
  }
  const rootToVertex = new Int32Array(cornerCount).fill(-1);
  const uvPositions = [];
  const cornerUvVertex = new Uint32Array(cornerCount);
  for (let corner = 0; corner < cornerCount; corner++) {
    const root = groups.find(corner);
    if (rootToVertex[root] === -1) {
      rootToVertex[root] = uvPositions.length;
      uvPositions.push([source[corner * 2], source[corner * 2 + 1]]);
    }
    cornerUvVertex[corner] = rootToVertex[root];
  }
  const uvVertexCount = uvPositions.length;
  const uvFacePoints = Array.from({ length: faceCount }, (_, face) => {
    const start = faceOffsets[face];
    const end = faceOffsets[face + 1];
    let sumU = 0;
    let sumV = 0;
    for (let corner = start; corner < end; corner++) {
      sumU += source[corner * 2];
      sumV += source[corner * 2 + 1];
    }
    const size = end - start;
    return [sumU / size, sumV / size];
  });
  const edgeLookup = new Map();
  const uvEdges = [];
  const cornerUvEdge = new Int32Array(cornerCount).fill(-1);
  for (let face = 0; face < faceCount; face++) {
    const start = faceOffsets[face];
    const end = faceOffsets[face + 1];
    for (let corner = start; corner < end; corner++) {
      const vertexA = cornerUvVertex[corner];
      const vertexB = cornerUvVertex[nextCorner[corner]];
      if (vertexA === vertexB) continue;
      const [low, high] = vertexA < vertexB ? [vertexA, vertexB] : [vertexB, vertexA];
      const key = `${low},${high}`;
      let edgeIndex = edgeLookup.get(key);
      if (edgeIndex === undefined) {
        edgeIndex = uvEdges.length;
        edgeLookup.set(key, edgeIndex);
        uvEdges.push({ first: low, second: high, firstFace: face, secondFace: face, uses: 1 });
      } else {
        const info = uvEdges[edgeIndex];
        if (info.uses === 1) info.secondFace = face;
        info.uses++;
      }
      cornerUvEdge[corner] = edgeIndex;
    }
  }
  const uvEdgePoints = uvEdges.map(info => {
    const pointA = uvPositions[info.first];
    const pointB = uvPositions[info.second];
    if (info.uses === 2) {
      const faceA = uvFacePoints[info.firstFace];
      const faceB = uvFacePoints[info.secondFace];
      return [(pointA[0] + pointB[0] + faceA[0] + faceB[0]) * 0.25, (pointA[1] + pointB[1] + faceA[1] + faceB[1]) * 0.25];
    }
    return [(pointA[0] + pointB[0]) * 0.5, (pointA[1] + pointB[1]) * 0.5];
  });
  const faceSumU = new Float64Array(uvVertexCount);
  const faceSumV = new Float64Array(uvVertexCount);
  const faceTotal = new Uint32Array(uvVertexCount);
  const midSumU = new Float64Array(uvVertexCount);
  const midSumV = new Float64Array(uvVertexCount);
  const valence = new Uint32Array(uvVertexCount);
  const boundarySumU = new Float64Array(uvVertexCount);
  const boundarySumV = new Float64Array(uvVertexCount);
  const boundaryCount = new Uint32Array(uvVertexCount);
  for (let face = 0; face < faceCount; face++) {
    for (let corner = faceOffsets[face]; corner < faceOffsets[face + 1]; corner++) {
      const uvVertex = cornerUvVertex[corner];
      faceSumU[uvVertex] += uvFacePoints[face][0];
      faceSumV[uvVertex] += uvFacePoints[face][1];
      faceTotal[uvVertex]++;
    }
  }
  for (const info of uvEdges) {
    const isBoundary = info.uses !== 2;
    for (const [uvVertex, otherVertex] of [[info.first, info.second], [info.second, info.first]]) {
      valence[uvVertex]++;
      midSumU[uvVertex] += (uvPositions[uvVertex][0] + uvPositions[otherVertex][0]) * 0.5;
      midSumV[uvVertex] += (uvPositions[uvVertex][1] + uvPositions[otherVertex][1]) * 0.5;
      if (isBoundary) {
        boundaryCount[uvVertex]++;
        boundarySumU[uvVertex] += uvPositions[otherVertex][0];
        boundarySumV[uvVertex] += uvPositions[otherVertex][1];
      }
    }
  }
  const smoothed = uvPositions.map((position, uvVertex) => {
    const vertexValence = valence[uvVertex];
    if (vertexValence === 0) return position;
    const boundaryEdges = boundaryCount[uvVertex];
    if (boundaryEdges === 0) {
      const faceDivisor = Math.max(faceTotal[uvVertex], 1);
      const faceAvgU = faceSumU[uvVertex] / faceDivisor;
      const faceAvgV = faceSumV[uvVertex] / faceDivisor;
      const midAvgU = midSumU[uvVertex] / vertexValence;
      const midAvgV = midSumV[uvVertex] / vertexValence;
      return [(faceAvgU + 2 * midAvgU + (vertexValence - 3) * position[0]) / vertexValence, (faceAvgV + 2 * midAvgV + (vertexValence - 3) * position[1]) / vertexValence];
    }
    const pinCorner = uvSmooth === 'keep_corners'
      ? (boundaryEdges !== 2 || (faceTotal[uvVertex] === 1 && vertexValence === 2))
      : boundaryEdges !== 2;
    return pinCorner ? position : [(6 * position[0] + boundarySumU[uvVertex]) * 0.125, (6 * position[1] + boundarySumV[uvVertex]) * 0.125];
  });
  const next = new Float32Array(cornerCount * 4 * 2);
  for (let face = 0; face < faceCount; face++) {
    const center = uvFacePoints[face];
    for (let corner = faceOffsets[face]; corner < faceOffsets[face + 1]; corner++) {
      const base = corner * 4 * 2;
      const here = smoothed[cornerUvVertex[corner]];
      const nextEdgePoint = cornerUvEdge[corner] !== -1 ? uvEdgePoints[cornerUvEdge[corner]] : here;
      const prevEdgeIndex = cornerUvEdge[previousCorner[corner]];
      const prevEdgePoint = prevEdgeIndex !== -1 ? uvEdgePoints[prevEdgeIndex] : here;
      next[base] = here[0];
      next[base + 1] = here[1];
      next[base + 2] = nextEdgePoint[0];
      next[base + 3] = nextEdgePoint[1];
      next[base + 4] = center[0];
      next[base + 5] = center[1];
      next[base + 6] = prevEdgePoint[0];
      next[base + 7] = prevEdgePoint[1];
    }
  }
  return next;
}

// Corner attributes: floats blend linearly (or Catmull-Clark UV smooth when selected), integer values copy.
function refineCornerAttributes(level, attributes, uvSmooth = 'linear') {
  const refined = {};
  const { faceOffsets, faceCount } = level;
  for (const [name, attribute] of Object.entries(attributes)) {
    const { data, size } = attribute;
    if (name === 'uv' && size === 2 && uvSmooth !== 'linear' && data instanceof Float32Array) {
      refined[name] = { data: refineUvSmoothColumn(level, data, uvSmooth), size };
      continue;
    }
    const blends = data instanceof Float32Array;
    const next = new data.constructor(level.cornerCount * 4 * size);
    for (let face = 0; face < faceCount; face++) {
      const start = faceOffsets[face];
      const end = faceOffsets[face + 1];
      for (let component = 0; component < size; component++) {
        let sum = 0;
        for (let corner = start; corner < end; corner++) sum += data[corner * size + component];
        const center = blends ? sum / (end - start) : data[start * size + component];
        for (let corner = start; corner < end; corner++) {
          const base = corner * 4 * size + component;
          const here = data[corner * size + component];
          const after = data[nextCornerOf(corner, start, end) * size + component];
          const before = data[(corner === start ? end - 1 : corner - 1) * size + component];
          next[base] = here;
          next[base + size] = blends ? (here + after) / 2 : here;
          next[base + 2 * size] = center;
          next[base + 3 * size] = blends ? (here + before) / 2 : here;
        }
      }
    }
    refined[name] = { data: next, size };
  }
  return refined;
}

// Point attributes in the order refineTopology puts the points: old points keep their value, an edge point averages the
// edge's two ends and a face point the face's corners. Integer and boolean values take the first source instead.
function refinePointAttributes(level, attributes) {
  const refined = {};
  const { vertexCount, edgeCount, faceCount, faceOffsets, cornerVertices, edgeVertices } = level;
  for (const [name, attribute] of Object.entries(attributes)) {
    const { data, size } = attribute;
    const blends = data instanceof Float32Array || data instanceof Float64Array;
    const next = new data.constructor((vertexCount + edgeCount + faceCount) * size);
    next.set(data.subarray(0, vertexCount * size));
    for (let edge = 0; edge < edgeCount; edge++) {
      const first = edgeVertices[edge * 2] * size;
      const second = edgeVertices[edge * 2 + 1] * size;
      const target = (vertexCount + edge) * size;
      for (let component = 0; component < size; component++) {
        next[target + component] = blends ? (data[first + component] + data[second + component]) / 2 : data[first + component];
      }
    }
    for (let face = 0; face < faceCount; face++) {
      const start = faceOffsets[face];
      const end = faceOffsets[face + 1];
      const target = (vertexCount + edgeCount + face) * size;
      for (let component = 0; component < size; component++) {
        let sum = 0;
        for (let corner = start; corner < end; corner++) sum += data[cornerVertices[corner] * size + component];
        next[target + component] = blends ? sum / (end - start) : data[cornerVertices[start] * size + component];
      }
    }
    refined[name] = { data: next, size };
  }
  return refined;
}

function refineFaceAttributes(level, attributes) {
  const refined = {};
  for (const [name, attribute] of Object.entries(attributes)) {
    const { data, size } = attribute;
    const next = new data.constructor(level.cornerCount * size);
    for (let face = 0; face < level.faceCount; face++) {
      for (let corner = level.faceOffsets[face]; corner < level.faceOffsets[face + 1]; corner++) {
        next.set(data.subarray(face * size, (face + 1) * size), corner * size);
      }
    }
    refined[name] = { data: next, size };
  }
  return refined;
}

// Each half of an old edge is a new edge that keeps the old edge's attribute, and its sharpness minus one level.
function refineEdgeData(level, next, attributes) {
  const nextSharpness = new Float64Array(next.edgeCount);
  const sourceEdges = new Int32Array(next.edgeCount).fill(-1);
  for (let corner = 0; corner < level.cornerCount; corner++) {
    const oldEdge = level.cornerEdges[corner];
    const faceStart = level.cornerFaceStarts[corner];
    const previousCorner = corner === faceStart ? level.cornerFaceEnds[corner] - 1 : corner - 1;
    const halves = [next.cornerEdges[corner * 4], next.cornerEdges[corner * 4 + 3]];
    const parents = [oldEdge, level.cornerEdges[previousCorner]];
    halves.forEach((halfEdge, index) => {
      sourceEdges[halfEdge] = parents[index];
      nextSharpness[halfEdge] = Math.max(0, level.edgeSharpness[parents[index]] - 1);
    });
  }
  const refined = {};
  for (const [name, attribute] of Object.entries(attributes)) {
    const { data, size } = attribute;
    const nextData = new data.constructor(next.edgeCount * size);
    sourceEdges.forEach((source, edge) => {
      if (source !== -1) nextData.set(data.subarray(source * size, (source + 1) * size), edge * size);
    });
    refined[name] = { data: nextData, size };
  }
  return { sharpness: nextSharpness, attributes: refined };
}

function cornerFaceRanges(level) {
  const starts = new Uint32Array(level.cornerCount);
  const ends = new Uint32Array(level.cornerCount);
  for (let face = 0; face < level.faceCount; face++) {
    for (let corner = level.faceOffsets[face]; corner < level.faceOffsets[face + 1]; corner++) {
      starts[corner] = level.faceOffsets[face];
      ends[corner] = level.faceOffsets[face + 1];
    }
  }
  return { cornerFaceStarts: starts, cornerFaceEnds: ends };
}

function refineTopology(level, faceCentroids, edgePositions, vertexPositions) {
  const { vertexCount, edgeCount, faceCount, faceOffsets, cornerVertices, cornerEdges } = level;
  const positions = new Float64Array((vertexCount + edgeCount + faceCount) * 3);
  positions.set(vertexPositions);
  positions.set(edgePositions, vertexCount * 3);
  positions.set(faceCentroids, (vertexCount + edgeCount) * 3);
  const nextCorners = new Uint32Array(level.cornerCount * 4);
  for (let face = 0; face < faceCount; face++) {
    const start = faceOffsets[face];
    const end = faceOffsets[face + 1];
    for (let corner = start; corner < end; corner++) {
      const previous = corner === start ? end - 1 : corner - 1;
      nextCorners[corner * 4] = cornerVertices[corner];
      nextCorners[corner * 4 + 1] = vertexCount + cornerEdges[corner];
      nextCorners[corner * 4 + 2] = vertexCount + edgeCount + face;
      nextCorners[corner * 4 + 3] = vertexCount + cornerEdges[previous];
    }
  }
  const nextFaceOffsets = new Uint32Array(level.cornerCount + 1);
  for (let face = 0; face <= level.cornerCount; face++) nextFaceOffsets[face] = face * 4;
  return { positions, faceOffsets: nextFaceOffsets, cornerVertices: nextCorners };
}

function simpleEdgeMidpoints(level) {
  const { positions, edgeVertices, edgeCount } = level;
  const points = new Float64Array(edgeCount * 3);
  for (let edge = 0; edge < edgeCount; edge++) {
    const first = edgeVertices[edge * 2] * 3;
    const second = edgeVertices[edge * 2 + 1] * 3;
    for (let axis = 0; axis < 3; axis++) points[edge * 3 + axis] = (positions[first + axis] + positions[second + axis]) * 0.5;
  }
  return points;
}

// A vertex crease drops by one per level like the edge crease; the vertices a level adds start at 0.
function decayVertexSharpness(sharpness, nextCount) {
  const next = new Float64Array(nextCount);
  for (let vertex = 0; vertex < sharpness.length; vertex++) next[vertex] = Math.max(0, sharpness[vertex] - 1);
  return next;
}

function vertexCreases(mesh) {
  const creaseAttribute = mesh.attributes.point?.crease;
  if (creaseAttribute && creaseAttribute.size !== 1) {
    throw new TypeError(`subdivideMesh: the point crease attribute has ${creaseAttribute.size} values per vertex; pass one crease number per vertex (size 1).`);
  }
  const column = creaseAttribute?.data;
  if (!column || !column.some(value => value > 0)) return null;
  return Float64Array.from(column, value => Math.min(MAX_CREASE_SHARPNESS, Math.max(0, value)));
}

function refineLevel(level, { simple = false, boundarySmoothAll = false, uvSmooth = 'linear' } = {}) {
  const centroids = facePoints(level);
  let refinedEdges;
  let refinedVertices;
  if (simple) {
    refinedEdges = simpleEdgeMidpoints(level);
    refinedVertices = Float64Array.from(level.positions);
  } else {
    const adjacency = edgeAdjacency(level);
    const sharpness = effectiveSharpness(level, adjacency);
    refinedEdges = edgePoints(level, centroids, adjacency, sharpness);
    refinedVertices = vertexPoints(level, centroids, sharpness, boundarySmoothAll);
  }
  const topology = refineTopology(level, centroids, refinedEdges, refinedVertices);
  const edges = deriveEdges(topology.positions.length / 3, topology.faceOffsets, topology.cornerVertices);
  const next = {
    ...topology,
    vertexCount: topology.positions.length / 3,
    faceCount: level.cornerCount,
    cornerCount: level.cornerCount * 4,
    edgeVertices: edges.edgeVertices,
    cornerEdges: edges.cornerEdges,
    edgeCount: edges.edgeCount,
  };
  const edgeData = refineEdgeData({ ...level, ...cornerFaceRanges(level) }, next, level.attributes.edge);
  next.edgeSharpness = edgeData.sharpness;
  if (level.vertexSharpness) next.vertexSharpness = decayVertexSharpness(level.vertexSharpness, next.vertexCount);
  next.attributes = {
    point: refinePointAttributes(level, level.attributes.point ?? {}),
    face: refineFaceAttributes(level, level.attributes.face),
    corner: refineCornerAttributes(level, level.attributes.corner, uvSmooth),
    edge: edgeData.attributes,
  };
  if (next.vertexSharpness) next.attributes.point.crease = { data: Float32Array.from(next.vertexSharpness), size: 1 };
  return next;
}

let subdivideAccelerator = null;

/** Registers an optional accelerator for `subdivideMesh`, returning null to fall back to JavaScript. */
export function setSubdivideAccelerator(accelerator) {
  subdivideAccelerator = typeof accelerator === 'function' ? accelerator : null;
}

/**
 * Subdivide `levels` times. Supports `mode` (`catmull_clark` default, or `simple`), `crease`/`sharpness` (0 to 10),
 * `boundarySmooth` (`keep_corners` default, or `all`), and `uvSmooth` (`linear` default, `keep_corners`, or `all`).
 */
export function subdivideMesh(mesh, { levels = 1, crease, sharpness = MAX_CREASE_SHARPNESS, mode = 'catmull_clark', uvSmooth = 'linear', boundarySmooth = 'keep_corners' } = {}) {
  requireFiniteInRange('subdivideMesh', 'levels', levels, 1, MAX_SUBDIVISION_LEVELS, true);
  requireFiniteInRange('subdivideMesh', 'sharpness', sharpness, 0, MAX_CREASE_SHARPNESS);
  if (!SUBDIVIDE_MODES.includes(mode)) throw new RangeError(`subdivideMesh: mode was ${mode}; pass one of ${SUBDIVIDE_MODES.join(', ')}.`);
  if (!SUBDIVIDE_UV_SMOOTH.includes(uvSmooth)) throw new RangeError(`subdivideMesh: uvSmooth was ${uvSmooth}; pass one of ${SUBDIVIDE_UV_SMOOTH.join(', ')}.`);
  if (!SUBDIVIDE_BOUNDARY_SMOOTH.includes(boundarySmooth)) throw new RangeError(`subdivideMesh: boundarySmooth was ${boundarySmooth}; pass one of ${SUBDIVIDE_BOUNDARY_SMOOTH.join(', ')}.`);
  const initialSharpness = creaseSharpness(mesh, crease, sharpness);
  const vertexSharpness = vertexCreases(mesh);
  let level = vertexSharpness ? null : subdivideAccelerator?.(mesh, { levels, edgeSharpness: initialSharpness, mode, uvSmooth, boundarySmooth });
  if (level) return level;
  level = {
    positions: Float64Array.from(mesh.positions),
    vertexCount: mesh.vertexCount, edgeCount: mesh.edgeCount, faceCount: mesh.faceCount, cornerCount: mesh.cornerCount,
    faceOffsets: mesh.faceOffsets, cornerVertices: mesh.cornerVertices,
    edgeVertices: mesh.edgeVertices, cornerEdges: mesh.cornerEdges,
    edgeSharpness: initialSharpness,
    ...(vertexSharpness ? { vertexSharpness } : {}),
    attributes: mesh.attributes,
  };
  const stepOptions = { simple: mode === 'simple', boundarySmoothAll: boundarySmooth === 'all', uvSmooth };
  for (let step = 0; step < levels; step++) level = refineLevel(level, stepOptions);
  return createMeshData({
    positions: Float32Array.from(level.positions),
    faceOffsets: level.faceOffsets,
    cornerVertices: level.cornerVertices,
    edgeVertices: level.edgeVertices,
    cornerEdges: level.cornerEdges,
    attributes: level.attributes,
  });
}

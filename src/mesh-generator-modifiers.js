import { createMeshData, vertexGroupWeights } from './mesh-data.js';
import { vertexNormals, faceNormals, recalculateNormals } from './mesh-normals.js';
import { mergeByDistance } from './mesh-ops.js';
import { edgeCornerTable } from './mesh-topology.js';
import { evaluateField, meshFieldContext } from './mesh-fields.js';
import { smoothLaplacianDeform } from './mesh-deform-modifiers.js';
import { withPositions } from './mesh-field-edits.js';
import { invalidField } from './field-error.js';
import { editField, editInteger, editBoolean, editAxis, editDefault, editGroupName, editVector3 } from './mesh-edit-field.js';

// Modifiers that build new surface from the mesh they are given: screw revolves its edges, wireframe turns its faces into
// struts and skin puts square tubes on every edge (or joins branching junctions into one closed manifold hull). Each one
// checks the size of its result against the limits before it allocates, and each says in its error what to change.

export const MAX_SCREW_STEPS = 256;
export const MAX_SCREW_ITERATIONS = 64;
export const SKIN_MODES = Object.freeze(['tubes', 'branch']);
const AXIS_NAMES = Object.freeze({ x: 0, y: 1, z: 2 });
const FULL_TURN_TOLERANCE = 1e-6;
const MINIMUM_EDGE_LENGTH = 1e-12;

function limitError(operation, vertices, faces, { maxVertices, maxFaces }, advice) {
  if (vertices > maxVertices || faces > maxFaces) {
    throw new RangeError(`${operation} would make ${vertices} vertices and ${faces} faces, over the limit of ${maxVertices} vertices and ${maxFaces} faces. ${advice}`);
  }
}

function meshFromQuads(positions, quads) {
  const faceOffsets = new Uint32Array(quads.length / 4 + 1);
  for (let face = 0; face < faceOffsets.length; face++) faceOffsets[face] = face * 4;
  return createMeshData({ positions: Float32Array.from(positions), faceOffsets, cornerVertices: Uint32Array.from(quads) });
}

function rotateAboutAxis(point, axisIndex, angle) {
  const first = (axisIndex + 1) % 3;
  const second = (axisIndex + 2) % 3;
  const cosine = Math.cos(angle);
  const sine = Math.sin(angle);
  const rotated = [...point];
  rotated[first] = point[first] * cosine - point[second] * sine;
  rotated[second] = point[first] * sine + point[second] * cosine;
  return rotated;
}

/**
 * Blender's Screw: every edge of the mesh is revolved about the axis through the origin, `steps` per iteration, turning by
 * `angle` degrees and rising by `lift` along the axis in each iteration. The faces of the input are not kept. A whole number of
 * turns with no lift closes the ring instead of repeating the first copy.
 */
export function screwMesh(mesh, { axis, axisOrigin = [0, 0, 0], angle, steps, iterations, lift, merge = false, mergeThreshold = 0.01, calcOrder = false }, limits) {
  const totalSteps = steps * iterations;
  const turns = angle * iterations / 360;
  const isClosed = lift === 0 && Math.abs(turns) >= 1 - FULL_TURN_TOLERANCE && Math.abs(turns - Math.round(turns)) < FULL_TURN_TOLERANCE;
  const copies = isClosed ? totalSteps : totalSteps + 1;
  limitError('screw', mesh.vertexCount * copies, mesh.edgeCount * totalSteps, limits, 'Lower steps or iterations, or revolve a smaller profile.');
  const axisIndex = AXIS_NAMES[axis];
  const stepAngle = angle * Math.PI / 180 / steps;
  const stepLift = lift / steps;
  const positions = [];
  for (let copy = 0; copy < copies; copy++) {
    for (let vertex = 0; vertex < mesh.vertexCount; vertex++) {
      const point = [
        mesh.positions[vertex * 3] - axisOrigin[0],
        mesh.positions[vertex * 3 + 1] - axisOrigin[1],
        mesh.positions[vertex * 3 + 2] - axisOrigin[2],
      ];
      const moved = rotateAboutAxis(point, axisIndex, stepAngle * copy);
      moved[0] += axisOrigin[0];
      moved[1] += axisOrigin[1];
      moved[2] += axisOrigin[2];
      moved[axisIndex] += stepLift * copy;
      positions.push(...moved);
    }
  }
  const quads = [];
  for (let step = 0; step < totalSteps; step++) {
    const current = step * mesh.vertexCount;
    const following = ((step + 1) % copies) * mesh.vertexCount;
    for (let edge = 0; edge < mesh.edgeCount; edge++) {
      const first = mesh.edgeVertices[edge * 2];
      const second = mesh.edgeVertices[edge * 2 + 1];
      quads.push(current + first, current + second, following + second, following + first);
    }
  }
  let resultMesh = meshFromQuads(positions, quads);
  if (merge) {
    resultMesh = mergeByDistance(resultMesh, mergeThreshold).mesh;
  }
  if (calcOrder) {
    resultMesh = recalculateNormals(resultMesh).mesh;
  }
  return { mesh: resultMesh, result: { steps: totalSteps, closed: isClosed } };
}

function crossProduct(first, second) {
  return [
    first[1] * second[2] - first[2] * second[1],
    first[2] * second[0] - first[0] * second[2],
    first[0] * second[1] - first[1] * second[0],
  ];
}

function normalized(vector) {
  const length = Math.hypot(...vector);
  return length > 0 ? vector.map(component => component / length) : vector;
}

/**
 * Blender's Wireframe: each face keeps a rim of width `thickness` along its edges. A vertex gets an inner and an outer copy
 * along its normal, split by `offset` (-1 puts the strut inside the surface, 1 outside), and each face edge becomes an inner
 * and an outer quad to the face's inset corners. `evenOffset` insets corners so every strut is as wide as the thickness.
 */
export function wireframeMesh(mesh, { thickness, offset, evenOffset, replace, boundary = false, creaseWeight, group, groupFactor = 0 }, limits) {
  const extraBoundaryFaces = boundary ? mesh.edgeCount : 0;
  const keptVertices = replace ? 0 : mesh.vertexCount;
  const keptFaces = replace ? 0 : mesh.faceCount;
  limitError('wireframe', keptVertices + mesh.vertexCount * 2 + mesh.cornerCount, keptFaces + mesh.cornerCount * 2 + extraBoundaryFaces, limits, 'Use a mesh with fewer faces.');
  const weights = group === undefined ? null : vertexGroupWeights(mesh, group);
  const normals = vertexNormals(mesh);
  const faceNormalValues = faceNormals(mesh).normals;
  const half = thickness / 2;
  const vertexHalf = vertex => (weights ? half * (groupFactor + (1 - groupFactor) * weights[vertex]) : half);
  const positions = [];
  if (!replace) positions.push(...mesh.positions);
  for (let vertex = 0; vertex < mesh.vertexCount; vertex++) {
    const localHalf = vertexHalf(vertex);
    for (const shift of [(offset - 1) * localHalf, (1 + offset) * localHalf]) {
      for (let axis = 0; axis < 3; axis++) positions.push(mesh.positions[vertex * 3 + axis] + normals[vertex * 3 + axis] * shift);
    }
  }
  const cornerBase = keptVertices + mesh.vertexCount * 2;
  const pointAt = vertex => [mesh.positions[vertex * 3], mesh.positions[vertex * 3 + 1], mesh.positions[vertex * 3 + 2]];
  for (let face = 0; face < mesh.faceCount; face++) {
    const start = mesh.faceOffsets[face];
    const end = mesh.faceOffsets[face + 1];
    const faceNormal = [...faceNormalValues.subarray(face * 3, face * 3 + 3)];
    for (let corner = start; corner < end; corner++) {
      const vertex = mesh.cornerVertices[corner];
      const localHalf = vertexHalf(vertex);
      const previous = pointAt(mesh.cornerVertices[corner === start ? end - 1 : corner - 1]);
      const next = pointAt(mesh.cornerVertices[corner + 1 === end ? start : corner + 1]);
      const here = pointAt(vertex);
      const incoming = normalized(here.map((value, axis) => value - previous[axis]));
      const outgoing = normalized(next.map((value, axis) => value - here[axis]));
      const insideIncoming = crossProduct(faceNormal, incoming);
      const insideOutgoing = crossProduct(faceNormal, outgoing);
      const sum = insideIncoming.map((value, axis) => value + insideOutgoing[axis]);
      const alignment = insideIncoming[0] * insideOutgoing[0] + insideIncoming[1] * insideOutgoing[1] + insideIncoming[2] * insideOutgoing[2];
      const inset = evenOffset ? sum.map(value => value * localHalf / Math.max(1 + alignment, 1e-3)) : normalized(sum).map(value => value * localHalf);
      for (let axis = 0; axis < 3; axis++) {
        positions.push(here[axis] + normals[vertex * 3 + axis] * offset * localHalf + inset[axis]);
      }
    }
  }
  const innerOf = vertex => keptVertices + vertex * 2;
  const outerOf = vertex => keptVertices + vertex * 2 + 1;
  const faceOffsets = [0];
  const cornerVertices = [];
  const addFace = vertices => {
    cornerVertices.push(...vertices);
    faceOffsets.push(cornerVertices.length);
  };
  if (!replace) {
    for (let face = 0; face < mesh.faceCount; face++) {
      addFace(Array.from(mesh.cornerVertices.subarray(mesh.faceOffsets[face], mesh.faceOffsets[face + 1])));
    }
  }
  const edgeTable = boundary ? edgeCornerTable(mesh) : null;
  for (let face = 0; face < mesh.faceCount; face++) {
    const start = mesh.faceOffsets[face];
    const end = mesh.faceOffsets[face + 1];
    for (let corner = start; corner < end; corner++) {
      const nextCorner = corner + 1 === end ? start : corner + 1;
      const here = mesh.cornerVertices[corner];
      const next = mesh.cornerVertices[nextCorner];
      addFace([cornerBase + corner, cornerBase + nextCorner, innerOf(next), innerOf(here)]);
      addFace([cornerBase + nextCorner, cornerBase + corner, outerOf(here), outerOf(next)]);
      if (boundary) {
        const edge = mesh.cornerEdges[corner];
        const uses = edgeTable.edgeOffsets[edge + 1] - edgeTable.edgeOffsets[edge];
        if (uses === 1) {
          addFace([innerOf(here), innerOf(next), outerOf(next), outerOf(here)]);
        }
      }
    }
  }
  let built = createMeshData({
    positions: Float32Array.from(positions), faceOffsets: Uint32Array.from(faceOffsets), cornerVertices: Uint32Array.from(cornerVertices),
  });
  if (creaseWeight !== undefined && creaseWeight > 0) {
    const crease = new Float32Array(built.edgeCount).fill(creaseWeight);
    built = createMeshData({
      positions: built.positions,
      faceOffsets: built.faceOffsets,
      cornerVertices: built.cornerVertices,
      edgeVertices: built.edgeVertices,
      cornerEdges: built.cornerEdges,
      attributes: {
        ...built.attributes,
        edge: { ...built.attributes.edge, crease: { data: crease, size: 1 } },
      },
    });
  }
  return {
    mesh: built,
    result: {},
  };
}

function perpendicularFrame(direction) {
  const smallest = direction.map(Math.abs).indexOf(Math.min(...direction.map(Math.abs)));
  const reference = [0, 0, 0];
  reference[smallest] = 1;
  const first = normalized(crossProduct(direction, reference));
  const second = crossProduct(direction, first);
  return [first, second];
}

/** One radius per vertex, from a number or a field expression, each of which must be above zero. */
function skinRadii(mesh, radius) {
  if (typeof radius === 'number') return new Float64Array(mesh.vertexCount).fill(radius);
  const { values } = evaluateField(radius, meshFieldContext(mesh, 'point'), { kind: 'scalar' });
  for (let vertex = 0; vertex < mesh.vertexCount; vertex++) {
    if (!(values[vertex] > 0) || !Number.isFinite(values[vertex])) {
      throw invalidField('radius', values[vertex], `above 0 at every vertex, such as 0.1 (vertex ${vertex} breaks this); change the radius field, for example wrap it in max`);
    }
  }
  return values;
}

function addSquareRing(positions, center, axisDir, radius) {
  const [across, up] = perpendicularFrame(axisDir);
  const base = positions.length / 3;
  for (const [acrossSign, upSign] of [[-1, -1], [1, -1], [1, 1], [-1, 1]]) {
    for (let axis = 0; axis < 3; axis++) {
      positions.push(center[axis] + (across[axis] * acrossSign + up[axis] * upSign) * radius);
    }
  }
  return [base, base + 1, base + 2, base + 3];
}

function hubPoint(positions, index) {
  return [positions[index * 3], positions[index * 3 + 1], positions[index * 3 + 2]];
}

function subtractVec(first, second) {
  return [first[0] - second[0], first[1] - second[1], first[2] - second[2]];
}

function dotVec(first, second) {
  return first[0] * second[0] + first[1] * second[1] + first[2] * second[2];
}

function wrapJunctionHull(positions, portList, portNormals, hullScale, addPolygon) {
  const hubVertices = portList.flat();
  const owned = new Set();
  const frontier = [];
  for (let portIndex = 0; portIndex < portList.length; portIndex++) {
    const port = portList[portIndex];
    const normal = portNormals[portIndex];
    for (let side = 0; side < 4; side++) {
      const a = port[side];
      const b = port[(side + 1) % 4];
      owned.add(`${a}:${b}`);
      frontier.push({ a: b, b: a, prevNormal: normal });
    }
  }
  const epsilon = Math.max(hullScale, 1e-6) * 1e-5;
  while (frontier.length > 0) {
    const { a, b } = frontier.pop();
    if (owned.has(`${a}:${b}`)) continue;
    const pa = hubPoint(positions, a);
    const pb = hubPoint(positions, b);
    const ab = subtractVec(pb, pa);
    const abLen = Math.hypot(...ab);
    if (!(abLen > 0)) continue;
    const abDir = ab.map(v => v / abLen);
    let bestSupporting = -1;
    let bestCoplanarAngle = -Infinity;
    let bestCoplanarLength = Infinity;
    let fallbackVertex = -1;
    let fallbackMaxAbove = Infinity;
    for (const candidate of hubVertices) {
      if (candidate === a || candidate === b) continue;
      if (owned.has(`${b}:${candidate}`) || owned.has(`${candidate}:${a}`)) continue;
      const pc = hubPoint(positions, candidate);
      const ac = subtractVec(pc, pa);
      const rawNormal = crossProduct(ab, ac);
      const area = Math.hypot(...rawNormal);
      if (!(area > 1e-12 * abLen)) continue;
      const normal = rawNormal.map(v => v / area);
      let maxAbove = -Infinity;
      for (const x of hubVertices) {
        if (x === a || x === b || x === candidate) continue;
        const above = dotVec(normal, subtractVec(hubPoint(positions, x), pa));
        if (above > maxAbove) maxAbove = above;
      }
      if (maxAbove < fallbackMaxAbove) {
        fallbackMaxAbove = maxAbove;
        fallbackVertex = candidate;
      }
      if (maxAbove <= epsilon) {
        const acLen = Math.hypot(...ac);
        const angleScore = dotVec(abDir, ac.map(v => v / acLen));
        if (angleScore > bestCoplanarAngle + 1e-9 || (Math.abs(angleScore - bestCoplanarAngle) <= 1e-9 && acLen < bestCoplanarLength)) {
          bestCoplanarAngle = angleScore;
          bestCoplanarLength = acLen;
          bestSupporting = candidate;
        }
      }
    }
    const chosen = bestSupporting !== -1 ? bestSupporting : fallbackVertex;
    if (chosen === -1) throw invalidField('mode', 'branch', 'incident edges whose vertex positions form distinct non-degenerate branches', RangeError);
    addPolygon([a, b, chosen]);
    owned.add(`${a}:${b}`);
    owned.add(`${b}:${chosen}`);
    owned.add(`${chosen}:${a}`);
    frontier.push({ a: chosen, b, prevNormal: null }, { a, b: chosen, prevNormal: null });
  }
}

function alignDestinationPort(positions, srcPort, dstPortCcwToSrc) {
  const reversed = [dstPortCcwToSrc[0], dstPortCcwToSrc[3], dstPortCcwToSrc[2], dstPortCcwToSrc[1]];
  let bestShift = 0;
  let bestDistance = Infinity;
  for (let shift = 0; shift < 4; shift++) {
    let total = 0;
    for (let k = 0; k < 4; k++) {
      const pa = hubPoint(positions, srcPort[k]);
      const pb = hubPoint(positions, reversed[(k + shift) % 4]);
      total += (pa[0] - pb[0]) ** 2 + (pa[1] - pb[1]) ** 2 + (pa[2] - pb[2]) ** 2;
    }
    if (total < bestDistance) {
      bestDistance = total;
      bestShift = shift;
    }
  }
  return [0, 1, 2, 3].map(k => reversed[(k + bestShift) % 4]);
}

function readSkinEdges(mesh) {
  const edges = [];
  for (let edge = 0; edge < mesh.edgeCount; edge++) {
    const firstVertex = mesh.edgeVertices[edge * 2];
    const secondVertex = mesh.edgeVertices[edge * 2 + 1];
    const start = hubPoint(mesh.positions, firstVertex);
    const finish = hubPoint(mesh.positions, secondVertex);
    const delta = subtractVec(finish, start);
    const length = Math.hypot(...delta);
    if (length < MINIMUM_EDGE_LENGTH) throw new RangeError(`skin edge ${edge} has no length. Weld the mesh first.`);
    edges.push({ firstVertex, secondVertex, start, finish, delta, length, dir: delta.map(v => v / length) });
  }
  return edges;
}

function skinBranchMesh(mesh, radii, { branchSmoothing = 0 }, limits) {
  if (mesh.edgeCount === 0) throw invalidField('mode', 'branch', 'a mesh with at least one edge, or use mode "tubes"', RangeError);
  const edges = readSkinEdges(mesh);
  const adjacency = Array.from({ length: mesh.vertexCount }, () => []);
  edges.forEach((entry, edge) => {
    adjacency[entry.firstVertex].push({ edge, neighbor: entry.secondVertex, dir: entry.dir, length: entry.length });
    adjacency[entry.secondVertex].push({ edge, neighbor: entry.firstVertex, dir: entry.dir.map(v => -v), length: entry.length });
  });
  const positions = [];
  const faceOffsets = [0];
  const cornerVertices = [];
  const addPolygon = vertices => {
    cornerVertices.push(...vertices);
    faceOffsets.push(cornerVertices.length);
  };
  const edgePorts = Array.from({ length: mesh.edgeCount }, () => ({ start: null, finish: null }));
  let junctions = 0;
  for (let vertex = 0; vertex < mesh.vertexCount; vertex++) {
    const links = adjacency[vertex];
    if (links.length === 0) continue;
    const center = hubPoint(mesh.positions, vertex);
    const radius = radii[vertex];
    if (links.length === 1) {
      const ring = addSquareRing(positions, center, links[0].dir, radius);
      addPolygon([ring[0], ring[3], ring[2], ring[1]]);
      const slot = edges[links[0].edge].firstVertex === vertex ? 'start' : 'finish';
      edgePorts[links[0].edge][slot] = ring;
      continue;
    }
    if (links.length === 2 && dotVec(links[0].dir, links[1].dir) <= 0.9) {
      const bisector = normalized(subtractVec(links[1].dir, links[0].dir));
      const axis = Math.hypot(...bisector) > 1e-6 ? bisector : links[1].dir;
      const ring = addSquareRing(positions, center, axis, radius);
      const port1 = ring;
      const port0 = [ring[0], ring[3], ring[2], ring[1]];
      edgePorts[links[0].edge][edges[links[0].edge].firstVertex === vertex ? 'start' : 'finish'] = port0;
      edgePorts[links[1].edge][edges[links[1].edge].firstVertex === vertex ? 'start' : 'finish'] = port1;
      continue;
    }
    junctions++;
    const minLength = Math.min(...links.map(link => link.length));
    let maxDot = -1;
    for (let i = 0; i < links.length; i++) {
      for (let j = i + 1; j < links.length; j++) {
        maxDot = Math.max(maxDot, dotVec(links[i].dir, links[j].dir));
      }
    }
    const thetaMin = Math.max(0.05, Math.acos(Math.min(0.999, Math.max(-1, maxDot))));
    const hubOffset = Math.min(radius * 1.4, 0.42 * minLength);
    const portRadius = Math.max(1e-4 * radius, Math.min(radius, 0.85 * (hubOffset / Math.SQRT2) * Math.tan(thetaMin / 2)));
    const portList = [];
    const portNormals = [];
    for (const link of links) {
      const portCenter = center.map((coordinate, axis) => coordinate + link.dir[axis] * hubOffset);
      const port = addSquareRing(positions, portCenter, link.dir, portRadius);
      portList.push(port);
      portNormals.push(link.dir);
      edgePorts[link.edge][edges[link.edge].firstVertex === vertex ? 'start' : 'finish'] = port;
    }
    wrapJunctionHull(positions, portList, portNormals, hubOffset, addPolygon);
  }
  for (let edge = 0; edge < mesh.edgeCount; edge++) {
    const src = edgePorts[edge].start;
    const dst = alignDestinationPort(positions, src, edgePorts[edge].finish);
    for (let k = 0; k < 4; k++) {
      const next = (k + 1) % 4;
      addPolygon([src[k], src[next], dst[next], dst[k]]);
    }
  }
  limitError('skin', positions.length / 3, faceOffsets.length - 1, limits, 'Skin a mesh with fewer edges or vertices.');
  let built = createMeshData({
    positions: Float32Array.from(positions),
    faceOffsets: Uint32Array.from(faceOffsets),
    cornerVertices: Uint32Array.from(cornerVertices),
  });
  if (branchSmoothing > 0) {
    const factor = Math.max(0.01, Math.min(0.45, 0.45 * branchSmoothing));
    const iterations = Math.max(1, Math.round(branchSmoothing * 4));
    built = withPositions(built, smoothLaplacianDeform(built, {
      factor, iterations, preserveVolume: true, pinBoundary: false,
    }));
  }
  return { mesh: built, result: { tubes: mesh.edgeCount, junctions } };
}

/**
 * Blender's Skin: mode "tubes" puts a closed square tube on every edge; mode "branch" joins junctions of arbitrary degree
 * into a closed manifold hull with optional Laplacian smoothing.
 */
export function skinMesh(mesh, { radius, mode = 'tubes', branchSmoothing = 0 }, limits) {
  const radii = skinRadii(mesh, radius);
  if (mode === 'branch') return skinBranchMesh(mesh, radii, { branchSmoothing }, limits);
  limitError('skin', mesh.edgeCount * 8, mesh.edgeCount * 6, limits, 'Skin a mesh with fewer edges.');
  const edges = readSkinEdges(mesh);
  const positions = [];
  const quads = [];
  const caps = [];
  for (const { firstVertex, secondVertex, start, finish, dir } of edges) {
    const [across, up] = perpendicularFrame(dir);
    const base = positions.length / 3;
    for (const [point, size] of [[start, radii[firstVertex]], [finish, radii[secondVertex]]]) {
      for (const [acrossSign, upSign] of [[-1, -1], [1, -1], [1, 1], [-1, 1]]) {
        for (let axis = 0; axis < 3; axis++) positions.push(point[axis] + (across[axis] * acrossSign + up[axis] * upSign) * size);
      }
    }
    for (let side = 0; side < 4; side++) {
      const following = (side + 1) % 4;
      quads.push(base + side, base + following, base + 4 + following, base + 4 + side);
    }
    caps.push([base + 3, base + 2, base + 1, base], [base + 4, base + 5, base + 6, base + 7]);
  }
  const faceOffsets = [0];
  const cornerVertices = [];
  for (let index = 0; index < quads.length; index += 4) {
    cornerVertices.push(quads[index], quads[index + 1], quads[index + 2], quads[index + 3]);
    faceOffsets.push(cornerVertices.length);
  }
  for (const cap of caps) {
    cornerVertices.push(...cap);
    faceOffsets.push(cornerVertices.length);
  }
  return {
    mesh: createMeshData({
      positions: Float32Array.from(positions), faceOffsets: Uint32Array.from(faceOffsets), cornerVertices: Uint32Array.from(cornerVertices),
    }),
    result: { tubes: mesh.edgeCount },
  };
}

export function normalizeGeneratorEdit(edit, normalized, index, { finiteNumber, checkedField }) {
  switch (edit.op) {
    case 'screw':
      normalized.axis = editDefault(edit.axis, 'z');
      editAxis(normalized.axis, index);
      normalized.axisOrigin = editVector3(edit.axisOrigin, index, 'axisOrigin', finiteNumber, [0, 0, 0]);
      normalized.angle = edit.angle === undefined ? 360 : finiteNumber(edit.angle, index, 'angle', { minimum: -3600, maximum: 3600 });
      normalized.steps = edit.steps === undefined ? 16 : editInteger(edit.steps, index, 'steps', 1, MAX_SCREW_STEPS);
      normalized.iterations = edit.iterations === undefined ? 1 : editInteger(edit.iterations, index, 'iterations', 1, MAX_SCREW_ITERATIONS);
      normalized.lift = edit.lift === undefined ? 0 : finiteNumber(edit.lift, index, 'lift', { minimum: -1e4, maximum: 1e4 });
      normalized.merge = editBoolean(editDefault(edit.merge, false), index, 'merge');
      normalized.mergeThreshold = edit.mergeThreshold === undefined ? 0.01 : finiteNumber(edit.mergeThreshold, index, 'mergeThreshold', { minimum: 0, maximum: 100, exclusiveMinimum: true });
      normalized.calcOrder = editBoolean(editDefault(edit.calcOrder, false), index, 'calcOrder');
      break;
    case 'wireframe':
      normalized.thickness = edit.thickness === undefined ? 0.02 : finiteNumber(edit.thickness, index, 'thickness', { minimum: 0, maximum: 1e3, exclusiveMinimum: true });
      normalized.offset = edit.offset === undefined ? 0 : finiteNumber(edit.offset, index, 'offset', { minimum: -1, maximum: 1 });
      normalized.evenOffset = editDefault(edit.evenOffset, true);
      normalized.replace = editDefault(edit.replace, true);
      normalized.boundary = editBoolean(editDefault(edit.boundary, false), index, 'boundary');
      editBoolean(normalized.evenOffset, index, 'evenOffset');
      editBoolean(normalized.replace, index, 'replace');
      if (edit.creaseWeight !== undefined) {
        normalized.creaseWeight = finiteNumber(edit.creaseWeight, index, 'creaseWeight', { minimum: 0, maximum: 1 });
      }
      if (edit.group !== undefined) {
        normalized.group = editGroupName(edit.group, index);
      }
      normalized.groupFactor = edit.groupFactor === undefined ? 0 : finiteNumber(edit.groupFactor, index, 'groupFactor', { minimum: 0, maximum: 1 });
      break;
    case 'skin':
      if (edit.radius === undefined) {
        normalized.radius = 0.1;
      } else if (typeof edit.radius === 'number') {
        normalized.radius = finiteNumber(edit.radius, index, 'radius', { minimum: 0, maximum: 1e3, exclusiveMinimum: true });
      } else {
        normalized.radius = checkedField(edit.radius, index, 'radius', 'scalar');
      }
      normalized.mode = editDefault(edit.mode, 'tubes');
      if (!SKIN_MODES.includes(normalized.mode)) {
        throw editField(index, 'mode', normalized.mode, `one of ${SKIN_MODES.join(', ')}`);
      }
      normalized.branchSmoothing = edit.branchSmoothing === undefined ? 0 : finiteNumber(edit.branchSmoothing, index, 'branchSmoothing', { minimum: 0, maximum: 1 });
      break;
  }
}

export const GENERATOR_RUNNERS = Object.freeze({ screw: screwMesh, wireframe: wireframeMesh, skin: skinMesh });

import { edgeCornerTable } from './mesh-topology.js';
import { vertexGroupWeights } from './mesh-data.js';
import { withPositions } from './mesh-field-edits.js';
import { faceNormals } from './mesh-normals.js';
import { triangulateMesh } from './mesh-render.js';
import { createMeshQueryIndex } from './mesh-query.js';
import { registerModifierNormalizer, registerModifierRunner } from './mesh-modifiers.js';
import {
  clampUnit,
  editBoolean,
  editDefault,
  editField,
  editGeometrySource,
  editGroupName,
  editInteger,
  normalizePlacement,
} from './mesh-edit-field.js';
import { resolveGeometryReference } from './mesh-data-transfer.js';

// Corrective Smooth and Surface Deform modifiers: detail-preserving post-deformation smoothing and barycentric
// weighted cage/surface deformation from a matching rest/deformed surface pair.

export const CORRECTIVE_SMOOTH_TYPES = Object.freeze(['simple', 'length_weight']);
const MAX_SMOOTH_ITERATIONS = 64;
const MAX_SURFACE_BIND_TRIANGLES = 16;

function normalizedVec(x, y, z) {
  const length = Math.hypot(x, y, z);
  return length > 1e-9 ? [x / length, y / length, z / length] : null;
}

function crossVec(a, b) {
  return [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
}

function dotVec(a, b) {
  return a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
}

function buildVertexAdjacency(mesh) {
  const neighbors = Array.from({ length: mesh.vertexCount }, () => []);
  for (let edge = 0; edge < mesh.edgeCount; edge++) {
    const first = mesh.edgeVertices[edge * 2];
    const second = mesh.edgeVertices[edge * 2 + 1];
    neighbors[first].push(second);
    neighbors[second].push(first);
  }
  return neighbors;
}

function boundaryVerticesMask(mesh) {
  const table = edgeCornerTable(mesh);
  const pinned = new Uint8Array(mesh.vertexCount);
  for (let edge = 0; edge < mesh.edgeCount; edge++) {
    if (table.edgeOffsets[edge + 1] - table.edgeOffsets[edge] === 1) {
      pinned[mesh.edgeVertices[edge * 2]] = 1;
      pinned[mesh.edgeVertices[edge * 2 + 1]] = 1;
    }
  }
  return pinned;
}

function laplacianSmoothPositions(sourcePositions, mesh, neighbors, { factor, iterations, smoothType, pinned }) {
  let current = Float64Array.from(sourcePositions);
  let next = new Float64Array(current.length);
  for (let iteration = 0; iteration < iterations; iteration++) {
    for (let vertex = 0; vertex < mesh.vertexCount; vertex++) {
      const list = neighbors[vertex];
      const base = vertex * 3;
      if ((pinned && pinned[vertex]) || list.length === 0) {
        next[base] = current[base];
        next[base + 1] = current[base + 1];
        next[base + 2] = current[base + 2];
        continue;
      }
      let sumX = 0;
      let sumY = 0;
      let sumZ = 0;
      let weightTotal = 0;
      for (let index = 0; index < list.length; index++) {
        const neighbor = list[index] * 3;
        let edgeWeight = 1;
        if (smoothType === 'length_weight') {
          const distance = Math.hypot(
            current[neighbor] - current[base],
            current[neighbor + 1] - current[base + 1],
            current[neighbor + 2] - current[base + 2],
          );
          edgeWeight = 1 / Math.max(distance, 1e-6);
        }
        sumX += current[neighbor] * edgeWeight;
        sumY += current[neighbor + 1] * edgeWeight;
        sumZ += current[neighbor + 2] * edgeWeight;
        weightTotal += edgeWeight;
      }
      if (!(weightTotal > 0)) {
        next[base] = current[base];
        next[base + 1] = current[base + 1];
        next[base + 2] = current[base + 2];
        continue;
      }
      const avgX = sumX / weightTotal;
      const avgY = sumY / weightTotal;
      const avgZ = sumZ / weightTotal;
      next[base] = current[base] + factor * (avgX - current[base]);
      next[base + 1] = current[base + 1] + factor * (avgY - current[base + 1]);
      next[base + 2] = current[base + 2] + factor * (avgZ - current[base + 2]);
    }
    const swap = current;
    current = next;
    next = swap;
  }
  return current;
}

function accumulateVertexNormals(mesh, positions) {
  const normals = new Float64Array(mesh.vertexCount * 3);
  for (let face = 0; face < mesh.faceCount; face++) {
    const start = mesh.faceOffsets[face];
    const end = mesh.faceOffsets[face + 1];
    if (end - start < 3) continue;
    const anchor = mesh.cornerVertices[start] * 3;
    let fnX = 0;
    let fnY = 0;
    let fnZ = 0;
    for (let corner = start + 1; corner + 1 < end; corner++) {
      const next = mesh.cornerVertices[corner] * 3;
      const far = mesh.cornerVertices[corner + 1] * 3;
      const abX = positions[next] - positions[anchor];
      const abY = positions[next + 1] - positions[anchor + 1];
      const abZ = positions[next + 2] - positions[anchor + 2];
      const acX = positions[far] - positions[anchor];
      const acY = positions[far + 1] - positions[anchor + 1];
      const acZ = positions[far + 2] - positions[anchor + 2];
      fnX += abY * acZ - abZ * acY;
      fnY += abZ * acX - abX * acZ;
      fnZ += abX * acY - abY * acX;
    }
    for (let corner = start; corner < end; corner++) {
      const target = mesh.cornerVertices[corner] * 3;
      normals[target] += fnX;
      normals[target + 1] += fnY;
      normals[target + 2] += fnZ;
    }
  }
  return normals;
}

function vertexTangentFrame(vertex, positions, normals, neighbors) {
  const base = vertex * 3;
  const normal = normalizedVec(normals[base], normals[base + 1], normals[base + 2]) ?? [0, 1, 0];
  let tangent = null;
  const list = neighbors[vertex];
  for (let index = 0; index < list.length; index++) {
    const neighbor = list[index] * 3;
    const ex = positions[neighbor] - positions[base];
    const ey = positions[neighbor + 1] - positions[base + 1];
    const ez = positions[neighbor + 2] - positions[base + 2];
    const proj = ex * normal[0] + ey * normal[1] + ez * normal[2];
    tangent = normalizedVec(ex - normal[0] * proj, ey - normal[1] * proj, ez - normal[2] * proj);
    if (tangent) break;
  }
  if (!tangent) {
    const fallback = Math.abs(normal[0]) < 0.9 ? [1, 0, 0] : [0, 1, 0];
    const proj = dotVec(fallback, normal);
    tangent = normalizedVec(
      fallback[0] - normal[0] * proj,
      fallback[1] - normal[1] * proj,
      fallback[2] - normal[2] * proj,
    ) ?? [1, 0, 0];
  }
  const bitangent = crossVec(normal, tangent);
  return [tangent, bitangent, normal];
}

/**
 * Corrective Smooth: Laplacian smooth on deformed meshes with optional tangent-space detail restoration from a rest pose.
 */
export function correctiveSmooth(mesh, {
  factor = 0.5,
  iterations = 5,
  smoothType = 'simple',
  scale = 1,
  onlySmooth = false,
  pinBoundaries = false,
  group,
  invertGroup = false,
}, restMesh = null) {
  const neighbors = buildVertexAdjacency(mesh);
  const pinned = pinBoundaries ? boundaryVerticesMask(mesh) : null;
  const groupWeights = group === undefined ? null : vertexGroupWeights(mesh, group);
  const smoothedCurrent = laplacianSmoothPositions(mesh.positions, mesh, neighbors, { factor, iterations, smoothType, pinned });

  let smoothedRest = null;
  let restNormals = null;
  let currentNormals = null;
  const preserveDetail = Boolean(restMesh && !onlySmooth);
  if (preserveDetail) {
    if (restMesh.vertexCount !== mesh.vertexCount) {
      throw new RangeError(`corrective_smooth rest mesh vertex count (${restMesh.vertexCount}) does not match mesh (${mesh.vertexCount}).`);
    }
    smoothedRest = laplacianSmoothPositions(restMesh.positions, mesh, neighbors, { factor, iterations, smoothType, pinned });
    restNormals = accumulateVertexNormals(mesh, smoothedRest);
    currentNormals = accumulateVertexNormals(mesh, smoothedCurrent);
  }

  const out = new Float32Array(mesh.positions.length);
  for (let vertex = 0; vertex < mesh.vertexCount; vertex++) {
    const base = vertex * 3;
    let targetX = smoothedCurrent[base];
    let targetY = smoothedCurrent[base + 1];
    let targetZ = smoothedCurrent[base + 2];

    if (preserveDetail && !(pinned && pinned[vertex])) {
      const restFrame = vertexTangentFrame(vertex, smoothedRest, restNormals, neighbors);
      const currentFrame = vertexTangentFrame(vertex, smoothedCurrent, currentNormals, neighbors);
      const delta = [
        restMesh.positions[base] - smoothedRest[base],
        restMesh.positions[base + 1] - smoothedRest[base + 1],
        restMesh.positions[base + 2] - smoothedRest[base + 2],
      ];
      const localT = dotVec(delta, restFrame[0]) * scale;
      const localB = dotVec(delta, restFrame[1]) * scale;
      const localN = dotVec(delta, restFrame[2]) * scale;
      targetX += currentFrame[0][0] * localT + currentFrame[1][0] * localB + currentFrame[2][0] * localN;
      targetY += currentFrame[0][1] * localT + currentFrame[1][1] * localB + currentFrame[2][1] * localN;
      targetZ += currentFrame[0][2] * localT + currentFrame[1][2] * localB + currentFrame[2][2] * localN;
    }

    const rawWeight = groupWeights ? clampUnit(groupWeights[vertex]) : 1;
    const weight = groupWeights && invertGroup ? 1 - rawWeight : rawWeight;
    out[base] = mesh.positions[base] + (targetX - mesh.positions[base]) * weight;
    out[base + 1] = mesh.positions[base + 1] + (targetY - mesh.positions[base + 1]) * weight;
    out[base + 2] = mesh.positions[base + 2] + (targetZ - mesh.positions[base + 2]) * weight;
  }

  return { mesh: withPositions(mesh, out), result: { usedRest: preserveDetail } };
}

function closestPointOnTriangle(point, vertexA, vertexB, vertexC) {
  const abX = vertexB[0] - vertexA[0];
  const abY = vertexB[1] - vertexA[1];
  const abZ = vertexB[2] - vertexA[2];
  const acX = vertexC[0] - vertexA[0];
  const acY = vertexC[1] - vertexA[1];
  const acZ = vertexC[2] - vertexA[2];
  const apX = point[0] - vertexA[0];
  const apY = point[1] - vertexA[1];
  const apZ = point[2] - vertexA[2];

  const d1 = abX * apX + abY * apY + abZ * apZ;
  const d2 = acX * apX + acY * apY + acZ * apZ;
  if (d1 <= 0 && d2 <= 0) return { closest: vertexA, barycentric: [1, 0, 0] };

  const bpX = point[0] - vertexB[0];
  const bpY = point[1] - vertexB[1];
  const bpZ = point[2] - vertexB[2];
  const d3 = abX * bpX + abY * bpY + abZ * bpZ;
  const d4 = acX * bpX + acY * bpY + acZ * bpZ;
  if (d3 >= 0 && d4 <= d3) return { closest: vertexB, barycentric: [0, 1, 0] };

  const vc = d1 * d4 - d3 * d2;
  if (vc <= 0 && d1 >= 0 && d3 <= 0) {
    const v = d1 / (d1 - d3);
    return { closest: [vertexA[0] + v * abX, vertexA[1] + v * abY, vertexA[2] + v * abZ], barycentric: [1 - v, v, 0] };
  }

  const cpX = point[0] - vertexC[0];
  const cpY = point[1] - vertexC[1];
  const cpZ = point[2] - vertexC[2];
  const d5 = abX * cpX + abY * cpY + abZ * cpZ;
  const d6 = acX * cpX + acY * cpY + acZ * cpZ;
  if (d6 >= 0 && d5 <= d6) return { closest: vertexC, barycentric: [0, 0, 1] };

  const vb = d5 * d2 - d1 * d6;
  if (vb <= 0 && d2 >= 0 && d6 <= 0) {
    const w = d2 / (d2 - d6);
    return { closest: [vertexA[0] + w * acX, vertexA[1] + w * acY, vertexA[2] + w * acZ], barycentric: [1 - w, 0, w] };
  }

  const va = d3 * d6 - d5 * d4;
  if (va <= 0 && (d4 - d3) >= 0 && (d5 - d6) >= 0) {
    const w = (d4 - d3) / ((d4 - d3) + (d5 - d6));
    return {
      closest: [vertexB[0] + w * (vertexC[0] - vertexB[0]), vertexB[1] + w * (vertexC[1] - vertexB[1]), vertexB[2] + w * (vertexC[2] - vertexB[2])],
      barycentric: [0, 1 - w, w],
    };
  }

  const denom = 1 / (va + vb + vc);
  const v = vb * denom;
  const w = vc * denom;
  const u = 1 - v - w;
  return {
    closest: [vertexA[0] + abX * v + acX * w, vertexA[1] + abY * v + acY * w, vertexA[2] + abZ * v + acZ * w],
    barycentric: [u, v, w],
  };
}

function triangleFrame(vertexA, vertexB, vertexC) {
  const edge1 = normalizedVec(vertexB[0] - vertexA[0], vertexB[1] - vertexA[1], vertexB[2] - vertexA[2]);
  if (!edge1) return null;
  const rawNormal = crossVec(
    [vertexB[0] - vertexA[0], vertexB[1] - vertexA[1], vertexB[2] - vertexA[2]],
    [vertexC[0] - vertexA[0], vertexC[1] - vertexA[1], vertexC[2] - vertexA[2]],
  );
  const normal = normalizedVec(rawNormal[0], rawNormal[1], rawNormal[2]);
  if (!normal) return null;
  const edge2 = crossVec(normal, edge1);
  return [edge1, edge2, normal];
}

function vertexPoint(positions, vertex) {
  const offset = vertex * 3;
  return [positions[offset], positions[offset + 1], positions[offset + 2]];
}

/**
 * Surface Deform: binds each vertex smoothly to the local rest triangles of a target surface and carries it into the
 * deformed target pose via inverse-distance weighted barycentric tangent frames.
 */
export function surfaceDeform(mesh, restTargetMesh, targetMesh, {
  falloff = 4,
  strength = 1,
  maxDistance,
  group,
  invertGroup = false,
}) {
  if (targetMesh.vertexCount !== restTargetMesh.vertexCount || targetMesh.faceCount !== restTargetMesh.faceCount) {
    throw new RangeError(
      `surface_deform target (${targetMesh.vertexCount} vertices, ${targetMesh.faceCount} faces) must match restTarget topology (${restTargetMesh.vertexCount} vertices, ${restTargetMesh.faceCount} faces).`,
    );
  }
  if (restTargetMesh.faceCount === 0) {
    return { mesh: withPositions(mesh, new Float32Array(mesh.positions)), result: { boundVertices: 0 } };
  }

  const { triangleCorners } = triangulateMesh(restTargetMesh, faceNormals(restTargetMesh).normals);
  const triCount = triangleCorners.length / 3;
  const indices = new Uint32Array(triangleCorners.length);
  const incidentTris = Array.from({ length: restTargetMesh.vertexCount }, () => []);
  for (let tri = 0; tri < triCount; tri++) {
    for (let k = 0; k < 3; k++) {
      const vertex = restTargetMesh.cornerVertices[triangleCorners[tri * 3 + k]];
      indices[tri * 3 + k] = vertex;
      incidentTris[vertex].push(tri);
    }
  }

  const groupWeights = group === undefined ? null : vertexGroupWeights(mesh, group);
  const query = createMeshQueryIndex({ positions: new Float32Array(restTargetMesh.positions), indices });
  const out = new Float32Array(mesh.positions.length);
  let boundVertices = 0;

  try {
    for (let vertex = 0; vertex < mesh.vertexCount; vertex++) {
      const base = vertex * 3;
      const point = [mesh.positions[base], mesh.positions[base + 1], mesh.positions[base + 2]];
      const hitResult = query.nearest(point, { maxDistance });
      if (!hitResult.hit) {
        out[base] = point[0];
        out[base + 1] = point[1];
        out[base + 2] = point[2];
        continue;
      }

      const seedTri = hitResult.hit.triangle;
      const candidates = [seedTri];
      const seen = new Set(candidates);
      for (let corner = 0; corner < 3; corner++) {
        const triVertex = indices[seedTri * 3 + corner];
        const tris = incidentTris[triVertex];
        for (let t = 0; t < tris.length && candidates.length < MAX_SURFACE_BIND_TRIANGLES; t++) {
          if (!seen.has(tris[t])) {
            seen.add(tris[t]);
            candidates.push(tris[t]);
          }
        }
      }

      let accX = 0;
      let accY = 0;
      let accZ = 0;
      let weightSum = 0;

      for (let cIndex = 0; cIndex < candidates.length; cIndex++) {
        const tri = candidates[cIndex];
        const i0 = indices[tri * 3];
        const i1 = indices[tri * 3 + 1];
        const i2 = indices[tri * 3 + 2];
        const ra = vertexPoint(restTargetMesh.positions, i0);
        const rb = vertexPoint(restTargetMesh.positions, i1);
        const rc = vertexPoint(restTargetMesh.positions, i2);
        const restFrame = triangleFrame(ra, rb, rc);
        if (!restFrame) continue;
        const da = vertexPoint(targetMesh.positions, i0);
        const db = vertexPoint(targetMesh.positions, i1);
        const dc = vertexPoint(targetMesh.positions, i2);
        const defFrame = triangleFrame(da, db, dc);
        if (!defFrame) continue;

        const { closest, barycentric } = closestPointOnTriangle(point, ra, rb, rc);
        const offset = [point[0] - closest[0], point[1] - closest[1], point[2] - closest[2]];
        const dist = Math.hypot(offset[0], offset[1], offset[2]);
        const weight = 1 / Math.pow(dist + 1e-4, falloff);

        const localU = dotVec(offset, restFrame[0]);
        const localV = dotVec(offset, restFrame[1]);
        const localW = dotVec(offset, restFrame[2]);

        const baseX = da[0] * barycentric[0] + db[0] * barycentric[1] + dc[0] * barycentric[2];
        const baseY = da[1] * barycentric[0] + db[1] * barycentric[1] + dc[1] * barycentric[2];
        const baseZ = da[2] * barycentric[0] + db[2] * barycentric[1] + dc[2] * barycentric[2];

        const movedX = baseX + defFrame[0][0] * localU + defFrame[1][0] * localV + defFrame[2][0] * localW;
        const movedY = baseY + defFrame[0][1] * localU + defFrame[1][1] * localV + defFrame[2][1] * localW;
        const movedZ = baseZ + defFrame[0][2] * localU + defFrame[1][2] * localV + defFrame[2][2] * localW;

        accX += movedX * weight;
        accY += movedY * weight;
        accZ += movedZ * weight;
        weightSum += weight;
      }

      if (!(weightSum > 0)) {
        out[base] = point[0];
        out[base + 1] = point[1];
        out[base + 2] = point[2];
        continue;
      }

      boundVertices++;
      const deformedX = accX / weightSum;
      const deformedY = accY / weightSum;
      const deformedZ = accZ / weightSum;
      const rawGroup = groupWeights ? clampUnit(groupWeights[vertex]) : 1;
      const groupWeight = groupWeights && invertGroup ? 1 - rawGroup : rawGroup;
      const blend = strength * groupWeight;
      out[base] = point[0] + (deformedX - point[0]) * blend;
      out[base + 1] = point[1] + (deformedY - point[1]) * blend;
      out[base + 2] = point[2] + (deformedZ - point[2]) * blend;
    }
  } finally {
    query.dispose();
  }

  return { mesh: withPositions(mesh, out), result: { boundVertices } };
}

function normalizeCorrectiveSmoothEdit(edit, normalized, index, { finiteNumber }) {
  normalized.factor = edit.factor === undefined
    ? 0.5
    : finiteNumber(edit.factor, index, 'factor', { minimum: 0, maximum: 1 });
  normalized.iterations = edit.iterations === undefined
    ? 5
    : editInteger(edit.iterations, index, 'iterations', 1, MAX_SMOOTH_ITERATIONS);
  normalized.smoothType = editDefault(edit.smoothType, 'simple');
  if (!CORRECTIVE_SMOOTH_TYPES.includes(normalized.smoothType)) {
    throw editField(index, 'smoothType', normalized.smoothType, `one of ${CORRECTIVE_SMOOTH_TYPES.join(', ')}`);
  }
  normalized.scale = edit.scale === undefined
    ? 1
    : finiteNumber(edit.scale, index, 'scale', { minimum: 0, maximum: 2 });
  normalized.onlySmooth = editBoolean(edit.onlySmooth, index, 'onlySmooth') ?? false;
  normalized.pinBoundaries = editBoolean(edit.pinBoundaries, index, 'pinBoundaries') ?? false;
  if (edit.rest !== undefined) normalized.rest = editGeometrySource(edit.rest, index, 'rest');
  if (edit.group !== undefined) normalized.group = editGroupName(edit.group, index, 'group', 'smooth');
  normalized.invertGroup = editBoolean(edit.invertGroup, index, 'invertGroup') ?? false;
}

function normalizeSurfaceDeformEdit(edit, normalized, index, { finiteNumber }) {
  normalized.restTarget = editGeometrySource(edit.restTarget, index, 'restTarget');
  normalized.target = editGeometrySource(edit.target, index, 'target');
  normalizePlacement(edit, normalized, index, finiteNumber);
  normalized.falloff = edit.falloff === undefined
    ? 4
    : finiteNumber(edit.falloff, index, 'falloff', { minimum: 2, maximum: 16 });
  normalized.strength = edit.strength === undefined
    ? 1
    : finiteNumber(edit.strength, index, 'strength', { minimum: -10, maximum: 10 });
  if (edit.maxDistance !== undefined) {
    normalized.maxDistance = finiteNumber(edit.maxDistance, index, 'maxDistance', { minimum: 0, exclusiveMinimum: true });
  }
  if (edit.group !== undefined) normalized.group = editGroupName(edit.group, index, 'group', 'deform');
  normalized.invertGroup = editBoolean(edit.invertGroup, index, 'invertGroup') ?? false;
}

registerModifierNormalizer('corrective_smooth', normalizeCorrectiveSmoothEdit);
registerModifierRunner('corrective_smooth', (mesh, edit, { resolveJoinMesh, resolveCutter }) => {
  const restMesh = edit.rest !== undefined && !edit.onlySmooth
    ? resolveGeometryReference(edit.rest, 'corrective_smooth', 'rest', { resolveJoinMesh, resolveCutter })
    : null;
  return correctiveSmooth(mesh, edit, restMesh);
});

registerModifierNormalizer('surface_deform', normalizeSurfaceDeformEdit);
registerModifierRunner('surface_deform', (mesh, edit, { resolveJoinMesh, resolveCutter, transformMesh }) => {
  const restTargetMesh = resolveGeometryReference(edit.restTarget, 'surface_deform', 'restTarget', { resolveJoinMesh, resolveCutter });
  const rawTargetMesh = resolveGeometryReference(edit.target, 'surface_deform', 'target', { resolveJoinMesh, resolveCutter });
  const targetMesh = transformMesh ? transformMesh(rawTargetMesh, edit) : rawTargetMesh;
  return surfaceDeform(mesh, restTargetMesh, targetMesh, edit);
});

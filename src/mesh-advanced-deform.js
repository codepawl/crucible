import { vertexGroupWeights } from './mesh-data.js';
import { withPositions } from './mesh-field-edits.js';
import { faceNormals } from './mesh-normals.js';
import { triangulateMesh } from './mesh-render.js';
import { sculptMesh, checkSculptBudget } from './mesh-sculpt.js';
import {
  MAX_CREASE_SHARPNESS,
  MAX_SUBDIVISION_LEVELS,
  SUBDIVIDE_BOUNDARY_SMOOTH,
  SUBDIVIDE_MODES,
  SUBDIVIDE_UV_SMOOTH,
  subdivideMesh,
  subdivisionSize,
} from './mesh-subdivide.js';
import { MAX_SCULPT_STROKES, SCULPT_FALLOFF_TYPES, SCULPT_STROKE_TYPES, SCULPT_SYMMETRY_AXES } from './mesh-operations.js';
import { registerModifierNormalizer, registerModifierRunner } from './mesh-modifiers.js';
import {
  clampUnit,
  editBoolean,
  editDefault,
  editField,
  editGeometrySource,
  editGroupName,
  editInteger,
  editVector3,
  normalizePlacement,
} from './mesh-edit-field.js';
import { resolveGeometryReference } from './mesh-data-transfer.js';

// Advanced mesh deformation and multiresolution modifiers: laplacian_deform (cotangent Laplacian + ARAP rotation CG
// solver), mesh_deform (Ju-Schaefer-Warren 3D Mean Value Coordinates cage binder), and multires (multi-level
// subdivision with sculpt strokes and vertex displacements).

const MAX_CG_ITERATIONS = 256;
const CG_TOLERANCE_SQ = 1e-12;
const MIN_COTANGENT_WEIGHT = 1e-4;
const MAX_LAPLACIAN_MOVES = 64;
const MAX_MULTIRES_DISPLACEMENTS = 4096;

let laplacianDeformAccelerator = null;
let meshDeformAccelerator = null;

/** Install an optional Rust or WASM accelerator for `laplacianDeform`, or pass `null` to clear it. */
export function setLaplacianDeformAccelerator(accelerator) {
  if (accelerator !== null && typeof accelerator !== 'function') {
    throw new TypeError('Laplacian deform accelerator must be a function or null.');
  }
  laplacianDeformAccelerator = accelerator;
}

/** Install an optional Rust or WASM accelerator for `meshDeform`, or pass `null` to clear it. */
export function setMeshDeformAccelerator(accelerator) {
  if (accelerator !== null && typeof accelerator !== 'function') {
    throw new TypeError('Mesh deform accelerator must be a function or null.');
  }
  meshDeformAccelerator = accelerator;
}

function dotVec3(first, second) {
  return first[0] * second[0] + first[1] * second[1] + first[2] * second[2];
}

function subVec3(first, second) {
  return [first[0] - second[0], first[1] - second[1], first[2] - second[2]];
}

function addVec3(first, second) {
  return [first[0] + second[0], first[1] + second[1], first[2] + second[2]];
}

function scaleVec3(vector, factor) {
  return [vector[0] * factor, vector[1] * factor, vector[2] * factor];
}

function crossVec3(first, second) {
  return [
    first[1] * second[2] - first[2] * second[1],
    first[2] * second[0] - first[0] * second[2],
    first[0] * second[1] - first[1] * second[0],
  ];
}

function lengthVec3(vector) {
  return Math.hypot(vector[0], vector[1], vector[2]);
}

function determinantVec3(first, second, third) {
  return dotVec3(first, crossVec3(second, third));
}

function vertexPos(positions, vertex) {
  const base = vertex * 3;
  return [positions[base], positions[base + 1], positions[base + 2]];
}

function cotangentHalfWeight(cornerOpposite, cornerA, cornerB) {
  const edgeA = subVec3(cornerA, cornerOpposite);
  const edgeB = subVec3(cornerB, cornerOpposite);
  const area2 = lengthVec3(crossVec3(edgeA, edgeB));
  if (area2 <= 1e-12) return MIN_COTANGENT_WEIGHT;
  const cot = dotVec3(edgeA, edgeB) / area2;
  return Math.max(MIN_COTANGENT_WEIGHT, 0.5 * cot);
}

function addEdgeWeight(neighbors, first, second, weight) {
  if (first === second) return;
  const list = neighbors[first];
  for (let index = 0; index < list.length; index++) {
    if (list[index].vertex === second) {
      list[index].weight += weight;
      return;
    }
  }
  list.push({ vertex: second, weight });
}

function buildCotangentAdjacency(mesh) {
  const neighbors = Array.from({ length: mesh.vertexCount }, () => []);
  for (let face = 0; face < mesh.faceCount; face++) {
    const start = mesh.faceOffsets[face];
    const end = mesh.faceOffsets[face + 1];
    if (end < start + 3) continue;
    const anchor = mesh.cornerVertices[start];
    for (let corner = start + 1; corner + 1 < end; corner++) {
      const next = mesh.cornerVertices[corner];
      const far = mesh.cornerVertices[corner + 1];
      const pos0 = vertexPos(mesh.positions, anchor);
      const pos1 = vertexPos(mesh.positions, next);
      const pos2 = vertexPos(mesh.positions, far);
      const weight01 = cotangentHalfWeight(pos2, pos0, pos1);
      const weight12 = cotangentHalfWeight(pos0, pos1, pos2);
      const weight20 = cotangentHalfWeight(pos1, pos2, pos0);
      addEdgeWeight(neighbors, anchor, next, weight01);
      addEdgeWeight(neighbors, next, anchor, weight01);
      addEdgeWeight(neighbors, next, far, weight12);
      addEdgeWeight(neighbors, far, next, weight12);
      addEdgeWeight(neighbors, far, anchor, weight20);
      addEdgeWeight(neighbors, anchor, far, weight20);
    }
  }
  const diag = new Float64Array(mesh.vertexCount);
  for (let vertex = 0; vertex < mesh.vertexCount; vertex++) {
    let sum = 0;
    const list = neighbors[vertex];
    for (let index = 0; index < list.length; index++) sum += list[index].weight;
    diag[vertex] = sum > 1e-12 ? sum : 1;
  }
  return { neighbors, diag };
}

function applyLaplacian(neighbors, diag, input, output) {
  for (let vertex = 0; vertex < neighbors.length; vertex++) {
    const list = neighbors[vertex];
    if (list.length === 0) {
      output[vertex] = 0;
      continue;
    }
    let avg = 0;
    for (let index = 0; index < list.length; index++) avg += list[index].weight * input[list[index].vertex];
    output[vertex] = input[vertex] - avg / diag[vertex];
  }
}

function applyLaplacianTranspose(neighbors, diag, input, output) {
  for (let vertex = 0; vertex < neighbors.length; vertex++) {
    output[vertex] = neighbors[vertex].length === 0 ? 0 : input[vertex];
  }
  for (let vertex = 0; vertex < neighbors.length; vertex++) {
    const list = neighbors[vertex];
    const residual = input[vertex] / diag[vertex];
    for (let index = 0; index < list.length; index++) {
      output[list[index].vertex] -= list[index].weight * residual;
    }
  }
}

function applyNormalMatrix(neighbors, diag, anchorAlpha, input, scratch, output) {
  applyLaplacian(neighbors, diag, input, scratch);
  for (let vertex = 0; vertex < neighbors.length; vertex++) {
    output[vertex] = scratch[vertex] + anchorAlpha[vertex] * input[vertex];
  }
  for (let vertex = 0; vertex < neighbors.length; vertex++) {
    const list = neighbors[vertex];
    const residual = scratch[vertex] / diag[vertex];
    for (let index = 0; index < list.length; index++) {
      output[list[index].vertex] -= list[index].weight * residual;
    }
  }
}

function solveConjugateGradient(neighbors, diag, anchorAlpha, rhs, solution) {
  const count = rhs.length;
  const scratch = new Float64Array(count);
  const matrixDir = new Float64Array(count);
  const residual = new Float64Array(count);
  const direction = new Float64Array(count);

  applyNormalMatrix(neighbors, diag, anchorAlpha, solution, scratch, matrixDir);
  let residualNorm = 0;
  for (let index = 0; index < count; index++) {
    residual[index] = rhs[index] - matrixDir[index];
    direction[index] = residual[index];
    residualNorm += residual[index] * residual[index];
  }
  if (residualNorm <= CG_TOLERANCE_SQ) return;

  for (let iteration = 0; iteration < MAX_CG_ITERATIONS; iteration++) {
    applyNormalMatrix(neighbors, diag, anchorAlpha, direction, scratch, matrixDir);
    let dirDot = 0;
    for (let index = 0; index < count; index++) dirDot += direction[index] * matrixDir[index];
    if (Math.abs(dirDot) <= 1e-24) break;
    const step = residualNorm / dirDot;
    let nextNorm = 0;
    for (let index = 0; index < count; index++) {
      solution[index] += step * direction[index];
      residual[index] -= step * matrixDir[index];
      nextNorm += residual[index] * residual[index];
    }
    if (nextNorm <= CG_TOLERANCE_SQ) break;
    const beta = nextNorm / residualNorm;
    for (let index = 0; index < count; index++) direction[index] = residual[index] + beta * direction[index];
    residualNorm = nextNorm;
  }
}

function extractRotation3x3(covariance) {
  const sxx = covariance[0][0];
  const sxy = covariance[0][1];
  const sxz = covariance[0][2];
  const syx = covariance[1][0];
  const syy = covariance[1][1];
  const syz = covariance[1][2];
  const szx = covariance[2][0];
  const szy = covariance[2][1];
  const szz = covariance[2][2];

  const matrix = [
    [sxx + syy + szz, syz - szy, szx - sxz, sxy - syx],
    [syz - szy, sxx - syy - szz, sxy + syx, szx + sxz],
    [szx - sxz, sxy + syx, -sxx + syy - szz, syz + szy],
    [sxy - syx, szx + sxz, syz + szy, -sxx - syy + szz],
  ];
  const vectors = [
    [1, 0, 0, 0],
    [0, 1, 0, 0],
    [0, 0, 1, 0],
    [0, 0, 0, 1],
  ];

  for (let sweep = 0; sweep < 16; sweep++) {
    let bestVal = 0;
    let pivotRow = 0;
    let pivotCol = 1;
    for (let row = 0; row < 4; row++) {
      for (let col = row + 1; col < 4; col++) {
        const absVal = Math.abs(matrix[row][col]);
        if (absVal > bestVal) {
          bestVal = absVal;
          pivotRow = row;
          pivotCol = col;
        }
      }
    }
    if (bestVal <= 1e-13) break;
    const app = matrix[pivotRow][pivotRow];
    const aqq = matrix[pivotCol][pivotCol];
    const apq = matrix[pivotRow][pivotCol];
    const tau = (aqq - app) / (2 * apq);
    const tangent = tau >= 0 ? 1 / (tau + Math.sqrt(1 + tau * tau)) : -1 / (-tau + Math.sqrt(1 + tau * tau));
    const cosine = 1 / Math.sqrt(1 + tangent * tangent);
    const sine = tangent * cosine;

    matrix[pivotRow][pivotRow] = app - tangent * apq;
    matrix[pivotCol][pivotCol] = aqq + tangent * apq;
    matrix[pivotRow][pivotCol] = 0;
    matrix[pivotCol][pivotRow] = 0;
    for (let row = 0; row < 4; row++) {
      if (row === pivotRow || row === pivotCol) continue;
      const mrp = matrix[row][pivotRow];
      const mrq = matrix[row][pivotCol];
      matrix[row][pivotRow] = cosine * mrp - sine * mrq;
      matrix[pivotRow][row] = matrix[row][pivotRow];
      matrix[row][pivotCol] = sine * mrp + cosine * mrq;
      matrix[pivotCol][row] = matrix[row][pivotCol];
    }
    for (let row = 0; row < 4; row++) {
      const vrp = vectors[row][pivotRow];
      const vrq = vectors[row][pivotCol];
      vectors[row][pivotRow] = cosine * vrp - sine * vrq;
      vectors[row][pivotCol] = sine * vrp + cosine * vrq;
    }
  }

  let bestCol = 0;
  for (let col = 1; col < 4; col++) {
    if (matrix[col][col] > matrix[bestCol][bestCol]) bestCol = col;
  }
  const qw = vectors[0][bestCol];
  const qx = vectors[1][bestCol];
  const qy = vectors[2][bestCol];
  const qz = vectors[3][bestCol];
  const norm = Math.hypot(qw, qx, qy, qz);
  if (norm <= 1e-12) return [[1, 0, 0], [0, 1, 0], [0, 0, 1]];
  const quatW = qw / norm;
  const quatX = qx / norm;
  const quatY = qy / norm;
  const quatZ = qz / norm;
  return [
    [1 - 2 * (quatY * quatY + quatZ * quatZ), 2 * (quatX * quatY - quatW * quatZ), 2 * (quatX * quatZ + quatW * quatY)],
    [2 * (quatX * quatY + quatW * quatZ), 1 - 2 * (quatX * quatX + quatZ * quatZ), 2 * (quatY * quatZ - quatW * quatX)],
    [2 * (quatX * quatZ - quatW * quatY), 2 * (quatY * quatZ + quatW * quatX), 1 - 2 * (quatX * quatX + quatY * quatY)],
  ];
}

function laplacianDeformJs(mesh, { iterations, anchorWeight, anchorFlags, anchorTargets }) {
  let anchorCount = 0;
  for (let vertex = 0; vertex < mesh.vertexCount; vertex++) {
    if (anchorFlags[vertex]) anchorCount++;
  }
  if (mesh.vertexCount === 0 || anchorCount === 0) {
    return { positions: new Float32Array(mesh.positions), anchorCount };
  }

  const { neighbors, diag } = buildCotangentAdjacency(mesh);
  const penalty = anchorWeight * anchorWeight;
  const anchorAlpha = new Float64Array(mesh.vertexCount);
  for (let vertex = 0; vertex < mesh.vertexCount; vertex++) {
    if (anchorFlags[vertex]) anchorAlpha[vertex] = penalty;
  }

  const restAxes = [new Float64Array(mesh.vertexCount), new Float64Array(mesh.vertexCount), new Float64Array(mesh.vertexCount)];
  const curAxes = [new Float64Array(mesh.vertexCount), new Float64Array(mesh.vertexCount), new Float64Array(mesh.vertexCount)];
  const targetAxes = [new Float64Array(mesh.vertexCount), new Float64Array(mesh.vertexCount), new Float64Array(mesh.vertexCount)];
  for (let vertex = 0; vertex < mesh.vertexCount; vertex++) {
    for (let axis = 0; axis < 3; axis++) {
      const value = mesh.positions[vertex * 3 + axis];
      restAxes[axis][vertex] = value;
      targetAxes[axis][vertex] = anchorTargets[vertex * 3 + axis];
      curAxes[axis][vertex] = anchorFlags[vertex] ? targetAxes[axis][vertex] : value;
    }
  }

  const restDelta = [new Float64Array(mesh.vertexCount), new Float64Array(mesh.vertexCount), new Float64Array(mesh.vertexCount)];
  const rotatedDelta = [new Float64Array(mesh.vertexCount), new Float64Array(mesh.vertexCount), new Float64Array(mesh.vertexCount)];
  for (let axis = 0; axis < 3; axis++) applyLaplacian(neighbors, diag, restAxes[axis], restDelta[axis]);

  const rhs = new Float64Array(mesh.vertexCount);
  const passes = Math.max(1, iterations);
  for (let pass = 0; pass < passes; pass++) {
    if (pass === 0) {
      for (let axis = 0; axis < 3; axis++) rotatedDelta[axis].set(restDelta[axis]);
    } else {
      for (let vertex = 0; vertex < mesh.vertexCount; vertex++) {
        const covariance = [[0, 0, 0], [0, 0, 0], [0, 0, 0]];
        const restCenter = [restAxes[0][vertex], restAxes[1][vertex], restAxes[2][vertex]];
        const curCenter = [curAxes[0][vertex], curAxes[1][vertex], curAxes[2][vertex]];
        const list = neighbors[vertex];
        for (let index = 0; index < list.length; index++) {
          const neighbor = list[index].vertex;
          const weight = list[index].weight;
          const restEdge = [restAxes[0][neighbor] - restCenter[0], restAxes[1][neighbor] - restCenter[1], restAxes[2][neighbor] - restCenter[2]];
          const curEdge = [curAxes[0][neighbor] - curCenter[0], curAxes[1][neighbor] - curCenter[1], curAxes[2][neighbor] - curCenter[2]];
          for (let row = 0; row < 3; row++) {
            for (let col = 0; col < 3; col++) covariance[row][col] += weight * restEdge[row] * curEdge[col];
          }
        }
        const rotation = extractRotation3x3(covariance);
        const delta = [restDelta[0][vertex], restDelta[1][vertex], restDelta[2][vertex]];
        for (let axis = 0; axis < 3; axis++) rotatedDelta[axis][vertex] = dotVec3(rotation[axis], delta);
      }
    }

    for (let axis = 0; axis < 3; axis++) {
      applyLaplacianTranspose(neighbors, diag, rotatedDelta[axis], rhs);
      for (let vertex = 0; vertex < mesh.vertexCount; vertex++) {
        if (anchorFlags[vertex]) rhs[vertex] += anchorAlpha[vertex] * targetAxes[axis][vertex];
      }
      solveConjugateGradient(neighbors, diag, anchorAlpha, rhs, curAxes[axis]);
    }
  }

  const out = new Float32Array(mesh.positions.length);
  for (let vertex = 0; vertex < mesh.vertexCount; vertex++) {
    out[vertex * 3] = curAxes[0][vertex];
    out[vertex * 3 + 1] = curAxes[1][vertex];
    out[vertex * 3 + 2] = curAxes[2][vertex];
  }
  return { positions: out, anchorCount };
}

/**
 * Laplacian Deform: cotangent-Laplacian ARAP surface solver driven by anchored vertex groups (`target`, `offset`, `moves`).
 */
export function laplacianDeform(mesh, {
  group,
  invertGroup = false,
  offset,
  moves,
  iterations = 5,
  anchorWeight = 100,
}, targetMesh = null) {
  if (targetMesh && targetMesh.vertexCount !== mesh.vertexCount) {
    throw new RangeError(`laplacian_deform target vertex count (${targetMesh.vertexCount}) does not match mesh (${mesh.vertexCount}).`);
  }
  const groupWeights = vertexGroupWeights(mesh, group);
  const anchorFlags = new Uint8Array(mesh.vertexCount);
  const anchorTargets = new Float32Array(mesh.positions);

  for (let vertex = 0; vertex < mesh.vertexCount; vertex++) {
    const raw = clampUnit(groupWeights[vertex]);
    const weight = invertGroup ? 1 - raw : raw;
    if (!(weight > 0)) continue;
    anchorFlags[vertex] = 1;
    const base = vertex * 3;
    if (targetMesh) {
      anchorTargets[base] = mesh.positions[base] + (targetMesh.positions[base] - mesh.positions[base]) * weight;
      anchorTargets[base + 1] = mesh.positions[base + 1] + (targetMesh.positions[base + 1] - mesh.positions[base + 1]) * weight;
      anchorTargets[base + 2] = mesh.positions[base + 2] + (targetMesh.positions[base + 2] - mesh.positions[base + 2]) * weight;
    } else if (offset) {
      anchorTargets[base] += offset[0] * weight;
      anchorTargets[base + 1] += offset[1] * weight;
      anchorTargets[base + 2] += offset[2] * weight;
    }
  }

  if (moves) {
    for (let index = 0; index < moves.length; index++) {
      const move = moves[index];
      if (move.vertex >= mesh.vertexCount) {
        throw new RangeError(`laplacian_deform moves[${index}].vertex (${move.vertex}) is out of range for ${mesh.vertexCount} vertices.`);
      }
      anchorFlags[move.vertex] = 1;
      const base = move.vertex * 3;
      anchorTargets[base] = mesh.positions[base] + move.offset[0];
      anchorTargets[base + 1] = mesh.positions[base + 1] + move.offset[1];
      anchorTargets[base + 2] = mesh.positions[base + 2] + move.offset[2];
    }
  }

  const accelerated = laplacianDeformAccelerator
    ? laplacianDeformAccelerator(mesh, { iterations, anchorWeight, anchorFlags, anchorTargets })
    : null;
  const outcome = accelerated ?? laplacianDeformJs(mesh, { iterations, anchorWeight, anchorFlags, anchorTargets });
  return { mesh: withPositions(mesh, outcome.positions), result: { anchorCount: outcome.anchorCount } };
}

function barycentricOnTriangle(point, vertexA, vertexB, vertexC) {
  const edge0 = subVec3(vertexB, vertexA);
  const edge1 = subVec3(vertexC, vertexA);
  const rel = subVec3(point, vertexA);
  const d00 = dotVec3(edge0, edge0);
  const d01 = dotVec3(edge0, edge1);
  const d11 = dotVec3(edge1, edge1);
  const d20 = dotVec3(rel, edge0);
  const d21 = dotVec3(rel, edge1);
  const denom = d00 * d11 - d01 * d01;
  if (Math.abs(denom) <= 1e-18) return null;
  const coordV = (d11 * d20 - d01 * d21) / denom;
  const coordW = (d00 * d21 - d01 * d20) / denom;
  const coordU = 1 - coordV - coordW;
  return coordU >= -1e-5 && coordV >= -1e-5 && coordW >= -1e-5 ? [coordU, coordV, coordW] : null;
}

function meshDeformJs(mesh, { dynamic, restCagePositions, deformedCagePositions, cageTriIndices }) {
  const cageVertexCount = restCagePositions.length / 3;
  const triCount = cageTriIndices.length / 3;
  const out = new Float32Array(mesh.positions);
  let boundCount = 0;
  if (cageVertexCount === 0 || triCount === 0) return { positions: out, boundCount };

  const distances = new Float64Array(cageVertexCount);
  const unitDirs = Array.from({ length: cageVertexCount }, () => [0, 0, 0]);
  const weights = new Float64Array(cageVertexCount);

  for (let vertex = 0; vertex < mesh.vertexCount; vertex++) {
    const point = vertexPos(mesh.positions, vertex);
    let exactVertex = -1;
    for (let cageIdx = 0; cageIdx < cageVertexCount; cageIdx++) {
      const cagePt = vertexPos(restCagePositions, cageIdx);
      const diff = subVec3(cagePt, point);
      const dist = lengthVec3(diff);
      if (dist <= 1e-6) {
        exactVertex = cageIdx;
        break;
      }
      distances[cageIdx] = dist;
      unitDirs[cageIdx] = scaleVec3(diff, 1 / dist);
    }
    if (exactVertex >= 0) {
      boundCount++;
      const defPt = vertexPos(deformedCagePositions, exactVertex);
      out[vertex * 3] = defPt[0];
      out[vertex * 3 + 1] = defPt[1];
      out[vertex * 3 + 2] = defPt[2];
      continue;
    }

    weights.fill(0);
    let windingSum = 0;
    let exactTriPos = null;

    for (let tri = 0; tri < triCount; tri++) {
      const i0 = cageTriIndices[tri * 3];
      const i1 = cageTriIndices[tri * 3 + 1];
      const i2 = cageTriIndices[tri * 3 + 2];
      const u0 = unitDirs[i0];
      const u1 = unitDirs[i1];
      const u2 = unitDirs[i2];

      const determinant = determinantVec3(u0, u1, u2);
      const denom = 1 + dotVec3(u0, u1) + dotVec3(u1, u2) + dotVec3(u2, u0);
      windingSum += 2 * Math.atan2(determinant, denom);

      const len0 = lengthVec3(subVec3(u1, u2));
      const len1 = lengthVec3(subVec3(u2, u0));
      const len2 = lengthVec3(subVec3(u0, u1));
      const theta0 = 2 * Math.asin(Math.max(-1, Math.min(1, 0.5 * len0)));
      const theta1 = 2 * Math.asin(Math.max(-1, Math.min(1, 0.5 * len1)));
      const theta2 = 2 * Math.asin(Math.max(-1, Math.min(1, 0.5 * len2)));
      const halfSum = 0.5 * (theta0 + theta1 + theta2);

      if (Math.abs(Math.PI - halfSum) <= 1e-6) {
        const ra = vertexPos(restCagePositions, i0);
        const rb = vertexPos(restCagePositions, i1);
        const rc = vertexPos(restCagePositions, i2);
        const bary = barycentricOnTriangle(point, ra, rb, rc);
        if (bary) {
          const da = vertexPos(deformedCagePositions, i0);
          const db = vertexPos(deformedCagePositions, i1);
          const dc = vertexPos(deformedCagePositions, i2);
          exactTriPos = addVec3(scaleVec3(da, bary[0]), addVec3(scaleVec3(db, bary[1]), scaleVec3(dc, bary[2])));
          break;
        }
        continue;
      }

      const sinH = Math.sin(halfSum);
      if (Math.abs(sinH) <= 1e-8) continue;
      const sinT0 = Math.sin(theta0);
      const sinT1 = Math.sin(theta1);
      const sinT2 = Math.sin(theta2);
      if (Math.abs(sinT0) <= 1e-8 || Math.abs(sinT1) <= 1e-8 || Math.abs(sinT2) <= 1e-8) continue;

      const c0 = (2 * sinH * Math.sin(halfSum - theta0)) / (sinT1 * sinT2) - 1;
      const c1 = (2 * sinH * Math.sin(halfSum - theta1)) / (sinT2 * sinT0) - 1;
      const c2 = (2 * sinH * Math.sin(halfSum - theta2)) / (sinT0 * sinT1) - 1;
      const detSign = determinant >= 0 ? 1 : -1;
      const s0 = detSign * Math.sqrt(Math.max(0, 1 - c0 * c0));
      const s1 = detSign * Math.sqrt(Math.max(0, 1 - c1 * c1));
      const s2 = detSign * Math.sqrt(Math.max(0, 1 - c2 * c2));
      if (Math.abs(s0) <= 1e-7 || Math.abs(s1) <= 1e-7 || Math.abs(s2) <= 1e-7) continue;

      weights[i0] += (theta0 - c1 * theta2 - c2 * theta1) / (distances[i0] * sinT1 * s2);
      weights[i1] += (theta1 - c2 * theta0 - c0 * theta2) / (distances[i1] * sinT2 * s0);
      weights[i2] += (theta2 - c0 * theta1 - c1 * theta0) / (distances[i2] * sinT0 * s1);
    }

    if (exactTriPos) {
      boundCount++;
      out[vertex * 3] = exactTriPos[0];
      out[vertex * 3 + 1] = exactTriPos[1];
      out[vertex * 3 + 2] = exactTriPos[2];
      continue;
    }

    const windingNumber = Math.abs(windingSum / (4 * Math.PI));
    if (!dynamic && windingNumber < 0.5) continue;

    let weightSum = 0;
    for (let cageIdx = 0; cageIdx < cageVertexCount; cageIdx++) weightSum += weights[cageIdx];
    if (Math.abs(weightSum) <= 1e-12) continue;

    boundCount++;
    let defX = 0;
    let defY = 0;
    let defZ = 0;
    for (let cageIdx = 0; cageIdx < cageVertexCount; cageIdx++) {
      const weight = weights[cageIdx];
      defX += deformedCagePositions[cageIdx * 3] * weight;
      defY += deformedCagePositions[cageIdx * 3 + 1] * weight;
      defZ += deformedCagePositions[cageIdx * 3 + 2] * weight;
    }
    out[vertex * 3] = defX / weightSum;
    out[vertex * 3 + 1] = defY / weightSum;
    out[vertex * 3 + 2] = defZ / weightSum;
  }

  return { positions: out, boundCount };
}

/**
 * Mesh Deform: Ju-Schaefer-Warren 3D Mean Value Coordinates cage binder with Rust/WASM acceleration and JS fallback.
 */
export function meshDeform(mesh, restCageMesh, cageMesh, {
  dynamic = false,
  group,
  invertGroup = false,
}) {
  if (cageMesh.vertexCount !== restCageMesh.vertexCount || cageMesh.faceCount !== restCageMesh.faceCount) {
    throw new RangeError(
      `mesh_deform cage (${cageMesh.vertexCount} vertices, ${cageMesh.faceCount} faces) must match restCage topology (${restCageMesh.vertexCount} vertices, ${restCageMesh.faceCount} faces).`,
    );
  }
  const { triangleCorners } = triangulateMesh(restCageMesh, faceNormals(restCageMesh).normals);
  const cageTriIndices = new Uint32Array(triangleCorners.length);
  for (let index = 0; index < triangleCorners.length; index++) {
    cageTriIndices[index] = restCageMesh.cornerVertices[triangleCorners[index]];
  }
  const restCagePositions = restCageMesh.positions instanceof Float32Array
    ? restCageMesh.positions
    : Float32Array.from(restCageMesh.positions);
  const deformedCagePositions = cageMesh.positions instanceof Float32Array
    ? cageMesh.positions
    : Float32Array.from(cageMesh.positions);

  const accelerated = meshDeformAccelerator
    ? meshDeformAccelerator(mesh, { dynamic, restCagePositions, deformedCagePositions, cageTriIndices })
    : null;
  const outcome = accelerated ?? meshDeformJs(mesh, { dynamic, restCagePositions, deformedCagePositions, cageTriIndices });

  if (group === undefined) {
    return { mesh: withPositions(mesh, outcome.positions), result: { boundVertices: outcome.boundCount } };
  }
  const groupWeights = vertexGroupWeights(mesh, group);
  const blended = new Float32Array(mesh.positions.length);
  for (let vertex = 0; vertex < mesh.vertexCount; vertex++) {
    const raw = clampUnit(groupWeights[vertex]);
    const weight = invertGroup ? 1 - raw : raw;
    const base = vertex * 3;
    blended[base] = mesh.positions[base] + (outcome.positions[base] - mesh.positions[base]) * weight;
    blended[base + 1] = mesh.positions[base + 1] + (outcome.positions[base + 1] - mesh.positions[base + 1]) * weight;
    blended[base + 2] = mesh.positions[base + 2] + (outcome.positions[base + 2] - mesh.positions[base + 2]) * weight;
  }
  return { mesh: withPositions(mesh, blended), result: { boundVertices: outcome.boundCount } };
}

/**
 * Multiresolution: subdivides cleanly to `sculptLevel`, applies strokes or vertex displacements, and subdivides up to `levels`.
 */
export function multiresMesh(mesh, {
  levels = 1,
  sculptLevel = levels,
  mode = 'catmull_clark',
  uvSmooth = 'keep_corners',
  boundarySmooth = 'all',
  strokes,
  symmetry,
  displacements,
}, { maxVertices = 250_000, maxFaces = 250_000 } = {}) {
  const projectedFinal = subdivisionSize(mesh, levels);
  if (projectedFinal.vertices > maxVertices || projectedFinal.faces > maxFaces) {
    throw new RangeError(
      `multires levels ${levels} would make ${projectedFinal.vertices} vertices and ${projectedFinal.faces} faces, over the limit of ${maxVertices} vertices and ${maxFaces} faces.`,
    );
  }
  let current = mesh;
  if (sculptLevel > 0) {
    current = subdivideMesh(current, { levels: sculptLevel, mode, uvSmooth, boundarySmooth });
  }
  let movedVertices = 0;
  if (strokes && strokes.length > 0) {
    checkSculptBudget(current, strokes.length);
    const sculpted = sculptMesh(current, { strokes, symmetry });
    current = sculpted.mesh;
    movedVertices += sculpted.movedVertices;
  }
  if (displacements && displacements.length > 0) {
    const positions = new Float32Array(current.positions);
    for (let index = 0; index < displacements.length; index++) {
      const entry = displacements[index];
      if (entry.vertex >= current.vertexCount) {
        throw new RangeError(`multires displacements[${index}].vertex (${entry.vertex}) is out of range for ${current.vertexCount} vertices at sculptLevel ${sculptLevel}.`);
      }
      const base = entry.vertex * 3;
      positions[base] += entry.delta[0];
      positions[base + 1] += entry.delta[1];
      positions[base + 2] += entry.delta[2];
      movedVertices++;
    }
    current = withPositions(current, positions);
  }
  const remainingLevels = levels - sculptLevel;
  if (remainingLevels > 0) {
    current = subdivideMesh(current, { levels: remainingLevels, mode, uvSmooth, boundarySmooth });
  }
  return { mesh: current, result: { levels, sculptLevel, movedVertices } };
}

function normalizeLaplacianDeformEdit(edit, normalized, index, { finiteNumber }) {
  normalized.group = editGroupName(edit.group, index, 'group', 'anchors');
  normalized.invertGroup = editBoolean(edit.invertGroup, index, 'invertGroup') ?? false;
  if (edit.target !== undefined) normalized.target = editGeometrySource(edit.target, index, 'target');
  if (edit.offset !== undefined) normalized.offset = editVector3(edit.offset, index, 'offset', finiteNumber, [0, 0, 0]);
  if (edit.moves !== undefined) {
    if (!Array.isArray(edit.moves) || edit.moves.length === 0 || edit.moves.length > MAX_LAPLACIAN_MOVES) {
      throw editField(index, 'moves', edit.moves, `an array of 1 to ${MAX_LAPLACIAN_MOVES} { vertex, offset } objects`);
    }
    normalized.moves = edit.moves.map((entry, moveIndex) => {
      if (!entry || typeof entry !== 'object' || Array.isArray(entry)) {
        throw editField(index, `moves[${moveIndex}]`, entry, 'an object { "vertex": 0, "offset": [0, 0.2, 0] }');
      }
      if (!Number.isInteger(entry.vertex) || entry.vertex < 0) {
        throw editField(index, `moves[${moveIndex}].vertex`, entry.vertex, 'a whole vertex index >= 0');
      }
      return {
        vertex: entry.vertex,
        offset: editVector3(entry.offset, index, `moves[${moveIndex}].offset`, finiteNumber, [0, 0, 0]),
      };
    });
  }
  if (normalized.target === undefined && normalized.offset === undefined && normalized.moves === undefined) {
    throw editField(index, 'offset', edit.offset, 'at least one of target, offset, or moves');
  }
  normalized.iterations = edit.iterations === undefined ? 5 : editInteger(edit.iterations, index, 'iterations', 1, 64);
  normalized.anchorWeight = edit.anchorWeight === undefined
    ? 100
    : finiteNumber(edit.anchorWeight, index, 'anchorWeight', { minimum: 0.1, maximum: 1000 });
}

function normalizeMeshDeformEdit(edit, normalized, index, { finiteNumber }) {
  normalized.restCage = editGeometrySource(edit.restCage, index, 'restCage');
  normalized.cage = editGeometrySource(edit.cage, index, 'cage');
  normalizePlacement(edit, normalized, index, finiteNumber);
  normalized.precision = edit.precision === undefined ? 5 : editInteger(edit.precision, index, 'precision', 2, 10);
  normalized.dynamic = editBoolean(edit.dynamic, index, 'dynamic') ?? false;
  if (edit.group !== undefined) normalized.group = editGroupName(edit.group, index, 'group', 'mask');
  normalized.invertGroup = editBoolean(edit.invertGroup, index, 'invertGroup') ?? false;
}

function normalizeMultiresEdit(edit, normalized, index, { finiteNumber }) {
  normalized.levels = edit.levels === undefined ? 1 : editInteger(edit.levels, index, 'levels', 0, MAX_SUBDIVISION_LEVELS);
  normalized.sculptLevel = edit.sculptLevel === undefined
    ? normalized.levels
    : editInteger(edit.sculptLevel, index, 'sculptLevel', 0, MAX_SUBDIVISION_LEVELS);
  if (normalized.sculptLevel > normalized.levels) {
    throw editField(index, 'sculptLevel', normalized.sculptLevel, `an integer <= levels (${normalized.levels})`);
  }
  normalized.mode = editDefault(edit.mode, 'catmull_clark');
  if (!SUBDIVIDE_MODES.includes(normalized.mode)) {
    throw editField(index, 'mode', normalized.mode, `one of ${SUBDIVIDE_MODES.join(', ')}`);
  }
  normalized.uvSmooth = editDefault(edit.uvSmooth, 'keep_corners');
  if (!SUBDIVIDE_UV_SMOOTH.includes(normalized.uvSmooth)) {
    throw editField(index, 'uvSmooth', normalized.uvSmooth, `one of ${SUBDIVIDE_UV_SMOOTH.join(', ')}`);
  }
  normalized.boundarySmooth = editDefault(edit.boundarySmooth, 'all');
  if (!SUBDIVIDE_BOUNDARY_SMOOTH.includes(normalized.boundarySmooth)) {
    throw editField(index, 'boundarySmooth', normalized.boundarySmooth, `one of ${SUBDIVIDE_BOUNDARY_SMOOTH.join(', ')}`);
  }
  if (edit.strokes !== undefined) {
    if (!Array.isArray(edit.strokes) || edit.strokes.length > MAX_SCULPT_STROKES) {
      throw editField(index, 'strokes', edit.strokes, `an array of at most ${MAX_SCULPT_STROKES} sculpt strokes`);
    }
    for (let sIndex = 0; sIndex < edit.strokes.length; sIndex++) {
      const stroke = edit.strokes[sIndex];
      if (!stroke || typeof stroke !== 'object' || !SCULPT_STROKE_TYPES.includes(stroke.type)) {
        throw editField(index, `strokes[${sIndex}].type`, stroke?.type, `one of ${SCULPT_STROKE_TYPES.join(', ')}`);
      }
      if (stroke.falloff !== undefined && !SCULPT_FALLOFF_TYPES.includes(stroke.falloff)) {
        throw editField(index, `strokes[${sIndex}].falloff`, stroke.falloff, `one of ${SCULPT_FALLOFF_TYPES.join(', ')}`);
      }
      editVector3(stroke.center, index, `strokes[${sIndex}].center`, finiteNumber, [0, 0, 0]);
      finiteNumber(stroke.radius, index, `strokes[${sIndex}].radius`, { minimum: 1e-6, maximum: 1e6 });
      finiteNumber(stroke.strength, index, `strokes[${sIndex}].strength`, { minimum: -10, maximum: 10 });
    }
    normalized.strokes = edit.strokes;
  }
  if (edit.symmetry !== undefined) {
    if (!Array.isArray(edit.symmetry) || edit.symmetry.some(axis => !SCULPT_SYMMETRY_AXES.includes(axis))) {
      throw editField(index, 'symmetry', edit.symmetry, `an array from ${SCULPT_SYMMETRY_AXES.join(', ')}`);
    }
    normalized.symmetry = [...edit.symmetry];
  }
  if (edit.displacements !== undefined) {
    if (!Array.isArray(edit.displacements) || edit.displacements.length > MAX_MULTIRES_DISPLACEMENTS) {
      throw editField(index, 'displacements', edit.displacements, `an array of at most ${MAX_MULTIRES_DISPLACEMENTS} { vertex, delta } objects`);
    }
    normalized.displacements = edit.displacements.map((entry, dIndex) => {
      if (!entry || typeof entry !== 'object' || Array.isArray(entry)) {
        throw editField(index, `displacements[${dIndex}]`, entry, 'an object { "vertex": 0, "delta": [0, 0.1, 0] }');
      }
      if (!Number.isInteger(entry.vertex) || entry.vertex < 0) {
        throw editField(index, `displacements[${dIndex}].vertex`, entry.vertex, 'a whole vertex index >= 0');
      }
      return {
        vertex: entry.vertex,
        delta: editVector3(entry.delta, index, `displacements[${dIndex}].delta`, finiteNumber, [0, 0, 0]),
      };
    });
  }
}

registerModifierNormalizer('laplacian_deform', normalizeLaplacianDeformEdit);
registerModifierRunner('laplacian_deform', (mesh, edit, { resolveJoinMesh, resolveCutter }) => {
  const targetMesh = edit.target
    ? resolveGeometryReference(edit.target, 'laplacian_deform', 'target', { resolveJoinMesh, resolveCutter })
    : null;
  return laplacianDeform(mesh, edit, targetMesh);
});

registerModifierNormalizer('mesh_deform', normalizeMeshDeformEdit);
registerModifierRunner('mesh_deform', (mesh, edit, { resolveJoinMesh, resolveCutter, transformMesh }) => {
  const restCageMesh = resolveGeometryReference(edit.restCage, 'mesh_deform', 'restCage', { resolveJoinMesh, resolveCutter });
  const rawCageMesh = resolveGeometryReference(edit.cage, 'mesh_deform', 'cage', { resolveJoinMesh, resolveCutter });
  const cageMesh = transformMesh ? transformMesh(rawCageMesh, edit) : rawCageMesh;
  return meshDeform(mesh, restCageMesh, cageMesh, edit);
});

registerModifierNormalizer('multires', normalizeMultiresEdit);
registerModifierRunner('multires', (mesh, edit, limits) => multiresMesh(mesh, edit, limits));

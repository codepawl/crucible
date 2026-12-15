import { createMeshData, meshBounds } from './mesh-data.js';
import { lintMesh } from './mesh-lint.js';
import { faceNormals, vertexNormals } from './mesh-normals.js';
import { MAX_REMESH_RESOLUTION, remeshMesh } from './mesh-remesh.js';
import { createSurfaceDistance, triangulatedSurface } from './mesh-surface-distance.js';
import { edgeCornerTable } from './mesh-topology.js';
import { closestPointOnTriangle, readTriangle } from './triangle-math.js';

const RETOPO_FACE_TOLERANCE = 0.15;
const RELAX_STEP = 0.5;
const SEARCH_ATTEMPTS = 14;
const MINIMUM_NORMAL_DOT = 0.2;
const MINIMUM_CORNER_RADIANS = (15 * Math.PI) / 180;
const MAXIMUM_CORNER_RADIANS = (165 * Math.PI) / 180;
const CORNER_TURN_COSINE = -0.8660254; // 150 degrees between incoming and outgoing crease segments

function surfaceArea(mesh) {
  const { positions, indices } = triangulatedSurface(mesh);
  let area = 0;
  for (let triangle = 0; triangle < indices.length; triangle += 3) {
    const first = indices[triangle] * 3;
    const second = indices[triangle + 1] * 3;
    const third = indices[triangle + 2] * 3;
    const ux = positions[second] - positions[first];
    const uy = positions[second + 1] - positions[first + 1];
    const uz = positions[second + 2] - positions[first + 2];
    const vx = positions[third] - positions[first];
    const vy = positions[third + 1] - positions[first + 1];
    const vz = positions[third + 2] - positions[first + 2];
    area += 0.5 * Math.hypot(uy * vz - uz * vy, uz * vx - ux * vz, ux * vy - uy * vx);
  }
  return area;
}

function isClosedOutward(mesh) {
  const lint = lintMesh(mesh, { topology: false });
  return !lint.problems.some(
    problem => problem.kind === 'boundary-edge'
      || problem.kind === 'non-manifold-edge'
      || problem.kind === 'inconsistent-winding'
      || problem.kind === 'inverted-part',
  );
}

function searchQuadResolution(mesh, targetFaces, primaryMode) {
  const bounds = meshBounds(mesh);
  const longest = Math.max(...bounds.max.map((value, axis) => value - bounds.min[axis]));
  const area = surfaceArea(mesh);
  const tried = [];
  let mode = primaryMode;
  let best = null;
  let lowBracket = null;
  let highBracket = null;
  let resolution = Math.min(MAX_REMESH_RESOLUTION, Math.max(4, longest * Math.sqrt(targetFaces / Math.max(area, 1e-30))));

  for (let attempt = 0; attempt < SEARCH_ATTEMPTS; attempt++) {
    let outcome;
    try {
      outcome = remeshMesh(mesh, { mode, resolution, sharpness: 1.5 });
    } catch (error) {
      if (mode !== 'soup') {
        mode = 'soup';
        outcome = remeshMesh(mesh, { mode, resolution, sharpness: 1.5 });
      } else {
        throw error;
      }
    }
    const faces = outcome.mesh.faceCount;
    tried.push(`${faces} faces at resolution ${Number(resolution.toPrecision(4))}`);
    if (!best || Math.abs(faces - targetFaces) < Math.abs(best.mesh.faceCount - targetFaces)) {
      best = { ...outcome, resolution };
    }
    if (Math.abs(faces - targetFaces) <= RETOPO_FACE_TOLERANCE * targetFaces) return best;
    if (faces < targetFaces) {
      if (!lowBracket || resolution > lowBracket.resolution) lowBracket = { resolution, faces };
    } else if (!highBracket || resolution < highBracket.resolution) {
      highBracket = { resolution, faces };
    }
    let next;
    if (lowBracket && highBracket) {
      next = 0.5 * (lowBracket.resolution + highBracket.resolution);
    } else {
      next = Math.min(MAX_REMESH_RESOLUTION, Math.max(4, resolution * Math.sqrt(targetFaces / Math.max(faces, 1))));
    }
    if (Math.abs(next - resolution) < 1e-4) break;
    resolution = next;
  }

  throw new RangeError(
    `retopo could not land within ${RETOPO_FACE_TOLERANCE * 100}% of ${targetFaces} faces (tried ${tried.join('; ')}). Pass a targetFaces the remesh grid can reach, up to ${MAX_REMESH_RESOLUTION} cells along the longest side.`,
  );
}

function extractSourceCreases(mesh, creaseAngle) {
  const table = edgeCornerTable(mesh);
  const { normals } = faceNormals(mesh);
  const cornerToFace = new Uint32Array(mesh.cornerCount);
  for (let face = 0; face < mesh.faceCount; face++) {
    cornerToFace.fill(face, mesh.faceOffsets[face], mesh.faceOffsets[face + 1]);
  }
  const cosThreshold = Math.cos((creaseAngle * Math.PI) / 180) + 1e-6;
  const seamData = mesh.attributes.edge.seam?.data;
  const sharpData = mesh.attributes.edge.sharp?.data;
  const segments = [];
  const vertexDirections = Array.from({ length: mesh.vertexCount }, () => []);

  for (let edge = 0; edge < mesh.edgeCount; edge++) {
    const start = table.edgeOffsets[edge];
    const end = table.edgeOffsets[edge + 1];
    const incidentCount = end - start;
    let isCrease = incidentCount !== 2 || Boolean(seamData?.[edge]) || Boolean(sharpData?.[edge]);
    if (!isCrease && incidentCount === 2) {
      const faceA = cornerToFace[table.edgeCorners[start]];
      const faceB = cornerToFace[table.edgeCorners[start + 1]];
      const dot = normals[faceA * 3] * normals[faceB * 3]
        + normals[faceA * 3 + 1] * normals[faceB * 3 + 1]
        + normals[faceA * 3 + 2] * normals[faceB * 3 + 2];
      if (dot < cosThreshold) isCrease = true;
    }
    if (!isCrease) continue;

    const first = mesh.edgeVertices[edge * 2];
    const second = mesh.edgeVertices[edge * 2 + 1];
    const ax = mesh.positions[first * 3];
    const ay = mesh.positions[first * 3 + 1];
    const az = mesh.positions[first * 3 + 2];
    const bx = mesh.positions[second * 3];
    const by = mesh.positions[second * 3 + 1];
    const bz = mesh.positions[second * 3 + 2];
    const dx = bx - ax;
    const dy = by - ay;
    const dz = bz - az;
    const lengthSq = dx * dx + dy * dy + dz * dz;
    if (lengthSq <= 1e-16) continue;
    const invLen = 1 / Math.sqrt(lengthSq);
    const dir = [dx * invLen, dy * invLen, dz * invLen];
    segments.push({ ax, ay, az, bx, by, bz, dx, dy, dz, lengthSq, ux: dir[0], uy: dir[1], uz: dir[2] });
    vertexDirections[first].push(dir);
    vertexDirections[second].push([-dir[0], -dir[1], -dir[2]]);
  }

  const cornerPoints = [];
  for (let vertex = 0; vertex < mesh.vertexCount; vertex++) {
    const dirs = vertexDirections[vertex];
    if (dirs.length === 0) continue;
    let isCorner = dirs.length !== 2;
    if (!isCorner) {
      const dot = dirs[0][0] * dirs[1][0] + dirs[0][1] * dirs[1][1] + dirs[0][2] * dirs[1][2];
      if (dot > CORNER_TURN_COSINE) isCorner = true;
    }
    if (isCorner) {
      cornerPoints.push([
        mesh.positions[vertex * 3],
        mesh.positions[vertex * 3 + 1],
        mesh.positions[vertex * 3 + 2],
      ]);
    }
  }
  return { segments, cornerPoints };
}

function closestOnSegments(px, py, pz, segments) {
  let bestDistSq = Infinity;
  let bestX = px;
  let bestY = py;
  let bestZ = pz;
  let bestUx = 1;
  let bestUy = 0;
  let bestUz = 0;
  for (let index = 0; index < segments.length; index++) {
    const segment = segments[index];
    const dot = (px - segment.ax) * segment.dx + (py - segment.ay) * segment.dy + (pz - segment.az) * segment.dz;
    const t = Math.max(0, Math.min(1, dot / segment.lengthSq));
    const cx = segment.ax + t * segment.dx;
    const cy = segment.ay + t * segment.dy;
    const cz = segment.az + t * segment.dz;
    const distSq = (px - cx) ** 2 + (py - cy) ** 2 + (pz - cz) ** 2;
    if (distSq < bestDistSq) {
      bestDistSq = distSq;
      bestX = cx;
      bestY = cy;
      bestZ = cz;
      bestUx = segment.ux;
      bestUy = segment.uy;
      bestUz = segment.uz;
    }
  }
  return { distSq: bestDistSq, point: [bestX, bestY, bestZ], tangent: [bestUx, bestUy, bestUz] };
}

function buildTopologyTables(mesh) {
  const vertexFaces = Array.from({ length: mesh.vertexCount }, () => []);
  const neighbours = Array.from({ length: mesh.vertexCount }, () => new Set());
  for (let face = 0; face < mesh.faceCount; face++) {
    const start = mesh.faceOffsets[face];
    const end = mesh.faceOffsets[face + 1];
    for (let corner = start; corner < end; corner++) {
      const vertex = mesh.cornerVertices[corner];
      const next = mesh.cornerVertices[corner + 1 < end ? corner + 1 : start];
      vertexFaces[vertex].push(face);
      neighbours[vertex].add(next);
      neighbours[next].add(vertex);
    }
  }
  return {
    vertexFaces,
    neighbours: neighbours.map(set => [...set].sort((first, second) => first - second)),
  };
}

function faceGeometryMetrics(mesh, positions, face, overrideVertex = -1, overridePoint = null) {
  const start = mesh.faceOffsets[face];
  const end = mesh.faceOffsets[face + 1];
  const count = end - start;
  let nx = 0;
  let ny = 0;
  let nz = 0;
  let minAngle = Math.PI;
  let maxAngle = 0;

  const coordOf = (slot, axis) => {
    const vertex = mesh.cornerVertices[start + ((slot + count) % count)];
    return vertex === overrideVertex ? overridePoint[axis] : positions[vertex * 3 + axis];
  };

  for (let slot = 0; slot < count; slot++) {
    const cx = coordOf(slot, 0);
    const cy = coordOf(slot, 1);
    const cz = coordOf(slot, 2);
    const nxCoord = coordOf(slot + 1, 0);
    const nyCoord = coordOf(slot + 1, 1);
    const nzCoord = coordOf(slot + 1, 2);
    const px = coordOf(slot - 1, 0);
    const py = coordOf(slot - 1, 1);
    const pz = coordOf(slot - 1, 2);

    nx += (cy - nyCoord) * (cz + nzCoord);
    ny += (cz - nzCoord) * (cx + nxCoord);
    nz += (cx - nxCoord) * (cy + nyCoord);

    const edge1x = nxCoord - cx;
    const edge1y = nyCoord - cy;
    const edge1z = nzCoord - cz;
    const edge2x = px - cx;
    const edge2y = py - cy;
    const edge2z = pz - cz;
    const crossX = edge1y * edge2z - edge1z * edge2y;
    const crossY = edge1z * edge2x - edge1x * edge2z;
    const crossZ = edge1x * edge2y - edge1y * edge2x;
    const crossLen = Math.hypot(crossX, crossY, crossZ);
    const dot = edge1x * edge2x + edge1y * edge2y + edge1z * edge2z;
    const angle = Math.atan2(crossLen, dot);
    if (angle < minAngle) minAngle = angle;
    if (angle > maxAngle) maxAngle = angle;
  }

  const normalLen = Math.hypot(nx, ny, nz);
  const unit = normalLen > 1e-18 ? [nx / normalLen, ny / normalLen, nz / normalLen] : [0, 0, 0];
  return { normalLen, unit, minAngle, maxAngle };
}

function isVertexMoveSafe(mesh, positions, incidentFaces, vertex, candidate, preNormals) {
  for (let index = 0; index < incidentFaces.length; index++) {
    const face = incidentFaces[index];
    const before = faceGeometryMetrics(mesh, positions, face);
    const after = faceGeometryMetrics(mesh, positions, face, vertex, candidate);
    if (after.normalLen <= 1e-14) return false;
    const baseNx = preNormals[face * 3];
    const baseNy = preNormals[face * 3 + 1];
    const baseNz = preNormals[face * 3 + 2];
    const dot = after.unit[0] * baseNx + after.unit[1] * baseNy + after.unit[2] * baseNz;
    if (dot < MINIMUM_NORMAL_DOT) return false;
    const minLimit = Math.min(MINIMUM_CORNER_RADIANS, before.minAngle);
    const maxLimit = Math.max(MAXIMUM_CORNER_RADIANS, before.maxAngle);
    if (after.minAngle < minLimit - 1e-4 || after.maxAngle > maxLimit + 1e-4) return false;
  }
  return true;
}

function projectSinglePoint(point, distanceService, surfacePositions, surfaceIndices, scratchTriangle, scratchClosest) {
  const { triangle } = distanceService.query(point);
  if (triangle < 0) return [point[0], point[1], point[2]];
  readTriangle(surfacePositions, surfaceIndices, triangle, scratchTriangle);
  closestPointOnTriangle(point, scratchTriangle, scratchClosest);
  return [scratchClosest[0], scratchClosest[1], scratchClosest[2]];
}

/**
 * Deterministic pure-JS `quad_flow` retopology fallback: extracts source creases (`creaseAngle`, open boundaries,
 * `edge.seam`, `edge.sharp`), builds a sharp/soup quad surface within 15% of `targetFaces`, locks corner features,
 * snaps crease vertices, and applies fold-guarded tangential fairing projected onto the source BVH.
 */
export function quadFlowRetopoFallback(mesh, { targetFaces, relaxIterations = 3, creaseAngle = 30 } = {}) {
  const primaryMode = isClosedOutward(mesh) ? 'sharp' : 'soup';
  const found = searchQuadResolution(mesh, targetFaces, primaryMode);
  const quads = found.mesh;
  const positions = Float32Array.from(quads.positions);
  const { vertexFaces, neighbours } = buildTopologyTables(quads);
  const { segments, cornerPoints } = extractSourceCreases(mesh, creaseAngle);

  // 0 = interior, 1 = crease-aligned, 2 = locked corner
  const vertexRole = new Uint8Array(quads.vertexCount);
  const creaseTangents = new Float32Array(quads.vertexCount * 3);
  let foldRepairs = 0;

  let preNormals = faceNormals(createMeshData({
    positions,
    faceOffsets: quads.faceOffsets,
    cornerVertices: quads.cornerVertices,
  })).normals;

  if (cornerPoints.length > 0) {
    const maxSnapSq = (0.75 * found.voxelSize) ** 2;
    for (let cornerIndex = 0; cornerIndex < cornerPoints.length; cornerIndex++) {
      const target = cornerPoints[cornerIndex];
      let bestVertex = -1;
      let bestDistSq = maxSnapSq;
      for (let vertex = 0; vertex < quads.vertexCount; vertex++) {
        if (vertexRole[vertex] !== 0) continue;
        const dx = positions[vertex * 3] - target[0];
        const dy = positions[vertex * 3 + 1] - target[1];
        const dz = positions[vertex * 3 + 2] - target[2];
        const distSq = dx * dx + dy * dy + dz * dz;
        if (distSq < bestDistSq) {
          bestDistSq = distSq;
          bestVertex = vertex;
        }
      }
      if (bestVertex >= 0) {
        if (isVertexMoveSafe(quads, positions, vertexFaces[bestVertex], bestVertex, target, preNormals)) {
          positions[bestVertex * 3] = target[0];
          positions[bestVertex * 3 + 1] = target[1];
          positions[bestVertex * 3 + 2] = target[2];
          vertexRole[bestVertex] = 2;
        } else {
          foldRepairs++;
        }
      }
    }
  }

  if (segments.length > 0) {
    const maxCreaseSq = (0.45 * found.voxelSize) ** 2;
    for (let vertex = 0; vertex < quads.vertexCount; vertex++) {
      if (vertexRole[vertex] !== 0) continue;
      const closest = closestOnSegments(
        positions[vertex * 3],
        positions[vertex * 3 + 1],
        positions[vertex * 3 + 2],
        segments,
      );
      if (closest.distSq <= maxCreaseSq) {
        if (isVertexMoveSafe(quads, positions, vertexFaces[vertex], vertex, closest.point, preNormals)) {
          positions[vertex * 3] = closest.point[0];
          positions[vertex * 3 + 1] = closest.point[1];
          positions[vertex * 3 + 2] = closest.point[2];
          vertexRole[vertex] = 1;
          creaseTangents[vertex * 3] = closest.tangent[0];
          creaseTangents[vertex * 3 + 1] = closest.tangent[1];
          creaseTangents[vertex * 3 + 2] = closest.tangent[2];
        } else {
          foldRepairs++;
        }
      }
    }
  }

  const distanceService = createSurfaceDistance(mesh);
  const { positions: surfacePositions, indices: surfaceIndices } = triangulatedSurface(mesh);
  const scratchTriangle = new Float64Array(9);
  const scratchClosest = [0, 0, 0];

  for (let pass = 0; pass < relaxIterations; pass++) {
    const currentMesh = createMeshData({
      positions: Float32Array.from(positions),
      faceOffsets: quads.faceOffsets,
      cornerVertices: quads.cornerVertices,
    });
    preNormals = faceNormals(currentMesh).normals;
    const vNormals = vertexNormals(currentMesh);

    for (let vertex = 0; vertex < quads.vertexCount; vertex++) {
      const role = vertexRole[vertex];
      if (role === 2) continue;
      const around = neighbours[vertex];
      if (around.length === 0) continue;

      const creaseAround = role === 1 ? around.filter(other => vertexRole[other] >= 1) : [];
      const pool = creaseAround.length >= 2 ? creaseAround : around;
      let meanX = 0;
      let meanY = 0;
      let meanZ = 0;
      for (let index = 0; index < pool.length; index++) {
        const other = pool[index];
        meanX += positions[other * 3];
        meanY += positions[other * 3 + 1];
        meanZ += positions[other * 3 + 2];
      }
      const invCount = 1 / pool.length;
      const stepX = meanX * invCount - positions[vertex * 3];
      const stepY = meanY * invCount - positions[vertex * 3 + 1];
      const stepZ = meanZ * invCount - positions[vertex * 3 + 2];

      let moveX;
      let moveY;
      let moveZ;
      if (role === 1) {
        const tx = creaseTangents[vertex * 3];
        const ty = creaseTangents[vertex * 3 + 1];
        const tz = creaseTangents[vertex * 3 + 2];
        const along = stepX * tx + stepY * ty + stepZ * tz;
        moveX = RELAX_STEP * along * tx;
        moveY = RELAX_STEP * along * ty;
        moveZ = RELAX_STEP * along * tz;
      } else {
        const nx = vNormals[vertex * 3];
        const ny = vNormals[vertex * 3 + 1];
        const nz = vNormals[vertex * 3 + 2];
        const along = stepX * nx + stepY * ny + stepZ * nz;
        moveX = RELAX_STEP * (stepX - along * nx);
        moveY = RELAX_STEP * (stepY - along * ny);
        moveZ = RELAX_STEP * (stepZ - along * nz);
      }

      const target = [
        positions[vertex * 3] + moveX,
        positions[vertex * 3 + 1] + moveY,
        positions[vertex * 3 + 2] + moveZ,
      ];
      let projected = projectSinglePoint(
        target,
        distanceService,
        surfacePositions,
        surfaceIndices,
        scratchTriangle,
        scratchClosest,
      );
      if (role === 1 && segments.length > 0) {
        projected = closestOnSegments(projected[0], projected[1], projected[2], segments).point;
      }
      if (isVertexMoveSafe(quads, positions, vertexFaces[vertex], vertex, projected, preNormals)) {
        positions[vertex * 3] = projected[0];
        positions[vertex * 3 + 1] = projected[1];
        positions[vertex * 3 + 2] = projected[2];
      } else {
        const halfTarget = [
          positions[vertex * 3] + 0.5 * moveX,
          positions[vertex * 3 + 1] + 0.5 * moveY,
          positions[vertex * 3 + 2] + 0.5 * moveZ,
        ];
        let halfProjected = projectSinglePoint(
          halfTarget,
          distanceService,
          surfacePositions,
          surfaceIndices,
          scratchTriangle,
          scratchClosest,
        );
        if (role === 1 && segments.length > 0) {
          halfProjected = closestOnSegments(halfProjected[0], halfProjected[1], halfProjected[2], segments).point;
        }
        if (isVertexMoveSafe(quads, positions, vertexFaces[vertex], vertex, halfProjected, preNormals)) {
          positions[vertex * 3] = halfProjected[0];
          positions[vertex * 3 + 1] = halfProjected[1];
          positions[vertex * 3 + 2] = halfProjected[2];
        } else {
          foldRepairs++;
        }
      }
    }
  }

  for (let vertex = 0; vertex < quads.vertexCount; vertex++) {
    if (vertexRole[vertex] !== 0) continue;
    const projected = projectSinglePoint(
      [positions[vertex * 3], positions[vertex * 3 + 1], positions[vertex * 3 + 2]],
      distanceService,
      surfacePositions,
      surfaceIndices,
      scratchTriangle,
      scratchClosest,
    );
    if (isVertexMoveSafe(quads, positions, vertexFaces[vertex], vertex, projected, preNormals)) {
      positions[vertex * 3] = projected[0];
      positions[vertex * 3 + 1] = projected[1];
      positions[vertex * 3 + 2] = projected[2];
    }
  }

  const retopo = createMeshData({
    positions,
    faceOffsets: quads.faceOffsets,
    cornerVertices: quads.cornerVertices,
  });

  return {
    mesh: retopo,
    resolution: found.resolution,
    voxelSize: found.voxelSize,
    foldRepairs,
  };
}

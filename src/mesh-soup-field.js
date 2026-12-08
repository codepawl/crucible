import { buildTriangleBvh, pointBoxDistance, traverseTriangleBvh } from './triangle-bvh.js';
import { closestPointOnTriangle, readTriangle } from './triangle-math.js';

const WINDING_LEAF_SIZE = 16;
const WINDING_BETA = 2.5;
const SOLID_COVERAGE_THRESHOLD = 0.85;
// Thresholds on |dot(normalA, normalB)| for 30 deg and 5 deg to tell curved surfaces apart from flat walls/sharp corners.
const COS_CURVED_MAX_DEG = 0.8660254037844387;
const COS_CURVED_MIN_DEG = 0.9961946980917455;
const BAND_VOXELS = 2;
const OUTER_LAYER = 1;
const SURFACE_TOLERANCE = 1e-3;
const CELL_CORNERS = [[0, 0, 0], [1, 0, 0], [0, 1, 0], [1, 1, 0], [0, 0, 1], [1, 0, 1], [0, 1, 1], [1, 1, 1]];
const CELL_EDGES = [[0, 1], [2, 3], [4, 5], [6, 7], [0, 2], [1, 3], [4, 6], [5, 7], [0, 4], [1, 5], [2, 6], [3, 7]];

function buildWindingBvh(positions, indices) {
  const triangleCount = indices.length / 3;
  const records = [];
  for (let triangleIndex = 0; triangleIndex < triangleCount; triangleIndex++) {
    const offsetA = indices[triangleIndex * 3] * 3;
    const offsetB = indices[triangleIndex * 3 + 1] * 3;
    const offsetC = indices[triangleIndex * 3 + 2] * 3;
    const ax = positions[offsetA];
    const ay = positions[offsetA + 1];
    const az = positions[offsetA + 2];
    const bx = positions[offsetB];
    const by = positions[offsetB + 1];
    const bz = positions[offsetB + 2];
    const cx = positions[offsetC];
    const cy = positions[offsetC + 1];
    const cz = positions[offsetC + 2];
    const abX = bx - ax;
    const abY = by - ay;
    const abZ = bz - az;
    const acX = cx - ax;
    const acY = cy - ay;
    const acZ = cz - az;
    const areaNormX = 0.5 * (abY * acZ - abZ * acY);
    const areaNormY = 0.5 * (abZ * acX - abX * acZ);
    const areaNormZ = 0.5 * (abX * acY - abY * acX);
    const area = Math.hypot(areaNormX, areaNormY, areaNormZ);
    if (area <= 1e-18) continue;
    records.push({
      ax, ay, az, bx, by, bz, cx, cy, cz,
      centX: (ax + bx + cx) / 3,
      centY: (ay + by + cy) / 3,
      centZ: (az + bz + cz) / 3,
      areaNormX, areaNormY, areaNormZ,
      area,
    });
  }
  const nodes = [];
  if (records.length > 0) buildWindingNode(records, 0, records.length, nodes);
  return { records, nodes };
}

function buildWindingNode(records, start, end, nodes) {
  const count = end - start;
  let weightSum = 0;
  let weightedX = 0;
  let weightedY = 0;
  let weightedZ = 0;
  let geomX = 0;
  let geomY = 0;
  let geomZ = 0;
  let dipoleX = 0;
  let dipoleY = 0;
  let dipoleZ = 0;
  let minX = Infinity;
  let minY = Infinity;
  let minZ = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;
  let maxZ = -Infinity;

  for (let slot = start; slot < end; slot++) {
    const record = records[slot];
    weightSum += record.area;
    weightedX += record.area * record.centX;
    weightedY += record.area * record.centY;
    weightedZ += record.area * record.centZ;
    geomX += record.centX;
    geomY += record.centY;
    geomZ += record.centZ;
    dipoleX += record.areaNormX;
    dipoleY += record.areaNormY;
    dipoleZ += record.areaNormZ;
    if (record.centX < minX) minX = record.centX;
    if (record.centY < minY) minY = record.centY;
    if (record.centZ < minZ) minZ = record.centZ;
    if (record.centX > maxX) maxX = record.centX;
    if (record.centY > maxY) maxY = record.centY;
    if (record.centZ > maxZ) maxZ = record.centZ;
  }

  const invCount = 1 / Math.max(count, 1);
  const centerX = weightSum > 1e-18 ? weightedX / weightSum : geomX * invCount;
  const centerY = weightSum > 1e-18 ? weightedY / weightSum : geomY * invCount;
  const centerZ = weightSum > 1e-18 ? weightedZ / weightSum : geomZ * invCount;

  let radiusSq = 0;
  const quadrupole = new Float64Array(9);
  for (let slot = start; slot < end; slot++) {
    const record = records[slot];
    const distASq = (record.ax - centerX) ** 2 + (record.ay - centerY) ** 2 + (record.az - centerZ) ** 2;
    const distBSq = (record.bx - centerX) ** 2 + (record.by - centerY) ** 2 + (record.bz - centerZ) ** 2;
    const distCSq = (record.cx - centerX) ** 2 + (record.cy - centerY) ** 2 + (record.cz - centerZ) ** 2;
    if (distASq > radiusSq) radiusSq = distASq;
    if (distBSq > radiusSq) radiusSq = distBSq;
    if (distCSq > radiusSq) radiusSq = distCSq;
    const offX = record.centX - centerX;
    const offY = record.centY - centerY;
    const offZ = record.centZ - centerZ;
    quadrupole[0] += record.areaNormX * offX;
    quadrupole[1] += record.areaNormX * offY;
    quadrupole[2] += record.areaNormX * offZ;
    quadrupole[3] += record.areaNormY * offX;
    quadrupole[4] += record.areaNormY * offY;
    quadrupole[5] += record.areaNormY * offZ;
    quadrupole[6] += record.areaNormZ * offX;
    quadrupole[7] += record.areaNormZ * offY;
    quadrupole[8] += record.areaNormZ * offZ;
  }
  const quadTrace = quadrupole[0] + quadrupole[4] + quadrupole[8];

  const nodeIndex = nodes.length;
  const spanX = maxX - minX;
  const spanY = maxY - minY;
  const spanZ = maxZ - minZ;
  const maxSpan = Math.max(spanX, spanY, spanZ);

  if (count <= WINDING_LEAF_SIZE || maxSpan <= 1e-12) {
    nodes.push({
      centerX, centerY, centerZ, radiusSq,
      dipoleX, dipoleY, dipoleZ, quadrupole, quadTrace,
      leftOrStart: start, rightOrCount: count, isLeaf: true,
    });
    return nodeIndex;
  }

  const splitKey = spanX >= spanY && spanX >= spanZ ? 'centX' : (spanY >= spanZ ? 'centY' : 'centZ');
  const midCoord = splitKey === 'centX' ? 0.5 * (minX + maxX) : (splitKey === 'centY' ? 0.5 * (minY + maxY) : 0.5 * (minZ + maxZ));
  let leftCursor = start;
  let rightCursor = end;
  while (leftCursor < rightCursor) {
    if (records[leftCursor][splitKey] <= midCoord) {
      leftCursor++;
    } else {
      rightCursor--;
      const swapped = records[leftCursor];
      records[leftCursor] = records[rightCursor];
      records[rightCursor] = swapped;
    }
  }
  const splitIndex = leftCursor === start || leftCursor === end ? start + (count >> 1) : leftCursor;

  nodes.push({
    centerX, centerY, centerZ, radiusSq,
    dipoleX, dipoleY, dipoleZ, quadrupole, quadTrace,
    leftOrStart: 0, rightOrCount: 0, isLeaf: false,
  });
  const leftChild = buildWindingNode(records, start, splitIndex, nodes);
  const rightChild = buildWindingNode(records, splitIndex, end, nodes);
  nodes[nodeIndex].leftOrStart = leftChild;
  nodes[nodeIndex].rightOrCount = rightChild;
  return nodeIndex;
}

function fastWindingNumber(windingBvh, queryX, queryY, queryZ) {
  const { nodes, records } = windingBvh;
  if (nodes.length === 0) return 0;
  const betaSq = WINDING_BETA * WINDING_BETA;
  let solidSum = 0;
  const stack = [0];

  while (stack.length > 0) {
    const node = nodes[stack.pop()];
    const deltaX = node.centerX - queryX;
    const deltaY = node.centerY - queryY;
    const deltaZ = node.centerZ - queryZ;
    const distSq = deltaX * deltaX + deltaY * deltaY + deltaZ * deltaZ;

    if (!node.isLeaf && distSq > betaSq * node.radiusSq) {
      const safeDistSq = Math.max(distSq, 1e-12);
      const invDist = 1 / Math.sqrt(safeDistSq);
      const invDist3 = invDist / safeDistSq;
      const invDist5 = invDist3 / safeDistSq;
      const dipoleTerm = (deltaX * node.dipoleX + deltaY * node.dipoleY + deltaZ * node.dipoleZ) * invDist3;
      const quad = node.quadrupole;
      const row0 = quad[0] * deltaX + quad[1] * deltaY + quad[2] * deltaZ;
      const row1 = quad[3] * deltaX + quad[4] * deltaY + quad[5] * deltaZ;
      const row2 = quad[6] * deltaX + quad[7] * deltaY + quad[8] * deltaZ;
      const bilinear = deltaX * row0 + deltaY * row1 + deltaZ * row2;
      solidSum += dipoleTerm + node.quadTrace * invDist3 - 3 * bilinear * invDist5;
    } else if (node.isLeaf) {
      const end = node.leftOrStart + node.rightOrCount;
      for (let slot = node.leftOrStart; slot < end; slot++) {
        const record = records[slot];
        const ax = record.ax - queryX;
        const ay = record.ay - queryY;
        const az = record.az - queryZ;
        const bx = record.bx - queryX;
        const by = record.by - queryY;
        const bz = record.bz - queryZ;
        const cx = record.cx - queryX;
        const cy = record.cy - queryY;
        const cz = record.cz - queryZ;
        const lenA = Math.max(Math.hypot(ax, ay, az), 1e-12);
        const lenB = Math.max(Math.hypot(bx, by, bz), 1e-12);
        const lenC = Math.max(Math.hypot(cx, cy, cz), 1e-12);
        const determinant = ax * (by * cz - bz * cy) + ay * (bz * cx - bx * cz) + az * (bx * cy - by * cx);
        const dotAB = ax * bx + ay * by + az * bz;
        const dotBC = bx * cx + by * cy + bz * cz;
        const dotCA = cx * ax + cy * ay + cz * az;
        const denominator = lenA * lenB * lenC + dotAB * lenC + dotBC * lenA + dotCA * lenB;
        solidSum += 2 * Math.atan2(determinant, denominator);
      }
    } else {
      stack.push(node.leftOrStart, node.rightOrCount);
    }
  }
  return solidSum / (4 * Math.PI);
}

function classifyPlanarTriangles(positions, indices) {
  const triangleCount = indices.length / 3;
  const isPlanar = new Uint8Array(triangleCount);
  if (triangleCount === 0) return isPlanar;
  isPlanar.fill(1);

  let minX = Infinity;
  let minY = Infinity;
  let minZ = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;
  let maxZ = -Infinity;
  for (let offset = 0; offset < positions.length; offset += 3) {
    if (positions[offset] < minX) minX = positions[offset];
    if (positions[offset + 1] < minY) minY = positions[offset + 1];
    if (positions[offset + 2] < minZ) minZ = positions[offset + 2];
    if (positions[offset] > maxX) maxX = positions[offset];
    if (positions[offset + 1] > maxY) maxY = positions[offset + 1];
    if (positions[offset + 2] > maxZ) maxZ = positions[offset + 2];
  }
  const longest = Math.max(maxX - minX, maxY - minY, maxZ - minZ);
  const quantStep = Math.max(longest * 1e-4, 1e-8);
  const vertexCount = positions.length / 3;
  const weldMap = new Map();
  const weldIds = new Int32Array(vertexCount);
  for (let vertex = 0; vertex < vertexCount; vertex++) {
    const base = vertex * 3;
    const qx = Math.floor((positions[base] - minX) / quantStep + 0.5);
    const qy = Math.floor((positions[base + 1] - minY) / quantStep + 0.5);
    const qz = Math.floor((positions[base + 2] - minZ) / quantStep + 0.5);
    const key = `${qx},${qy},${qz}`;
    let mapped = weldMap.get(key);
    if (mapped === undefined) {
      mapped = weldMap.size;
      weldMap.set(key, mapped);
    }
    weldIds[vertex] = mapped;
  }

  const triNormals = new Float64Array(triangleCount * 3);
  const triValid = new Uint8Array(triangleCount);
  const edgeToTris = new Map();
  const triEdges = new Array(triangleCount);

  for (let triangleIndex = 0; triangleIndex < triangleCount; triangleIndex++) {
    const first = indices[triangleIndex * 3];
    const second = indices[triangleIndex * 3 + 1];
    const third = indices[triangleIndex * 3 + 2];
    const ux = positions[second * 3] - positions[first * 3];
    const uy = positions[second * 3 + 1] - positions[first * 3 + 1];
    const uz = positions[second * 3 + 2] - positions[first * 3 + 2];
    const vx = positions[third * 3] - positions[first * 3];
    const vy = positions[third * 3 + 1] - positions[first * 3 + 1];
    const vz = positions[third * 3 + 2] - positions[first * 3 + 2];
    const normX = uy * vz - uz * vy;
    const normY = uz * vx - ux * vz;
    const normZ = ux * vy - uy * vx;
    const normLen = Math.hypot(normX, normY, normZ);
    if (normLen > 1e-12) {
      triNormals[triangleIndex * 3] = normX / normLen;
      triNormals[triangleIndex * 3 + 1] = normY / normLen;
      triNormals[triangleIndex * 3 + 2] = normZ / normLen;
      triValid[triangleIndex] = 1;
    }
    const weldA = weldIds[first];
    const weldB = weldIds[second];
    const weldC = weldIds[third];
    const pairs = [[weldA, weldB], [weldB, weldC], [weldC, weldA]];
    const keys = [];
    for (const [edgeFirst, edgeSecond] of pairs) {
      const low = edgeFirst < edgeSecond ? edgeFirst : edgeSecond;
      const high = edgeFirst < edgeSecond ? edgeSecond : edgeFirst;
      const key = `${low}:${high}`;
      keys.push(key);
      if (edgeFirst !== edgeSecond && triValid[triangleIndex]) {
        let list = edgeToTris.get(key);
        if (!list) {
          list = [];
          edgeToTris.set(key, list);
        }
        list.push(triangleIndex);
      }
    }
    triEdges[triangleIndex] = keys;
  }

  for (let triangleIndex = 0; triangleIndex < triangleCount; triangleIndex++) {
    if (!triValid[triangleIndex]) {
      isPlanar[triangleIndex] = 0;
      continue;
    }
    const selfBase = triangleIndex * 3;
    const selfX = triNormals[selfBase];
    const selfY = triNormals[selfBase + 1];
    const selfZ = triNormals[selfBase + 2];
    let curvedNeighbors = 0;
    const seenNeighbors = [];
    for (const key of triEdges[triangleIndex]) {
      const incident = edgeToTris.get(key);
      if (!incident) continue;
      for (const otherIndex of incident) {
        if (otherIndex === triangleIndex || !triValid[otherIndex]) continue;
        if (seenNeighbors.includes(otherIndex)) continue;
        seenNeighbors.push(otherIndex);
        const otherBase = otherIndex * 3;
        const absDot = Math.abs(selfX * triNormals[otherBase] + selfY * triNormals[otherBase + 1] + selfZ * triNormals[otherBase + 2]);
        if (absDot > COS_CURVED_MAX_DEG && absDot < COS_CURVED_MIN_DEG) {
          curvedNeighbors++;
        }
      }
    }
    if (curvedNeighbors >= 1) {
      isPlanar[triangleIndex] = 0;
    }
  }
  return isPlanar;
}

function hybridSurfaceQuery(point, surface, isPlanar, bvh, scratchTriangle, scratchCandidate) {
  const { positions, indices } = surface;
  let bestMetricSq = Infinity;
  let bestL2Sq = Infinity;
  let bestPerpSq = -1;
  let bestTriangle = 0;
  let bestClosestX = 0;
  let bestClosestY = 0;
  let bestClosestZ = 0;
  let bestNormX = 0;
  let bestNormY = 0;
  let bestNormZ = 0;
  let bestIsPlanar = false;
  let foundAny = false;

  traverseTriangleBvh(
    bvh,
    (bounds, offset) => pointBoxDistance(point, bounds, offset),
    score => !Number.isFinite(bestMetricSq) || score * score <= 2 * bestMetricSq + 1e-12,
    (triangleIndex) => {
      readTriangle(positions, indices, triangleIndex, scratchTriangle);
      closestPointOnTriangle(point, scratchTriangle, scratchCandidate);
      const diffX = point[0] - scratchCandidate[0];
      const diffY = point[1] - scratchCandidate[1];
      const diffZ = point[2] - scratchCandidate[2];
      const l2Sq = diffX * diffX + diffY * diffY + diffZ * diffZ;
      if (Number.isFinite(bestMetricSq) && l2Sq > 2 * bestMetricSq + 1e-12) return false;

      const ux = scratchTriangle[3] - scratchTriangle[0];
      const uy = scratchTriangle[4] - scratchTriangle[1];
      const uz = scratchTriangle[5] - scratchTriangle[2];
      const vx = scratchTriangle[6] - scratchTriangle[0];
      const vy = scratchTriangle[7] - scratchTriangle[1];
      const vz = scratchTriangle[8] - scratchTriangle[2];
      const rawNormX = uy * vz - uz * vy;
      const rawNormY = uz * vx - ux * vz;
      const rawNormZ = ux * vy - uy * vx;
      const normLen = Math.hypot(rawNormX, rawNormY, rawNormZ);
      const unitNormX = normLen > 1e-12 ? rawNormX / normLen : 0;
      const unitNormY = normLen > 1e-12 ? rawNormY / normLen : 0;
      const unitNormZ = normLen > 1e-12 ? rawNormZ / normLen : 0;
      const triPlanar = Boolean(isPlanar[triangleIndex]) && normLen > 1e-12;

      let metricSq = l2Sq;
      let perpSq = l2Sq;
      if (triPlanar) {
        const signedPerp = diffX * unitNormX + diffY * unitNormY + diffZ * unitNormZ;
        perpSq = signedPerp * signedPerp;
        const parSq = Math.max(0, l2Sq - perpSq);
        metricSq = Math.max(perpSq, parSq);
      }

      let accept = false;
      if (!foundAny || metricSq < bestMetricSq - 1e-12) {
        accept = true;
      } else if (Math.abs(metricSq - bestMetricSq) <= 1e-12) {
        if (l2Sq < bestL2Sq - 1e-12) {
          accept = true;
        } else if (Math.abs(l2Sq - bestL2Sq) <= 1e-12) {
          if (perpSq > bestPerpSq + 1e-12) {
            accept = true;
          } else if (Math.abs(perpSq - bestPerpSq) <= 1e-12 && triangleIndex < bestTriangle) {
            accept = true;
          }
        }
      }

      if (accept) {
        bestMetricSq = metricSq;
        bestL2Sq = l2Sq;
        bestPerpSq = perpSq;
        bestTriangle = triangleIndex;
        bestClosestX = scratchCandidate[0];
        bestClosestY = scratchCandidate[1];
        bestClosestZ = scratchCandidate[2];
        bestNormX = unitNormX;
        bestNormY = unitNormY;
        bestNormZ = unitNormZ;
        bestIsPlanar = triPlanar;
        foundAny = true;
      }
      return false;
    },
  );

  return {
    distance: Math.sqrt(Math.max(0, bestMetricSq)),
    triangle: bestTriangle,
    closest: [bestClosestX, bestClosestY, bestClosestZ],
    normal: [bestNormX, bestNormY, bestNormZ],
    isPlanar: bestIsPlanar,
  };
}

function l2DistanceQuery(point, surface, bvh, scratchTriangle, scratchCandidate) {
  const { positions, indices } = surface;
  let bestDistance = Infinity;
  let bestTriangle = 0;
  let bestClosestX = 0;
  let bestClosestY = 0;
  let bestClosestZ = 0;

  traverseTriangleBvh(
    bvh,
    (bounds, offset) => pointBoxDistance(point, bounds, offset),
    score => score <= bestDistance,
    (triangleIndex) => {
      readTriangle(positions, indices, triangleIndex, scratchTriangle);
      closestPointOnTriangle(point, scratchTriangle, scratchCandidate);
      const dist = Math.hypot(
        scratchCandidate[0] - point[0],
        scratchCandidate[1] - point[1],
        scratchCandidate[2] - point[2],
      );
      if (dist < bestDistance) {
        bestDistance = dist;
        bestTriangle = triangleIndex;
        bestClosestX = scratchCandidate[0];
        bestClosestY = scratchCandidate[1];
        bestClosestZ = scratchCandidate[2];
      }
      return false;
    },
  );
  return {
    distance: bestDistance,
    triangle: bestTriangle,
    closest: [bestClosestX, bestClosestY, bestClosestZ],
  };
}

function markSoupBand(surface, grid, origin, bandVoxels) {
  const { positions, indices } = surface;
  const [pointsX, pointsY, pointsZ] = grid.points;
  const marked = new Uint8Array(pointsX * pointsY * pointsZ);
  const limit = [pointsX - 1 - OUTER_LAYER, pointsY - 1 - OUTER_LAYER, pointsZ - 1 - OUTER_LAYER];
  const triangleCount = indices.length / 3;
  for (let triangle = 0; triangle < triangleCount; triangle++) {
    const low = [0, 0, 0];
    const high = [0, 0, 0];
    for (let axis = 0; axis < 3; axis++) {
      const value0 = positions[indices[triangle * 3] * 3 + axis];
      const value1 = positions[indices[triangle * 3 + 1] * 3 + axis];
      const value2 = positions[indices[triangle * 3 + 2] * 3 + axis];
      const rawLow = Math.floor((Math.min(value0, value1, value2) - origin[axis]) / grid.edge) - bandVoxels;
      const rawHigh = Math.ceil((Math.max(value0, value1, value2) - origin[axis]) / grid.edge) + bandVoxels;
      low[axis] = Math.max(OUTER_LAYER, Math.min(limit[axis], rawLow));
      high[axis] = Math.min(limit[axis], Math.max(low[axis], rawHigh));
    }
    for (let z = low[2]; z <= high[2]; z++) {
      for (let y = low[1]; y <= high[1]; y++) {
        const row = (z * pointsY + y) * pointsX;
        marked.fill(1, row + low[0], row + high[0] + 1);
      }
    }
  }
  return marked;
}

function fillOctreeSolidFwn(
  blockMin,
  blockMax,
  meshMinVoxel,
  meshMaxVoxel,
  grid,
  origin,
  marked,
  windingBvh,
  surface,
  bvh,
  farValue,
  tolerance,
  distances,
  scratchTriangle,
  scratchCandidate,
) {
  const [pointsX, pointsY, pointsZ] = grid.points;
  const spanX = blockMax[0] - blockMin[0];
  const spanY = blockMax[1] - blockMin[1];
  const spanZ = blockMax[2] - blockMin[2];
  if (spanX === 0 || spanY === 0 || spanZ === 0) return;

  const outsideAabb = (
    blockMax[0] <= meshMinVoxel[0] || blockMin[0] >= meshMaxVoxel[0] ||
    blockMax[1] <= meshMinVoxel[1] || blockMin[1] >= meshMaxVoxel[1] ||
    blockMax[2] <= meshMinVoxel[2] || blockMin[2] >= meshMaxVoxel[2]
  );
  if (outsideAabb) {
    for (let z = blockMin[2]; z < blockMax[2]; z++) {
      for (let y = blockMin[1]; y < blockMax[1]; y++) {
        const row = (z * pointsY + y) * pointsX;
        distances.fill(farValue, row + blockMin[0], row + blockMax[0]);
      }
    }
    return;
  }

  const maxSpan = Math.max(spanX, spanY, spanZ);
  if (maxSpan > 4) {
    let anyMarked = false;
    for (let z = blockMin[2]; z < blockMax[2] && !anyMarked; z++) {
      for (let y = blockMin[1]; y < blockMax[1] && !anyMarked; y++) {
        const row = (z * pointsY + y) * pointsX;
        for (let x = blockMin[0]; x < blockMax[0]; x++) {
          if (marked[row + x]) {
            anyMarked = true;
            break;
          }
        }
      }
    }
    if (!anyMarked) {
      const touchesOuter = (
        blockMin[0] === 0 || blockMin[1] === 0 || blockMin[2] === 0 ||
        blockMax[0] === pointsX || blockMax[1] === pointsY || blockMax[2] === pointsZ
      );
      let allInside = true;
      let allOutside = true;
      let windingMin = Infinity;
      let windingMax = -Infinity;
      for (const cornerZ of [blockMin[2], blockMax[2] - 1]) {
        for (const cornerY of [blockMin[1], blockMax[1] - 1]) {
          for (const cornerX of [blockMin[0], blockMax[0] - 1]) {
            const windingAbs = Math.abs(fastWindingNumber(
              windingBvh,
              origin[0] + cornerX * grid.edge,
              origin[1] + cornerY * grid.edge,
              origin[2] + cornerZ * grid.edge,
            ));
            if (windingAbs < windingMin) windingMin = windingAbs;
            if (windingAbs > windingMax) windingMax = windingAbs;
            if (windingAbs >= 0.5) {
              allOutside = false;
            } else {
              allInside = false;
            }
          }
        }
      }
      if (!touchesOuter && (windingMax - windingMin) < 0.25 && (allOutside || allInside)) {
        const fillValue = allInside ? -farValue : farValue;
        for (let z = blockMin[2]; z < blockMax[2]; z++) {
          for (let y = blockMin[1]; y < blockMax[1]; y++) {
            const row = (z * pointsY + y) * pointsX;
            distances.fill(fillValue, row + blockMin[0], row + blockMax[0]);
          }
        }
        return;
      }
    }

    const midX = spanX > 1 ? blockMin[0] + (spanX >> 1) : blockMax[0];
    const midY = spanY > 1 ? blockMin[1] + (spanY >> 1) : blockMax[1];
    const midZ = spanZ > 1 ? blockMin[2] + (spanZ >> 1) : blockMax[2];
    const xRanges = spanX > 1 ? [[blockMin[0], midX], [midX, blockMax[0]]] : [[blockMin[0], blockMax[0]]];
    const yRanges = spanY > 1 ? [[blockMin[1], midY], [midY, blockMax[1]]] : [[blockMin[1], blockMax[1]]];
    const zRanges = spanZ > 1 ? [[blockMin[2], midZ], [midZ, blockMax[2]]] : [[blockMin[2], blockMax[2]]];
    for (const [za, zb] of zRanges) {
      for (const [ya, yb] of yRanges) {
        for (const [xa, xb] of xRanges) {
          fillOctreeSolidFwn(
            [xa, ya, za], [xb, yb, zb],
            meshMinVoxel, meshMaxVoxel, grid, origin, marked, windingBvh,
            surface, bvh, farValue, tolerance, distances, scratchTriangle, scratchCandidate,
          );
        }
      }
    }
    return;
  }

  const point = [0, 0, 0];
  for (let z = blockMin[2]; z < blockMax[2]; z++) {
    for (let y = blockMin[1]; y < blockMax[1]; y++) {
      const row = (z * pointsY + y) * pointsX;
      for (let x = blockMin[0]; x < blockMax[0]; x++) {
        const index = row + x;
        if (x === 0 || y === 0 || z === 0 || x + 1 >= pointsX || y + 1 >= pointsY || z + 1 >= pointsZ) {
          distances[index] = farValue;
          continue;
        }
        point[0] = origin[0] + x * grid.edge;
        point[1] = origin[1] + y * grid.edge;
        point[2] = origin[2] + z * grid.edge;
        const windingAbs = Math.abs(fastWindingNumber(windingBvh, point[0], point[1], point[2]));
        const windingProxy = (0.5 - windingAbs) * (4 * grid.edge);
        let raw;
        if (marked[index]) {
          const hit = l2DistanceQuery(point, surface, bvh, scratchTriangle, scratchCandidate);
          const magnitude = Math.min(hit.distance, Math.abs(windingProxy));
          raw = windingAbs >= 0.5 ? -magnitude : magnitude;
        } else {
          raw = Math.min(farValue, Math.max(-farValue, windingProxy));
        }
        distances[index] = Math.abs(raw) < tolerance ? tolerance : raw;
      }
    }
  }
}

/**
 * Sample a continuous signed distance field for an arbitrary polygon soup (possibly open, inverted,
 * self-intersecting, or single-walled). Auto-routes closed/nearly-closed soups to Barill FWN and
 * open/single-walled or explicitly thickened soups to a hybrid per-triangle Prism/L2 distance offset.
 */
export function sampleSoupDistances(surface, grid, shellThickness = 0) {
  const { positions, indices } = surface;
  const bvh = buildTriangleBvh(positions, indices);
  const origin = grid.bounds.min.map(value => value - grid.padding * grid.edge);
  const [pointsX, pointsY, pointsZ] = grid.points;
  const shellRadius = shellThickness > 0 ? Math.max(0.5 * shellThickness, 0.65 * grid.edge) : 0.75 * grid.edge;
  const bandVoxels = Math.max(BAND_VOXELS, Math.ceil(shellRadius / grid.edge) + 1);
  const marked = markSoupBand(surface, grid, origin, bandVoxels);
  const farValue = (bandVoxels + 1) * grid.edge;
  const tolerance = SURFACE_TOLERANCE * grid.edge;
  const distances = new Float32Array(marked.length);
  distances.fill(farValue);
  const scratchTriangle = new Float64Array(9);
  const scratchCandidate = [0, 0, 0];

  let useThinShell = shellThickness > 0;
  const windingBvh = buildWindingBvh(positions, indices);

  if (!useThinShell) {
    const insideGrid = new Uint8Array(marked.length);
    for (let z = 1; z < pointsZ - 1; z++) {
      for (let y = 1; y < pointsY - 1; y++) {
        const row = (z * pointsY + y) * pointsX;
        for (let x = 1; x < pointsX - 1; x++) {
          const index = row + x;
          if (marked[index]) {
            const winding = fastWindingNumber(
              windingBvh,
              origin[0] + x * grid.edge,
              origin[1] + y * grid.edge,
              origin[2] + z * grid.edge,
            );
            if (Math.abs(winding) >= 0.5) insideGrid[index] = 1;
          }
        }
      }
    }

    const triangleCount = indices.length / 3;
    let validTriangles = 0;
    let coveredTriangles = 0;
    for (let triangleIndex = 0; triangleIndex < triangleCount; triangleIndex++) {
      const i0 = indices[triangleIndex * 3] * 3;
      const i1 = indices[triangleIndex * 3 + 1] * 3;
      const i2 = indices[triangleIndex * 3 + 2] * 3;
      const ux = positions[i1] - positions[i0];
      const uy = positions[i1 + 1] - positions[i0 + 1];
      const uz = positions[i1 + 2] - positions[i0 + 2];
      const vx = positions[i2] - positions[i0];
      const vy = positions[i2 + 1] - positions[i0 + 1];
      const vz = positions[i2 + 2] - positions[i0 + 2];
      if (Math.hypot(uy * vz - uz * vy, uz * vx - ux * vz, ux * vy - uy * vx) <= 1e-12) continue;
      validTriangles++;
      const centX = (positions[i0] + positions[i1] + positions[i2]) / 3;
      const centY = (positions[i0 + 1] + positions[i1 + 1] + positions[i2 + 1]) / 3;
      const centZ = (positions[i0 + 2] + positions[i1 + 2] + positions[i2 + 2]) / 3;
      const cellX = Math.max(0, Math.min(pointsX - 2, Math.floor((centX - origin[0]) / grid.edge)));
      const cellY = Math.max(0, Math.min(pointsY - 2, Math.floor((centY - origin[1]) / grid.edge)));
      const cellZ = Math.max(0, Math.min(pointsZ - 2, Math.floor((centZ - origin[2]) / grid.edge)));
      let hasInside = false;
      for (let dz = 0; dz <= 1; dz++) {
        for (let dy = 0; dy <= 1; dy++) {
          for (let dx = 0; dx <= 1; dx++) {
            if (insideGrid[((cellZ + dz) * pointsY + (cellY + dy)) * pointsX + (cellX + dx)]) {
              hasInside = true;
            }
          }
        }
      }
      if (hasInside) coveredTriangles++;
    }
    const coverage = validTriangles > 0 ? coveredTriangles / validTriangles : 0;
    if (coverage < SOLID_COVERAGE_THRESHOLD) useThinShell = true;
  }

  if (!useThinShell) {
    const minBound = [Infinity, Infinity, Infinity];
    const maxBound = [-Infinity, -Infinity, -Infinity];
    for (let slot = 0; slot < indices.length; slot++) {
      const base = indices[slot] * 3;
      for (let axis = 0; axis < 3; axis++) {
        if (positions[base + axis] < minBound[axis]) minBound[axis] = positions[base + axis];
        if (positions[base + axis] > maxBound[axis]) maxBound[axis] = positions[base + axis];
      }
    }
    const meshMinVoxel = minBound.map((value, axis) => Math.floor((value - origin[axis]) / grid.edge) - bandVoxels - 1);
    const meshMaxVoxel = maxBound.map((value, axis) => Math.ceil((value - origin[axis]) / grid.edge) + bandVoxels + 2);
    fillOctreeSolidFwn(
      [0, 0, 0], grid.points, meshMinVoxel, meshMaxVoxel, grid, origin, marked, windingBvh,
      surface, bvh, farValue, tolerance, distances, scratchTriangle, scratchCandidate,
    );
    return {
      distances,
      origin,
      bvh,
      fieldKind: { type: 'solid_fwn' },
    };
  }

  const isPlanar = classifyPlanarTriangles(positions, indices);
  const point = [0, 0, 0];
  for (let z = 1; z < pointsZ - 1; z++) {
    for (let y = 1; y < pointsY - 1; y++) {
      const row = (z * pointsY + y) * pointsX;
      for (let x = 1; x < pointsX - 1; x++) {
        const index = row + x;
        if (!marked[index]) continue;
        point[0] = origin[0] + x * grid.edge;
        point[1] = origin[1] + y * grid.edge;
        point[2] = origin[2] + z * grid.edge;
        const hit = hybridSurfaceQuery(point, surface, isPlanar, bvh, scratchTriangle, scratchCandidate);
        const raw = hit.distance - shellRadius;
        distances[index] = Math.abs(raw) < tolerance ? tolerance : raw;
      }
    }
  }
  return {
    distances,
    origin,
    bvh,
    fieldKind: { type: 'thin_shell', shellRadius, isPlanar },
  };
}

/** Regularized 3x3 QEF solve clamped to the voxel cell bounds, shared by sharp and soup modes. */
export function solveRegularizedQef(ata, atb, meanPoint, cellX, cellY, cellZ, grid, origin, sharpness) {
  const regularization = 0.02 / Math.max(sharpness, 0.05);
  ata[0][0] += regularization;
  ata[1][1] += regularization;
  ata[2][2] += regularization;

  const determinant = ata[0][0] * (ata[1][1] * ata[2][2] - ata[1][2] * ata[2][1])
    - ata[0][1] * (ata[1][0] * ata[2][2] - ata[1][2] * ata[2][0])
    + ata[0][2] * (ata[1][0] * ata[2][1] - ata[1][1] * ata[2][0]);
  if (Math.abs(determinant) <= 1e-18) return meanPoint;

  const dx = (atb[0] * (ata[1][1] * ata[2][2] - ata[1][2] * ata[2][1])
    - ata[0][1] * (atb[1] * ata[2][2] - ata[1][2] * atb[2])
    + ata[0][2] * (atb[1] * ata[2][1] - ata[1][1] * atb[2])) / determinant;
  const dy = (ata[0][0] * (atb[1] * ata[2][2] - ata[1][2] * atb[2])
    - atb[0] * (ata[1][0] * ata[2][2] - ata[1][2] * ata[2][0])
    + ata[0][2] * (ata[1][0] * atb[2] - atb[1] * ata[2][0])) / determinant;
  const dz = (ata[0][0] * (ata[1][1] * atb[2] - atb[1] * ata[2][1])
    - ata[0][1] * (ata[1][0] * atb[2] - atb[1] * ata[2][0])
    + atb[0] * (ata[1][0] * ata[2][1] - ata[1][1] * ata[2][0])) / determinant;
  if (!Number.isFinite(dx) || !Number.isFinite(dy) || !Number.isFinite(dz)) return meanPoint;

  const gain = Math.min(sharpness, 1.5);
  const minX = origin[0] + cellX * grid.edge;
  const minY = origin[1] + cellY * grid.edge;
  const minZ = origin[2] + cellZ * grid.edge;
  return [
    Math.min(minX + grid.edge, Math.max(minX, meanPoint[0] + dx * gain)),
    Math.min(minY + grid.edge, Math.max(minY, meanPoint[1] + dy * gain)),
    Math.min(minZ + grid.edge, Math.max(minZ, meanPoint[2] + dz * gain)),
  ];
}

function solveSoupCellPoint(cellX, cellY, cellZ, meanPoint, crossings, grid, origin, sharpness, surface, bvh, fieldKind, scratchTriangle, scratchCandidate) {
  if (sharpness <= 0 || crossings.length === 0) return meanPoint;
  const ata = [[0, 0, 0], [0, 0, 0], [0, 0, 0]];
  const atb = [0, 0, 0];
  let constraintCount = 0;

  if (fieldKind.type === 'solid_fwn') {
    const maxSnapDist = 0.9 * grid.edge;
    const { positions, indices } = surface;
    for (const samplePoint of crossings) {
      const hit = l2DistanceQuery(samplePoint, surface, bvh, scratchTriangle, scratchCandidate);
      if (hit.distance > maxSnapDist) continue;
      readTriangle(positions, indices, hit.triangle, scratchTriangle);
      const ux = scratchTriangle[3] - scratchTriangle[0];
      const uy = scratchTriangle[4] - scratchTriangle[1];
      const uz = scratchTriangle[5] - scratchTriangle[2];
      const vx = scratchTriangle[6] - scratchTriangle[0];
      const vy = scratchTriangle[7] - scratchTriangle[1];
      const vz = scratchTriangle[8] - scratchTriangle[2];
      const normX = uy * vz - uz * vy;
      const normY = uz * vx - ux * vz;
      const normZ = ux * vy - uy * vx;
      const length = Math.hypot(normX, normY, normZ);
      if (length <= 1e-18) continue;
      const unit = [normX / length, normY / length, normZ / length];
      const rhs = unit[0] * (hit.closest[0] - meanPoint[0])
        + unit[1] * (hit.closest[1] - meanPoint[1])
        + unit[2] * (hit.closest[2] - meanPoint[2]);
      for (let row = 0; row < 3; row++) {
        for (let column = 0; column < 3; column++) ata[row][column] += unit[row] * unit[column];
        atb[row] += unit[row] * rhs;
      }
      constraintCount++;
    }
  } else {
    const { shellRadius, isPlanar } = fieldKind;
    for (const samplePoint of crossings) {
      const hit = hybridSurfaceQuery(samplePoint, surface, isPlanar, bvh, scratchTriangle, scratchCandidate);
      const diffX = samplePoint[0] - hit.closest[0];
      const diffY = samplePoint[1] - hit.closest[1];
      const diffZ = samplePoint[2] - hit.closest[2];
      const unitNorm = hit.normal;
      const normSq = unitNorm[0] ** 2 + unitNorm[1] ** 2 + unitNorm[2] ** 2;
      let planeNorm;
      if (hit.isPlanar && normSq > 0.25) {
        const signedPerp = diffX * unitNorm[0] + diffY * unitNorm[1] + diffZ * unitNorm[2];
        const parX = diffX - signedPerp * unitNorm[0];
        const parY = diffY - signedPerp * unitNorm[1];
        const parZ = diffZ - signedPerp * unitNorm[2];
        const parLen = Math.hypot(parX, parY, parZ);
        if (Math.abs(signedPerp) >= parLen || parLen <= 1e-12) {
          const sign = signedPerp < 0 ? -1 : 1;
          planeNorm = [unitNorm[0] * sign, unitNorm[1] * sign, unitNorm[2] * sign];
        } else {
          planeNorm = [parX / parLen, parY / parLen, parZ / parLen];
        }
      } else {
        const diffLen = Math.hypot(diffX, diffY, diffZ);
        if (diffLen > 1e-12) {
          planeNorm = [diffX / diffLen, diffY / diffLen, diffZ / diffLen];
        } else if (normSq > 0.25) {
          planeNorm = unitNorm;
        } else {
          continue;
        }
      }
      const planeX = hit.closest[0] + planeNorm[0] * shellRadius;
      const planeY = hit.closest[1] + planeNorm[1] * shellRadius;
      const planeZ = hit.closest[2] + planeNorm[2] * shellRadius;
      const rhs = planeNorm[0] * (planeX - meanPoint[0])
        + planeNorm[1] * (planeY - meanPoint[1])
        + planeNorm[2] * (planeZ - meanPoint[2]);
      for (let row = 0; row < 3; row++) {
        for (let column = 0; column < 3; column++) ata[row][column] += planeNorm[row] * planeNorm[column];
        atb[row] += planeNorm[row] * rhs;
      }
      constraintCount++;
    }
  }

  if (constraintCount === 0) return meanPoint;
  return solveRegularizedQef(ata, atb, meanPoint, cellX, cellY, cellZ, grid, origin, sharpness);
}

/** Hermite QEF vertex refinement for `mode: 'soup'` (solid FWN and hybrid Prism/L2 thin shells). */
export function refineSoupCellPositions(distances, grid, origin, placed, surface, bvh, fieldKind, sharpness) {
  const [pointsX, pointsY, pointsZ] = grid.points;
  const cellsX = pointsX - 1;
  const cellsY = pointsY - 1;
  const values = new Float64Array(8);
  const positions = placed.positions.slice();
  const scratchTriangle = new Float64Array(9);
  const scratchCandidate = [0, 0, 0];

  for (let z = 0; z < pointsZ - 1; z++) {
    for (let y = 0; y < cellsY; y++) {
      for (let x = 0; x < cellsX; x++) {
        const vertexIndex = placed.cellVertex[(z * cellsY + y) * cellsX + x];
        if (vertexIndex < 0) continue;
        for (let corner = 0; corner < 8; corner++) {
          const [dx, dy, dz] = CELL_CORNERS[corner];
          values[corner] = distances[((z + dz) * pointsY + y + dy) * pointsX + x + dx];
        }
        const crossings = [];
        for (const [start, end] of CELL_EDGES) {
          if ((values[start] < 0) === (values[end] < 0)) continue;
          const fraction = values[start] / (values[start] - values[end]);
          crossings.push([
            origin[0] + (x + CELL_CORNERS[start][0] + fraction * (CELL_CORNERS[end][0] - CELL_CORNERS[start][0])) * grid.edge,
            origin[1] + (y + CELL_CORNERS[start][1] + fraction * (CELL_CORNERS[end][1] - CELL_CORNERS[start][1])) * grid.edge,
            origin[2] + (z + CELL_CORNERS[start][2] + fraction * (CELL_CORNERS[end][2] - CELL_CORNERS[start][2])) * grid.edge,
          ]);
        }
        const meanPoint = [
          positions[vertexIndex * 3],
          positions[vertexIndex * 3 + 1],
          positions[vertexIndex * 3 + 2],
        ];
        const refined = solveSoupCellPoint(
          x, y, z, meanPoint, crossings, grid, origin, sharpness,
          surface, bvh, fieldKind, scratchTriangle, scratchCandidate,
        );
        positions[vertexIndex * 3] = refined[0];
        positions[vertexIndex * 3 + 1] = refined[1];
        positions[vertexIndex * 3 + 2] = refined[2];
      }
    }
  }
  return positions;
}

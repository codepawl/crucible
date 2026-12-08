import { createMeshData, meshBounds } from './mesh-data.js';
import { lintMesh } from './mesh-lint.js';
import { edgeCornerTable } from './mesh-topology.js';
import { createSurfaceDistance, triangulatedSurface } from './mesh-surface-distance.js';
import { closestPointOnTriangle } from './triangle-math.js';
import { requireFiniteInRange } from './modeling-limits.js';
import { placeCellVertices, quadsAroundEdges, splitSaddleVertices } from './surface-nets.js';
import { refineSoupCellPositions, sampleSoupDistances, solveRegularizedQef } from './mesh-soup-field.js';

// Voxel remesh modes (voxel, blocks, smooth, sharp, soup): sample a signed distance field on a regular grid, extract
// the closed quad surface, and optionally refine sharp corners, close/thicken soups, or apply Taubin smoothing.

export const MAX_REMESH_RESOLUTION = 256;
export const MAX_REMESH_CELLS = 16_777_216;
export const REMESH_MODES = Object.freeze(['voxel', 'blocks', 'smooth', 'sharp', 'soup']);
const BAND_VOXELS = 2;
const PADDING_VOXELS = 3;
const OUTER_LAYER = 1;
const SURFACE_TOLERANCE = 1e-3;
const CELL_CORNERS = [[0, 0, 0], [1, 0, 0], [0, 1, 0], [1, 1, 0], [0, 0, 1], [1, 0, 1], [0, 1, 1], [1, 1, 1]];
const CELL_EDGES = [[0, 1], [2, 3], [4, 5], [6, 7], [0, 2], [1, 3], [4, 6], [5, 7], [0, 4], [1, 5], [2, 6], [3, 7]];
const AXIS_BASES = [[1, 2], [2, 0], [0, 1]];
const TAUBIN_LAMBDA = 0.5;
const TAUBIN_MU = -0.53;

let remeshAccelerator = null;

/** Registers an optional native/WASM accelerator for `remeshMesh`, or pass null to clear. */
export function setRemeshAccelerator(accelerator) {
  if (accelerator !== null && typeof accelerator !== 'function') {
    throw new TypeError('Remesh accelerator must be a function or null.');
  }
  remeshAccelerator = accelerator;
}

function assertOutward(mesh) {
  const inverted = lintMesh(mesh).problems.find(problem => problem.kind === 'inverted-part');
  if (inverted) throw new RangeError(`remesh needs outward-facing normals: ${inverted.count} inverted part. ${inverted.fix}`);
}

export function assertNoHoles(mesh) {
  const table = edgeCornerTable(mesh);
  for (let edge = 0; edge < mesh.edgeCount; edge++) {
    if (table.edgeOffsets[edge + 1] - table.edgeOffsets[edge] < 2) {
      throw new RangeError('remesh could not close the surface on this grid. Try another resolution or voxelSize.');
    }
  }
}

function assertClosed(mesh) {
  const table = edgeCornerTable(mesh);
  for (let edge = 0; edge < mesh.edgeCount; edge++) {
    if (table.edgeOffsets[edge + 1] - table.edgeOffsets[edge] !== 2) {
      throw new RangeError('remesh needs a closed surface: every edge must join exactly two faces. Run fill_holes first.');
    }
  }
}

/** Grid size for a voxel edge length; checked before anything is allocated. */
export function remeshGridSize(mesh, { voxelSize, resolution, mode = 'voxel', shellThickness = 0 }) {
  const bounds = meshBounds(mesh);
  const extent = bounds.max.map((value, axis) => value - bounds.min[axis]);
  const longest = Math.max(...extent);
  if ((voxelSize === undefined) === (resolution === undefined)) throw new RangeError('remesh takes either voxelSize or resolution.');
  if (voxelSize !== undefined) requireFiniteInRange('remesh', 'voxelSize', voxelSize, 1e-12, 1e12);
  if (resolution !== undefined) requireFiniteInRange('remesh', 'resolution', resolution, 1e-12, 1e12);
  if (!(longest > 0)) throw new RangeError('remesh needs a mesh with volume.');
  const edge = voxelSize ?? longest / resolution;
  const padding = mode === 'soup' && shellThickness > 0
    ? Math.max(PADDING_VOXELS, Math.ceil((0.5 * shellThickness) / edge) + 2)
    : PADDING_VOXELS;
  const points = extent.map(value => Math.ceil(value / edge) + 1 + padding * 2);
  const cells = points.reduce((product, count) => product * (count - 1), 1);
  if (longest / edge > MAX_REMESH_RESOLUTION || cells > MAX_REMESH_CELLS) {
    throw new RangeError(`remesh would use ${cells} cells and ${Math.ceil(longest / edge)} along the longest side, over the limits of ${MAX_REMESH_CELLS} cells and ${MAX_REMESH_RESOLUTION} per side. Use a larger voxelSize or a lower resolution.`);
  }
  return { bounds, edge, points, cells, padding };
}

function markBand(surface, grid) {
  const { positions, indices } = surface;
  const [pointsX, pointsY, pointsZ] = grid.points;
  const marked = new Uint8Array(pointsX * pointsY * pointsZ);
  const low = [0, 0, 0];
  const high = [0, 0, 0];
  for (let triangle = 0; triangle < indices.length / 3; triangle++) {
    for (let axis = 0; axis < 3; axis++) {
      const values = [0, 1, 2].map(corner => positions[indices[triangle * 3 + corner] * 3 + axis]);
      const origin = grid.bounds.min[axis] - PADDING_VOXELS * grid.edge;
      low[axis] = Math.max(OUTER_LAYER, Math.floor((Math.min(...values) - origin) / grid.edge) - BAND_VOXELS);
      high[axis] = Math.min(grid.points[axis] - 1 - OUTER_LAYER, Math.ceil((Math.max(...values) - origin) / grid.edge) + BAND_VOXELS);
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

function floodOutside(marked, points) {
  const [pointsX, pointsY, pointsZ] = points;
  const outside = new Uint8Array(marked.length);
  const stack = [0];
  outside[0] = 1;
  const strides = [1, pointsX, pointsX * pointsY];
  while (stack.length) {
    const point = stack.pop();
    const coordinates = [point % pointsX, Math.floor(point / pointsX) % pointsY, Math.floor(point / (pointsX * pointsY))];
    for (let axis = 0; axis < 3; axis++) {
      for (const step of [-1, 1]) {
        const next = coordinates[axis] + step;
        if (next < 0 || next >= [pointsX, pointsY, pointsZ][axis]) continue;
        const neighbor = point + step * strides[axis];
        if (marked[neighbor] || outside[neighbor]) continue;
        outside[neighbor] = 1;
        stack.push(neighbor);
      }
    }
  }
  return outside;
}

function onSurfaceAsOutside(distance, edge) {
  const tolerance = SURFACE_TOLERANCE * edge;
  return Math.abs(distance) < tolerance ? tolerance : distance;
}

function sampleDistances(mesh, surface, grid) {
  const [pointsX, pointsY] = grid.points;
  const marked = markBand(surface, grid);
  const outside = floodOutside(marked, grid.points);
  const distances = new Float32Array(marked.length);
  const distanceService = createSurfaceDistance(mesh, { signed: true });
  const farValue = (BAND_VOXELS + 1) * grid.edge;
  const origin = grid.bounds.min.map(value => value - PADDING_VOXELS * grid.edge);
  const point = [0, 0, 0];
  for (let index = 0; index < marked.length; index++) {
    if (!marked[index]) {
      distances[index] = outside[index] ? farValue : -farValue;
      continue;
    }
    point[0] = origin[0] + (index % pointsX) * grid.edge;
    point[1] = origin[1] + (Math.floor(index / pointsX) % pointsY) * grid.edge;
    point[2] = origin[2] + Math.floor(index / (pointsX * pointsY)) * grid.edge;
    distances[index] = onSurfaceAsOutside(distanceService.query(point).distance, grid.edge);
  }
  return { distances, origin, distanceService };
}

function extractBlocksSurface(distances, grid, origin) {
  const [pointsX, pointsY, pointsZ] = grid.points;
  const cornerDims = [pointsX + 1, pointsY + 1, pointsZ + 1];
  const strides = [1, pointsX, pointsX * pointsY];
  const cornerMap = new Map();
  const positions = [];
  const quads = [];
  const insidePoints = [];
  const outsidePoints = [];

  function getCorner(cx, cy, cz) {
    const key = (cz * cornerDims[1] + cy) * cornerDims[0] + cx;
    const existing = cornerMap.get(key);
    if (existing !== undefined) return existing;
    const cornerIndex = positions.length / 3;
    positions.push(
      origin[0] + (cx - 0.5) * grid.edge,
      origin[1] + (cy - 0.5) * grid.edge,
      origin[2] + (cz - 0.5) * grid.edge,
    );
    cornerMap.set(key, cornerIndex);
    return cornerIndex;
  }

  const cornerOffsets = [[0, 0], [1, 0], [1, 1], [0, 1]];
  for (let z = 0; z < pointsZ; z++) {
    for (let y = 0; y < pointsY; y++) {
      for (let x = 0; x < pointsX; x++) {
        const index = (z * pointsY + y) * pointsX + x;
        if (distances[index] >= 0) continue;
        const coords = [x, y, z];
        for (let axis = 0; axis < 3; axis++) {
          const [axisU, axisV] = AXIS_BASES[axis];
          for (const step of [-1, 1]) {
            const neighborCoord = coords[axis] + step;
            if (neighborCoord < 0 || neighborCoord >= grid.points[axis]) continue;
            const neighborIndex = step > 0 ? index + strides[axis] : index - strides[axis];
            if (distances[neighborIndex] < 0) continue;
            const planeCoord = step > 0 ? coords[axis] + 1 : coords[axis];
            const quad = cornerOffsets.map(([offsetU, offsetV]) => {
              const cornerCoord = [0, 0, 0];
              cornerCoord[axis] = planeCoord;
              cornerCoord[axisU] = coords[axisU] + offsetU;
              cornerCoord[axisV] = coords[axisV] + offsetV;
              return getCorner(cornerCoord[0], cornerCoord[1], cornerCoord[2]);
            });
            if (step < 0) quad.reverse();
            quads.push(quad);
            insidePoints.push(index);
            outsidePoints.push(neighborIndex);
          }
        }
      }
    }
  }
  return splitSaddleVertices(quads, insidePoints, positions, outsidePoints);
}

function taubinSmoothPositions(quads, positions, iterations) {
  if (iterations <= 0 || positions.length === 0) return positions;
  const vertexCount = positions.length / 3;
  const neighbors = Array.from({ length: vertexCount }, () => []);
  for (const quad of quads) {
    for (let corner = 0; corner < 4; corner++) {
      const first = quad[corner];
      const second = quad[(corner + 1) % 4];
      if (!neighbors[first].includes(second)) neighbors[first].push(second);
      if (!neighbors[second].includes(first)) neighbors[second].push(first);
    }
  }

  const next = positions.slice();
  const scratch = new Array(positions.length);
  for (let pass = 0; pass < iterations; pass++) {
    for (const factor of [TAUBIN_LAMBDA, TAUBIN_MU]) {
      for (let vertex = 0; vertex < vertexCount; vertex++) {
        const adjacent = neighbors[vertex];
        const base = vertex * 3;
        if (adjacent.length === 0) {
          scratch[base] = next[base];
          scratch[base + 1] = next[base + 1];
          scratch[base + 2] = next[base + 2];
          continue;
        }
        let sumX = 0;
        let sumY = 0;
        let sumZ = 0;
        for (const other of adjacent) {
          const otherBase = other * 3;
          sumX += next[otherBase];
          sumY += next[otherBase + 1];
          sumZ += next[otherBase + 2];
        }
        const scale = 1 / adjacent.length;
        scratch[base] = next[base] + factor * (sumX * scale - next[base]);
        scratch[base + 1] = next[base + 1] + factor * (sumY * scale - next[base + 1]);
        scratch[base + 2] = next[base + 2] + factor * (sumZ * scale - next[base + 2]);
      }
      for (let slot = 0; slot < next.length; slot++) next[slot] = scratch[slot];
    }
  }
  return next;
}

function solveSharpCellPoint(cellX, cellY, cellZ, meanPoint, crossings, grid, origin, sharpness, surface, distanceService) {
  if (sharpness <= 0 || crossings.length === 0) return meanPoint;
  const ata = [[0, 0, 0], [0, 0, 0], [0, 0, 0]];
  const atb = [0, 0, 0];
  const triangleCoords = new Float64Array(9);
  const closest = [0, 0, 0];
  const { positions, indices } = surface;

  for (const samplePoint of crossings) {
    const triIndex = distanceService.query(samplePoint).triangle;
    if (triIndex < 0) continue;
    for (let corner = 0; corner < 3; corner++) {
      const offset = indices[triIndex * 3 + corner] * 3;
      triangleCoords[corner * 3] = positions[offset];
      triangleCoords[corner * 3 + 1] = positions[offset + 1];
      triangleCoords[corner * 3 + 2] = positions[offset + 2];
    }
    closestPointOnTriangle(samplePoint, triangleCoords, closest);
    const ux = triangleCoords[3] - triangleCoords[0];
    const uy = triangleCoords[4] - triangleCoords[1];
    const uz = triangleCoords[5] - triangleCoords[2];
    const vx = triangleCoords[6] - triangleCoords[0];
    const vy = triangleCoords[7] - triangleCoords[1];
    const vz = triangleCoords[8] - triangleCoords[2];
    const nx = uy * vz - uz * vy;
    const ny = uz * vx - ux * vz;
    const nz = ux * vy - uy * vx;
    const length = Math.hypot(nx, ny, nz);
    if (length <= 1e-18) continue;
    const unit = [nx / length, ny / length, nz / length];
    const rhs = unit[0] * (closest[0] - meanPoint[0])
      + unit[1] * (closest[1] - meanPoint[1])
      + unit[2] * (closest[2] - meanPoint[2]);
    for (let row = 0; row < 3; row++) {
      for (let column = 0; column < 3; column++) {
        ata[row][column] += unit[row] * unit[column];
      }
      atb[row] += unit[row] * rhs;
    }
  }

  return solveRegularizedQef(ata, atb, meanPoint, cellX, cellY, cellZ, grid, origin, sharpness);
}

function refineSharpCellPositions(distances, grid, origin, placed, surface, distanceService, sharpness) {
  const [pointsX, pointsY, pointsZ] = grid.points;
  const cellsX = pointsX - 1;
  const cellsY = pointsY - 1;
  const values = new Float64Array(8);
  const positions = placed.positions.slice();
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
        const refined = solveSharpCellPoint(x, y, z, meanPoint, crossings, grid, origin, sharpness, surface, distanceService);
        positions[vertexIndex * 3] = refined[0];
        positions[vertexIndex * 3 + 1] = refined[1];
        positions[vertexIndex * 3 + 2] = refined[2];
      }
    }
  }
  return positions;
}

/**
 * Rebuild a mesh as a closed quad surface on a grid of `voxelSize` (or `resolution` cells along the longest side).
 * Supports `mode` in `'voxel'`, `'blocks'`, `'smooth'` (`smoothIterations`), `'sharp'` (`sharpness`), and `'soup'`
 * (`shellThickness`, closing open/inverted/intersecting polygon soups via Barill FWN and hybrid Prism/L2 thin shells).
 */
export function remeshMesh(mesh, options, buildQuads = quadsAroundEdges) {
  const mode = options?.mode ?? 'voxel';
  if (!REMESH_MODES.includes(mode)) {
    throw new RangeError(`remesh: mode was "${mode}"; pass one of ${REMESH_MODES.join(', ')}.`);
  }
  const smoothIterations = options?.smoothIterations ?? 2;
  const sharpness = options?.sharpness ?? 1;
  const shellThickness = options?.shellThickness ?? 0;
  requireFiniteInRange('remesh', 'smoothIterations', smoothIterations, 0, 8, true);
  requireFiniteInRange('remesh', 'sharpness', sharpness, 0, 2);
  requireFiniteInRange('remesh', 'shellThickness', shellThickness, 0, 1e12);

  if (mode !== 'soup') {
    assertClosed(mesh);
    assertOutward(mesh);
  } else if (mesh.faceCount === 0) {
    throw new RangeError('remesh needs at least one face.');
  }
  const grid = remeshGridSize(mesh, { ...options, mode, shellThickness });

  if (buildQuads === quadsAroundEdges && remeshAccelerator) {
    const accelerated = remeshAccelerator(mesh, {
      mode,
      voxelSize: options.voxelSize,
      resolution: options.resolution,
      smoothIterations,
      sharpness,
      shellThickness,
      cells: grid.cells,
    });
    if (accelerated) return accelerated;
  }

  const surface = triangulatedSurface(mesh);
  if (surface.indices.length === 0) {
    throw new RangeError('remesh needs at least one non-degenerate triangle.');
  }

  let quads;
  let positions;
  if (mode === 'soup') {
    const { distances, origin, bvh, fieldKind } = sampleSoupDistances(surface, grid, shellThickness);
    const placed = placeCellVertices(distances, grid, origin);
    const refined = refineSoupCellPositions(distances, grid, origin, placed, surface, bvh, fieldKind, sharpness);
    const insidePoints = [];
    const outsidePoints = [];
    const builtQuads = buildQuads(distances, grid, placed.cellVertex, insidePoints, outsidePoints);
    ({ quads, positions } = splitSaddleVertices(builtQuads, insidePoints, refined, outsidePoints));
  } else {
    const { distances, origin, distanceService } = sampleDistances(mesh, surface, grid);
    if (mode === 'blocks') {
      ({ quads, positions } = extractBlocksSurface(distances, grid, origin));
    } else {
      const placed = placeCellVertices(distances, grid, origin);
      const basePositions = mode === 'sharp'
        ? refineSharpCellPositions(distances, grid, origin, placed, surface, distanceService, sharpness)
        : placed.positions;
      const insidePoints = [];
      const outsidePoints = [];
      const builtQuads = buildQuads(distances, grid, placed.cellVertex, insidePoints, outsidePoints);
      ({ quads, positions } = splitSaddleVertices(builtQuads, insidePoints, basePositions, outsidePoints));
      if (mode === 'smooth') {
        positions = taubinSmoothPositions(quads, positions, smoothIterations);
      }
    }
  }

  if (!quads.length) throw new RangeError('remesh found no surface: the voxel size is larger than the mesh.');

  const used = new Uint8Array(positions.length / 3);
  for (const quad of quads) {
    for (const vertex of quad) used[vertex] = 1;
  }
  const remap = new Uint32Array(used.length);
  const compactPositions = [];
  for (let vertex = 0; vertex < used.length; vertex++) {
    if (!used[vertex]) continue;
    remap[vertex] = compactPositions.length / 3;
    compactPositions.push(positions[vertex * 3], positions[vertex * 3 + 1], positions[vertex * 3 + 2]);
  }
  const cornerVertices = new Uint32Array(quads.length * 4);
  for (let quadIndex = 0; quadIndex < quads.length; quadIndex++) {
    for (let corner = 0; corner < 4; corner++) {
      cornerVertices[quadIndex * 4 + corner] = remap[quads[quadIndex][corner]];
    }
  }

  const faceOffsets = Uint32Array.from({ length: quads.length + 1 }, (value, index) => index * 4);
  const remeshed = createMeshData({ positions: Float32Array.from(compactPositions), faceOffsets, cornerVertices });
  assertNoHoles(remeshed);
  return { mesh: remeshed, voxelSize: grid.edge, cells: grid.cells };
}

import { mat4 } from 'gl-matrix';
import { isLiveGeometry } from './live-geometry.js';

// A tile records a depth only if every ray in it crosses an opaque surface.
// Rebuild from this frame's selected instances, never from the last camera.
const WIDTH = 128;
const HEIGHT = 192;
const outlines = new WeakMap();

// Interior edges cancel in pairs. Away from the remaining edges a ray crosses
// an odd number of triangles iff it is inside the projected outline. This
// works for holes, folds and disconnected pieces, with both faces drawn.
// Split closed shells first, since a ray through the whole shell hits twice.
function boundary(geometry, bounds) {
  const { positions, indices } = geometry;
  const axis = bounds.halfSize.indexOf(Math.min(...bounds.halfSize));
  const split = bounds.center[axis] * 3;
  const edges = new Set();
  const count = positions.length / 3;
  if (!Number.isSafeInteger(count * count)) return null;
  function toggle(a, b) {
    const key = Math.min(a, b) * count + Math.max(a, b);
    if (!edges.delete(key)) edges.add(key);
  }
  for (let i = 0; i < indices.length; i += 3) {
    const first = indices[i];
    const second = indices[i + 1];
    const third = indices[i + 2];
    if (bounds.halfSize[axis] && positions[3 * first + axis] + positions[3 * second + axis] + positions[3 * third + axis] > split) continue;
    toggle(first, second);
    toggle(second, third);
    toggle(third, first);
  }
  if (!edges.size || edges.size > 1800) return null;
  const lines = new Float32Array(edges.size * 6);
  let offset = 0;
  for (const key of edges) {
    for (const vertex of [Math.floor(key / count), key % count]) {
      for (let j = 0; j < 3; j++) lines[offset++] = positions[3 * vertex + j];
    }
  }
  return lines;
}

function span(matrix, row, half) {
  return Math.abs(matrix[row]) * half[0] + Math.abs(matrix[row + 4]) * half[1] + Math.abs(matrix[row + 8]) * half[2];
}

function project(grid, { center, halfSize }) {
  const matrix = grid.matrix;
  const [x, y, z] = center;
  const depth = matrix[3] * x + matrix[7] * y + matrix[11] * z + matrix[15];
  const radius = span(matrix, 3, halfSize);
  const near = depth - radius;
  const far = depth + radius;
  if (!(near > grid.near && far < grid.far && near > grid.roundoff)) return false;
  const u = matrix[0] * x + matrix[4] * y + matrix[8] * z + matrix[12];
  const v = matrix[1] * x + matrix[5] * y + matrix[9] * z + matrix[13];
  const du = span(matrix, 0, halfSize);
  const dv = span(matrix, 1, halfSize);
  const left = (1 + (u - du) / (u < du ? near : far)) * WIDTH / 2;
  const right = (1 + (u + du) / (u > -du ? near : far)) * WIDTH / 2;
  const bottom = (1 + (v - dv) / (v < dv ? near : far)) * HEIGHT / 2;
  const top = (1 + (v + dv) / (v > -dv ? near : far)) * HEIGHT / 2;
  grid.x0 = Math.max(0, Math.floor(left - grid.pad));
  grid.x1 = Math.min(WIDTH, Math.ceil(right + grid.pad));
  grid.y0 = Math.max(0, Math.floor(bottom - grid.pad));
  grid.y1 = Math.min(HEIGHT, Math.ceil(top + grid.pad));
  grid.front = near;
  grid.back = far;
  // Keep a gap for float transforms and 24-bit depth quantization.
  grid.guard = near * (0.0001 + 0.000001 * near / grid.near);
  return Number.isFinite(left + right + bottom + top);
}

function paint(grid, lines) {
  const { matrix, mask, depths, y0, y1, pad } = grid;
  mask.fill(0, y0 * WIDTH, y1 * WIDTH);
  let u;
  let v;
  for (let i = 0; i < lines.length; i += 3) {
    const x = lines[i];
    const y = lines[i + 1];
    const z = lines[i + 2];
    const w = matrix[3] * x + matrix[7] * y + matrix[11] * z + matrix[15];
    const a = (1 + (matrix[0] * x + matrix[4] * y + matrix[8] * z + matrix[12]) / w) * WIDTH / 2;
    const b = (1 + (matrix[1] * x + matrix[5] * y + matrix[9] * z + matrix[13]) / w) * HEIGHT / 2;
    if (i % 6 === 0) {
      u = a;
      v = b;
      continue;
    }
    // Mark the entire edge box uncertain. Toggle after it on rows whose
    // centre crosses the edge, including crossings left of the viewport.
    const start = Math.max(y0, Math.floor(Math.min(v, b) - pad));
    const end = Math.min(y1, Math.ceil(Math.max(v, b) + pad));
    const left = Math.max(0, Math.floor(Math.min(u, a) - pad));
    const right = Math.min(WIDTH, Math.ceil(Math.max(u, a) + pad));
    for (let row = start; row < end; row++) {
      const base = row * WIDTH;
      if ((v > row + 0.5) !== (b > row + 0.5) && right < WIDTH) mask[base + Math.max(0, right)] ^= 1;
      for (let col = left; col < right; col++) mask[base + col] |= 2;
    }
  }
  for (let row = y0; row < y1; row++) {
    let inside = 0;
    for (let i = row * WIDTH; i < row * WIDTH + grid.x1; i++) {
      inside ^= mask[i] & 1;
      if (inside && mask[i] < 2 && grid.back < depths[i]) depths[i] = grid.back;
    }
  }
}

function covered(grid) {
  for (let row = grid.y0; row < grid.y1; row++) {
    for (let col = grid.x0; col < grid.x1; col++) {
      if (!(grid.depths[row * WIDTH + col] + grid.guard < grid.front)) return false;
    }
  }
  return true;
}

export function beginOcclusion(renderer, cache, stride) {
  const projection = renderer.projection;
  if (!renderer.culling || projection[11] !== -1 || projection[15] !== 0 || projection[14] >= 0) return null;
  if (!renderer.batches.some(batch => batch.indexCount * batch.instanceCount >= 300000)) return null;
  const grid = cache.grid ??= {
    matrix: new Float64Array(16), mask: new Uint8Array(WIDTH * HEIGHT), depths: new Float32Array(WIDTH * HEIGHT),
  };
  grid.projection = renderer.viewProjection;
  grid.stride = stride;
  grid.scale = Math.max(Math.abs(projection[0]), Math.abs(projection[5]), 1);
  grid.near = projection[14] / (projection[10] - 1) * 1.01;
  grid.far = projection[10] === -1 ? Infinity : projection[14] / (projection[10] + 1) * 0.99;
  grid.pad = 0.02 + Math.max(WIDTH / renderer.canvas.width, HEIGHT / renderer.canvas.height);
  grid.depths.fill(Infinity);
  grid.active = false;
  // Exhausting either budget keeps the remaining geometry in the draw.
  grid.paintBudget = 256;
  grid.blockBudget = 12000;
  return grid;
}

const pieces = new WeakMap();
// A loose box can touch the viewport through an empty corner. Check smaller
// boxes until one might be visible. Never split an instanced draw.
const BLOCK = 192 * 3;

function blocksOf(geometry) {
  const { positions, indices } = geometry;
  const result = [];
  for (let start = 0; start < indices.length; start += BLOCK) {
    const min = [Infinity, Infinity, Infinity];
    const max = [-Infinity, -Infinity, -Infinity];
    const end = Math.min(start + BLOCK, indices.length);
    for (let i = start; i < end; i++) {
      const offset = indices[i] * 3;
      for (let j = 0; j < 3; j++) {
        const value = positions[offset + j];
        min[j] = Math.min(min[j], value);
        max[j] = Math.max(max[j], value);
      }
    }
    const center = min.map((v, i) => (v + max[i]) / 2);
    result.push({ center, halfSize: max.map((v, i) => v - center[i]) });
  }
  return result;
}

function allBlocksHidden(grid, geometry, count) {
  if (count < 3000 || count > 300000 || grid.blockBudget <= 0) return false;
  if (!pieces.has(geometry)) pieces.set(geometry, blocksOf(geometry));
  for (const block of pieces.get(geometry)) {
    grid.blockBudget--;
    if (grid.blockBudget < 0 || !project(grid, block) || !covered(grid)) return false;
  }
  return true;
}

export function cullHidden(grid, batch, selection) {
  if (!grid || !selection?.visibleCount || !batch.bounds.halfSize || batch.swayReach || batch.depthLayer ||
      batch.flushOrder || batch.depthTest === false || batch.alphaMode !== 'opaque' || batch.clipPlanes || batch.crowd) return;
  const geometry = batch.levelGeometries[0];
  if (isLiveGeometry(geometry)) return;
  // Prefer broad surfaces and simple panels. Avoid tracing intricate outlines
  // for every cluster of small leaves.
  const source = !batch.parts?.[0]?.material?.snippet && batch.doubleSided && (batch.map || batch.indexCount <= 600) &&
    batch.indexCount <= 300000 && outlines.get(geometry) !== null;
  if (!source && (!grid.active || batch.indexCount < 900)) return;
  const indices = selection.indices[0];
  const { center, halfSize } = batch.bounds;
  let kept = 0;
  for (let i = 0; i < selection.visibleCount; i++) {
    const index = indices[i];
    const offset = index * grid.stride;
    const matrix = batch.instanceData.subarray(offset, offset + 16);
    if (matrix[15] !== 1 || matrix[3] || matrix[7] || matrix[11]) {
      indices[kept++] = index;
      continue;
    }
    // Large cancelling translations can make the CPU and raster positions
    // disagree. Skip objects whose float error could eat the tile guard.
    const extent = Math.max(Math.abs(matrix[12]), Math.abs(matrix[13]), Math.abs(matrix[14]));
    let magnitude = extent + 1;
    for (let axis = 0; axis < 3; axis++) {
      const k = axis * 4;
      const scale = Math.max(Math.abs(matrix[k]), Math.abs(matrix[k + 1]), Math.abs(matrix[k + 2]));
      magnitude += scale * (Math.abs(center[axis]) + halfSize[axis]);
    }
    grid.roundoff = grid.scale * magnitude * 0.005;
    mat4.multiply(grid.matrix, grid.projection, matrix);
    if (project(grid, batch.bounds)) {
      if (grid.active && covered(grid)) continue;
      if (source && grid.paintBudget > 0 && grid.x1 - grid.x0 > 6 && grid.y1 - grid.y0 > 8) {
        if (!outlines.has(geometry)) outlines.set(geometry, boundary(geometry, batch.bounds));
        const lines = outlines.get(geometry);
        if (lines) {
          grid.paintBudget--;
          paint(grid, lines);
          grid.active = true;
        }
      } else if (grid.active && allBlocksHidden(grid, geometry, batch.indexCount)) {
        continue;
      }
    }
    indices[kept++] = index;
  }
  selection.counts[0] = kept;
  selection.visibleCount = kept;
}

const installations = new WeakMap();

/** Enable whole-instance occlusion for dense WebGL2 views. Dispose to restore normal selection. */
export function installInstanceOcclusion(renderer) {
  if (typeof renderer?.renderFrame !== 'function' || typeof renderer.selectBatchInstances !== 'function') {
    throw new TypeError('installInstanceOcclusion expects a WebGL2 CrucibleRenderer.');
  }
  if (installations.has(renderer)) return installations.get(renderer);
  const render = renderer.renderFrame;
  const select = renderer.selectBatchInstances;
  const cache = {};
  let grid = null;

  // The camera and dense shader path are known only once the first batch
  // reaches selection. A nested reflection or output pass gets no camera grid.
  renderer.renderFrame = function renderFrame(frame) {
    const previous = grid;
    grid = frame.pass === undefined && !frame.reflectionTarget && !renderer.benchmark ? undefined : null;
    try {
      return render.call(renderer, frame);
    } finally {
      grid = previous;
    }
  };
  renderer.selectBatchInstances = function selectBatchInstances(batch) {
    const selection = select.call(renderer, batch);
    if (grid === undefined && selection) {
      const dense = renderer.densePrograms;
      const supported = dense && dense.source === renderer.program && !renderer.clipPlaneCount &&
        !renderer.look && !renderer.pixelGrid?.active && !renderer.shadowCascades;
      grid = supported ? beginOcclusion(renderer, cache, batch.instanceData.length / batch.instanceCount) : null;
    }
    if (grid) cullHidden(grid, batch, selection);
    return selection;
  };
  const handle = {
    dispose() {
      if (installations.get(renderer) !== handle) return;
      renderer.renderFrame = render;
      renderer.selectBatchInstances = select;
      installations.delete(renderer);
    },
  };
  installations.set(renderer, handle);
  return handle;
}

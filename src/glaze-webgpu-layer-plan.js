import { solidLayerBound } from './primitive-depth.js';
import { sheetOrder } from './flush-sheet-order.js';
import { fitsLayerWork, layerBudget } from './flush-budget.js';
import { mat4 } from 'gl-matrix';
import { applyProjection } from './camera.js';

// A triangle covers a given sample at most once. Count overlapping projected rectangles
// with four corner updates each, then a 2D prefix sum. Overestimates cost an extra pass,
// underestimates would drop a layer. An eye-plane crossing covers the whole grid.
export function projectedLayerBound(batches, projection, width, height) {
  const columns = Math.min(512, width);
  const rows = Math.min(512, height);
  const stride = columns + 1;
  const coverage = new Int32Array(stride * (rows + 1));
  const transform = mat4.create();
  let full = 0;
  let maximum = 0;
  for (const batch of batches) {
    for (const part of batch.parts) {
      mat4.multiply(transform, projection, part.matrix);
      const { positions, indices } = part.geometry;
      for (let triangle = 0; triangle < indices.length; triangle += 3) {
        let left = Infinity;
        let bottom = Infinity;
        let right = -Infinity;
        let top = -Infinity;
        for (let vertex = 0; vertex < 3; vertex++) {
          const offset = 3 * indices[triangle + vertex];
          const x = positions[offset];
          const y = positions[offset + 1];
          const z = positions[offset + 2];
          const w = x * transform[3] + y * transform[7] + z * transform[11] + transform[15];
          if (!(w > 0)) {
            left = -Infinity;
            break;
          }
          const u = (1 + (x * transform[0] + y * transform[4] + z * transform[8] + transform[12]) / w) * columns * 0.5;
          const v = (1 + (x * transform[1] + y * transform[5] + z * transform[9] + transform[13]) / w) * rows * 0.5;
          left = Math.min(left, u);
          right = Math.max(right, u);
          bottom = Math.min(bottom, v);
          top = Math.max(top, v);
        }
        if (!Number.isFinite(left + bottom + right + top)) {
          full++;
          continue;
        }
        // Include neighbouring tiles for subpixel raster snapping and multisampling.
        const first = Math.max(0, Math.floor(left) - 1);
        const last = Math.min(columns, Math.floor(right) + 2);
        const low = Math.max(0, Math.floor(bottom) - 1);
        const high = Math.min(rows, Math.floor(top) + 2);
        if (first >= last || low >= high) continue;
        coverage[low * stride + first]++;
        coverage[low * stride + last]--;
        coverage[high * stride + first]--;
        coverage[high * stride + last]++;
      }
    }
  }
  for (let y = 0; y < rows; y++) {
    let horizontal = 0;
    for (let x = 0; x < columns; x++) {
      const index = y * stride + x;
      horizontal += coverage[index];
      coverage[index] = horizontal + (y ? coverage[index - stride] : 0);
      maximum = Math.max(maximum, coverage[index]);
    }
  }
  return maximum + full;
}

export function layerPlan(renderer, frame) {
  const batches = renderer.batches.filter(batch => !batch.shadowOnly && !batch.blendMode?.endsWith('-overlay') && (batch.glass || batch.alphaMode === 'blend' || batch.alphaMode === 'add'));
  const sorted = batches.filter(batch => !batch.throughGlass);
  let bound = sorted.reduce((count, batch) => count + batch.indexCount / 3 * batch.instanceCount, 0);
  if (!batches.length) return { batches, bound };
  const { width, height } = renderer.canvas;
  const slices = batches.reduce((sum, batch) => sum + (batch.glass && batch.parts[0].material.thickness > 0 ? batch.instanceCount : 0), 0);
  const posedBytes = batches.reduce((sum, batch) => sum + (batch.deform?.vertexCount ?? 0) * 24, 0);
  const rayBytes = renderer.rayTree?.byteLength ?? 0;
  let bytes = posedBytes + rayBytes + width * height * (renderer.samples * 8 + (slices ? 4 + 16 * slices : 0));
  const available = Math.min(256 * 1048576, (renderer.memoryBudgetMiB ?? Infinity) * 1048576 - (renderer.memoryPlan?.estimatedBytes ?? 0));
  const budget = layerBudget(false, bound, width * height * renderer.samples, bound, sorted.length);
  if (!batches.some(batch => batch.glass) && (bound > budget || bound > 512 || bytes > available)) {
    const view = frame ? mat4.lookAt(mat4.create(), frame.eye, frame.target ?? [0, 1.2, 0], frame.up ?? [0, 1, 0]) : renderer.view;
    const ordered = sheetOrder(renderer, sorted, view);
    if (ordered) return { batches, bound, bytes: renderer.samples * 8, ordered };
  }
  const directBytes = posedBytes + rayBytes + renderer.samples * 8;
  const volumeBytes = directBytes + width * height * renderer.samples * 4;
  if (renderer.rayTree?.[11] && slices === renderer.rayTree[7] && batches.every(batch => batch.glass) && volumeBytes <= available) {
    return { batches, bound: 1, bytes: volumeBytes, compact: true, volumes: true, ordered: batches.map(batch => ({ batch })) };
  }
  if (renderer.rayTree?.[15] > 0 && slices === 1 && sorted.length === 1 && sorted[0].glass &&
      directBytes <= available && solidLayerBound(sorted, bound) === 1) {
    return { batches, bound: 1, bytes: directBytes, compact: true, ordered: [{ batch: sorted[0], slot: 0 }] };
  }
  let rows = 0;
  const compact = slices > 0 && (renderer.rayTree?.[9] === 1 || bytes > available || slices > renderer.device.limits.maxTextureArrayLayers);
  if (compact) bytes = posedBytes + rayBytes + width * height * renderer.samples * 8;
  if (bytes > available) {
    const scratch = Math.min(available - posedBytes - rayBytes, renderer.device.limits.maxStorageBufferBindingSize * 2);
    rows = Math.floor(scratch / (width * renderer.samples * 8));
    if (!(rows >= 1)) {
      return { reason: 'WebGPU depth layers need a smaller frame or fewer glass bodies. Use WebGL2 (#4378).' };
    }
  }
  bound = solidLayerBound(sorted, bound);
  if (bound > 16 && !sorted.some(batch => batch.deformed || batch.hasAssembly || batch.parts.some(part => part.crowd))) {
    let projection = renderer.viewProjection;
    if (frame) {
      const view = mat4.lookAt(mat4.create(), frame.eye, frame.target ?? [0, 1.2, 0], frame.up ?? [0, 1, 0]);
      projection = mat4.create();
      applyProjection(projection, renderer.withFittedNear({ projection: 'perspective', ...frame }), width / height, { world: renderer.world });
      mat4.multiply(projection, projection, view);
    }
    bound = Math.min(bound, projectedLayerBound(sorted, projection, width, height));
  }
  if (rows || renderer.frameFlush.exactLayers || renderer.frameFlush.mode === 'accurate') {
    const triangles = sorted.reduce((sum, batch) => sum + batch.indexCount / 3 * batch.instanceCount, 0);
    const passes = rows && batches.some(batch => batch.glass) ? bound * (bound + 1) / 2 : bound;
    if (!fitsLayerWork(passes * (rows ? Math.ceil(height / rows) : 1), triangles, sorted.length)) {
      return { reason: 'Accurate depth exceeds the frame work budget. Use WebGL2 coverage readback (#4378).' };
    }
  }
  return { batches, bound, bytes, rows, compact };
}

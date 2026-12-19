import { nearTolerance, worldBounds } from './flush-search.js';
import { isLiveGeometry } from './live-geometry.js';

// A pose must finish before the next frame. A scene past these limits gets the same unchecked diagnostic as a static search.
export const POSE_BUDGET = { triangleBudget: 16_384, pairBudget: 32_768, testedPairLimit: 65_536 };
const MAX_GAP = nearTolerance(Infinity);

export function nearBox(box, envelope) {
  for (let axis = 0; axis < 3; axis++) {
    if (box[axis] > envelope[axis + 3] + MAX_GAP || box[axis + 3] < envelope[axis] - MAX_GAP) return false;
  }
  return true;
}

// A cut draw copy has its indices sorted by rank already. Its original triangle numbers no longer address those indices.
export function drawnRanks(order, sorted = false) {
  if (!sorted && !order.geometry) return order.triangleRanks;
  const ranks = new Uint8Array(order.indices.length / 3);
  for (const range of order.ranges) ranks.fill(range.rank, range.start / 3, (range.start + range.count) / 3);
  return ranks;
}

export function combinedBounds(parts, posed, exclude) {
  const envelope = [Infinity, Infinity, Infinity, -Infinity, -Infinity, -Infinity];
  for (const part of parts) {
    if (part === exclude) continue;
    const box = worldBounds(posed?.get(part) ?? part);
    for (let axis = 0; axis < 3; axis++) {
      envelope[axis] = Math.min(envelope[axis], box[axis]);
      envelope[axis + 3] = Math.max(envelope[axis + 3], box[axis + 3]);
    }
  }
  return envelope;
}

// A small moving detail on a large mesh only needs blocks near its swept faces. Keep original index offsets
// so a rank still addresses the right triangle even if every earlier block was skipped.
const blocksByGeometry = new WeakMap();
const BLOCK_INDICES = 64 * 3;
function triangleBlocks(geometry) {
  const cached = blocksByGeometry.get(geometry);
  if (cached) return cached;
  const { positions, indices } = geometry;
  const blocks = [];
  for (let start = 0; start < indices.length; start += BLOCK_INDICES) {
    const box = [Infinity, Infinity, Infinity, -Infinity, -Infinity, -Infinity];
    const end = Math.min(start + BLOCK_INDICES, indices.length);
    for (let index = start; index < end; index++) {
      const vertex = indices[index] * 3;
      for (let axis = 0; axis < 3; axis++) {
        const value = positions[vertex + axis];
        box[axis] = Math.min(box[axis], value);
        box[axis + 3] = Math.max(box[axis + 3], value);
      }
    }
    blocks.push({ box, start, end });
  }
  blocksByGeometry.set(geometry, blocks);
  return blocks;
}

export function selectContacts(views, pose, envelope) {
  const skipped = [];
  let total = 0;
  for (const view of views.values()) total += view.geometry.indices.length / 3;
  if (total <= POSE_BUDGET.triangleBudget) return skipped;
  let remaining = 2_000_000;
  // Cull static blocks first. Preserve self-contact tests on moving meshes whenever the rest fits.
  const ordered = [...views.values()].sort((a, b) => Number(pose.moving.has(a)) - Number(pose.moving.has(b)));
  for (const view of ordered) {
    if (total <= POSE_BUDGET.triangleBudget) break;
    const { geometry } = view;
    const count = geometry.indices.length / 3;
    if (count < 256 || count > remaining || isLiveGeometry(geometry)) continue;
    const moving = pose.moving.has(view);
    if (moving && (views.size === 1 || count + views.size > remaining)) continue;
    remaining -= count + (moving ? views.size : 0);
    const region = moving ? combinedBounds(views.values(), null, view) : envelope;
    const offsets = [];
    for (const { box, start, end } of triangleBlocks(geometry)) {
      if (!nearBox(worldBounds(view, box), region)) continue;
      for (let offset = start; offset < end; offset += 3) offsets.push(offset);
      if (offsets.length > POSE_BUDGET.triangleBudget) break;
    }
    if (offsets.length > POSE_BUDGET.triangleBudget || offsets.length === count) continue;
    total -= count - offsets.length;
    pose.selection.set(view, offsets);
    if (moving) skipped.push({ reason: 'unchecked', part: view.name, triangles: count - offsets.length });
  }
  return skipped;
}

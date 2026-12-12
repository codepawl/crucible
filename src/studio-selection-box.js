// The 3D box drawn around what the move, turn and size handles act on, and the world bounds it and the handles' centre come from (#4111).
import { vec3 } from 'gl-matrix';
import { isLiveGeometry } from './live-geometry.js';
import { registerStudioStyle } from './studio-registry.js';
import { createSvgElement } from './studio-svg.js';

// A placed catalog scan draws as parts named `<node id>/<index>`, one per mesh of the file; they belong to that node.
const SCAN_PART_SUFFIX = /\/\d+$/;

// Grown vegetation and placed assets name their parts "<node>/0/bark" and carry the node id in `group`.
export function ownsPart(nodeIds, part) {
  return nodeIds.has(part.name) || nodeIds.has(part.name.replace(SCAN_PART_SUFFIX, '')) || nodeIds.has(part.group);
}

const WORLD_BOX_BY_PART = new WeakMap();
const DEFAULT_SAMPLE_LIMIT = 100000;
const MINIMUM_MARGIN = 0.02;
const MARGIN_FRACTION = 0.04;
const SAME_PIXEL = 0.5;

function worldBoxOfPart(part, sampleLimit) {
  const { positions } = part.geometry;
  const cacheable = Number.isFinite(sampleLimit) && !isLiveGeometry(part.geometry);
  const known = cacheable ? WORLD_BOX_BY_PART.get(part) : null;
  if (known && known.positions === positions && known.matrix.every((value, index) => value === part.matrix[index])) return known.box;
  const minimum = [Infinity, Infinity, Infinity];
  const maximum = [-Infinity, -Infinity, -Infinity];
  const point = vec3.create();
  const step = 3 * Math.max(1, Math.ceil(positions.length / 3 / sampleLimit));
  for (let offset = 0; offset < positions.length; offset += step) {
    vec3.transformMat4(point, vec3.set(point, positions[offset], positions[offset + 1], positions[offset + 2]), part.matrix);
    for (let axis = 0; axis < 3; axis += 1) {
      minimum[axis] = Math.min(minimum[axis], point[axis]);
      maximum[axis] = Math.max(maximum[axis], point[axis]);
    }
  }
  const box = { minimum, maximum };
  if (cacheable) WORLD_BOX_BY_PART.set(part, { positions, matrix: Array.from(part.matrix), box });
  return box;
}

/**
 * The world-space box { minimum, maximum } around the vertices of the parts `owns` accepts, or null when none draws.
 * A part that is hidden is left out unless `visibleOnly` is false. A box is remembered while a part's matrix and positions
 * stay, and never for live geometry such as cloth, which rewrites its positions in place.
 */
export function partsWorldBox(parts, owns, { visibleOnly = true, sampleLimit = DEFAULT_SAMPLE_LIMIT } = {}) {
  const minimum = [Infinity, Infinity, Infinity];
  const maximum = [-Infinity, -Infinity, -Infinity];
  for (const part of parts) {
    if (!owns(part) || !part.matrix || !part.geometry?.positions?.length) continue;
    if (visibleOnly && part.visibility?.visible === false) continue;
    const box = worldBoxOfPart(part, sampleLimit);
    for (let axis = 0; axis < 3; axis += 1) {
      minimum[axis] = Math.min(minimum[axis], box.minimum[axis]);
      maximum[axis] = Math.max(maximum[axis], box.maximum[axis]);
    }
  }
  return minimum[0] === Infinity ? null : { minimum, maximum };
}

/** The middle of the box around the parts of the nodes in `memberIds`, or null when nothing draws. */
export function visibleCentreOf(parts, memberIds) {
  const box = partsWorldBox(parts, part => ownsPart(memberIds, part));
  return box ? box.minimum.map((value, axis) => (value + box.maximum[axis]) / 2) : null;
}

/**
 * The eight corners of `box` grown by a small margin (4 percent of its longest edge, at least 2 cm), projected with `project`,
 * in the order of the bit mask (x, then y, then z). Null when a corner is behind the camera.
 */
export function projectSelectionBox(box, project) {
  const margin = Math.max(MINIMUM_MARGIN, MARGIN_FRACTION * Math.max(...box.maximum.map((value, axis) => value - box.minimum[axis])));
  const corners = [];
  for (let mask = 0; mask < 8; mask += 1) {
    const corner = project([0, 1, 2].map(axis => (mask >> axis) & 1 ? box.maximum[axis] + margin : box.minimum[axis] - margin));
    if (!corner.visible) return null;
    corners.push(corner);
  }
  return { minimum: box.minimum, maximum: box.maximum, corners };
}

// The face on `axis` at `side` (0 minimum, 1 maximum) turns to the camera when its outline runs the way an outward normal needs.
// On a screen with y down, that is a negative area on the maximum side and a positive one on the minimum side.
function faceLoop(corners, axis, side) {
  const [first, second] = [(axis + 1) % 3, (axis + 2) % 3];
  const base = side << axis;
  return [base, base | (1 << first), base | (1 << first) | (1 << second), base | (1 << second)].map(mask => corners[mask]);
}

function faceTurnsToCamera(corners, axis, side) {
  const loop = faceLoop(corners, axis, side);
  let area = 0;
  loop.forEach((point, index) => {
    const next = loop[(index + 1) % 4];
    area += point.x * next.y - next.x * point.y;
  });
  return (side ? -area : area) > SAME_PIXEL;
}

/** The faces of the box that are turned away from the camera, each as its four screen corners; a face seen edge on is included and has no area. */
export function selectionBoxBackFaces(corners) {
  return [0, 1, 2].flatMap(axis => [0, 1].filter(side => !faceTurnsToCamera(corners, axis, side)).map(side => faceLoop(corners, axis, side)));
}

const near = (first, second) => Math.hypot(first.x - second.x, first.y - second.y) < SAME_PIXEL;
const sameSegment = (first, second) => (near(first.from, second.from) && near(first.to, second.to)) || (near(first.from, second.to) && near(first.to, second.from));

/**
 * The 12 edges of the box as { from, to, front } on the screen. An edge is front when either face beside it turns to the camera,
 * else it is a back edge. A back edge that lies on a front edge, and an edge shorter than half a pixel (looking straight down
 * an axis), are left out so a view along an axis shows one clean rectangle.
 */
export function selectionBoxEdges(corners) {
  const turned = [0, 1, 2].map(axis => [0, 1].map(side => faceTurnsToCamera(corners, axis, side)));
  const edges = [];
  for (let axis = 0; axis < 3; axis += 1) {
    const [first, second] = [(axis + 1) % 3, (axis + 2) % 3];
    for (let mask = 0; mask < 8; mask += 1) {
      if ((mask >> axis) & 1) continue;
      const front = turned[first][(mask >> first) & 1] || turned[second][(mask >> second) & 1];
      edges.push({ from: corners[mask], to: corners[mask | (1 << axis)], front });
    }
  }
  const frontEdges = edges.filter(edge => edge.front);
  return edges.filter(edge => !near(edge.from, edge.to) && (edge.front || !frontEdges.some(other => sameSegment(edge, other))));
}

export function appendHullOutline(documentReference, gizmoSvg, points, active) {
  const attributes = {
    'data-layer': active ? 'active' : 'others',
    points: points.map(point => `${point[0].toFixed(1)},${point[1].toFixed(1)}`).join(' '),
  };
  gizmoSvg.append(createSvgElement(documentReference, 'polygon', { class: 'crucible-studio-selection-outline', ...attributes }));
}

/** Draws the box: a faint fill on the faces turned away, then the far edges thin and dashed, then the edges toward the camera. */
export function appendSelectionBox(documentReference, gizmoSvg, controller) {
  const box = controller.selectionBoundsBox();
  if (!box) return;
  const point = corner => `${corner.x.toFixed(1)} ${corner.y.toFixed(1)}`;
  const layers = [
    ['fill', selectionBoxBackFaces(box.corners).map(loop => `M${loop.map(point).join('L')}Z`).join('')],
  ];
  const edges = selectionBoxEdges(box.corners);
  for (const [side, front] of [['back', false], ['front', true]]) {
    layers.push([side, edges.filter(edge => edge.front === front).map(edge => `M${point(edge.from)}L${point(edge.to)}`).join('')]);
  }
  for (const [side, pathData] of layers) {
    if (pathData) gizmoSvg.append(createSvgElement(documentReference, 'path', { class: 'crucible-studio-selection-box', 'data-side': side, d: pathData }));
  }
}

registerStudioStyle(`
.crucible-studio-selection-box {
  fill: none;
  stroke: color-mix(in srgb, var(--studio-accent) 90%, transparent);
  stroke-width: 2;
  stroke-linecap: round;
  pointer-events: none;
}
.crucible-studio-selection-box[data-side="back"] {
  stroke: color-mix(in srgb, var(--studio-accent) 30%, transparent);
  stroke-width: 1;
  stroke-dasharray: 3 4;
}
.crucible-studio-selection-box[data-side="fill"] {
  fill: color-mix(in srgb, var(--studio-accent) 5%, transparent);
  stroke: none;
}
`);

import { localBounds } from './oriented-size.js';

// What a viewport or a final render draws for each part (#3895), from the part's `properties` (see part-display.js).
// Targets: 'viewport' (Studio and agent previews) honours display; 'render' ignores wire and bounds, draws the part solid
// and skips it only when `render` is false.

const BOX_EDGES = Object.freeze([[0, 1], [2, 3], [4, 5], [6, 7], [0, 2], [1, 3], [4, 6], [5, 7], [0, 4], [1, 5], [2, 6], [3, 7]]);
// The wireframe pass reads segments as two local endpoints and an edge kind number; kind 0 is a regular edge.
const SEGMENT_STRIDE = 7;

/** The twelve edges of a part's local bounding box as wireframe segments (two endpoints and a kind, 7 floats each), or null when it has no vertices. */
export function boundsSegments(positions) {
  if (!positions || positions.length < 3) return null;
  const { min, max } = localBounds(positions);
  const corners = [0, 1, 2, 3, 4, 5, 6, 7].map(corner => [0, 1, 2].map(axis => ((corner >> axis) & 1 ? max[axis] : min[axis])));
  const segments = new Float32Array(BOX_EDGES.length * SEGMENT_STRIDE);
  BOX_EDGES.forEach(([from, to], edge) => segments.set([...corners[from], ...corners[to], 0], edge * SEGMENT_STRIDE));
  return segments;
}

/** One of 'solid', 'wire', 'bounds' or 'skip': what the target draws for a part. */
export function drawFor(part, target) {
  if (target === 'render') return part.properties?.render === false || part.collectionRender === false ? 'skip' : 'solid';
  const display = part.properties?.display;
  return display === 'wire' || display === 'bounds' ? display : 'solid';
}

/**
 * The draw description of every part: `{ id, draw, edges }`. `edges` is 12 for bounds, and for wire it is
 * `wireEdges(geometry)` when that function is given (the polygon edge count); solid and skipped parts carry none.
 */
export function describePartDraw(parts, target, { wireEdges } = {}) {
  return parts.map(part => {
    const draw = drawFor(part, target);
    const entry = { id: part.id ?? part.name, draw };
    if (draw === 'bounds') entry.edges = BOX_EDGES.length;
    if (draw === 'wire' && wireEdges) entry.edges = wireEdges(part.geometry);
    return entry;
  });
}

/** 'wire' or 'bounds' when the part draws as edges in a viewport, otherwise null. */
export function edgeDisplayOf(part) {
  const display = drawFor(part, 'viewport');
  return display === 'solid' ? null : display;
}

const standIns = new WeakMap();

// The scene's parts are frozen, so a part that draws as edges, or is skipped, goes to the renderer as a stand-in that reads
// everything from the real part and answers `visible: false` itself. The stand-in is made once per part and kept, because the
// renderer knows a part by identity. The edges of a wire or bounds part are drawn afterwards (wireframe-pass.js).
export function partsForTarget(parts, target) {
  // A scene that uses no display mode keeps its own list, so the renderer sees the same array as before.
  if (parts.every(part => drawFor(part, target) === 'solid')) return parts;
  return parts.map(part => standInFor(part, target));
}

function standInFor(part, target) {
  if (drawFor(part, target) === 'solid') return part;
  if (!standIns.has(part)) standIns.set(part, Object.create(part, { visible: { value: false } }));
  return standIns.get(part);
}

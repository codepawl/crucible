import { NODE_CARD_WIDTH, SOCKET_OFFSET_TOP, SOCKET_ROW_HEIGHT } from './studio-node-editor-catalog.js';

// Pure geometry for the wires of the node editor. Every number comes from the graph and the layout
// constants, never from a measured DOM rectangle, so a wire is exact at every zoom, pan and pixel ratio.

/** Shortest horizontal handle, so a short link still leaves and enters its sockets straight. */
export const MIN_TANGENT = 48;
/** Largest horizontal handle, so a very long link does not swing wide of its two ends. */
export const MAX_TANGENT = 240;
/** A link whose input is less than this far right of its output is routed out and around. */
export const BACKWARD_REACH = 40;
/** Vertical gap a looped link keeps between its two sockets. */
export const LOOP_CLEARANCE = 80;
/** Pick radius around an input socket while a wire is dragged, in screen pixels. */
export const SNAP_RADIUS = 28;

const COORDINATE_DIGITS = 2;

function format(value) {
  return String(Number(value.toFixed(COORDINATE_DIGITS)));
}

/** Centre of one socket dot in graph space. Outputs are listed first, then inputs, one row each. */
export function socketAnchor(definition, node, socketId, direction) {
  const outputs = definition?.outputs ?? [];
  const inputs = definition?.inputs ?? [];
  const list = direction === 'out' ? outputs : inputs;
  const found = list.findIndex(item => item.id === socketId);
  const index = Math.max(0, found) + (direction === 'out' ? 0 : outputs.length);
  return {
    x: direction === 'out' ? node.x + NODE_CARD_WIDTH : node.x,
    y: node.y + SOCKET_OFFSET_TOP + index * SOCKET_ROW_HEIGHT,
  };
}

function horizontalHandle(from, to) {
  const deltaX = to.x - from.x;
  const deltaY = Math.abs(to.y - from.y);
  const reach = deltaX >= 0 ? deltaX * 0.5 : MIN_TANGENT + Math.abs(deltaX) * 0.5;
  const tilt = Math.min(deltaY * 0.25, MAX_TANGENT / 2);
  return Math.min(MAX_TANGENT, Math.max(MIN_TANGENT, reach, tilt));
}

function pair(x, y) {
  return `${format(x)} ${format(y)}`;
}

/**
 * One continuous cubic path from an output to an input. Both ends leave horizontally, the handle grows with
 * distance and never drops below MIN_TANGENT. A link that would fold back on itself runs through a mid point
 * that clears the sockets vertically, so it draws a clean S instead of a kink.
 */
export function wirePath(from, to) {
  const handle = horizontalHandle(from, to);
  const deltaX = to.x - from.x;
  const deltaY = to.y - from.y;
  const folds = deltaX < BACKWARD_REACH && Math.abs(deltaY) < LOOP_CLEARANCE;
  if (!folds) {
    return `M ${pair(from.x, from.y)} C ${pair(from.x + handle, from.y)}, ${pair(to.x - handle, to.y)}, ${pair(to.x, to.y)}`;
  }
  const side = deltaY >= 0 ? 1 : -1;
  const midX = (from.x + to.x) / 2;
  const midY = (from.y + to.y) / 2 + side * (LOOP_CLEARANCE - Math.abs(deltaY)) / 2;
  return [
    `M ${pair(from.x, from.y)}`,
    `C ${pair(from.x + handle, from.y)}, ${pair(midX + handle, midY)}, ${pair(midX, midY)}`,
    `C ${pair(midX - handle, midY)}, ${pair(to.x - handle, to.y)}, ${pair(to.x, to.y)}`,
  ].join(' ');
}

/** Ids of the links that have an end on one of the given nodes. Used to redraw only those wires. */
export function linksTouching(graph, nodeIds) {
  const wanted = nodeIds instanceof Set ? nodeIds : new Set(nodeIds);
  return graph.links.filter(link => wanted.has(link.fromNode) || wanted.has(link.toNode)).map(link => link.id);
}

/**
 * The candidate whose anchor lies nearest the point within the radius, or null.
 * A candidate is `{ nodeId, socketId, x, y }`.
 */
export function nearestSocket(candidates, point, radius) {
  let best = null;
  let bestDistance = radius;
  for (const candidate of candidates) {
    const distance = Math.hypot(candidate.x - point.x, candidate.y - point.y);
    if (distance <= bestDistance) {
      best = candidate;
      bestDistance = distance;
    }
  }
  return best;
}

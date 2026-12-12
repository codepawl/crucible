import {
  NODE_BODY_GAP,
  NODE_BODY_PADDING,
  NODE_BORDER,
  NODE_CARD_WIDTH,
  NODE_HEAD_HEIGHT,
  NODE_PARAM_GAP,
  NODE_PARAM_ROW_HEIGHT,
  SOCKET_BOX_HEIGHT,
  SOCKET_OFFSET_TOP,
  SOCKET_ROW_GAP,
  SOCKET_ROW_HEIGHT,
} from './studio-node-editor-catalog.js';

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
/** Length of the straight run a detour keeps at each socket. */
export const STUB_LENGTH = 24;
/** Gap a detour keeps between its run and the nearer edge of both cards. */
export const CARD_CLEARANCE = 16;
/** Distance between two detours that join the same pair of cards. */
export const LANE_GAP = 8;
/** Radius of the rounded corners of a detour. */
export const CORNER_RADIUS = 12;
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

/** Height of a card from the layout constants, so a detour can clear it without measuring the page. */
export function cardHeight(definition) {
  const rows = (definition?.inputs?.length ?? 0) + (definition?.outputs?.length ?? 0);
  const params = definition?.params?.length ?? 0;
  const socketsHeight = rows > 0 ? rows * SOCKET_BOX_HEIGHT + (rows - 1) * SOCKET_ROW_GAP : 0;
  const paramsHeight = params > 0 ? NODE_BODY_GAP + params * NODE_PARAM_ROW_HEIGHT + (params - 1) * NODE_PARAM_GAP : 0;
  return 2 * NODE_BORDER + NODE_HEAD_HEIGHT + 2 * NODE_BODY_PADDING + socketsHeight + paramsHeight;
}

/** The rectangle a card covers in graph space. */
export function cardBox(definition, node) {
  return { x: node.x, y: node.y, width: NODE_CARD_WIDTH, height: cardHeight(definition) };
}

function pair(x, y) {
  return `${format(x)} ${format(y)}`;
}

function segmentCrossesBox(a, b, box) {
  const left = Math.min(a.x, b.x);
  const right = Math.max(a.x, b.x);
  const top = Math.min(a.y, b.y);
  const bottom = Math.max(a.y, b.y);
  return right > box.x && left < box.x + box.width && bottom > box.y && top < box.y + box.height;
}

function detourPoints(from, to, boxes, lane, side) {
  const shift = lane * LANE_GAP;
  const leaveX = from.x + STUB_LENGTH + shift;
  const enterX = to.x - STUB_LENGTH - shift;
  const runY = side < 0
    ? Math.min(boxes[0].y, boxes[1].y) - CARD_CLEARANCE - shift
    : Math.max(boxes[0].y + boxes[0].height, boxes[1].y + boxes[1].height) + CARD_CLEARANCE + shift;
  return [from, { x: leaveX, y: from.y }, { x: leaveX, y: runY }, { x: enterX, y: runY }, { x: enterX, y: to.y }, to];
}

/** The route through the gap between two cards that sit apart vertically, or null when none stays clear. */
function gapPoints(from, to, boxes, lane) {
  const [upper, lower] = boxes[0].y <= boxes[1].y ? boxes : [boxes[1], boxes[0]];
  const gapTop = upper.y + upper.height;
  if (lower.y <= gapTop) return null;
  const shift = lane * LANE_GAP;
  const leaveX = from.x + STUB_LENGTH + shift;
  const enterX = to.x - STUB_LENGTH - shift;
  const runY = (gapTop + lower.y) / 2;
  const points = [from, { x: leaveX, y: from.y }, { x: leaveX, y: runY }, { x: enterX, y: runY }, { x: enterX, y: to.y }, to];
  return crossesBoxes(points, boxes) ? null : points;
}

function polylineLength(points) {
  let total = 0;
  for (let index = 1; index < points.length; index += 1) {
    total += Math.abs(points[index].x - points[index - 1].x) + Math.abs(points[index].y - points[index - 1].y);
  }
  return total;
}

function crossesBoxes(points, boxes) {
  for (let index = 1; index < points.length; index += 1) {
    if (boxes.some(box => segmentCrossesBox(points[index - 1], points[index], box))) return true;
  }
  return false;
}

function roundedPolyline(points) {
  const parts = [`M ${pair(points[0].x, points[0].y)}`];
  for (let index = 1; index < points.length - 1; index += 1) {
    const previous = points[index - 1];
    const corner = points[index];
    const next = points[index + 1];
    const before = Math.abs(corner.x - previous.x) + Math.abs(corner.y - previous.y);
    const after = Math.abs(next.x - corner.x) + Math.abs(next.y - corner.y);
    const radius = Math.min(CORNER_RADIUS, before / 2, after / 2);
    const enter = { x: corner.x - Math.sign(corner.x - previous.x) * radius, y: corner.y - Math.sign(corner.y - previous.y) * radius };
    const leave = { x: corner.x + Math.sign(next.x - corner.x) * radius, y: corner.y + Math.sign(next.y - corner.y) * radius };
    parts.push(`L ${pair(enter.x, enter.y)}`, `Q ${pair(corner.x, corner.y)} ${pair(leave.x, leave.y)}`);
  }
  const last = points.at(-1);
  parts.push(`L ${pair(last.x, last.y)}`);
  return parts.join(' ');
}

/**
 * A link whose input lies left of its output leaves by a short stub, runs above or below both cards with a
 * clear gap and enters the input by a short stub, with rounded corners. The shorter side that stays clear of
 * both cards wins. `lane` moves a parallel link outwards so two links between the same cards never overlap.
 */
function detourPath(from, to, route) {
  const boxes = [route.fromBox, route.toBox];
  const lane = route.lane ?? 0;
  const candidates = [-1, 1]
    .map(side => detourPoints(from, to, boxes, lane, side))
    .sort((first, second) => polylineLength(first) - polylineLength(second));
  const chosen = candidates.find(points => !crossesBoxes(points, boxes))
    ?? gapPoints(from, to, boxes, lane)
    ?? candidates[0];
  return roundedPolyline(chosen);
}

/**
 * One continuous path from an output to an input; a forward link is a cubic. Both ends leave horizontally, the handle grows with
 * distance and never drops below MIN_TANGENT. A link that would fold back on itself runs through a mid point
 * that clears the sockets vertically, so it draws a clean S instead of a kink. When `route` is
 * `{ fromBox, toBox, lane }` and the input lies less than one stub right of the output, the link detours
 * around both cards instead.
 */
export function wirePath(from, to, route = null) {
  if (route?.fromBox && route?.toBox && to.x - from.x < STUB_LENGTH) return detourPath(from, to, route);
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

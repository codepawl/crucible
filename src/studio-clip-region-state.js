// Clip region of the Studio viewport (#3873): a box a person drags in the view, and the six planes that keep what is inside it.
// It is view state like the local view: the scene parts are never changed. The viewport draws each part through a stand-in that
// carries the planes (partsForViewState), so a render, an export and the agent's scene see the whole scene.

let nextRegionId = 1;
const MINIMUM_DRAG_PIXELS = 8;
const DEPTH_PADDING_RATIO = 0.01;
const DEPTH_PADDING_MINIMUM = 0.01;

const subtract = (a, b) => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
const dot = (a, b) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
const cross = (a, b) => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
const along = (ray, distance) => [0, 1, 2].map(axis => ray.origin[axis] + ray.direction[axis] * distance);

/** True when a drag from one pixel to another is big enough to be a box and not a stray click. */
export function isClipDrag(startX, startY, endX, endY) {
  return Math.abs(endX - startX) >= MINIMUM_DRAG_PIXELS && Math.abs(endY - startY) >= MINIMUM_DRAG_PIXELS;
}

/** The plane through three points, turned so that `inside` is on its kept side. */
function planeThrough(first, second, third, inside) {
  let normal = cross(subtract(second, first), subtract(third, first));
  const length = Math.hypot(...normal);
  if (length < 1e-9) throw new RangeError('The dragged box has no area. Fix: drag a rectangle at least a few pixels wide and tall.');
  normal = normal.map(value => value / length);
  let constant = -dot(normal, first);
  if (dot(normal, inside) + constant < 0) {
    normal = normal.map(value => -value);
    constant = -constant;
  }
  return { normal, constant };
}

/**
 * The six planes of the box a drag makes. `rays` are the view rays through the four corners of the dragged rectangle, in order
 * around it; four planes run along its sides and two close the box in depth, at the nearest and the farthest corner of
 * `depthPoints` (the corners of everything the scene holds), so the box reaches through the whole scene along the view.
 * @param {{ origin: number[], direction: number[] }[]} rays Four rays.
 * @param {number[][]} depthPoints World points that set how deep the box reaches.
 */
export function clipPlanesForDrag(rays, depthPoints) {
  if (!Array.isArray(rays) || rays.length !== 4) throw new TypeError('clipPlanesForDrag needs the four rays through the corners of the dragged rectangle. Fix: pass one ray per corner.');
  const center = {
    origin: [0, 1, 2].map(axis => rays.reduce((sum, ray) => sum + ray.origin[axis], 0) / 4),
    direction: [0, 1, 2].map(axis => rays.reduce((sum, ray) => sum + ray.direction[axis], 0) / 4),
  };
  const forwardLength = Math.hypot(...center.direction);
  const forward = center.direction.map(value => value / forwardLength);
  const inside = along({ origin: center.origin, direction: forward }, 1);
  const planes = [0, 1, 2, 3].map(index => {
    const first = rays[index];
    const second = rays[(index + 1) % 4];
    return planeThrough(first.origin, along(second, 1), along(first, 1), inside);
  });
  const depths = (depthPoints.length > 0 ? depthPoints : [along(center, 1)]).map(point => dot(subtract(point, center.origin), forward));
  const nearest = Math.min(...depths);
  const farthest = Math.max(...depths);
  const padding = Math.max(DEPTH_PADDING_MINIMUM, (farthest - nearest) * DEPTH_PADDING_RATIO);
  const originDepth = dot(center.origin, forward);
  planes.push({ normal: forward, constant: -originDepth - (nearest - padding) });
  planes.push({ normal: forward.map(value => -value), constant: originDepth + (farthest + padding) });
  return planes;
}

/** A clip region over the planes. The id changes with every region, so the viewport knows to replace its parts. */
export function createClipRegion(planes) {
  if (!Array.isArray(planes) || planes.length === 0) throw new RangeError('A clip region needs at least one plane. Fix: pass the planes from clipPlanesForDrag.');
  return Object.freeze({ id: nextRegionId++, planes: Object.freeze(planes.map(plane => Object.freeze({ normal: Object.freeze([...plane.normal]), constant: plane.constant }))) });
}

/** True when a world point lies inside every plane of the region. */
export function pointIsInsideClipRegion(region, point) {
  return region.planes.every(plane => dot(plane.normal, point) + plane.constant >= 0);
}

const standInsByPart = new WeakMap();

/** The part as the viewport draws it with a clip region on: a stand-in that reads everything from the part and adds the planes. */
export function clippedStandIn(part, region) {
  let byRegion = standInsByPart.get(part);
  if (!byRegion) {
    byRegion = new WeakMap();
    standInsByPart.set(part, byRegion);
  }
  if (!byRegion.has(region)) byRegion.set(region, Object.create(part, { clipPlanes: { value: region.planes } }));
  return byRegion.get(region);
}

/** The bar's text while a clip region is on. */
export const CLIP_REGION_LABEL = 'Clip region on';

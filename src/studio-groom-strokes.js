// Groom brush maths (#3881): turns the points of one pointer drag over hair into the ordered `groom` strokes of a hair
// system (hair-groom.js). Strokes are stored in the surface node's space, so every world value from the screen is
// converted with the surface node's matrix, the inverse of what the library does when it shapes the strands.
import { mat4 } from 'gl-matrix';
import { GROOM_LIMITS } from './hair-groom.js';
import { rayTriangleDistance, transformPoint } from './studio-sculpt-mode.js';

export const GROOM_BRUSH_KINDS = Object.freeze(['comb', 'cut', 'length', 'puff', 'smooth', 'pinch', 'add', 'slide', 'snakeHook', 'density']);
export const GROOM_KIND_HINTS = Object.freeze({
  comb: 'Turn strands toward the way you drag',
  cut: 'Shorten strands under the brush',
  length: 'Lengthen strands under the brush',
  puff: 'Lift strands away from the skin',
  smooth: 'Straighten strands under the brush',
  pinch: 'Draw strands toward the brush centre',
  add: 'Grow new strands on the skin under the brush',
  slide: 'Move strand roots along the skin, keeping their shape',
  snakeHook: 'Drag strand tips along the stroke while keeping segment lengths',
  density: 'Add or thin strands under the brush to match a target spacing',
});
const DIRECTED_KINDS = ['comb', 'slide'];
export const ADD_STRANDS_PER_DAB = 6;
export const SKINNED_SLIDE_MESSAGE = 'Slide moves roots along the skin, which hair that follows a skinned surface cannot do. Turn skinned off for this hair, or use another brush.';
const MAX_ADD_STRANDS_PER_DAB = 64;
// A drag lays dabs half a radius apart, so a spot is covered by about three of them.
const DABS_OVERLAPPING_A_SPOT = 3;

/** The area of a surface in world space, to read how densely its hair grows. */
export function surfaceAreaOf(geometry, matrix) {
  const { positions, indices } = geometry;
  const triangleCount = indices ? indices.length / 3 : positions.length / 9;
  const corner = (triangle, index) => {
    const vertex = indices ? indices[triangle * 3 + index] : triangle * 3 + index;
    return transformPoint(matrix, positions[vertex * 3], positions[vertex * 3 + 1], positions[vertex * 3 + 2]);
  };
  let area = 0;
  for (let triangle = 0; triangle < triangleCount; triangle += 1) {
    const [first, second, third] = [0, 1, 2].map(index => corner(triangle, index));
    const edgeOne = subtract(second, first);
    const edgeTwo = subtract(third, first);
    area += Math.hypot(edgeOne[1] * edgeTwo[2] - edgeOne[2] * edgeTwo[1], edgeOne[2] * edgeTwo[0] - edgeOne[0] * edgeTwo[2], edgeOne[0] * edgeTwo[1] - edgeOne[1] * edgeTwo[0]) / 2;
  }
  return area;
}

/** Strands one add dab grows so the new hair is as dense as the hair around it: the system's strands per area times the brush disc, shared by the dabs that overlap. */
export function addStrandsPerDab({ strandCount, surfaceArea, radius }) {
  if (!(surfaceArea > 0) || !(strandCount > 0)) return ADD_STRANDS_PER_DAB;
  const wanted = Math.round((strandCount * Math.PI * radius * radius) / surfaceArea / DABS_OVERLAPPING_A_SPOT);
  return Math.min(MAX_ADD_STRANDS_PER_DAB, Math.max(1, wanted));
};
export const GROOM_FALLOFFS = Object.freeze(['smooth', 'linear', 'constant']);
export const GROOM_STROKE_CAP = GROOM_LIMITS.maxStrokes;
export const DEFAULT_GROOM_BRUSH = Object.freeze({ kind: 'comb', radius: 0.12, strength: 0.6, falloff: 'smooth', densityMode: 'both', densitySpacing: 0 });

const DAB_SPACING_RATIO = 0.5;
const MAX_DRAG_DABS = 256;
const PRECISION = 10000;
const MIN_RADIUS = 0.0001;
const SEED_RANGE = 0x100000000;

const subtract = (a, b) => a.map((value, axis) => value - b[axis]);
const roundTo = value => Math.round(value * PRECISION) / PRECISION;

/** A new drag: the dabs laid down so far and the spacing multiplier that grows when a long drag is thinned. */
export function createGroomDrag() {
  return { dabs: [], spacing: 1 };
}

/**
 * Adds a world-space point to a drag. A dab is laid down once the pointer has moved half a radius from the last one, and a comb
 * dab combs toward the next one, so the first dab takes the direction of the first move.
 */
export function addGroomDabPoint(drag, point, radius) {
  const last = drag.dabs.at(-1);
  if (!last) {
    drag.dabs.push({ centre: point });
    return;
  }
  const offset = subtract(point, last.centre);
  const distance = Math.hypot(...offset);
  if (distance < drag.spacing * radius * DAB_SPACING_RATIO || distance === 0) return;
  const direction = offset.map(value => value / distance);
  if (!last.direction) {
    last.direction = direction;
    last.drag = offset;
  }
  drag.dabs.push({ centre: point, direction, drag: offset });
  if (drag.dabs.length <= MAX_DRAG_DABS) return;
  drag.dabs = drag.dabs.filter((_, index) => index % 2 === 0 || index === drag.dabs.length - 1);
  drag.spacing *= 2;
}

/** At most `room` dabs, spread evenly along the drag, keeping the first and the last. */
export function thinDabs(dabs, room) {
  if (room <= 0) return [];
  if (dabs.length <= room) return dabs;
  if (room === 1) return [dabs[0]];
  return Array.from({ length: room }, (_, index) => dabs[Math.round((index * (dabs.length - 1)) / (room - 1))]);
}

function surfaceSpaceOf(surfaceMatrix) {
  const inverse = mat4.invert(mat4.create(), surfaceMatrix);
  if (!inverse) throw new RangeError('The hair surface has a flat transform (a scale of 0), so strokes have no space to be stored in. Give the surface a non-zero scale, then groom again.');
  const radiusScale = Math.cbrt(Math.abs(mat4.determinant(surfaceMatrix))) || 1;
  const vector = value => [
    inverse[0] * value[0] + inverse[4] * value[1] + inverse[8] * value[2],
    inverse[1] * value[0] + inverse[5] * value[1] + inverse[9] * value[2],
    inverse[2] * value[0] + inverse[6] * value[1] + inverse[10] * value[2],
  ];
  const direction = value => {
    const turned = vector(value);
    const length = Math.hypot(...turned) || 1;
    return turned.map(component => component / length);
  };
  return { point: world => transformPoint(inverse, ...world), direction, vector, radius: world => world / radiusScale };
}

function densitySpacingOf(brush) {
  if (Number.isFinite(brush.densitySpacing) && brush.densitySpacing > 0) return brush.densitySpacing;
  const strength = Math.min(1, Math.max(0, brush.strength ?? 0.6));
  const mode = brush.densityMode ?? 'both';
  if (mode === 'remove') return Math.max(MIN_RADIUS, brush.radius * (0.2 + 0.7 * strength));
  return Math.max(MIN_RADIUS, brush.radius * (0.65 - 0.48 * strength));
}

/** The `groom` strokes for dabs dragged in world space, stored in the surface node's space. A comb, slide or snakeHook dab with no drag direction is dropped; an add or density dab's seed follows the strokes already stored, so the same drag on the same hair grows the same strands. */
export function groomStrokesOf(dabs, brush, surfaceMatrix, seedBase = 0, addCount = ADD_STRANDS_PER_DAB) {
  const space = surfaceSpaceOf(surfaceMatrix);
  const radius = Math.max(MIN_RADIUS, roundTo(space.radius(brush.radius)));
  const strength = Math.min(1, Math.max(0, Math.round(brush.strength * 100) / 100));
  const densityMode = brush.densityMode ?? 'both';
  const densitySpacing = brush.kind === 'density' ? Math.max(MIN_RADIUS, roundTo(space.radius(densitySpacingOf(brush)))) : 0;
  const densityMaxAdded = densityMode === 'remove' ? 0 : Math.min(MAX_ADD_STRANDS_PER_DAB, Math.max(8, addCount * 2));
  return dabs
    .filter(dab => {
      if (brush.kind === 'snakeHook') return (dab.drag && Math.hypot(...dab.drag) > 0) || Boolean(dab.direction);
      return !DIRECTED_KINDS.includes(brush.kind) || dab.direction;
    })
    .map((dab, index) => {
      const center = space.point(dab.centre).map(roundTo);
      if (brush.kind === 'density') {
        return {
          type: 'density',
          center,
          radius,
          spacing: densitySpacing,
          mode: densityMode,
          seed: (seedBase + index + 1) % SEED_RANGE,
          maxAdded: densityMaxAdded,
        };
      }
      if (brush.kind === 'snakeHook') {
        const rawDrag = dab.drag ?? dab.direction.map(component => component * brush.radius);
        let localDrag = space.vector(rawDrag).map(roundTo);
        if (!Math.hypot(...localDrag)) {
          localDrag = space.direction(rawDrag).map(component => roundTo(component * Math.max(MIN_RADIUS * 2, radius * 0.25)));
        }
        return {
          type: 'snakeHook',
          center,
          radius,
          drag: localDrag,
          strength,
          falloff: brush.falloff,
        };
      }
      return {
        type: brush.kind,
        center,
        radius,
        strength,
        falloff: brush.falloff,
        ...(DIRECTED_KINDS.includes(brush.kind) && { direction: space.direction(dab.direction).map(roundTo) }),
        ...(brush.kind === 'add' && { count: addCount, seed: (seedBase + index + 1) % SEED_RANGE }),
      };
    });
}

function hairSystemIndex(recipe, nodeId) {
  return (recipe.particles?.systems ?? []).findIndex(system => system.type === 'hair' && system.node === nodeId);
}

/** How many more strokes the hair system on a node takes before the library's cap, or null when the node has no hair system. */
export function groomRoom(recipe, nodeId) {
  const index = hairSystemIndex(recipe, nodeId);
  return index < 0 ? null : GROOM_STROKE_CAP - (recipe.particles.systems[index].groom?.length ?? 0);
}

/** The hair system of a node with extra strokes appended, as the scene stores it. */
export function withGroomStrokes(system, strokes) {
  return { ...system, groom: [...(system.groom ?? []), ...strokes] };
}

/** One `set-particles` operation that appends the strokes, or `{ ok: false, message }` saying what to do instead. */
export function planGroomCommit(recipe, nodeId, strokes) {
  const index = hairSystemIndex(recipe, nodeId);
  if (index < 0) return { ok: false, message: 'Select an object that grows hair to groom it.' };
  const room = groomRoom(recipe, nodeId);
  if (room <= 0) return { ok: false, message: `Hair has ${GROOM_STROKE_CAP} of ${GROOM_STROKE_CAP} groom strokes, the most one hair system keeps. Undo some groom strokes to make room.` };
  if (strokes.length === 0) return { ok: false, message: 'Drag across the hair to groom it.' };
  if (recipe.particles.systems[index].skinned && strokes.some(stroke => stroke.type === 'slide')) return { ok: false, message: SKINNED_SLIDE_MESSAGE };
  const kept = strokes.slice(0, room);
  const systems = recipe.particles.systems.map((system, position) => (position === index ? withGroomStrokes(system, kept) : system));
  return { ok: true, strokeCount: kept.length, total: GROOM_STROKE_CAP - room + kept.length, operations: [{ type: 'set-particles', particles: { ...recipe.particles, systems } }] };
}

// Among the strand points within one radius of the ray, the front layer (up to one radius behind the nearest) is searched for the
// point closest to the ray, so a wide brush still follows the pointer instead of sticking to the one point nearest the eye.
function nearestStrandPoint(ray, positions, matrix, radius) {
  const candidates = [];
  let frontDistance = Infinity;
  for (let offset = 0; offset + 2 < positions.length; offset += 3) {
    const point = transformPoint(matrix, positions[offset], positions[offset + 1], positions[offset + 2]);
    const toPoint = subtract(point, ray.origin);
    const along = toPoint[0] * ray.direction[0] + toPoint[1] * ray.direction[1] + toPoint[2] * ray.direction[2];
    if (along <= 0) continue;
    const across = toPoint[0] ** 2 + toPoint[1] ** 2 + toPoint[2] ** 2 - along * along;
    if (across > radius * radius) continue;
    candidates.push({ point, distance: along, across });
    frontDistance = Math.min(frontDistance, along);
  }
  let best = null;
  for (const candidate of candidates) {
    if (candidate.distance > frontDistance + radius) continue;
    if (!best || candidate.across < best.across) best = candidate;
  }
  return best;
}

function nearestScalpPoint(ray, geometry, matrix) {
  const { positions, indices } = geometry;
  const triangleCount = indices ? indices.length / 3 : positions.length / 9;
  const cornerAt = (triangle, corner) => {
    const vertex = indices ? indices[triangle * 3 + corner] : triangle * 3 + corner;
    return transformPoint(matrix, positions[vertex * 3], positions[vertex * 3 + 1], positions[vertex * 3 + 2]);
  };
  let nearest = null;
  for (let triangle = 0; triangle < triangleCount; triangle += 1) {
    const distance = rayTriangleDistance(ray.origin, ray.direction, cornerAt(triangle, 0), cornerAt(triangle, 1), cornerAt(triangle, 2));
    if (distance !== null && (nearest === null || distance < nearest)) nearest = distance;
  }
  return nearest === null ? null : { point: ray.origin.map((value, axis) => value + ray.direction[axis] * nearest), distance: nearest };
}

/**
 * Where a world ray lands on hair: the strand point nearest the eye within one brush radius of the ray, so cut and length reach
 * tips; otherwise the scalp, so a stroke still lands on bare skin. Strands behind the scalp do not win.
 */
export function pickGroomCentre({ ray, hair, scalp, radius, onSurface = false }) {
  const skinOnly = onSurface && scalp ? nearestScalpPoint(ray, scalp.geometry, scalp.matrix) : null;
  if (skinOnly) return skinOnly.point;
  const strand = nearestStrandPoint(ray, hair.geometry.positions, hair.matrix, radius);
  const skin = scalp ? nearestScalpPoint(ray, scalp.geometry, scalp.matrix) : null;
  if (strand && (!skin || strand.distance < skin.distance + radius)) return strand.point;
  return skin ? skin.point : null;
}

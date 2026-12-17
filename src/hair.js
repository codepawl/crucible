// Hair and fur: strands grown from seeded points on a surface, bent by a droop and swayed by a sine of time.
// A strand is a function of its seed and the time only, so a seek repeats exactly.

import { createGenerator, cross, normalized } from './particles.js';
import { addFieldAcceleration } from './force-fields.js';
import { groomStrands, shapeGroomedStrands } from './hair-groom.js';

export const HAIR_LIMITS = Object.freeze({ maxSegments: 8, ringSides: 3, taperAtTip: 0.15 });

// Triangles of a world-space surface with their areas, for area-weighted root sampling. Triangles with a NaN or
// infinite position or normal are skipped, so one bad vertex cannot turn every root into NaN.
export function surfaceTriangles(positions, normals, indices) {
  const triangles = [];
  let totalArea = 0;
  for (let corner = 0; corner < indices.length; corner += 3) {
    const vertices = [indices[corner], indices[corner + 1], indices[corner + 2]];
    const points = vertices.map(vertex => [positions[vertex * 3], positions[vertex * 3 + 1], positions[vertex * 3 + 2]]);
    const edgeOne = points[1].map((value, axis) => value - points[0][axis]);
    const edgeTwo = points[2].map((value, axis) => value - points[0][axis]);
    const area = Math.hypot(...cross(edgeOne, edgeTwo)) / 2;
    const usable = points.every(point => point.every(Number.isFinite)) && vertices.every(vertex => [0, 1, 2].every(axis => Number.isFinite(normals[vertex * 3 + axis])));
    if (usable && area > 0) {
      totalArea += area;
      triangles.push({ face: corner / 3, vertices, points, area, cumulativeArea: totalArea });
    }
  }
  return { triangles, totalArea, normals };
}

function pickTriangle(surface, fraction) {
  const target = fraction * surface.totalArea;
  let low = 0;
  let high = surface.triangles.length - 1;
  while (low < high) {
    const middle = (low + high) >> 1;
    if (surface.triangles[middle].cumulativeArea >= target) high = middle;
    else low = middle + 1;
  }
  return surface.triangles[low];
}

/**
 * Root point, root direction and phase of every strand on a surface already moved to world space. Strands draw from
 * their own generators in a fixed order, so changing `count` keeps the earlier strands.
 */
export function createStrandRoots(settings, positions, normals, indices, density) {
  const surface = surfaceTriangles(positions, normals, indices);
  if (!surface.triangles.length) {
    throw new RangeError('Hair surface has no triangle with area.');
  }
  const roots = new Float64Array(settings.count * 3);
  const directions = new Float64Array(settings.count * 3);
  const surfaceNormals = new Float64Array(settings.count * 3);
  const lengths = new Float64Array(settings.count);
  const phases = new Float64Array(settings.count);
  const sources = new Uint32Array(settings.count);
  const faces = new Uint32Array(settings.count);
  const barycentrics = new Float64Array(settings.count * 3);
  let kept = 0;
  for (let index = 0; index < settings.count; index++) {
    const random = createGenerator(settings.seed, index);
    random();
    const triangle = pickTriangle(surface, random());
    let first = random();
    let second = random();
    if (first + second > 1) {
      first = 1 - first;
      second = 1 - second;
    }
    const weights = [1 - first - second, first, second];
    const direction = [0, 0, 0];
    const root = [0, 0, 0];
    for (let corner = 0; corner < 3; corner++) {
      const vertex = triangle.vertices[corner];
      for (let axis = 0; axis < 3; axis++) {
        root[axis] += triangle.points[corner][axis] * weights[corner];
        direction[axis] += normals[vertex * 3 + axis] * weights[corner];
      }
    }
    const lean = [random() * 2 - 1, random() * 2 - 1, random() * 2 - 1].map(value => value * settings.spread);
    const surfaceNormal = normalized(direction);
    const rooted = normalized(surfaceNormal.map((value, axis) => value + lean[axis]));
    const length = settings.length[0] + (settings.length[1] - settings.length[0]) * random();
    const phase = random() * Math.PI * 2;
    // The acceptance draw comes after every other draw, so a density map never changes a strand's own values.
    if (density && random() >= densityAt(density, triangle, weights)) continue;
    roots.set(root, kept * 3);
    directions.set(rooted, kept * 3);
    surfaceNormals.set(surfaceNormal, kept * 3);
    barycentrics.set(weights, kept * 3);
    lengths[kept] = length;
    phases[kept] = phase;
    sources[kept] = index;
    faces[kept] = triangle.face;
    kept++;
  }
  const trimmed = (array, width = 1) => (kept === settings.count ? array : array.slice(0, kept * width));
  return {
    count: kept, roots: trimmed(roots, 3), directions: trimmed(directions, 3), lengths: trimmed(lengths), phases: trimmed(phases),
    surfaceNormals: trimmed(surfaceNormals, 3), sources: trimmed(sources), faces: trimmed(faces), barycentrics: trimmed(barycentrics, 3),
  };
}

// The density map's value at a root: its three corner values blended by the root's barycentric weights.
function densityAt(density, triangle, weights) {
  return triangle.vertices.reduce((sum, vertex, corner) => sum + density[vertex] * weights[corner], 0);
}

// Metres of tip displacement for each m/s2 of force field acceleration at a strand's root: a strand is a light, stiff
// cantilever, so a field leans it instead of flying it.
const FIELD_COMPLIANCE = 0.02;
const NO_VELOCITY = Object.freeze([0, 0, 0]);

// Where the fields push the tip of a strand, clamped to its length so a strong field bends it but never stretches it.
function fieldOffset(strands, index, fields, time) {
  const acceleration = [0, 0, 0];
  const root = [strands.roots[index * 3], strands.roots[index * 3 + 1], strands.roots[index * 3 + 2]];
  for (const field of fields) addFieldAcceleration(field, root, NO_VELOCITY, time, acceleration);
  const strength = Math.hypot(...acceleration);
  const scale = strength > 0 ? Math.min(FIELD_COMPLIANCE, strands.lengths[index] / strength) : 0;
  return acceleration.map(component => component * scale);
}

// Ring centres of one strand: the direction bends toward gravity at every segment, and the tip sways sideways.
function strandPoints(strands, index, settings, time) {
  const points = [];
  const segmentLength = strands.lengths[index] / settings.segments;
  let direction = [strands.directions[index * 3], strands.directions[index * 3 + 1], strands.directions[index * 3 + 2]];
  let point = [strands.roots[index * 3], strands.roots[index * 3 + 1], strands.roots[index * 3 + 2]];
  const swing = settings.sway ? settings.sway.amplitude * Math.sin(Math.PI * 2 * settings.sway.rate * time + strands.phases[index]) : 0;
  const pushed = settings.fields?.length ? fieldOffset(strands, index, settings.fields, time) : NO_VELOCITY;
  for (let ring = 0; ring <= settings.segments; ring++) {
    const along = ring / settings.segments;
    const swayDirection = settings.sway?.direction ?? [0, 0, 0];
    points.push({ center: point.map((value, axis) => value + (swayDirection[axis] * swing + pushed[axis]) * along * along), direction });
    direction = normalized([direction[0], direction[1] - settings.droop / settings.segments, direction[2]]);
    point = point.map((value, axis) => value + direction[axis] * segmentLength);
  }
  return points;
}

// Ring centres of an already shaped strand, with the same sway and field offsets as a plain one.
function controlledPoints(strands, index, settings, time) {
  const controls = strands.controls[index];
  const swing = settings.sway ? settings.sway.amplitude * Math.sin(Math.PI * 2 * settings.sway.rate * time + strands.phases[index]) : 0;
  const swayDirection = settings.sway?.direction ?? [0, 0, 0];
  const pushed = settings.fields?.length ? fieldOffset(strands, index, settings.fields, time) : NO_VELOCITY;
  return controls.map((point, ring) => {
    const along = ring / settings.segments;
    const last = ring === controls.length - 1;
    const from = last ? controls[ring - 1] : point;
    const to = last ? point : controls[ring + 1];
    return {
      center: point.map((value, axis) => value + (swayDirection[axis] * swing + pushed[axis]) * along * along),
      direction: normalized(to.map((value, axis) => value - from[axis])),
    };
  });
}

/**
 * Shape the strands with optional `guides`, `clump` and `groom` strokes (world space). With none of them the strands
 * come back unchanged, so the mesh bytes do not move.
 */
export function shapeStrands(strands, settings, shaping) {
  if (!shaping.guides && !shaping.clump && !shaping.groom?.length) return strands;
  const rest = restControls(strands, settings);
  if (shaping.groom?.some(stroke => stroke.type === 'density')) {
    return shapeGroomedStrands(strands, rest, settings.segments, shaping);
  }
  const rootDirections = Array.from({ length: strands.count }, (_, index) => [...strands.directions.subarray(index * 3, index * 3 + 3)]);
  return { ...strands, controls: groomStrands(rest, rootDirections, settings.segments, { ...shaping, introducedBy: strands.introducedBy }) };
}

/** The polyline of every strand at rest (no sway, no fields), in world space. */
export function restControls(strands, settings) {
  const rest = { ...settings, sway: undefined, fields: undefined };
  return Array.from({ length: strands.count }, (_, index) => strandPoints(strands, index, rest, 0).map(ring => ring.center));
}

/** The ring centres and directions of one strand at a time, shaped or plain. */
export function strandRingPoints(strands, index, settings, time) {
  return strands.controls ? controlledPoints(strands, index, settings, time) : strandPoints(strands, index, settings, time);
}

/** The mesh of every strand: a tapering triangular tube of `segments` sections, in world space. */
export function buildHairMesh(strands, settings, time) {
  const rings = settings.segments + 1;
  const sides = HAIR_LIMITS.ringSides;
  const verticesPerStrand = rings * sides;
  const positions = new Float32Array(strands.count * verticesPerStrand * 3);
  const normals = new Float32Array(positions.length);
  const indices = new Uint32Array(strands.count * settings.segments * sides * 6);
  let indexOffset = 0;
  for (let strand = 0; strand < strands.count; strand++) {
    const points = strandRingPoints(strands, strand, settings, time);
    points.forEach(({ center, direction }, ring) => {
      const helper = Math.abs(direction[1]) < 0.99 ? [0, 1, 0] : [1, 0, 0];
      const side = normalized(cross(direction, helper));
      const up = cross(direction, side);
      const radius = settings.width / 2 * (1 - (1 - HAIR_LIMITS.taperAtTip) * ring / settings.segments);
      for (let corner = 0; corner < sides; corner++) {
        const angle = corner / sides * Math.PI * 2;
        const vertex = (strand * verticesPerStrand + ring * sides + corner) * 3;
        for (let axis = 0; axis < 3; axis++) {
          const outward = side[axis] * Math.cos(angle) + up[axis] * Math.sin(angle);
          positions[vertex + axis] = center[axis] + outward * radius;
          normals[vertex + axis] = outward;
        }
      }
    });
    for (let ring = 0; ring < settings.segments; ring++) {
      for (let corner = 0; corner < sides; corner++) {
        const next = (corner + 1) % sides;
        const base = strand * verticesPerStrand + ring * sides;
        const lower = [base + corner, base + next, base + sides + corner, base + sides + next];
        indices.set([lower[0], lower[1], lower[2], lower[1], lower[3], lower[2]], indexOffset);
        indexOffset += 6;
      }
    }
  }
  return { positions, normals, indices };
}

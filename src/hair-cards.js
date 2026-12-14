// Hair cards: every strand becomes one flat strip of quads with UVs, the light form of hair for games and the web.
// The strip faces a direction taken from the strand's root surface normal and its tangent, never from a camera, and a
// parallel-transported width axis keeps it from flipping on a curved strand. A strand is a function of its seed and the
// time only, so a seek repeats exactly. Double-sided drawing is the material's job.

import { createGenerator, cross, normalized } from './particles.js';
import { invalidField } from './field-error.js';
import { finiteNumber, knownKeys } from './agent-recipe-checks.js';
import { strandRingPoints } from './hair.js';

export const CARD_LIMITS = Object.freeze({ maxSegments: 8, maxAtlasCells: 64, maxAtlasAxis: 16 });

const CARD_KEYS = ['width', 'taper', 'segments', 'twist', 'atlas', 'seed'];
const POINTS_PER_RING = 2;
const FLAT_DOT_LIMIT = 1e-6;

function wholeNumber(value, path, minimum, maximum, example) {
  if (!Number.isInteger(value) || value < minimum || value > maximum) {
    throw invalidField(path, value, `a whole number from ${minimum} to ${maximum}, such as ${example}`);
  }
  return value;
}

function normalizeAtlas(value, path) {
  knownKeys(value, ['columns', 'rows'], path);
  const columns = wholeNumber(value.columns ?? 1, `${path}.columns`, 1, CARD_LIMITS.maxAtlasAxis, 2);
  const rows = wholeNumber(value.rows ?? 1, `${path}.rows`, 1, CARD_LIMITS.maxAtlasAxis, 2);
  if (columns * rows > CARD_LIMITS.maxAtlasCells) {
    throw invalidField(path, `${columns} x ${rows} cells`, `at most ${CARD_LIMITS.maxAtlasCells} cells in total, such as columns 4 and rows 4`);
  }
  return { columns, rows };
}

/** Check `cards` and return it with every default filled in; `strandWidth` and `strandSegments` are the system's own. */
export function normalizeCards(value, path, strandWidth, strandSegments) {
  knownKeys(value, CARD_KEYS, path);
  const seed = value.seed ?? 1;
  if (!Number.isInteger(seed) || seed < 0 || seed > 0xffffffff) {
    throw invalidField(`${path}.seed`, seed, 'a whole number from 0 to 4294967295, such as 1');
  }
  return {
    seed,
    width: finiteNumber(value.width ?? strandWidth, `${path}.width`, 0.0001, 10),
    taper: finiteNumber(value.taper ?? 0, `${path}.taper`, 0, 1),
    segments: wholeNumber(value.segments ?? strandSegments, `${path}.segments`, 1, CARD_LIMITS.maxSegments, 4),
    twist: finiteNumber(value.twist ?? 0, `${path}.twist`, -100, 100),
    atlas: normalizeAtlas(value.atlas ?? {}, `${path}.atlas`),
  };
}

/** Vertices of one card strip. */
export const cardVertices = cards => (cards.segments + 1) * POINTS_PER_RING;

// The point a fraction of the way along a polyline of ring centres, by linear interpolation between neighbours.
function centreAt(rings, fraction) {
  const position = fraction * (rings.length - 1);
  const lower = Math.min(Math.floor(position), rings.length - 2);
  const share = position - lower;
  return rings[lower].center.map((value, axis) => value + (rings[lower + 1].center[axis] - value) * share);
}

function tangentsOf(centres) {
  return centres.map((_, index) => {
    const from = centres[Math.max(index - 1, 0)];
    const to = centres[Math.min(index + 1, centres.length - 1)];
    return normalized(to.map((value, axis) => value - from[axis]));
  });
}

const dot = (a, b) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];

// The width axis at the root: sideways to the strand in the tangent plane of the surface. When the strand stands
// straight up the surface normal has no sideways part, so a fixed world axis stands in and the choice stays stable.
function rootWidthAxis(tangent, surfaceNormal) {
  let axis = cross(tangent, surfaceNormal);
  if (Math.hypot(...axis) < 1e-6) axis = cross(tangent, Math.abs(tangent[1]) < 0.99 ? [0, 1, 0] : [1, 0, 0]);
  return normalized(axis);
}

// Carry the width axis along the strand: take the previous axis and remove what is now along the tangent.
function widthAxes(tangents, surfaceNormal) {
  const axes = [rootWidthAxis(tangents[0], surfaceNormal)];
  for (let index = 1; index < tangents.length; index++) {
    const previous = axes[index - 1];
    const along = dot(previous, tangents[index]);
    const flat = previous.map((value, axis) => value - tangents[index][axis] * along);
    axes.push(Math.hypot(...flat) < FLAT_DOT_LIMIT ? previous : normalized(flat));
  }
  return axes;
}

function twisted(axis, tangent, angle) {
  if (angle === 0) return axis;
  const side = cross(tangent, axis);
  return axis.map((value, component) => value * Math.cos(angle) + side[component] * Math.sin(angle));
}

function atlasCell(cards, strand) {
  const { columns, rows } = cards.atlas;
  const cell = Math.min(Math.floor(createGenerator(cards.seed, strand)() * columns * rows), columns * rows - 1);
  return { column: cell % columns, row: Math.floor(cell / columns) };
}

/**
 * The cards of every strand in world space: `segments + 1` pairs of vertices, left then right, with `u` across and `v`
 * from 0 at the root to 1 at the tip, inside the strand's atlas cell. `surfaceNormals` are each strand's root normals.
 */
export function buildHairCards(strands, settings, time) {
  const cards = settings.cards;
  const perStrand = cardVertices(cards);
  const positions = new Float32Array(strands.count * perStrand * 3);
  const normals = new Float32Array(positions.length);
  const uvs = new Float32Array(strands.count * perStrand * 2);
  const indices = new Uint32Array(strands.count * cards.segments * 6);
  for (let strand = 0; strand < strands.count; strand++) {
    const rings = strandRingPoints(strands, strand, settings, time);
    const centres = Array.from({ length: cards.segments + 1 }, (_, ring) => centreAt(rings, ring / cards.segments));
    const tangents = tangentsOf(centres);
    const surfaceNormal = [...strands.surfaceNormals.subarray(strand * 3, strand * 3 + 3)];
    const axes = widthAxes(tangents, surfaceNormal);
    const cell = atlasCell(cards, strand);
    centres.forEach((centre, ring) => {
      const along = ring / cards.segments;
      const axis = twisted(axes[ring], tangents[ring], cards.twist * along);
      const facing = normalized(cross(axis, tangents[ring]));
      const half = cards.width / 2 * (1 - cards.taper * along);
      for (let side = 0; side < POINTS_PER_RING; side++) {
        const vertex = strand * perStrand + ring * POINTS_PER_RING + side;
        const direction = side === 0 ? -1 : 1;
        for (let component = 0; component < 3; component++) {
          positions[vertex * 3 + component] = centre[component] + axis[component] * half * direction;
          normals[vertex * 3 + component] = facing[component];
        }
        uvs[vertex * 2] = (cell.column + side) / cards.atlas.columns;
        uvs[vertex * 2 + 1] = (cell.row + along) / cards.atlas.rows;
      }
    });
    for (let ring = 0; ring < cards.segments; ring++) {
      const base = strand * perStrand + ring * POINTS_PER_RING;
      indices.set([base, base + 1, base + 3, base, base + 3, base + 2], (strand * cards.segments + ring) * 6);
    }
  }
  return { positions, normals, uvs, indices };
}

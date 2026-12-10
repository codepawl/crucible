// Hair children and density: extra strands grown around each guide strand, and a per-vertex map that thins the roots.
// A child is a pure function of the children seed, its guide's source index and its own number, so a seek repeats
// exactly and adding a guide never reshuffles the others.

import { createGenerator, cross, normalized } from './particles.js';
import { invalidField } from './field-error.js';
import { finiteNumber, knownKeys } from './agent-recipe-checks.js';

export const CHILD_LIMITS = Object.freeze({ maxPerGuide: 32, maxStrands: 8192 });

const CHILD_KEYS = ['count', 'radius', 'clump', 'roughness', 'lengthVariation', 'seed'];
const MAX_NAME_LENGTH = 128;

/** Check `children` and return it with every default filled in. */
export function normalizeChildren(value, path) {
  knownKeys(value, CHILD_KEYS, path);
  const count = value.count ?? 4;
  if (!Number.isInteger(count) || count < 1 || count > CHILD_LIMITS.maxPerGuide) {
    throw invalidField(`${path}.count`, count, `a whole number of children per guide from 1 to ${CHILD_LIMITS.maxPerGuide}, such as 4`);
  }
  const seed = value.seed ?? 1;
  if (!Number.isInteger(seed) || seed < 0 || seed > 0xffffffff) {
    throw invalidField(`${path}.seed`, seed, 'a whole number from 0 to 4294967295, such as 1');
  }
  return {
    count, seed,
    radius: finiteNumber(value.radius ?? 0.01, `${path}.radius`, 0.0001, 100),
    clump: finiteNumber(value.clump ?? 0.5, `${path}.clump`, 0, 1),
    roughness: finiteNumber(value.roughness ?? 0, `${path}.roughness`, 0, 100),
    lengthVariation: finiteNumber(value.lengthVariation ?? 0, `${path}.lengthVariation`, 0, 1),
  };
}

/** Refuse a total that is over the cap, and say what to lower. */
export function checkChildTotal(guideCount, children, path) {
  const total = guideCount * (1 + (children?.count ?? 0));
  if (total > CHILD_LIMITS.maxStrands) {
    const allowed = Math.floor(CHILD_LIMITS.maxStrands / (1 + children.count));
    throw invalidField(`${path}.children.count`, `${total} strands`, `at most ${CHILD_LIMITS.maxStrands} strands in total, and ${guideCount} guides with ${children.count} children each is ${total}: lower count to ${allowed} or lower children.count`);
  }
}

/** Check `density`: the name of a vertex group on the surface node's mesh. */
export function normalizeDensity(value, path) {
  knownKeys(value, ['attribute'], path);
  if (typeof value.attribute !== 'string' || !value.attribute || value.attribute.length > MAX_NAME_LENGTH) {
    throw invalidField(`${path}.attribute`, value.attribute, 'the name of a vertex group on the surface mesh, such as "hair"; make one with a vertex_group mesh edit');
  }
  return { attribute: value.attribute };
}

/** The per-vertex densities of a surface geometry; a name it lacks is an error that lists the groups it has. */
export function densityOf(density, geometry, surfaceId, path) {
  const weights = geometry.vertexGroups?.[density.attribute];
  if (!weights) {
    const known = Object.keys(geometry.vertexGroups ?? {});
    throw invalidField(`${path}.density.attribute`, density.attribute, `a vertex group of node ${surfaceId} (known groups: ${known.join(', ') || 'none'}); make one with a vertex_group mesh edit`);
  }
  return weights;
}

function tangentFrame(normal) {
  const helper = Math.abs(normal[1]) < 0.9 ? [0, 1, 0] : [1, 0, 0];
  const tangent = normalized(cross(normal, helper));
  return { tangent, bitangent: cross(normal, tangent) };
}

// One child of a guide: the guide shifted sideways in the tangent plane of its root, pulled back onto the guide toward
// the tip by `clump`, scaled about the root by the length variation, and pushed by seeded roughness that is zero at the root.
function childControls(guide, normal, source, number, children) {
  const random = createGenerator(children.seed, source * CHILD_LIMITS.maxPerGuide + number);
  const angle = random() * Math.PI * 2;
  const distance = children.radius * Math.sqrt(random());
  const lengthScale = 1 - children.lengthVariation * random();
  const { tangent, bitangent } = tangentFrame(normal);
  const shift = [0, 1, 2].map(axis => (tangent[axis] * Math.cos(angle) + bitangent[axis] * Math.sin(angle)) * distance);
  const rings = guide.length - 1;
  const points = guide.map((point, ring) => {
    const along = ring / rings;
    const rough = ring === 0 ? [0, 0, 0] : [random() * 2 - 1, random() * 2 - 1, random() * 2 - 1];
    return point.map((value, axis) => guide[0][axis] + shift[axis] * (1 - children.clump * along) + (value - guide[0][axis]) * lengthScale + rough[axis] * children.roughness * along);
  });
  return { points, lengthScale };
}

/**
 * The strands with `children.count` children after each guide: guide `i` and its children take output indexes
 * `i * (1 + count)` onward, so raising the guide count only appends. `controls` are the shaped guide polylines.
 */
export function addChildren(strands, controls, children) {
  const stride = 1 + children.count;
  const total = strands.count * stride;
  const grown = {
    count: total,
    roots: new Float64Array(total * 3), surfaceNormals: new Float64Array(total * 3), directions: new Float64Array(total * 3), anchors: new Float64Array(total * 3),
    lengths: new Float64Array(total), phases: new Float64Array(total),
    faces: new Uint32Array(total), barycentrics: new Float64Array(total * 3),
    controls: new Array(total),
  };
  for (let guide = 0; guide < strands.count; guide++) {
    for (let number = 0; number < stride; number++) {
      const slot = guide * stride + number;
      const child = number === 0 ? null : childControls(controls[guide], strands.surfaceNormals.subarray(guide * 3, guide * 3 + 3), strands.sources[guide], number - 1, children);
      grown.controls[slot] = child ? child.points : controls[guide];
      grown.roots.set(grown.controls[slot][0], slot * 3);
      grown.directions.set(strands.directions.subarray(guide * 3, guide * 3 + 3), slot * 3);
      grown.surfaceNormals.set(strands.surfaceNormals.subarray(guide * 3, guide * 3 + 3), slot * 3);
      grown.anchors.set(strands.roots.subarray(guide * 3, guide * 3 + 3), slot * 3);
      grown.barycentrics.set(strands.barycentrics.subarray(guide * 3, guide * 3 + 3), slot * 3);
      grown.lengths[slot] = strands.lengths[guide] * (child ? child.lengthScale : 1);
      grown.phases[slot] = strands.phases[guide];
      grown.faces[slot] = strands.faces[guide];
    }
  }
  return grown;
}

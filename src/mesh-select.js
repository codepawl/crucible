import { TAG_PREFIX, meshTags } from './mesh-data.js';
import { fieldFaceMask } from './mesh-fields.js';
import { faceNormals, faceCentroids } from './mesh-normals.js';
import { cornerFaces, edgeCornerTable } from './mesh-topology.js';
import { selectByProblem } from './mesh-select-problems.js';
import { FACE_LEAF_KEYS, FACE_PATTERN_KEYS, requirePatternRules } from './mesh-select-hooks.js';

export { selectByProblem };

// Semantic face selection for agents. A rule is plain JSON; the result is a Uint8Array mask with one byte per face.
//
//   { "all": true }
//   { "tag": "top" }                                   faces carrying a tag (tags double as named selections)
//   { "normal": [0, 1, 0], "maxAngle": 10 }            faces whose normal is within maxAngle degrees of a direction
//   { "inside": { "min": [x, y, z], "max": [x, y, z] } } faces whose centroid lies in a box
//   { "faces": [0, 4, 7] }                             explicit face indices
//   { "and": [rule, ...] }, { "or": [rule, ...] }, { "not": rule }
//   { "grow": rule, "steps": 1 }                       add faces sharing an edge, repeated
//   { "field": expression }                            faces where a field expression (mesh-fields.js) is nonzero
//   { "boundary": rule }                             faces of the selection that touch an unselected face or an open edge
//   { "sharp_edges": { "angle": 30 } }               faces bordering edges bent past angle degrees or marked sharp
//   { "similar": { "from": rule, "by": "normal" } }  faces similar to the seed selection by normal, area, sides or tag
//   { "problem": "non-manifold-edge" }                every face of a problem mesh_inspect reports (mesh-select-problems.js)
//   { "linked": rule }, { "shrink": rule, "steps": 1 }, { "mirror": rule, "axis": "x" }, { "side": rule, "axis": "x", "mode": "greater" }, { "checker": rule, "every": 2 }, { "random": rule, "ratio": 0.5, "seed": 1 }  (mesh-select-rules.js)
//   { "slot": 1 }, { "faceSet": 3 }                    faces of a material slot or a sculpt face set (mesh-select-slots.js)

export const MAX_RULE_DEPTH = 16;
const MAX_RULE_NODES = 256;
const RULE_KEYS = ['all', 'tag', 'normal', 'inside', 'faces', 'and', 'or', 'not', 'grow', 'boundary', 'field', 'sharp_edges', 'similar', 'problem', ...FACE_PATTERN_KEYS];

function ruleError(message) {
  return new TypeError(`Selection rule: ${message}`);
}

function vector3(value, label) {
  if (!Array.isArray(value) || value.length !== 3 || !value.every(Number.isFinite)) throw ruleError(`${label} needs three finite numbers.`);
  return value;
}

/** Faces sharing an edge with each face, as compressed rows (built lazily once per selection call). */
function faceAdjacency(mesh) {
  const table = edgeCornerTable(mesh);
  const facesOfCorners = cornerFaces(mesh);
  const neighbors = Array.from({ length: mesh.faceCount }, () => []);
  const openFaces = new Uint8Array(mesh.faceCount);
  for (let edge = 0; edge < mesh.edgeCount; edge++) {
    const start = table.edgeOffsets[edge];
    const end = table.edgeOffsets[edge + 1];
    if (end - start === 1) openFaces[facesOfCorners[table.edgeCorners[start]]] = 1;
    for (let first = start; first < end; first++) {
      for (let second = first + 1; second < end; second++) {
        const faceFirst = facesOfCorners[table.edgeCorners[first]];
        const faceSecond = facesOfCorners[table.edgeCorners[second]];
        neighbors[faceFirst].push(faceSecond);
        neighbors[faceSecond].push(faceFirst);
      }
    }
  }
  return { neighbors, openFaces };
}

function faceAreas(mesh) {
  const areas = new Float64Array(mesh.faceCount);
  for (let face = 0; face < mesh.faceCount; face++) {
    const start = mesh.faceOffsets[face];
    const end = mesh.faceOffsets[face + 1];
    if (end - start < 3) continue;
    const base = mesh.cornerVertices[start] * 3;
    let sumX = 0;
    let sumY = 0;
    let sumZ = 0;
    for (let corner = start + 1; corner + 1 < end; corner++) {
      const first = mesh.cornerVertices[corner] * 3;
      const second = mesh.cornerVertices[corner + 1] * 3;
      const ax = mesh.positions[first] - mesh.positions[base];
      const ay = mesh.positions[first + 1] - mesh.positions[base + 1];
      const az = mesh.positions[first + 2] - mesh.positions[base + 2];
      const bx = mesh.positions[second] - mesh.positions[base];
      const by = mesh.positions[second + 1] - mesh.positions[base + 1];
      const bz = mesh.positions[second + 2] - mesh.positions[base + 2];
      sumX += ay * bz - az * by;
      sumY += az * bx - ax * bz;
      sumZ += ax * by - ay * bx;
    }
    areas[face] = 0.5 * Math.hypot(sumX, sumY, sumZ);
  }
  return areas;
}

const SIMILAR_METRICS = ['normal', 'area', 'sides', 'tag'];

/**
 * Evaluate a selection rule on a mesh. Throws a TypeError naming the bad part of the rule, and a RangeError for an
 * unknown tag (listing the known ones).
 */
export function selectFaces(mesh, rule, report = {}) {
  const cache = {};
  let nodes = 0;
  const normals = () => (cache.normals ??= faceNormals(mesh).normals);
  const centroids = () => (cache.centroids ??= faceCentroids(mesh));
  const adjacency = () => (cache.adjacency ??= faceAdjacency(mesh));

  function evaluate(node, depth) {
    nodes++;
    if (nodes > MAX_RULE_NODES) throw ruleError(`more than ${MAX_RULE_NODES} rule nodes.`);
    if (depth > MAX_RULE_DEPTH) throw ruleError(`nesting deeper than ${MAX_RULE_DEPTH}.`);
    if (!node || typeof node !== 'object' || Array.isArray(node)) throw ruleError('each rule must be an object.');
    const keys = Object.keys(node);
    const kind = keys.find(key => RULE_KEYS.includes(key));
    if (!kind) throw ruleError(`use one of ${RULE_KEYS.join(', ')}; got ${keys.join(', ') || 'nothing'}.`);
    const mask = new Uint8Array(mesh.faceCount);
    switch (kind) {
      case 'all':
        if (node.all !== true || keys.length !== 1) throw ruleError('"all" must be true and alone.');
        mask.fill(1);
        return mask;
      case 'tag': {
        if (typeof node.tag !== 'string' || keys.length !== 1) throw ruleError('"tag" needs one tag name.');
        const attribute = mesh.attributes.face[TAG_PREFIX + node.tag];
        if (!attribute) throw new RangeError(`Unknown tag ${node.tag}. Known tags: ${meshTags(mesh).join(', ') || 'none'}.`);
        // A tag byte is any nonzero value; the rules below combine masks bitwise, so store plain 0 or 1.
        for (let face = 0; face < mesh.faceCount; face++) mask[face] = attribute.data[face] ? 1 : 0;
        return mask;
      }
      case 'normal': {
        const extra = keys.filter(key => key !== 'normal' && key !== 'maxAngle');
        if (extra.length) throw ruleError(`unknown fields ${extra.join(', ')} in a normal rule.`);
        const direction = vector3(node.normal, 'normal');
        const length = Math.hypot(...direction);
        if (length === 0) throw ruleError('normal cannot be zero.');
        const maxAngle = node.maxAngle ?? 10;
        if (!Number.isFinite(maxAngle) || maxAngle < 0 || maxAngle > 180) throw ruleError('maxAngle is degrees from 0 to 180.');
        const limit = Math.cos(maxAngle * Math.PI / 180) - 1e-9;
        const faceNormal = normals();
        for (let face = 0; face < mesh.faceCount; face++) {
          const cosine = (faceNormal[face * 3] * direction[0] + faceNormal[face * 3 + 1] * direction[1] + faceNormal[face * 3 + 2] * direction[2]) / length;
          if (cosine >= limit) mask[face] = 1;
        }
        return mask;
      }
      case 'inside': {
        if (keys.length !== 1 || !node.inside || typeof node.inside !== 'object') throw ruleError('"inside" needs { min, max }.');
        const minimum = vector3(node.inside.min, 'inside.min');
        const maximum = vector3(node.inside.max, 'inside.max');
        const centroid = centroids();
        for (let face = 0; face < mesh.faceCount; face++) {
          let contained = true;
          for (let axis = 0; axis < 3; axis++) {
            const value = centroid[face * 3 + axis];
            if (value < minimum[axis] || value > maximum[axis]) contained = false;
          }
          if (contained) mask[face] = 1;
        }
        return mask;
      }
      case 'faces': {
        if (keys.length !== 1 || !Array.isArray(node.faces)) throw ruleError('"faces" needs an array of face indices.');
        if (node.faces.length > mesh.faceCount) throw ruleError(`"faces" lists ${node.faces.length} indices but the mesh has ${mesh.faceCount} faces; list each face once.`);
        for (const face of node.faces) {
          if (!Number.isInteger(face) || face < 0 || face >= mesh.faceCount) throw new RangeError(`Face index ${face} is outside 0..${mesh.faceCount - 1}.`);
          mask[face] = 1;
        }
        return mask;
      }
      case 'and':
      case 'or': {
        const children = node[kind];
        if (keys.length !== 1 || !Array.isArray(children) || children.length === 0) throw ruleError(`"${kind}" needs a nonempty array of rules.`);
        if (kind === 'and') mask.fill(1);
        for (const child of children) {
          const childMask = evaluate(child, depth + 1);
          for (let face = 0; face < mesh.faceCount; face++) {
            mask[face] = kind === 'and' ? mask[face] & childMask[face] : mask[face] | childMask[face];
          }
        }
        return mask;
      }
      case 'not': {
        if (keys.length !== 1) throw ruleError('"not" takes one rule.');
        const childMask = evaluate(node.not, depth + 1);
        for (let face = 0; face < mesh.faceCount; face++) mask[face] = childMask[face] ? 0 : 1;
        return mask;
      }
      case 'grow': {
        const extra = keys.filter(key => key !== 'grow' && key !== 'steps');
        if (extra.length) throw ruleError(`unknown fields ${extra.join(', ')} in a grow rule.`);
        const steps = node.steps ?? 1;
        if (!Number.isInteger(steps) || steps < 1 || steps > 64) throw ruleError('grow steps must be an integer from 1 to 64.');
        mask.set(evaluate(node.grow, depth + 1));
        const { neighbors } = adjacency();
        for (let step = 0; step < steps; step++) {
          const previous = mask.slice();
          for (let face = 0; face < mesh.faceCount; face++) {
            if (!previous[face]) continue;
            for (const neighbor of neighbors[face]) mask[neighbor] = 1;
          }
        }
        return mask;
      }
      case 'field': {
        if (keys.length !== 1) throw ruleError('"field" takes one expression.');
        return fieldFaceMask(mesh, node.field);
      }
      case 'boundary': {
        if (keys.length !== 1) throw ruleError('"boundary" takes one rule.');
        const inner = evaluate(node.boundary, depth + 1);
        const { neighbors, openFaces } = adjacency();
        for (let face = 0; face < mesh.faceCount; face++) {
          if (!inner[face]) continue;
          if (openFaces[face] || neighbors[face].some(neighbor => !inner[neighbor])) mask[face] = 1;
        }
        return mask;
      }
      case 'sharp_edges': {
        if (keys.length !== 1) throw ruleError('"sharp_edges" takes { angle?, includeMarked? } or true.');
        const spec = node.sharp_edges === true ? {} : node.sharp_edges;
        if (!spec || typeof spec !== 'object' || Array.isArray(spec)) throw ruleError('"sharp_edges" needs { angle?, includeMarked? } or true.');
        const extra = Object.keys(spec).filter(key => key !== 'angle' && key !== 'includeMarked');
        if (extra.length) throw ruleError(`unknown fields ${extra.join(', ')} in a sharp_edges rule.`);
        const angle = spec.angle ?? 30;
        if (!Number.isFinite(angle) || angle < 0 || angle > 180) throw ruleError('sharp_edges angle is degrees from 0 to 180.');
        const includeMarked = spec.includeMarked ?? true;
        if (typeof includeMarked !== 'boolean') throw ruleError('sharp_edges includeMarked must be true or false.');
        const minDot = Math.cos(angle * Math.PI / 180) - 1e-6;
        const table = edgeCornerTable(mesh);
        const facesOfCorners = cornerFaces(mesh);
        const faceNormal = normals();
        const sharpColumn = includeMarked ? mesh.attributes?.edge?.sharp?.data : null;
        for (let edge = 0; edge < mesh.edgeCount; edge++) {
          const start = table.edgeOffsets[edge];
          const end = table.edgeOffsets[edge + 1];
          let isSharp = Boolean(sharpColumn && sharpColumn[edge] > 0);
          if (!isSharp && end - start >= 2) {
            for (let first = start; first < end && !isSharp; first++) {
              const faceFirst = facesOfCorners[table.edgeCorners[first]];
              for (let second = first + 1; second < end; second++) {
                const faceSecond = facesOfCorners[table.edgeCorners[second]];
                const dot = faceNormal[faceFirst * 3] * faceNormal[faceSecond * 3]
                  + faceNormal[faceFirst * 3 + 1] * faceNormal[faceSecond * 3 + 1]
                  + faceNormal[faceFirst * 3 + 2] * faceNormal[faceSecond * 3 + 2];
                if (dot < minDot) {
                  isSharp = true;
                  break;
                }
              }
            }
          }
          if (isSharp) {
            for (let corner = start; corner < end; corner++) mask[facesOfCorners[table.edgeCorners[corner]]] = 1;
          }
        }
        return mask;
      }
      case 'problem':
        return selectByProblem(mesh, node, 'faces');
      case 'similar': {
        if (keys.length !== 1 || !node.similar || typeof node.similar !== 'object' || Array.isArray(node.similar)) {
          throw ruleError('"similar" needs { from, by, threshold? }.');
        }
        const extra = Object.keys(node.similar).filter(key => key !== 'from' && key !== 'by' && key !== 'threshold');
        if (extra.length) throw ruleError(`unknown fields ${extra.join(', ')} in a similar rule.`);
        const { from, by, threshold } = node.similar;
        if (!SIMILAR_METRICS.includes(by)) throw ruleError(`similar.by must be one of ${SIMILAR_METRICS.join(', ')}.`);
        const seeds = evaluate(from, depth + 1);
        const seedIndices = [];
        for (let face = 0; face < mesh.faceCount; face++) {
          if (seeds[face]) seedIndices.push(face);
        }
        if (seedIndices.length === 0) return mask;
        if (by === 'normal') {
          const degrees = threshold ?? 10;
          if (!Number.isFinite(degrees) || degrees < 0 || degrees > 180) throw ruleError('similar threshold for normal is degrees from 0 to 180.');
          const minCos = Math.cos(degrees * Math.PI / 180) - 1e-6;
          const faceNormal = normals();
          for (let face = 0; face < mesh.faceCount; face++) {
            const nx = faceNormal[face * 3];
            const ny = faceNormal[face * 3 + 1];
            const nz = faceNormal[face * 3 + 2];
            for (const seed of seedIndices) {
              if (nx * faceNormal[seed * 3] + ny * faceNormal[seed * 3 + 1] + nz * faceNormal[seed * 3 + 2] >= minCos) {
                mask[face] = 1;
                break;
              }
            }
          }
        } else if (by === 'area') {
          const ratio = threshold ?? 0.1;
          if (!Number.isFinite(ratio) || ratio < 0 || ratio > 10) throw ruleError('similar threshold for area must be from 0 to 10.');
          const areas = faceAreas(mesh);
          for (let face = 0; face < mesh.faceCount; face++) {
            for (const seed of seedIndices) {
              if (Math.abs(areas[face] - areas[seed]) / Math.max(areas[seed], 1e-9) <= ratio + 1e-9) {
                mask[face] = 1;
                break;
              }
            }
          }
        } else if (by === 'sides') {
          const seedSides = new Set(seedIndices.map(seed => mesh.faceOffsets[seed + 1] - mesh.faceOffsets[seed]));
          for (let face = 0; face < mesh.faceCount; face++) {
            if (seedSides.has(mesh.faceOffsets[face + 1] - mesh.faceOffsets[face])) mask[face] = 1;
          }
        } else {
          const tagKeys = meshTags(mesh).map(tag => TAG_PREFIX + tag);
          const signature = face => tagKeys.filter(key => mesh.attributes.face[key]?.data[face]).join('\0');
          const seedTags = new Set(seedIndices.map(signature));
          for (let face = 0; face < mesh.faceCount; face++) {
            if (seedTags.has(signature(face))) mask[face] = 1;
          }
        }
        return mask;
      }
    }
    return requirePatternRules(node, FACE_PATTERN_KEYS).face(mesh, kind, node, FACE_LEAF_KEYS.includes(kind) ? null : evaluate(node[kind], depth + 1), { adjacency: adjacency(), centroids: centroids() }, report);
  }

  return evaluate(rule, 0);
}

export function countSelected(mask) {
  let count = 0;
  for (let index = 0; index < mask.length; index++) count += mask[index];
  return count;
}

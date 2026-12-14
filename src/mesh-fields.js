import { hashCell, seededRandom } from './seeded-random.js';
import { TAG_PREFIX, meshTags, vertexGroupWeights } from './mesh-data.js';
import { isValidAttributeName, readNamedAttribute } from './mesh-named-attributes.js';
import { MAX_FIELD_NODES, MAX_FIELD_DEPTH, MAX_FIELD_ELEMENTS, MAX_FIELD_WORK, FIELD_ATTRIBUTES } from './mesh-operations.js';
import { faceCentroids, faceNormals, vertexNormals } from './mesh-normals.js';
import {
  COMPONENTS, compileNode, createOperators, describeKey, describeKind, isBoundedNumber, isPlainObject, nameFailingElement, requireScalar, scalarValue, vectorValue,
} from './expression.js';

export { seededRandom };

// Bounded field expressions: the field context of the one expression language in expression.js. It computes one value
// per mesh element (a number, or a vector of three numbers) from attributes, noise and math. Agents may be following instructions injected into their input,
// so an expression is data and never code: it is read by walking plain objects against a fixed table of operators,
// compiled once into closures over typed arrays, and checked against its limits before anything is evaluated.
// No string is ever executed or used as a property name: operators come from a Map, and the only other strings
// allowed are the attribute names listed below and tag names, which are matched against existing tags.
//
//   { "mul": [{ "attr": "position", "component": "y" }, 0.5] }
//   { "noise": { "scale": 3, "seed": 7 } }
//   { "gt": [{ "dot": [{ "attr": "normal" }, [0, 1, 0]] }, 0.9] }
//
// A number is a constant, true and false are 1 and 0, and an array of three numbers is a constant vector.
// Scalar operators accept vectors and work on each component, with a scalar spread to all three.

const MAX_NOISE_OCTAVES = 4;
const MAX_NOISE_SCALE = 1000;
const MAX_SEED = 0x7fffffff;
const TAG_NAME_PATTERN = /^[A-Za-z0-9][A-Za-z0-9._-]{0,47}$/;
const KIND_NAMES = Object.freeze({ scalar: 'number', vector: 'vector' });

function evaluateAt(evaluate, index) {
  try {
    return evaluate(index);
  } catch (error) {
    throw nameFailingElement(error, index);
  }
}

function fieldError(message) {
  return new TypeError(`Field expression: ${message}`);
}

// ---------------------------------------------------------------------------------------------------------------
// Hashing and noise. Integer hashing keeps results identical on every platform.

function fade(fraction) {
  return fraction * fraction * fraction * (fraction * (fraction * 6 - 15) + 10);
}

function interpolate(start, end, fraction) {
  return start + (end - start) * fraction;
}

/** Smooth value noise in 0 to 1. */
export function valueNoise(x, y, z, seed) {
  const cellX = Math.floor(x);
  const cellY = Math.floor(y);
  const cellZ = Math.floor(z);
  const fractionX = fade(x - cellX);
  const fractionY = fade(y - cellY);
  const fractionZ = fade(z - cellZ);
  const corner = (offsetX, offsetY, offsetZ) => hashCell(cellX + offsetX, cellY + offsetY, cellZ + offsetZ, seed);
  const nearY0 = interpolate(interpolate(corner(0, 0, 0), corner(1, 0, 0), fractionX), interpolate(corner(0, 1, 0), corner(1, 1, 0), fractionX), fractionY);
  const nearY1 = interpolate(interpolate(corner(0, 0, 1), corner(1, 0, 1), fractionX), interpolate(corner(0, 1, 1), corner(1, 1, 1), fractionX), fractionY);
  return interpolate(nearY0, nearY1, fractionZ);
}

// What one octave of value noise (0 to 1) adds to the sum: fbm keeps it, billow folds it around the middle into rounded
// hills, ridged turns that fold upside down and squares it into sharp crests (the same kinds as the material graph noise).
const OCTAVE_SIGNALS = {
  fbm: value => value,
  billow: value => Math.abs(value * 2 - 1),
  ridged: value => (1 - Math.abs(value * 2 - 1)) ** 2,
};
const NOISE_KINDS = Object.keys(OCTAVE_SIGNALS);
const LACUNARITY_RANGE = [1, 4];
const GAIN_RANGE = [0, 1];

function fractalNoise(x, y, z, seed, octaves, { kind = 'fbm', lacunarity = 2, gain = 0.5 } = {}) {
  const signal = OCTAVE_SIGNALS[kind];
  let total = 0;
  let amplitude = 1;
  let amplitudeSum = 0;
  let frequency = 1;
  for (let octave = 0; octave < octaves; octave++) {
    total += signal(valueNoise(x * frequency, y * frequency, z * frequency, seed + octave)) * amplitude;
    amplitudeSum += amplitude;
    amplitude *= gain;
    frequency *= lacunarity;
  }
  return total / amplitudeSum;
}

// ---------------------------------------------------------------------------------------------------------------
// Field operators: the math operators come from expression.js, lifted to vectors. What is here is the part only
// fields have: vectors, comparisons and logic that need numbers, and the safe edge cases that keep a value finite.
// ---------------------------------------------------------------------------------------------------------------
// Vector operators, the part of the language only fields have. The scalar operators come from expression.js.

function requireVector(value, label) {
  if (value.kind !== 'vector') throw fieldError(`${label} needs a vector.`);
  return value.parts;
}

function finiteOrZero(number) {
  return Number.isFinite(number) ? number : 0;
}

function dotValues([left, right]) {
  const [leftX, leftY, leftZ] = requireVector(left, 'dot');
  const [rightX, rightY, rightZ] = requireVector(right, 'dot');
  return scalarValue(index => leftX(index) * rightX(index) + leftY(index) * rightY(index) + leftZ(index) * rightZ(index));
}

function crossValues([left, right]) {
  const [leftX, leftY, leftZ] = requireVector(left, 'cross');
  const [rightX, rightY, rightZ] = requireVector(right, 'cross');
  return vectorValue(
    index => leftY(index) * rightZ(index) - leftZ(index) * rightY(index),
    index => leftZ(index) * rightX(index) - leftX(index) * rightZ(index),
    index => leftX(index) * rightY(index) - leftY(index) * rightX(index),
  );
}

function lengthValue([operand]) {
  const [partX, partY, partZ] = requireVector(operand, 'length');
  return scalarValue(index => Math.hypot(partX(index), partY(index), partZ(index)));
}

function distanceValues([left, right]) {
  const [leftX, leftY, leftZ] = requireVector(left, 'distance');
  const [rightX, rightY, rightZ] = requireVector(right, 'distance');
  return scalarValue(index => Math.hypot(leftX(index) - rightX(index), leftY(index) - rightY(index), leftZ(index) - rightZ(index)));
}

function normalizeValue([operand]) {
  const [partX, partY, partZ] = requireVector(operand, 'normalize');
  const lengthAt = index => Math.hypot(partX(index), partY(index), partZ(index));
  const scaled = part => index => {
    const length = lengthAt(index);
    return length === 0 ? 0 : part(index) / length;
  };
  return vectorValue(scaled(partX), scaled(partY), scaled(partZ));
}

function buildVector([partX, partY, partZ]) {
  return vectorValue(
    requireScalar(partX, 'vec'),
    requireScalar(partY, 'vec'),
    requireScalar(partZ, 'vec'),
  );
}

function selectComponent(componentIndex) {
  return ([operand]) => scalarValue(requireVector(operand, 'a component read')[componentIndex]);
}

const vectorOperator = (min, max, build) => ({ min, max, build });

// Operators live in a Map so that input keys such as "__proto__" or "constructor" are plain unknown names.
const OPERATORS = createOperators();
OPERATORS.set('vec', vectorOperator(3, 3, buildVector));
OPERATORS.set('dot', vectorOperator(2, 2, dotValues));
OPERATORS.set('cross', vectorOperator(2, 2, crossValues));
OPERATORS.set('distance', vectorOperator(2, 2, distanceValues));
OPERATORS.set('length', vectorOperator(1, 1, lengthValue));
OPERATORS.set('normalize', vectorOperator(1, 1, normalizeValue));
OPERATORS.set('x', vectorOperator(1, 1, selectComponent(0)));
OPERATORS.set('y', vectorOperator(1, 1, selectComponent(1)));
OPERATORS.set('z', vectorOperator(1, 1, selectComponent(2)));
// Operators that other modules add (field-rotation.js registers itself), so a bundle that never uses one does not carry its code.
export function registerFieldOperator(name, operator) {
  OPERATORS.set(name, operator);
  FIELD_OPERATORS.push(name);
}

export { MAX_FIELD_NODES, MAX_FIELD_DEPTH, MAX_FIELD_ELEMENTS, MAX_FIELD_WORK };
const SOURCE_KEYS = ['attr', 'noise', 'random', 'nearest', 'raycast'];

// Inputs that other modules supply (the surface inputs register themselves), so a bundle that never reads one does not carry its code.
const FIELD_SOURCES = new Map();

export function registerFieldSource(name, compile) {
  FIELD_SOURCES.set(name, compile);
  if (SOURCE_KEYS.includes(name)) return;
  SOURCE_KEYS.push(name);
  FIELD_OPERATORS.push(name);
}
// Every operator and input name; registerFieldOperator adds the late ones.
export const FIELD_OPERATORS = [...OPERATORS.keys(), ...SOURCE_KEYS];

// ---------------------------------------------------------------------------------------------------------------
// Compiling an expression against an element context: { count, positions(), normals(), tag(name) }.

function integerInRange(value, minimum, maximum, label) {
  if (!Number.isInteger(value) || value < minimum || value > maximum) throw fieldError(`${label} must be an integer from ${minimum} to ${maximum}.`);
  return value;
}

function onlyKeys(node, allowed, label) {
  for (const key of Object.keys(node)) {
    if (!allowed.includes(key)) throw fieldError(`${label} does not take ${describeKey(key)}; fields: ${allowed.join(', ')}.`);
  }
}

function compileNamedAttribute(node, context) {
  if (!isValidAttributeName(node.name)) throw fieldError('attribute needs the name of a stored attribute (1 to 48 letters, digits, dots, dashes or underscores) and a "type" of number or vector.');
  const type = node.type ?? 'number';
  if (type !== 'number' && type !== 'vector') throw fieldError('attribute type must be number or vector.');
  if (type === 'number' && node.component !== undefined) throw fieldError('a number attribute takes no component; use "type": "vector" to read x, y or z.');
  const values = context.attribute(node.name, type === 'vector' ? 3 : 1, node.domain);
  if (type === 'number') return scalarValue(index => values[index]);
  if (node.component === undefined) return vectorValue(index => values[index * 3], index => values[index * 3 + 1], index => values[index * 3 + 2]);
  if (typeof node.component !== 'string' || !Object.hasOwn(COMPONENTS, node.component)) throw fieldError('component must be x, y or z.');
  const offset = COMPONENTS[node.component];
  return scalarValue(index => values[index * 3 + offset]);
}

function compileAttribute(node, context) {
  onlyKeys(node, ['attr', 'component', 'name', 'type', 'domain'], 'attr');
  if (typeof node.attr !== 'string' || !FIELD_ATTRIBUTES.includes(node.attr)) throw fieldError(`attr must be one of ${FIELD_ATTRIBUTES.join(', ')}.`);
  if (node.attr === 'index') {
    if (node.component !== undefined || node.name !== undefined) throw fieldError('index takes no component or name.');
    return scalarValue(index => index);
  }
  if (node.attr === 'attribute') return compileNamedAttribute(node, context);
  if (node.type !== undefined) throw fieldError(`${node.attr} takes no type.`);
  if (node.attr === 'group') {
    if (typeof node.name !== 'string' || !TAG_NAME_PATTERN.test(node.name) || node.component !== undefined) {
      throw fieldError('group needs the name of a vertex group.');
    }
    const weights = context.group(node.name);
    return scalarValue(index => weights[index]);
  }
  if (node.attr === 'tag') {
    if (typeof node.name !== 'string' || !TAG_NAME_PATTERN.test(node.name) || node.component !== undefined) {
      throw fieldError('tag needs a name of 1 to 48 letters, digits, dots, dashes or underscores.');
    }
    const values = context.tag(node.name);
    return scalarValue(index => values[index]);
  }
  if (node.name !== undefined) throw fieldError(`${node.attr} takes no name.`);
  const data = node.attr === 'position' ? context.positions() : context.normals();
  if (node.component === undefined) {
    return vectorValue(index => data[index * 3], index => data[index * 3 + 1], index => data[index * 3 + 2]);
  }
  if (typeof node.component !== 'string' || !Object.hasOwn(COMPONENTS, node.component)) throw fieldError('component must be x, y or z.');
  const offset = COMPONENTS[node.component];
  return scalarValue(index => data[index * 3 + offset]);
}

function compileNoise(node, state, depth) {
  const settings = node.noise;
  if (!isPlainObject(settings)) throw fieldError('noise takes { scale, seed, octaves, kind, lacunarity, gain, at }.');
  onlyKeys(settings, ['scale', 'seed', 'octaves', 'kind', 'lacunarity', 'gain', 'at'], 'noise');
  const scale = settings.scale ?? 1;
  if (typeof scale !== 'number' || !(scale > 0) || scale > MAX_NOISE_SCALE) throw fieldError(`noise scale must be above 0 and at most ${MAX_NOISE_SCALE}.`);
  const seed = integerInRange(settings.seed ?? 0, 0, MAX_SEED, 'noise seed');
  const octaves = integerInRange(settings.octaves ?? 1, 1, MAX_NOISE_OCTAVES, 'noise octaves');
  const kind = settings.kind ?? 'fbm';
  if (!NOISE_KINDS.includes(kind)) throw fieldError(`noise kind must be one of ${NOISE_KINDS.join(', ')}.`);
  const lacunarity = settings.lacunarity ?? 2;
  if (!isBoundedNumber(lacunarity) || lacunarity < LACUNARITY_RANGE[0] || lacunarity > LACUNARITY_RANGE[1]) throw fieldError(`noise lacunarity must be a number from ${LACUNARITY_RANGE.join(' to ')}.`);
  const gain = settings.gain ?? 0.5;
  if (!isBoundedNumber(gain) || gain < GAIN_RANGE[0] || gain > GAIN_RANGE[1]) throw fieldError(`noise gain must be a number from ${GAIN_RANGE.join(' to ')}.`);
  const at = settings.at === undefined ? compileAttribute({ attr: 'position' }, state.context) : compileNode(settings.at, state, depth + 1);
  const [partX, partY, partZ] = requireVector(at, 'noise "at"');
  const shape = { kind, lacunarity, gain };
  return scalarValue(index => fractalNoise(partX(index) * scale, partY(index) * scale, partZ(index) * scale, seed, octaves, shape));
}

function compileRandom(node) {
  const settings = node.random;
  if (!isPlainObject(settings)) throw fieldError('random takes { seed }.');
  onlyKeys(settings, ['seed'], 'random');
  const seed = integerInRange(settings.seed ?? 0, 0, MAX_SEED, 'random seed');
  return scalarValue(index => seededRandom(index, 0, seed));
}

function compileVectorLiteral(node) {
  if (node.length !== 3 || !node.every(isBoundedNumber)) {
    throw fieldError('a vector literal is three finite numbers; build one from expressions with "vec".');
  }
  const [literalX, literalY, literalZ] = node;
  return vectorValue(() => literalX, () => literalY, () => literalZ);
}

// Inputs only a field has: a vector literal, an attribute, noise and random. Anything else is an operator.
function compileInput(node, state, depth) {
  if (Array.isArray(node)) return compileVectorLiteral(node);
  if (!isPlainObject(node)) return undefined;
  if (Object.hasOwn(node, 'attr')) return compileAttribute(node, state.context);
  const keys = Object.keys(node);
  if (keys.length !== 1) return undefined;
  if (keys[0] === 'noise') return compileNoise(node, state, depth);
  if (keys[0] === 'random') return compileRandom(node);
  const positionInput = () => compileAttribute({ attr: 'position' }, state.context);
  const compileSource = FIELD_SOURCES.get(keys[0]);
  if (compileSource) return compileSource(node, state, depth, positionInput);
  return undefined;
}

const FIELD_DIALECT = Object.freeze({
  name: 'field',
  accepts: 'a number, a boolean, a vector of three numbers, an attribute, noise, voronoi, random, nearest, raycast or an operator object',
  maxNodes: MAX_FIELD_NODES,
  maxDepth: MAX_FIELD_DEPTH,
  operators: OPERATORS,
  sourceNames: SOURCE_KEYS,
  reject: fieldError,
  compileInput,
});

/**
 * Compile an expression against a context. The context is { count, positions(), normals(), tag(name) }, or null to
 * only validate. Limits on nodes, depth and elements are enforced here, before any element is evaluated.
 * Returns { kind, nodeCount, evaluate(index), parts }.
 */
export function compileField(expression, context = null) {
  const state = { dialect: FIELD_DIALECT, nodeCount: 0, context: context ?? VALIDATION_CONTEXT };
  const compiled = compileNode(expression, state, 0);
  if (!KIND_NAMES[compiled.kind]) throw fieldError(`the result is ${describeKind(compiled)}, which is only a step inside an expression; end with a number or a vector (apply, translationOf, eulerOf, scaleOf, item, listSum).`);
  if (context) {
    if (context.count > MAX_FIELD_ELEMENTS) throw new RangeError(`Field expression: ${context.count} elements is over the limit of ${MAX_FIELD_ELEMENTS}.`);
    if (context.count * state.nodeCount > MAX_FIELD_WORK) throw new RangeError(`Field expression: ${state.nodeCount} nodes over ${context.count} elements is over the work limit of ${MAX_FIELD_WORK}.`);
  }
  return { ...compiled, nodeCount: state.nodeCount };
}

/** Check an expression without a mesh and say whether it is a number or a vector. Throws a TypeError naming the problem. */
export function validateField(expression, { kind } = {}) {
  const compiled = compileField(expression);
  if (kind && compiled.kind !== kind) throw fieldError(`expected a ${KIND_NAMES[kind]} expression, got a ${KIND_NAMES[compiled.kind]}.`);
  return compiled.kind;
}

const EMPTY = new Float64Array(0);
const VALIDATION_CONTEXT = Object.freeze({ count: 0, positions: () => EMPTY, normals: () => EMPTY, tag: () => EMPTY, group: () => EMPTY, attribute: () => EMPTY, loadSurface: null, validationOnly: true });

function finiteValues(source, count, width) {
  const values = new Float64Array(count * width);
  for (let index = 0; index < values.length; index++) values[index] = finiteOrZero(source[index]);
  return values;
}

// ---------------------------------------------------------------------------------------------------------------
// Contexts: the elements an expression runs over.

// Domains other modules supply (field-domains.js registers edge and corner), so a bundle that never uses one does not carry its code.
const DOMAIN_CONTEXTS = new Map();

export function registerFieldDomain(name, build) {
  DOMAIN_CONTEXTS.set(name, build);
}

/** A mesh domain: "point" (one element per vertex) or "face" (one per face), plus the registered "edge" and "corner". Face values average from points and back. */
export function meshFieldContext(mesh, domain, loadSurface) {
  if (DOMAIN_CONTEXTS.has(domain)) return DOMAIN_CONTEXTS.get(domain)(mesh, loadSurface);
  if (domain !== 'point' && domain !== 'face') throw fieldError('domain must be one of point, face, edge, corner.');
  const isPoint = domain === 'point';
  const cache = {};
  return {
    mesh,
    domain,
    count: isPoint ? mesh.vertexCount : mesh.faceCount,
    positions: () => (cache.positions ??= isPoint ? mesh.positions : faceCentroids(mesh)),
    normals: () => (cache.normals ??= isPoint ? vertexNormals(mesh) : faceNormals(mesh).normals),
    loadSurface,
    group: name => {
      const weights = vertexGroupWeights(mesh, name);
      return isPoint ? weights : faceGroupAverage(mesh, weights);
    },
    attribute: (name, width, sourceDomain) => readNamedAttribute(mesh, name, width, isPoint, sourceDomain),
    tag: name => {
      const attribute = mesh.attributes.face[TAG_PREFIX + name];
      if (!attribute) throw new RangeError(`Unknown tag ${name}. Known tags: ${meshTags(mesh).join(', ') || 'none'}.`);
      return isPoint ? pointTagAverage(mesh, attribute.data) : attribute.data;
    },
  };
}

function faceGroupAverage(mesh, pointWeights) {
  const averages = new Float64Array(mesh.faceCount);
  for (let face = 0; face < mesh.faceCount; face++) {
    const start = mesh.faceOffsets[face];
    const end = mesh.faceOffsets[face + 1];
    let sum = 0;
    for (let corner = start; corner < end; corner++) sum += pointWeights[mesh.cornerVertices[corner]];
    averages[face] = sum / (end - start);
  }
  return averages;
}

function pointTagAverage(mesh, faceValues) {
  const sums = new Float64Array(mesh.vertexCount);
  const counts = new Uint32Array(mesh.vertexCount);
  for (let face = 0; face < mesh.faceCount; face++) {
    for (let corner = mesh.faceOffsets[face]; corner < mesh.faceOffsets[face + 1]; corner++) {
      const vertex = mesh.cornerVertices[corner];
      sums[vertex] += faceValues[face];
      counts[vertex]++;
    }
  }
  for (let vertex = 0; vertex < mesh.vertexCount; vertex++) sums[vertex] = counts[vertex] ? sums[vertex] / counts[vertex] : 0;
  return sums;
}

/** A free point set (instance candidates): positions and optional normals, flat arrays of three numbers per point. */
export function pointSetContext(positions, normals, loadSurface) {
  return {
    count: positions.length / 3,
    positions: () => positions,
    normals: () => normals,
    loadSurface,
    group: name => {
      throw new RangeError(`Unknown vertex group ${name}. Point sets carry no groups.`);
    },
    attribute: name => {
      throw new RangeError(`Unknown attribute ${name}. Point sets carry no attributes.`);
    },
    tag: name => {
      throw new RangeError(`Unknown tag ${name}. Point sets carry no tags.`);
    },
  };
}

/**
 * Evaluate an expression over a context. Returns Float64Array: one number per element for a number expression,
 * three per element (x, y, z interleaved) for a vector expression. Non-finite results become 0.
 */
export function evaluateField(expression, context, { kind } = {}) {
  const compiled = compileField(expression, context);
  if (kind && compiled.kind !== kind) throw fieldError(`expected a ${KIND_NAMES[kind]} expression, got a ${KIND_NAMES[compiled.kind]}.`);
  const count = context.count;
  if (compiled.kind === 'scalar') {
    const values = new Float64Array(count);
    for (let index = 0; index < count; index++) values[index] = evaluateAt(compiled.evaluate, index);
    return { kind: compiled.kind, values: finiteValues(values, count, 1), nodeCount: compiled.nodeCount };
  }
  const [partX, partY, partZ] = compiled.parts;
  const values = new Float64Array(count * 3);
  for (let index = 0; index < count; index++) {
    values[index * 3] = evaluateAt(partX, index);
    values[index * 3 + 1] = evaluateAt(partY, index);
    values[index * 3 + 2] = evaluateAt(partZ, index);
  }
  return { kind: compiled.kind, values: finiteValues(values, count, 3), nodeCount: compiled.nodeCount };
}

/** Faces for which a number expression is nonzero, as a Uint8Array mask (the "field" selection rule). */
export function fieldFaceMask(mesh, expression) {
  const { values } = evaluateField(expression, meshFieldContext(mesh, 'face'), { kind: 'scalar' });
  const mask = new Uint8Array(mesh.faceCount);
  for (let face = 0; face < mesh.faceCount; face++) mask[face] = values[face] !== 0 ? 1 : 0;
  return mask;
}

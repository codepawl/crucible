import { denseArray } from './motion-validation.js';

// One bounded expression language. An expression is JSON data, never code: it is read by walking plain objects against
// a fixed table of operators held in a Map, compiled once into closures and checked against its limits before
// anything runs. No string is executed or used as a property name.
//
// The operators are the same everywhere, and so are their results: `div`, `mod` and `pow` give 0 instead of a
// non-finite number, `sqrt` of a negative is 0, `if` takes its second operand when the condition is not 0, and
// `smoothstep` with equal edges is a step. An operator's operands are an array, `{"add": [1, 2]}`; an operator with one
// operand may also write it bare, `{"neg": x}`.
//
// What differs is the context an expression runs in, and so the inputs it may read:
//   - field (`src/mesh-fields.js`): per mesh element. Attributes, noise, random, vectors and vector operators.
//   - motion (`src/motion-expression.js`): per sampled time. `time` and reads of node values.
// A context rejects the other's inputs with a message that says so.
//
// A compiled value is { kind: 'scalar', evaluate(argument) } or { kind: 'vector', parts: [evaluateX, evaluateY,
// evaluateZ] }. The argument is an element index or a motion context. Only fields make vectors, and only fields make
// the two other kinds: { kind: 'matrix', cells: 16 evaluators, row major } (`src/field-matrix.js`) and
// { kind: 'list', itemKind, items: compiled values } (`src/field-list.js`). Operators that take numbers and vectors
// reject those two here, with a message that names the operator and the operator to use instead.
//
// A dialect is { name, accepts, maxNodes, maxDepth, operators, sourceNames, reject(message, state), compileInput(node,
// state, depth) }. `accepts` completes "use ...", `operators` is a Map, `reject` returns the Error to throw, and
// `compileInput` returns a compiled value for an input of its own context or undefined. `state` holds `dialect` and
// `nodeCount` plus anything the dialect needs while compiling.

export const MAX_LITERAL = 1e6;
export const MAX_OPERANDS = 8;
export const COMPONENTS = Object.freeze({ x: 0, y: 1, z: 2 });
const MAX_REPORTED_KEY_LENGTH = 24;
const VECTOR_OPERATOR_NAMES = Object.freeze(['vec', 'dot', 'cross', 'distance', 'length', 'normalize', 'x', 'y', 'z']);
const FIELD_INPUT_NAMES = new Set([...VECTOR_OPERATOR_NAMES, 'attr', 'noise', 'random']);
const OPERAND_WORDS = new Map([[1, 'one operand'], [2, 'two operands'], [3, 'three operands']]);

export const scalarValue = evaluate => ({ kind: 'scalar', evaluate });
export const constantScalar = number => scalarValue(() => number);
export const vectorValue = (partX, partY, partZ) => ({ kind: 'vector', parts: [partX, partY, partZ] });

const KIND_PHRASES = Object.freeze({ scalar: 'a number', vector: 'a vector', matrix: 'a matrix', list: 'a list' });
const KIND_REMEDIES = Object.freeze({ matrix: 'use matmul or apply', list: 'use item, listSum, listMin or listMax' });

/** "a number", "a vector", "a matrix" or "a list". */
export function describeKind(value) {
  return KIND_PHRASES[value.kind] ?? `a ${value.kind}`;
}

const isNumberOrVector = value => value.kind === 'scalar' || value.kind === 'vector';

function rejectedKindMessage(value) {
  return `not ${describeKind(value)}; ${KIND_REMEDIES[value.kind] ?? 'use a number or a vector'}`;
}

export function partsOf(value) {
  if (value.kind === 'vector') return value.parts;
  if (value.kind !== 'scalar') throw new TypeError(`Field expression: needs a number or a vector, ${rejectedKindMessage(value)}.`);
  return [value.evaluate, value.evaluate, value.evaluate];
}

export function isBoundedNumber(value) {
  return typeof value === 'number' && Number.isFinite(value) && Math.abs(value) <= MAX_LITERAL;
}

export function isPlainObject(value) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false;
  const prototype = Object.getPrototypeOf(value);
  return prototype === Object.prototype || prototype === null;
}

export function describeKey(key) {
  const clipped = key.length > MAX_REPORTED_KEY_LENGTH ? `${key.slice(0, MAX_REPORTED_KEY_LENGTH)}...` : key;
  return JSON.stringify(clipped);
}

// ---------------------------------------------------------------------------------------------------------------
// Operators.

// Fixed-arity calls, not a spread: fields run this once per mesh element.
function applyAcross(compute, evaluators) {
  const [first, second, third] = evaluators;
  if (evaluators.length > 3) return argument => compute(...evaluators.map(evaluate => evaluate(argument)));
  if (evaluators.length === 1) return argument => compute(first(argument));
  if (evaluators.length === 2) return argument => compute(first(argument), second(argument));
  return argument => compute(first(argument), second(argument), third(argument));
}

/**
 * Build an operator from a pure function of numbers. Where an operand is a vector, the function runs on each component
 * and a number is spread to all three. Operators that take MAX_OPERANDS operands fold left to right: add, mul, min, max.
 */
export function liftOperator(min, max, compute) {
  const lifted = operands => {
    if (operands.every(operand => operand.kind === 'scalar')) {
      return scalarValue(applyAcross(compute, operands.map(operand => operand.evaluate)));
    }
    const vectorPart = axis => applyAcross(compute, operands.map(operand => partsOf(operand)[axis]));
    return vectorValue(vectorPart(0), vectorPart(1), vectorPart(2));
  };
  const build = max < MAX_OPERANDS ? lifted : operands => operands.slice(1).reduce((total, next) => lifted([total, next]), operands[0]);
  return { min, max, build, takesNumbers: true };
}

export function requireScalar(value, label) {
  if (value.kind !== 'scalar') throw new TypeError(`${label} needs a number, not ${describeKind(value)}.`);
  return value.evaluate;
}

function compareOperator(compute) {
  const build = ([left, right]) => {
    const leftEvaluate = requireScalar(left, 'a comparison');
    const rightEvaluate = requireScalar(right, 'a comparison');
    return scalarValue(argument => (compute(leftEvaluate(argument), rightEvaluate(argument)) ? 1 : 0));
  };
  return { min: 2, max: 2, build, takesNumbers: true };
}

function logicOperator(isAnd) {
  const build = operands => {
    const evaluators = operands.map(operand => requireScalar(operand, 'a logic operator'));
    return scalarValue(argument => {
      for (const evaluate of evaluators) {
        const isTrue = evaluate(argument) !== 0;
        if (isAnd && !isTrue) return 0;
        if (!isAnd && isTrue) return 1;
      }
      return isAnd ? 1 : 0;
    });
  };
  return { min: 2, max: MAX_OPERANDS, build, takesNumbers: true };
}

function notOperator() {
  const build = ([operand]) => {
    const evaluate = requireScalar(operand, 'not');
    return scalarValue(argument => (evaluate(argument) === 0 ? 1 : 0));
  };
  return { min: 1, max: 1, build, takesNumbers: true };
}

function ifOperator() {
  const build = ([condition, whenTrue, whenFalse]) => {
    const test = requireScalar(condition, 'if');
    const [trueX, trueY, trueZ] = partsOf(whenTrue);
    const [falseX, falseY, falseZ] = partsOf(whenFalse);
    if (whenTrue.kind === 'scalar' && whenFalse.kind === 'scalar') {
      return scalarValue(argument => (test(argument) !== 0 ? trueX(argument) : falseX(argument)));
    }
    return vectorValue(
      argument => (test(argument) !== 0 ? trueX(argument) : falseX(argument)),
      argument => (test(argument) !== 0 ? trueY(argument) : falseY(argument)),
      argument => (test(argument) !== 0 ? trueZ(argument) : falseZ(argument)),
    );
  };
  return { min: 3, max: 3, build, takesNumbers: true };
}

function finiteOrZero(number) {
  return Number.isFinite(number) ? number : 0;
}

function smoothstep(edgeStart, edgeEnd, input) {
  if (edgeStart === edgeEnd) return input < edgeStart ? 0 : 1;
  const fraction = Math.min(1, Math.max(0, (input - edgeStart) / (edgeEnd - edgeStart)));
  return fraction * fraction * (3 - 2 * fraction);
}

// A value outside an operator's domain is refused when it is evaluated. `detail` names the operator, the value and the
// allowed range; a field loop adds the element it failed on.
export class FieldDomainError extends RangeError {
  constructor(detail) {
    super(`Field expression: ${detail}.`);
    this.name = 'FieldDomainError';
    this.detail = detail;
  }
}

/** Give a domain error the first failing element; any other error passes through unchanged. */
export function nameFailingElement(error, index) {
  if (!(error instanceof FieldDomainError)) return error;
  return new FieldDomainError(`${error.detail} at element ${index}`);
}

function arcOperator(name, compute) {
  return liftOperator(1, 1, input => {
    if (!(input >= -1 && input <= 1)) throw new FieldDomainError(`${name} of ${input} is outside the allowed range -1 to 1`);
    return compute(input);
  });
}

function logarithm(input, base = Math.E) {
  if (!(input > 0)) throw new FieldDomainError(`log of ${input} is outside the allowed range, above 0`);
  if (!(base > 0) || base === 1) throw new FieldDomainError(`log base ${base} is outside the allowed range, above 0 and not 1`);
  return base === Math.E ? Math.log(input) : Math.log(input) / Math.log(base);
}

function snap(input, step) {
  if (!(step > 0)) throw new FieldDomainError(`snap step ${step} is outside the allowed range, above 0`);
  return Math.round(input / step) * step + 0;
}

function wrap(input, low, high) {
  if (!(high > low)) throw new FieldDomainError(`wrap max ${high} is outside the allowed range, above min ${low}`);
  const wrapped = input - (high - low) * Math.floor((input - low) / (high - low));
  return wrapped >= high ? low : wrapped;
}

function pingpong(input, length) {
  if (!(length > 0)) throw new FieldDomainError(`pingpong length ${length} is outside the allowed range, above 0`);
  return length - Math.abs(wrap(input, 0, 2 * length) - length);
}

function mapRange(input, fromLow, fromHigh, toLow, toHigh, shouldClamp = 0) {
  if (fromLow === fromHigh) throw new FieldDomainError(`mapRange from-range ${fromLow} to ${fromHigh} is empty, so the value ${input} has no position in it`);
  const fraction = (input - fromLow) / (fromHigh - fromLow);
  const used = shouldClamp !== 0 ? Math.min(1, Math.max(0, fraction)) : fraction;
  return toLow + (toHigh - toLow) * used;
}

/** A new Map of the operators every context has; a dialect adds its own to it. */
export function createOperators() {
  return new Map([
    ['add', liftOperator(2, MAX_OPERANDS, (left, right) => left + right)],
    ['mul', liftOperator(2, MAX_OPERANDS, (left, right) => left * right)],
    ['min', liftOperator(2, MAX_OPERANDS, Math.min)],
    ['max', liftOperator(2, MAX_OPERANDS, Math.max)],
    ['sub', liftOperator(2, 2, (left, right) => left - right)],
    ['div', liftOperator(2, 2, (left, right) => (right === 0 ? 0 : finiteOrZero(left / right)))],
    ['mod', liftOperator(2, 2, (left, right) => (right === 0 ? 0 : finiteOrZero(left - right * Math.floor(left / right))))],
    ['pow', liftOperator(2, 2, (base, exponent) => finiteOrZero(Math.pow(base, exponent)))],
    ['atan2', liftOperator(2, 2, Math.atan2)],
    ['clamp', liftOperator(3, 3, (input, low, high) => Math.min(high, Math.max(low, input)))],
    ['mix', liftOperator(3, 3, (start, end, fraction) => start + (end - start) * fraction)],
    ['smoothstep', liftOperator(3, 3, smoothstep)],
    ['neg', liftOperator(1, 1, number => -number)],
    ['abs', liftOperator(1, 1, Math.abs)],
    ['sqrt', liftOperator(1, 1, number => (number < 0 ? 0 : Math.sqrt(number)))],
    ['sin', liftOperator(1, 1, Math.sin)],
    ['cos', liftOperator(1, 1, Math.cos)],
    ['tan', liftOperator(1, 1, number => finiteOrZero(Math.tan(number)))],
    ['asin', arcOperator('asin', Math.asin)],
    ['acos', arcOperator('acos', Math.acos)],
    ['atan', liftOperator(1, 1, Math.atan)],
    ['exp', liftOperator(1, 1, number => finiteOrZero(Math.exp(number)))],
    ['log', liftOperator(1, 2, logarithm)],
    ['snap', liftOperator(2, 2, snap)],
    ['wrap', liftOperator(3, 3, wrap)],
    ['pingpong', liftOperator(2, 2, pingpong)],
    ['mapRange', liftOperator(5, 6, mapRange)],
    ['floor', liftOperator(1, 1, Math.floor)],
    ['ceil', liftOperator(1, 1, Math.ceil)],
    ['round', liftOperator(1, 1, Math.round)],
    ['fract', liftOperator(1, 1, number => number - Math.floor(number))],
    ['sign', liftOperator(1, 1, Math.sign)],
    ['saturate', liftOperator(1, 1, number => Math.min(1, Math.max(0, number)))],
    ['lt', compareOperator((left, right) => left < right)],
    ['lte', compareOperator((left, right) => left <= right)],
    ['gt', compareOperator((left, right) => left > right)],
    ['gte', compareOperator((left, right) => left >= right)],
    ['eq', compareOperator((left, right) => left === right)],
    ['and', logicOperator(true)],
    ['or', logicOperator(false)],
    ['not', notOperator()],
    ['if', ifOperator()],
  ]);
}

// ---------------------------------------------------------------------------------------------------------------
// The walk.

function describeOperandCount({ min, max }) {
  return min === max ? OPERAND_WORDS.get(min) : `${min} to ${max} operands`;
}

function compileOperator(name, operand, state, depth) {
  const { dialect } = state;
  const operator = dialect.operators.get(name);
  if (!operator) {
    const names = [...dialect.operators.keys(), ...dialect.sourceNames];
    throw dialect.reject(`unknown operator ${describeKey(name)}. Use one of ${names.join(', ')}.`, state);
  }
  const isBare = operator.max === 1 && !(Array.isArray(operand) && operand.length === 1);
  const operands = isBare ? [operand] : operand;
  const arityMessage = `${name} takes ${describeOperandCount(operator)}.`;
  if (!Array.isArray(operands)) throw dialect.reject(arityMessage, state);
  denseArray(operands, Math.max(MAX_OPERANDS, operator.max), `${name} operands`);
  if (operands.length < operator.min || operands.length > operator.max) throw dialect.reject(arityMessage, state);
  const values = operands.map(child => compileNode(child, state, depth + 1));
  const rejected = operator.takesNumbers ? values.find(value => !isNumberOrVector(value)) : undefined;
  if (rejected) throw dialect.reject(`${name} takes numbers and vectors, ${rejectedKindMessage(rejected)}.`, state);
  return operator.build(values);
}

// The context an input belongs to, when it is not an operator.
function contextOfInput(node) {
  if (node === 'time' || (isPlainObject(node) && Object.hasOwn(node, 'node'))) return 'motion';
  if (Array.isArray(node) || (isPlainObject(node) && (Object.hasOwn(node, 'attr') || FIELD_INPUT_NAMES.has(Object.keys(node)[0])))) return 'field';
  return null;
}

/** Compile one node. Counts it, checks the limits and literals, then reads an input or an operator. */
export function compileNode(node, state, depth) {
  const { dialect } = state;
  state.nodeCount += 1;
  if (state.nodeCount > dialect.maxNodes) throw dialect.reject(`more than ${dialect.maxNodes} nodes.`, state);
  if (depth > dialect.maxDepth) throw dialect.reject(`nests deeper than ${dialect.maxDepth} levels.`, state);
  if (typeof node === 'number') {
    if (!isBoundedNumber(node)) throw dialect.reject(`a number must be finite and within ${MAX_LITERAL}.`, state);
    return constantScalar(node);
  }
  if (typeof node === 'boolean') return constantScalar(node ? 1 : 0);
  const input = dialect.compileInput(node, state, depth);
  if (input) return input;
  const foreignContext = contextOfInput(node);
  if (foreignContext && foreignContext !== dialect.name) {
    throw dialect.reject(`this is a ${foreignContext} input and a ${dialect.name} expression cannot use it. A ${dialect.name} expression takes ${dialect.accepts}.`, state);
  }
  if (!isPlainObject(node)) throw dialect.reject(`use ${dialect.accepts}.`, state);
  const keys = Object.keys(node);
  if (keys.length !== 1) throw dialect.reject(`an operator object has exactly one key, such as {"add": [1, 2]}; got ${keys.length}.`, state);
  return compileOperator(keys[0], node[keys[0]], state, depth);
}

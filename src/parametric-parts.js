// Reusable parametric parts (#3885). A part is plain JSON: a few named parameters and a list of recipe nodes whose
// values may be a reference or a small arithmetic expression written as data. Nothing is ever evaluated as code.
// Library only, loaded by loadParametricParts() in mesh.js. Same inputs give the same bytes and no input is changed.

export const PART_FORMAT = 'crucible.part';
export const MAX_PARAMETERS = 32;
export const MAX_PART_NODES = 128;
export const MAX_PART_GEOMETRIES = 64;
export const MAX_OUTPUT_GEOMETRIES = 256;
export const MAX_OUTPUT_NODES = 512;
export const MAX_REPEAT = 64;
export const MAX_NESTING_DEPTH = 4;
export const MAX_EXPRESSION_DEPTH = 12;
const MAX_VALUE_DEPTH = 40;
const MAX_VALUE_COUNT = 20_000;
const MAX_CHOICES = 32;
const MAX_STRING_LENGTH = 256;
const NAME_PATTERN = /^[A-Za-z][A-Za-z0-9_]{0,31}$/;
const ID_PATTERN = /^[A-Za-z0-9_-]{1,64}$/;
const PREFIX_PATTERN = /^[A-Za-z0-9_.-]{0,48}$/;
const RESERVED_NAMES = new Set(['__proto__', 'prototype', 'constructor']);
const TYPES = ['number', 'integer', 'boolean', 'choice', 'vector'];
const NODE_DIRECTIVES = ['include', 'repeat', 'part', 'values'];
const OP_ARITY = { add: [2, 8], sub: [2, 2], mul: [2, 8], div: [2, 2], min: [2, 8], max: [2, 8], neg: [1, 1], at: [2, 2], select: [2, 3] };
export const PART_OPS = Object.keys(OP_ARITY);

function partError(message) {
  return new RangeError(`parametric part: ${message}`);
}

function isPlainObject(value) {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) return false;
  const prototype = Object.getPrototypeOf(value);
  return prototype === Object.prototype || prototype === null;
}

function ownKeys(value) {
  return Object.keys(value).sort();
}

function sameKeys(value, expected) {
  const keys = ownKeys(value);
  return keys.length === expected.length && keys.every((key, index) => key === [...expected].sort()[index]);
}

function isReference(value) {
  return isPlainObject(value) && sameKeys(value, ['param']);
}

function isIndexReference(value) {
  return isPlainObject(value) && sameKeys(value, ['index']);
}

function isOperation(value) {
  return isPlainObject(value) && sameKeys(value, ['op', 'args']);
}

function isExpression(value) {
  return isReference(value) || isIndexReference(value) || isOperation(value);
}

function checkName(name, what) {
  if (typeof name === 'string' && RESERVED_NAMES.has(name)) throw partError(`${what} "${name}" is reserved. Pick another name.`);
  if (typeof name !== 'string' || !NAME_PATTERN.test(name)) throw partError(`${what} must be a name of 1 to 32 letters, digits or underscores that starts with a letter, got ${JSON.stringify(name)}.`);
}

function cloneJson(value, where, budget, depth = 0) {
  if (depth > MAX_VALUE_DEPTH) throw partError(`${where} nests deeper than ${MAX_VALUE_DEPTH} levels. Flatten it.`);
  budget.count += 1;
  if (budget.count > MAX_VALUE_COUNT) throw partError(`the part holds more than ${MAX_VALUE_COUNT} values. Split it into smaller parts that place each other.`);
  if (value === null || typeof value === 'boolean') return value;
  if (typeof value === 'number') {
    if (!Number.isFinite(value)) throw partError(`${where} is ${value}. Pass a finite number.`);
    return value;
  }
  if (typeof value === 'string') {
    if (value.length > MAX_STRING_LENGTH) throw partError(`${where} is a string of ${value.length} characters. Use at most ${MAX_STRING_LENGTH}.`);
    return value;
  }
  if (Array.isArray(value)) return value.map((item, index) => cloneJson(item, `${where}[${index}]`, budget, depth + 1));
  if (!isPlainObject(value)) throw partError(`${where} is not plain JSON. Use numbers, strings, booleans, arrays and plain objects only.`);
  const copy = {};
  for (const key of ownKeys(value)) {
    if (RESERVED_NAMES.has(key)) throw partError(`${where} has the reserved key "${key}". Rename it.`);
    copy[key] = cloneJson(value[key], `${where}.${key}`, budget, depth + 1);
  }
  return copy;
}

function readNumber(where, value, { minimum = -1e9, maximum = 1e9, integer = false }) {
  const valid = typeof value === 'number' && Number.isFinite(value) && (!integer || Number.isInteger(value));
  if (!valid || value < minimum || value > maximum) {
    throw partError(`${where} must be ${integer ? 'a whole number' : 'a number'} from ${minimum} to ${maximum}, got ${JSON.stringify(value)}.`);
  }
  return value;
}

function normalizeParameter(raw, index) {
  const where = `parameters[${index}]`;
  if (!isPlainObject(raw)) throw partError(`${where} must be an object such as { "name": "length", "type": "number", "default": 1 }.`);
  const allowed = ['name', 'type', 'default', 'min', 'max', 'choices', 'label'];
  const unknown = Object.keys(raw).filter(key => !allowed.includes(key));
  if (unknown.length) throw partError(`${where} has unknown field ${unknown.join(', ')}. Use ${allowed.join(', ')}.`);
  checkName(raw.name, `${where}.name`);
  if (!TYPES.includes(raw.type)) throw partError(`parameter "${raw.name}" has type ${JSON.stringify(raw.type)}. Use one of ${TYPES.join(', ')}.`);
  const parameter = { name: raw.name, type: raw.type };
  if (raw.label !== undefined) {
    if (typeof raw.label !== 'string' || raw.label.length > 64) throw partError(`parameter "${raw.name}" label must be a string of at most 64 characters.`);
    parameter.label = raw.label;
  }
  const bounded = raw.type === 'number' || raw.type === 'integer' || raw.type === 'vector';
  if (!bounded && (raw.min !== undefined || raw.max !== undefined)) throw partError(`parameter "${raw.name}" is a ${raw.type}, so it takes no min or max.`);
  if (raw.type !== 'choice' && raw.choices !== undefined) throw partError(`parameter "${raw.name}" is a ${raw.type}, so it takes no choices. Only a choice does.`);
  if (bounded) {
    const range = { integer: raw.type === 'integer' };
    parameter.min = raw.min === undefined ? -1e9 : readNumber(`parameter "${raw.name}" min`, raw.min, range);
    parameter.max = raw.max === undefined ? 1e9 : readNumber(`parameter "${raw.name}" max`, raw.max, range);
    if (parameter.min > parameter.max) throw partError(`parameter "${raw.name}" has min ${parameter.min} above max ${parameter.max}.`);
  }
  if (raw.type === 'choice') {
    const choices = raw.choices;
    const valid = Array.isArray(choices) && choices.length >= 1 && choices.length <= MAX_CHOICES
      && choices.every(choice => typeof choice === 'string' && choice.length >= 1 && choice.length <= 64) && new Set(choices).size === choices.length;
    if (!valid) throw partError(`parameter "${raw.name}" needs choices: 1 to ${MAX_CHOICES} different strings of up to 64 characters.`);
    parameter.choices = [...choices];
  }
  parameter.default = checkValue(parameter, raw.default, 'default');
  return parameter;
}

function checkValue(parameter, value, what) {
  const label = `parameter "${parameter.name}" ${what}`;
  const range = `from ${parameter.min} to ${parameter.max}`;
  if (parameter.type === 'boolean') {
    if (typeof value !== 'boolean') throw partError(`${label} must be true or false, got ${JSON.stringify(value)}.`);
    return value;
  }
  if (parameter.type === 'choice') {
    if (!parameter.choices.includes(value)) throw partError(`${label} must be one of ${parameter.choices.join(', ')}, got ${JSON.stringify(value)}.`);
    return value;
  }
  if (parameter.type === 'vector') {
    const valid = Array.isArray(value) && value.length >= 2 && value.length <= 4 && value.every(item => typeof item === 'number' && Number.isFinite(item) && item >= parameter.min && item <= parameter.max);
    if (!valid) throw partError(`${label} must be 2 to 4 numbers, each ${range}, got ${JSON.stringify(value)}.`);
    if (parameter.default && value.length !== parameter.default.length) throw partError(`${label} must have ${parameter.default.length} numbers, got ${value.length}.`);
    return [...value];
  }
  const valid = typeof value === 'number' && Number.isFinite(value) && (parameter.type !== 'integer' || Number.isInteger(value)) && value >= parameter.min && value <= parameter.max;
  if (!valid) throw partError(`${label} must be ${parameter.type === 'integer' ? 'a whole number' : 'a number'} ${range}, got ${JSON.stringify(value)}.`);
  return value;
}

function checkExpression(expression, context, depth, where) {
  if (depth > MAX_EXPRESSION_DEPTH) throw partError(`${where} nests expressions deeper than ${MAX_EXPRESSION_DEPTH} levels. Split it.`);
  if (isReference(expression)) {
    const name = expression.param;
    if (typeof name !== 'string' || !context.parameters.has(name)) {
      throw partError(`${where} refers to unknown parameter ${JSON.stringify(name)}. Declared: ${[...context.parameters.keys()].join(', ') || 'none'}.`);
    }
    return;
  }
  if (isIndexReference(expression)) {
    if (!context.repeatName || expression.index !== context.repeatName) {
      throw partError(`${where} reads index ${JSON.stringify(expression.index)} outside a repeat that names it. Add "repeat": { "count": ..., "as": ${JSON.stringify(expression.index)} } to the node.`);
    }
    return;
  }
  const { op, args } = expression;
  if (!Object.hasOwn(OP_ARITY, op)) throw partError(`${where} uses op ${JSON.stringify(op)}. Use one of ${PART_OPS.join(', ')}.`);
  const [least, most] = OP_ARITY[op];
  if (!Array.isArray(args) || args.length < least || args.length > most) throw partError(`${where} op "${op}" takes ${least === most ? least : `${least} to ${most}`} args, got ${Array.isArray(args) ? args.length : JSON.stringify(args)}.`);
  if (op === 'select' && args.length === 2 && !(isPlainObject(args[1]) && !isExpression(args[1]))) {
    throw partError(`${where} op "select" with two args needs cases such as { "oak": 1, "steel": 2 } as its second arg. For a boolean pass [condition, whenTrue, whenFalse].`);
  }
  args.forEach((arg, index) => {
    const argWhere = `${where}.args[${index}]`;
    if (op === 'select' && index === 1 && isPlainObject(arg) && !isExpression(arg)) {
      checkSelectCases(arg, args[0], context, depth, argWhere);
    } else {
      checkValueTree(arg, context, depth + 1, argWhere);
    }
  });
}

function checkSelectCases(cases, subject, context, depth, where) {
  const keys = ownKeys(cases);
  if (keys.length === 0) throw partError(`${where} lists no cases. Map each choice to a result.`);
  if (isReference(subject) && context.parameters.get(subject.param)?.type === 'choice') {
    const { choices } = context.parameters.get(subject.param);
    const unknown = keys.filter(key => !choices.includes(key));
    if (unknown.length) throw partError(`${where} has case ${unknown.join(', ')} that is not a choice of "${subject.param}". Choices: ${choices.join(', ')}.`);
  }
  for (const key of keys) checkValueTree(cases[key], context, depth + 1, `${where}.${key}`);
}

function checkValueTree(value, context, depth, where) {
  if (isExpression(value)) return checkExpression(value, context, depth, where);
  if (Array.isArray(value)) return value.forEach((item, index) => checkValueTree(item, context, depth + 1, `${where}[${index}]`));
  if (isPlainObject(value)) for (const key of ownKeys(value)) checkValueTree(value[key], context, depth + 1, `${where}.${key}`);
}

function normalizeGeometries(rawGeometries, parameters) {
  if (!Array.isArray(rawGeometries) || rawGeometries.length === 0 || rawGeometries.length > MAX_PART_GEOMETRIES) {
    throw partError(`geometries must be a list of 1 to ${MAX_PART_GEOMETRIES} geometry records, got ${Array.isArray(rawGeometries) ? rawGeometries.length : typeof rawGeometries}. Leave it out when the part uses only scene geometries.`);
  }
  const ids = new Set();
  const budget = { count: 0 };
  return rawGeometries.map((raw, index) => {
    if (!isPlainObject(raw) || typeof raw.id !== 'string' || !ID_PATTERN.test(raw.id)) {
      throw partError(`geometries[${index}] needs a literal id of 1 to 64 letters, digits, "_" or "-", got ${JSON.stringify(raw?.id)}.`);
    }
    const where = `geometries[${index}] "${raw.id}"`;
    if (ids.has(raw.id)) throw partError(`${where} repeats an id. Geometry ids must be unique inside a part.`);
    ids.add(raw.id);
    if (typeof raw.type !== 'string') throw partError(`${where}.type must be a literal geometry type such as "box" or "extrude", got ${JSON.stringify(raw.type)}.`);
    const geometry = cloneJson(raw, where, budget);
    for (const key of ownKeys(geometry)) {
      if (key !== 'id') checkValueTree(geometry[key], { parameters, repeatName: null }, 0, `${where}.${key}`);
    }
    return geometry;
  });
}

function normalizeNodes(rawNodes, parameters) {
  if (!Array.isArray(rawNodes) || rawNodes.length === 0 || rawNodes.length > MAX_PART_NODES) {
    throw partError(`nodes must be a list of 1 to ${MAX_PART_NODES} recipe nodes, got ${Array.isArray(rawNodes) ? rawNodes.length : typeof rawNodes}.`);
  }
  const ids = new Set();
  rawNodes.forEach((node, index) => {
    if (!isPlainObject(node) || typeof node.id !== 'string' || !ID_PATTERN.test(node.id)) {
      throw partError(`nodes[${index}] needs a literal id of 1 to 64 letters, digits, "_" or "-", got ${JSON.stringify(node?.id)}.`);
    }
    if (ids.has(node.id)) throw partError(`nodes[${index}] repeats id "${node.id}". Ids must be unique inside a part.`);
    ids.add(node.id);
  });
  rawNodes.forEach((node, index) => {
    if (node.repeat === undefined) return;
    for (const other of ids) {
      const rest = other.slice(node.id.length + 1);
      if (other.startsWith(`${node.id}-`) && /^\d+$/.test(rest)) {
        throw partError(`nodes[${index}] "${node.id}" repeats and makes "${other}", which is also the literal id of another node. Rename "${other}" so it does not end in "${node.id}-<number>".`);
      }
    }
  });
  const budget = { count: 0 };
  const nodes = rawNodes.map((node, index) => cloneJson(node, `nodes[${index}]`, budget));
  nodes.forEach((node, index) => {
    const where = `nodes[${index}]`;
    const repeatName = checkRepeat(node, where);
    const context = { parameters, repeatName };
    if (node.parent !== undefined && (typeof node.parent !== 'string' || !ids.has(node.parent) || node.parent === node.id)) {
      throw partError(`${where}.parent must be the literal id of another node of this part, got ${JSON.stringify(node.parent)}. Declared: ${[...ids].join(', ')}.`);
    }
    if (node.part !== undefined && (typeof node.part !== 'string' || !NAME_PATTERN.test(node.part))) throw partError(`${where}.part must be the name of a part, got ${JSON.stringify(node.part)}.`);
    if (node.values !== undefined && node.part === undefined) throw partError(`${where} has values but no part. Name the part to place, or remove values.`);
    for (const key of ownKeys(node)) {
      if (key === 'repeat') continue;
      if (key === 'id' || key === 'parent' || key === 'part') continue;
      checkValueTree(node[key], context, 0, `${where}.${key}`);
    }
    if (node.repeat) checkValueTree(node.repeat.count, { parameters, repeatName: null }, 0, `${where}.repeat.count`);
  });
  const repeated = new Set(nodes.filter(node => node.repeat).map(node => node.id));
  nodes.forEach((node, index) => {
    if (repeated.has(node.parent)) throw partError(`nodes[${index}].parent "${node.parent}" repeats. Parent a node that does not.`);
  });
  return nodes;
}

function checkRepeat(node, where) {
  if (node.repeat === undefined) return null;
  const repeat = node.repeat;
  if (!isPlainObject(repeat) || !sameKeys(repeat, ['count', 'as']) || typeof repeat.as !== 'string' || !NAME_PATTERN.test(repeat.as)) {
    throw partError(`${where}.repeat must be { "count": <number or expression>, "as": "<index name>" }.`);
  }
  if (node.part !== undefined) throw partError(`${where} repeats a placed part. Repeat plain nodes, or place the part several times with separate nodes.`);
  return repeat.as;
}

/**
 * Check and copy a part definition. `parameters` lists up to 32 `{ name, type, default, min, max, choices }`; `nodes` are
 * recipe nodes whose values may be `{ param }`, `{ index }` or `{ op, args }`. With `{ library }` (an object of name to
 * definition) a nested `part` node is checked to exist and not to loop. Returns plain JSON.
 */
export function definePart(definition, { library } = {}) {
  if (!isPlainObject(definition)) throw partError('pass an object such as { name, parameters, nodes }.');
  const unknown = Object.keys(definition).filter(key => !['format', 'schemaVersion', 'name', 'parameters', 'geometries', 'nodes'].includes(key));
  if (unknown.length) throw partError(`unknown field ${unknown.join(', ')}. Use name, parameters and nodes.`);
  if (definition.format !== undefined && definition.format !== PART_FORMAT) throw partError(`format must be "${PART_FORMAT}", got ${JSON.stringify(definition.format)}.`);
  checkName(definition.name, 'name');
  const rawParameters = definition.parameters ?? [];
  if (!Array.isArray(rawParameters) || rawParameters.length > MAX_PARAMETERS) throw partError(`parameters must be a list of at most ${MAX_PARAMETERS}, got ${Array.isArray(rawParameters) ? rawParameters.length : typeof rawParameters}.`);
  const parameters = rawParameters.map(normalizeParameter);
  const byName = new Map();
  for (const parameter of parameters) {
    if (byName.has(parameter.name)) throw partError(`parameter "${parameter.name}" is declared twice. Names must be unique.`);
    byName.set(parameter.name, parameter);
  }
  const part = { format: PART_FORMAT, schemaVersion: 1, name: definition.name, parameters, nodes: normalizeNodes(definition.nodes, byName) };
  if (definition.geometries !== undefined) part.geometries = normalizeGeometries(definition.geometries, byName);
  if (library) checkNesting(part, library, [part.name]);
  return part;
}

function nestingMessage(chain) {
  return `parts nest ${chain.length - 1} levels deep (${chain.join(' > ')}). A part may place parts down to ${MAX_NESTING_DEPTH} levels below it, so a chain is at most ${MAX_NESTING_DEPTH + 1} parts. Flatten it.`;
}

function checkNesting(part, library, stack) {
  if (stack.length > MAX_NESTING_DEPTH + 1) throw partError(nestingMessage(stack));
  for (const node of part.nodes) {
    if (node.part === undefined) continue;
    if (stack.includes(node.part)) throw partError(`part "${node.part}" places itself (${[...stack, node.part].join(' > ')}). Break the loop.`);
    const child = Object.hasOwn(library, node.part) ? library[node.part] : undefined;
    if (!child) throw partError(`node "${node.id}" places part "${node.part}" that is not in the library. Library: ${Object.keys(library).join(', ') || 'empty'}.`);
    checkNesting(definePart(child), library, [...stack, node.part]);
  }
}

/** The parameters with defaults and ranges, as a form an agent or a panel can show. */
export function describePart(definition) {
  const part = definePart(definition);
  return {
    name: part.name,
    parameters: part.parameters.map(parameter => {
      const field = { name: parameter.name, label: parameter.label ?? parameter.name, type: parameter.type, default: parameter.default };
      if (parameter.min !== undefined) {
        field.min = parameter.min;
        field.max = parameter.max;
      }
      if (parameter.type === 'integer') field.step = 1;
      if (parameter.choices) field.choices = [...parameter.choices];
      return field;
    }),
  };
}

function readValues(part, values) {
  if (!isPlainObject(values)) throw partError(`values for "${part.name}" must be an object of parameter values, got ${JSON.stringify(values)}.`);
  const known = new Map(part.parameters.map(parameter => [parameter.name, parameter]));
  const unknown = Object.keys(values).filter(key => !known.has(key));
  if (unknown.length) throw partError(`"${part.name}" has no parameter ${unknown.join(', ')}. Parameters: ${[...known.keys()].join(', ') || 'none'}.`);
  const resolved = {};
  for (const parameter of part.parameters) {
    resolved[parameter.name] = Object.hasOwn(values, parameter.name) ? checkValue(parameter, values[parameter.name], 'value') : parameter.default;
  }
  return resolved;
}

function number(value, where) {
  if (typeof value !== 'number') throw partError(`${where} needs a number but got ${JSON.stringify(value)}. Use select to turn a choice or boolean into a number.`);
  return value;
}

function evaluate(expression, scope, where) {
  if (isReference(expression)) return Array.isArray(scope.values[expression.param]) ? [...scope.values[expression.param]] : scope.values[expression.param];
  if (isIndexReference(expression)) return scope.index;
  if (Array.isArray(expression)) return expression.map((item, index) => evaluate(item, scope, `${where}[${index}]`));
  if (!isOperation(expression)) {
    if (!isPlainObject(expression)) return expression;
    const copy = {};
    for (const key of ownKeys(expression)) copy[key] = evaluate(expression[key], scope, `${where}.${key}`);
    return copy;
  }
  const { op, args } = expression;
  if (op === 'select') return evaluateSelect(args, scope, where);
  const operands = args.map((arg, index) => evaluate(arg, scope, `${where}.args[${index}]`));
  if (op === 'at') {
    const [vector, position] = operands;
    if (!Array.isArray(vector) || !Number.isInteger(position) || position < 0 || position >= vector.length) throw partError(`${where} op "at" needs a vector and a whole index inside it, got ${JSON.stringify(operands)}.`);
    return vector[position];
  }
  const numbers = operands.map(operand => number(operand, `${where} op "${op}"`));
  return finite(applyOperation(op, numbers, where), where);
}

function applyOperation(op, numbers, where) {
  if (op === 'add') return numbers.reduce((sum, item) => sum + item);
  if (op === 'mul') return numbers.reduce((product, item) => product * item);
  if (op === 'min') return Math.min(...numbers);
  if (op === 'max') return Math.max(...numbers);
  if (op === 'neg') return -numbers[0];
  if (op === 'sub') return numbers[0] - numbers[1];
  if (numbers[1] === 0) throw partError(`${where} divides by zero. Keep the divisor parameter above 0 with a min.`);
  return numbers[0] / numbers[1];
}

function finite(value, where) {
  if (!Number.isFinite(value)) throw partError(`${where} gave ${value}. Use smaller values.`);
  return Object.is(value, -0) ? 0 : value;
}

function evaluateSelect(args, scope, where) {
  const subject = evaluate(args[0], scope, `${where}.args[0]`);
  const second = args[1];
  if (isPlainObject(second) && !isExpression(second)) {
    if (typeof subject !== 'string') throw partError(`${where} select with cases needs a choice, got ${JSON.stringify(subject)}.`);
    if (Object.hasOwn(second, subject)) return evaluate(second[subject], scope, `${where}.${subject}`);
    if (args.length === 3) return evaluate(args[2], scope, `${where}.args[2]`);
    throw partError(`${where} has no case for ${JSON.stringify(subject)}. Cases: ${ownKeys(second).join(', ')}.`);
  }
  const condition = typeof subject === 'boolean' ? subject : number(subject, `${where} op "select"`) !== 0;
  if (condition) return evaluate(second, scope, `${where}.args[1]`);
  return evaluate(args[2], scope, `${where}.args[2]`);
}

function joinId(prefix, id) {
  return prefix ? `${prefix}.${id}` : id;
}

function repeatCount(node, scope, where) {
  const count = evaluate(node.repeat.count, scope, `${where}.repeat.count`);
  if (!Number.isInteger(count) || count < 0 || count > MAX_REPEAT) throw partError(`${where}.repeat.count gave ${JSON.stringify(count)}. Use a whole number from 0 to ${MAX_REPEAT}.`);
  return count;
}

function claimId(claimed, id, source, kind) {
  if (claimed.has(id)) throw partError(`${kind} id "${id}" is made twice: by ${claimed.get(id)} and by ${source}. Rename one of them, or give the placements different idPrefix values.`);
  claimed.set(id, source);
}

function rewriteReferences(resolved, node, refs, where) {
  if (node.parent !== undefined) resolved.parent = joinId(refs.prefix, node.parent);
  if (!Array.isArray(resolved.relations)) return;
  resolved.relations = resolved.relations.map((relation, index) => {
    if (!isPlainObject(relation) || typeof relation.to !== 'string') return relation;
    if (refs.repeating.has(relation.to)) throw partError(`${where}.relations[${index}].to names "${relation.to}", which repeats. Point at a node that does not repeat.`);
    return refs.ids.has(relation.to) ? { ...relation, to: joinId(refs.prefix, relation.to) } : relation;
  });
}

function emitGeometries(part, values, prefix, context) {
  const localIds = new Map();
  for (const geometry of part.geometries ?? []) {
    const where = `${part.name}.geometries "${geometry.id}"`;
    const resolved = {};
    for (const key of ownKeys(geometry)) {
      if (key !== 'id') resolved[key] = evaluate(geometry[key], { values, index: undefined }, `${where}.${key}`);
    }
    const content = JSON.stringify(resolved);
    let id = context.pending.get(content) ?? context.registry.get(content);
    if (id === undefined) {
      id = joinId(prefix, geometry.id);
      claimId(context.geometryIds, id, `${where}`, 'geometry');
      context.pending.set(content, id);
      context.geometries.push({ id, ...resolved });
      if (context.geometries.length > MAX_OUTPUT_GEOMETRIES) throw partError(`"${context.stack[0]}" makes more than ${MAX_OUTPUT_GEOMETRIES} geometries. Place fewer different values, or share a registry.`);
    }
    localIds.set(geometry.id, id);
  }
  return localIds;
}

function emitNodes(part, values, prefix, context, stack, output) {
  const scope = { values, index: undefined };
  const localGeometries = emitGeometries(part, values, prefix, { ...context, stack });
  const refs = { prefix, ids: new Set(part.nodes.map(node => node.id)), repeating: new Set(part.nodes.filter(node => node.repeat).map(node => node.id)) };
  part.nodes.forEach((node, nodeIndex) => {
    const where = `${part.name}.nodes[${nodeIndex}]`;
    const include = node.include === undefined ? true : evaluate(node.include, scope, `${where}.include`);
    if (typeof include !== 'boolean') throw partError(`${where} "${node.id}" include must resolve to true or false, got ${JSON.stringify(include)}. Use a boolean parameter, or select with true and false.`);
    if (!include) return;
    const count = node.repeat ? repeatCount(node, scope, where) : 1;
    for (let index = 0; index < count; index++) {
      const local = node.repeat ? { values, index } : scope;
      const id = joinId(prefix, node.repeat ? `${node.id}-${index}` : node.id);
      claimId(context.nodeIds, id, `${where} "${node.id}"${node.repeat ? ` (repeat ${index})` : ''}`, 'node');
      if (node.part !== undefined) emitPlacedPart(node, local, id, refs, context, stack, output, where);
      else emitPlainNode(node, local, id, refs, output, where, localGeometries);
      if (output.length > MAX_OUTPUT_NODES) throw partError(`"${stack[0]}" makes more than ${MAX_OUTPUT_NODES} nodes. Lower a count or place fewer parts.`);
    }
  });
}

function stripDirectives(node, scope, where) {
  const resolved = {};
  for (const key of ownKeys(node)) {
    if (['id', 'parent', 'part', 'values', 'include', 'repeat'].includes(key)) continue;
    resolved[key] = evaluate(node[key], scope, `${where}.${key}`);
  }
  return resolved;
}

function emitPlainNode(node, scope, id, refs, output, where, localGeometries) {
  const resolved = { id, ...stripDirectives(node, scope, where) };
  if (typeof resolved.geometry === 'string' && localGeometries.has(resolved.geometry)) resolved.geometry = localGeometries.get(resolved.geometry);
  rewriteReferences(resolved, node, refs, where);
  output.push(resolved);
}

function emitPlacedPart(node, scope, id, refs, context, stack, output, where) {
  const { library } = context;
  const child = library && Object.hasOwn(library, node.part) ? definePart(library[node.part]) : null;
  if (!child) throw partError(`${where} places part "${node.part}" that is not in the library. Pass { library } to instantiatePart.`);
  if (stack.includes(child.name)) throw partError(`part "${child.name}" places itself (${[...stack, child.name].join(' > ')}). Break the loop.`);
  if (stack.length > MAX_NESTING_DEPTH) throw partError(nestingMessage([...stack, child.name]));
  const childValues = readValues(child, evaluate(node.values ?? {}, scope, `${where}.values`));
  const group = { id, ...stripDirectives(node, scope, where) };
  rewriteReferences(group, node, refs, where);
  output.push(group);
  const start = output.length;
  emitNodes(child, childValues, id, context, [...stack, child.name], output);
  for (let index = start; index < output.length; index++) {
    if (output[index].parent === undefined) output[index].parent = id;
  }
}

function instantiate(definition, values, { idPrefix = '', library, registry } = {}) {
  const part = definePart(definition);
  if (typeof idPrefix !== 'string' || !PREFIX_PATTERN.test(idPrefix)) throw partError(`idPrefix must be at most 48 letters, digits, ".", "_" or "-", got ${JSON.stringify(idPrefix)}.`);
  if (library !== undefined && !isPlainObject(library)) throw partError('library must be an object of part name to definition.');
  if (registry !== undefined && !(registry instanceof Map)) throw partError('registry must be a Map, such as new Map().');
  const nodes = [];
  const context = { library, registry: registry ?? new Map(), pending: new Map(), geometries: [], nodeIds: new Map(), geometryIds: new Map() };
  emitNodes(part, readValues(part, values), idPrefix, context, [part.name], nodes);
  for (const [content, id] of context.pending) context.registry.set(content, id);
  return { geometries: context.geometries, nodes };
}

/**
 * Resolve a part into a fresh recipe node list. `values` maps parameter names to values (the defaults fill the rest and every
 * value is checked against its type and range). `idPrefix` is put in front of every id, so two placements never collide.
 * `library` names the parts that a `part` node places. The definition is never changed. A part that defines `geometries`
 * (itself or a nested one) is refused here: use instantiatePartWithGeometries, which returns them too.
 */
export function instantiatePart(definition, values = {}, options = {}) {
  const { geometries, nodes } = instantiate(definition, values, { ...options, registry: undefined });
  if (geometries.length > 0) throw partError(`"${definePart(definition).name}" defines geometries, so its nodes need them. Call instantiatePartWithGeometries, which returns { geometries, nodes }.`);
  return nodes;
}

/**
 * Like instantiatePart, and returns `{ geometries, nodes }`: the geometry records to add to the recipe, with ids after
 * `idPrefix`, and nodes whose `geometry` names a part geometry rewritten to the new id. Geometries with the same resolved
 * content share one record. Pass the same `registry` (a Map) to several calls and a record is returned only the first time
 * its content is needed, so 100 identical bolts make one geometry.
 */
export function instantiatePartWithGeometries(definition, values = {}, options = {}) {
  return instantiate(definition, values, options);
}

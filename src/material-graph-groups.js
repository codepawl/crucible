// Node groups for the material graph (#3717). A graph can declare `nodeGroups`: named, typed, reusable pieces of graph.
// Groups are expanded into the plain graph before the graph compiles, so the compile step, the cost count, the sharing of
// equal nodes and the baked pixels are the ones of the hand-expanded graph, and nothing downstream knows groups exist.
//
//   { "nodeGroups": { "rustMask": {
//       "inputs": { "scale": { "type": "number", "default": 6 } },
//       "outputs": { "mask": { "type": "number", "node": { "noise": { "scale": { "input": "scale" }, "seed": 3 } } } } } },
//     "roughness": { "group": { "name": "rustMask", "inputs": { "scale": 9 }, "output": "mask" } } }
//
// `{ "input": name }` reads a group input inside a group body. A group body can instance other groups.

export const NODE_GROUP_LIMITS = Object.freeze({ maxGroups: 16, maxDepth: 4, maxNodesPerGroup: 64, maxExpandedNodes: 1024 });

const SOCKET_TYPES = ['number', 'vector'];
const NAME_PATTERN = /^[A-Za-z][A-Za-z0-9_]{0,31}$/;
const GROUP_FIELDS = ['inputs', 'outputs'];
const INPUT_FIELDS = ['type', 'default'];
const OUTPUT_FIELDS = ['type', 'node'];
const INSTANCE_FIELDS = ['name', 'inputs', 'output'];
const GROUP_EXAMPLE = '{"nodeGroups":{"half":{"inputs":{"value":{"type":"number"}},"outputs":{"result":{"type":"number","node":{"mul":[{"input":"value"},0.5]}}}}},"roughness":{"group":{"name":"half","inputs":{"value":0.8},"output":"result"}}}';

function groupError(message) {
  return new TypeError(`Material graph: ${message}`);
}

function isPlainObject(value) {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value);
}

function quoted(text) {
  const shown = String(text);
  return JSON.stringify(shown.length > 24 ? `${shown.slice(0, 24)}...` : shown);
}

function listNames(names) {
  return names.length > 0 ? names.join(', ') : 'none';
}

function onlyFields(value, allowed, label) {
  for (const key of Object.keys(value)) {
    if (!allowed.includes(key)) throw groupError(`${label} has no field ${quoted(key)}. Use one of ${allowed.join(', ')}.`);
  }
}

function checkName(name, label) {
  if (!NAME_PATTERN.test(name)) throw groupError(`${label} ${quoted(name)} must start with a letter and use only letters, digits and underscores, up to 32 characters.`);
}

function checkType(type, label) {
  if (!SOCKET_TYPES.includes(type)) throw groupError(`${label} type must be one of ${SOCKET_TYPES.join(', ')}, got ${quoted(type)}.`);
}

function isGroupInstance(node) {
  return isPlainObject(node) && Object.keys(node).length === 1 && Object.hasOwn(node, 'group');
}

function isInputReference(node) {
  return isPlainObject(node) && Object.keys(node).length === 1 && Object.hasOwn(node, 'input');
}

function childrenOf(node) {
  return Array.isArray(node) ? node : Object.values(node);
}

function countNodes(node) {
  if (node === null || typeof node !== 'object') return 1;
  return 1 + childrenOf(node).reduce((total, child) => total + countNodes(child), 0);
}

function referencedGroupNames(node, names = new Set()) {
  if (node === null || typeof node !== 'object') return names;
  if (isGroupInstance(node) && isPlainObject(node.group) && typeof node.group.name === 'string') names.add(node.group.name);
  for (const child of childrenOf(node)) referencedGroupNames(child, names);
  return names;
}

function ownDefinition(definitions, name) {
  return Object.hasOwn(definitions, name) ? definitions[name] : undefined;
}

function soleOutputName(definition) {
  const names = definition ? Object.keys(definition.outputs) : [];
  return names.length === 1 ? names[0] : undefined;
}

function inputTypesOf(definition) {
  return definition ? Object.fromEntries(Object.entries(definition.inputs ?? {}).map(([name, input]) => [name, input.type])) : undefined;
}

// The kind a node gives when it can be told without compiling it: a literal, a `vec`, an input or a group output.
// Anything else (noise, math, layer) is checked by the compile step that reads it.
function knownKind(node, definitions, inputTypes) {
  if (typeof node === 'number') return 'number';
  if (Array.isArray(node)) return 'vector';
  if (!isPlainObject(node) || Object.keys(node).length !== 1) return undefined;
  if (Object.hasOwn(node, 'vec')) return 'vector';
  if (isInputReference(node)) return inputTypes?.[node.input];
  if (isGroupInstance(node) && isPlainObject(node.group)) {
    const definition = ownDefinition(definitions, node.group.name);
    const outputName = node.group.output ?? soleOutputName(definition);
    return definition && Object.hasOwn(definition.outputs, outputName) ? definition.outputs[outputName].type : undefined;
  }
  return undefined;
}

function checkSocketKind(node, expected, definitions, inputTypes, label) {
  const kind = knownKind(node, definitions, inputTypes);
  if (kind === undefined || kind === expected) return;
  const advice = expected === 'number' ? 'a number such as 0.5, or a node that gives one' : 'a vector such as [1, 0.5, 0], or a node that gives one';
  throw groupError(`${label} is a ${kind} but the socket is a ${expected}. Pass ${advice}.`);
}

function validateInputs(inputs, label) {
  if (!isPlainObject(inputs)) throw groupError(`${label} inputs must be an object of named inputs, such as {"scale":{"type":"number","default":6}}.`);
  for (const [inputName, input] of Object.entries(inputs)) {
    const inputLabel = `${label} input ${quoted(inputName)}`;
    checkName(inputName, `${label} input name`);
    if (!isPlainObject(input)) throw groupError(`${inputLabel} must be an object such as {"type":"number"}.`);
    onlyFields(input, INPUT_FIELDS, inputLabel);
    checkType(input.type, inputLabel);
    if (input.default !== undefined) checkSocketKind(input.default, input.type, {}, undefined, `${inputLabel} default`);
  }
}

function validateOutputs(outputs, label) {
  if (!isPlainObject(outputs) || Object.keys(outputs).length === 0) throw groupError(`${label} needs at least one output, such as {"result":{"type":"number","node":0.5}}.`);
  let nodeCount = 0;
  for (const [outputName, output] of Object.entries(outputs)) {
    const outputLabel = `${label} output ${quoted(outputName)}`;
    checkName(outputName, `${label} output name`);
    if (!isPlainObject(output) || output.node === undefined) throw groupError(`${outputLabel} must be an object with a type and a node, such as {"type":"number","node":0.5}.`);
    onlyFields(output, OUTPUT_FIELDS, outputLabel);
    checkType(output.type, outputLabel);
    nodeCount += countNodes(output.node);
  }
  if (nodeCount > NODE_GROUP_LIMITS.maxNodesPerGroup) throw groupError(`${label} holds ${nodeCount} nodes, over the limit of ${NODE_GROUP_LIMITS.maxNodesPerGroup} for one group. Split it into two groups and instance one inside the other.`);
}

function validateDefinition(name, definition) {
  const label = `nodeGroups ${quoted(name)}`;
  checkName(name, 'node group name');
  if (!isPlainObject(definition)) throw groupError(`${label} must be an object with inputs and outputs, such as ${GROUP_EXAMPLE}.`);
  onlyFields(definition, GROUP_FIELDS, label);
  validateInputs(definition.inputs ?? {}, label);
  validateOutputs(definition.outputs, label);
}

function checkNoCycles(definitions) {
  const finished = new Set();
  const visit = (name, path) => {
    if (path.includes(name)) {
      const chain = [...path.slice(path.indexOf(name)), name].join(' -> ');
      throw groupError(`node groups contain themselves (${chain}). A group cannot instance itself, directly or through another group: remove the instance of ${quoted(name)} from inside ${quoted(path[path.length - 1])}, or move the shared part into a third group.`);
    }
    if (finished.has(name)) return;
    for (const output of Object.values(ownDefinition(definitions, name).outputs)) {
      for (const referenced of referencedGroupNames(output.node)) {
        if (!Object.hasOwn(definitions, referenced)) throw groupError(`nodeGroups ${quoted(name)} uses unknown group ${quoted(referenced)}. Declared groups: ${listNames(Object.keys(definitions))}.`);
        visit(referenced, [...path, name]);
      }
    }
    finished.add(name);
  };
  for (const name of Object.keys(definitions)) visit(name, []);
}

function checkOutputKinds(definitions) {
  for (const [name, definition] of Object.entries(definitions)) {
    for (const [outputName, output] of Object.entries(definition.outputs)) {
      checkSocketKind(output.node, output.type, definitions, inputTypesOf(definition), `nodeGroups ${quoted(name)} output ${quoted(outputName)}`);
    }
  }
}

function validateDefinitions(definitions) {
  if (!isPlainObject(definitions)) throw groupError(`nodeGroups must be an object of named groups, such as ${GROUP_EXAMPLE}.`);
  const names = Object.keys(definitions);
  if (names.length > NODE_GROUP_LIMITS.maxGroups) throw groupError(`${names.length} node groups, over the limit of ${NODE_GROUP_LIMITS.maxGroups}. Merge groups or inline the small ones.`);
  for (const name of names) validateDefinition(name, definitions[name]);
  checkNoCycles(definitions);
  checkOutputKinds(definitions);
}

function readInstance(instance, definitions) {
  if (!isPlainObject(instance)) throw groupError('group must be an object with a name, such as {"group":{"name":"half","inputs":{"value":0.8},"output":"result"}}.');
  onlyFields(instance, INSTANCE_FIELDS, 'group');
  const declared = listNames(Object.keys(definitions));
  if (typeof instance.name !== 'string') throw groupError(`group needs a "name" string that names a declared group. Declared groups: ${declared}.`);
  if (!Object.hasOwn(definitions, instance.name)) throw groupError(`unknown group ${quoted(instance.name)}. Declared groups: ${declared}. Declare it under "nodeGroups" first.`);
  const definition = ownDefinition(definitions, instance.name);
  const outputNames = Object.keys(definition.outputs);
  const outputName = instance.output ?? soleOutputName(definition);
  if (outputName === undefined) throw groupError(`group ${quoted(instance.name)} has ${outputNames.length} outputs, so the instance needs "output": one of ${outputNames.join(', ')}.`);
  if (!Object.hasOwn(definition.outputs, outputName)) throw groupError(`group ${quoted(instance.name)} has no output ${quoted(outputName)}. Its outputs are ${outputNames.join(', ')}.`);
  return { definition, outputName };
}

function readGivenInputs(instance, definition) {
  const given = instance.inputs ?? {};
  if (!isPlainObject(given)) throw groupError(`group ${quoted(instance.name)} inputs must be an object of named values.`);
  const declared = Object.keys(definition.inputs ?? {});
  for (const key of Object.keys(given)) {
    if (!declared.includes(key)) throw groupError(`group ${quoted(instance.name)} has no input ${quoted(key)}. Its inputs are ${listNames(declared)}.`);
  }
  return given;
}

/**
 * Expand a graph's node groups into a plain graph with no `nodeGroups` key and no `group` or `input` nodes. A graph with
 * no `nodeGroups` is returned as it is. Throws a TypeError that says what to change when a group is unknown, wired wrong,
 * contains itself, nests deeper than NODE_GROUP_LIMITS.maxDepth or expands past NODE_GROUP_LIMITS.maxExpandedNodes.
 */
export function expandNodeGroups(graph) {
  if (!isPlainObject(graph) || !Object.hasOwn(graph, 'nodeGroups')) return graph;
  const definitions = graph.nodeGroups;
  validateDefinitions(definitions);
  let expandedNodes = 0;

  function countExpanded() {
    expandedNodes++;
    if (expandedNodes > NODE_GROUP_LIMITS.maxExpandedNodes) throw groupError(`groups expand to more than ${NODE_GROUP_LIMITS.maxExpandedNodes} nodes. Instance fewer groups, or give the same group the same inputs so its copies are shared.`);
  }

  function expand(node, scope, depth) {
    if (isGroupInstance(node)) return expandInstance(node.group, scope, depth);
    if (isInputReference(node)) return readInput(node.input, scope);
    countExpanded();
    if (node === null || typeof node !== 'object') return node;
    if (Array.isArray(node)) return node.map(child => expand(child, scope, depth));
    return Object.fromEntries(Object.entries(node).map(([key, child]) => [key, expand(child, scope, depth)]));
  }

  function readInput(name, scope) {
    if (!scope) throw groupError(`{"input":${quoted(name)}} reads a group input, so it only works inside a group body.`);
    if (!scope.bound.has(name)) throw groupError(`group input ${quoted(name)} does not exist. Inputs of this group: ${listNames([...scope.bound.keys()])}.`);
    const { value, size } = scope.bound.get(name);
    for (let copy = 0; copy < size; copy++) countExpanded();
    return value;
  }

  function expandBound(node, scope, depth) {
    const before = expandedNodes;
    const value = expand(node, scope, depth);
    return { value, size: expandedNodes - before };
  }

  function bindInputs(instance, definition, scope, depth) {
    const given = readGivenInputs(instance, definition);
    const callerTypes = inputTypesOf(scope?.definition);
    const bound = new Map();
    for (const [name, input] of Object.entries(definition.inputs ?? {})) {
      const label = `group ${quoted(instance.name)} input ${quoted(name)}`;
      if (given[name] === undefined && input.default === undefined) {
        throw groupError(`${label} is not wired. Pass it under "inputs", for example {"${name}": ${input.type === 'number' ? '0.5' : '[1, 1, 1]'}}.`);
      }
      if (given[name] === undefined) {
        bound.set(name, expandBound(input.default, undefined, depth + 1));
      } else {
        checkSocketKind(given[name], input.type, definitions, callerTypes, label);
        bound.set(name, expandBound(given[name], scope, depth));
      }
    }
    return bound;
  }

  function expandInstance(instance, scope, depth) {
    const { definition, outputName } = readInstance(instance, definitions);
    if (depth + 1 > NODE_GROUP_LIMITS.maxDepth) throw groupError(`groups nest deeper than ${NODE_GROUP_LIMITS.maxDepth}, at group ${quoted(instance.name)}. Flatten the innermost groups into their parent.`);
    const bound = bindInputs(instance, definition, scope, depth);
    return expand(definition.outputs[outputName].node, { bound, definition }, depth + 1);
  }

  const expanded = {};
  for (const [name, node] of Object.entries(graph)) {
    if (name !== 'nodeGroups') expanded[name] = expand(node, undefined, 0);
  }
  return expanded;
}

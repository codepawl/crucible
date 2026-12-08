import { compileNode, isPlainObject, scalarValue, vectorValue } from './expression.js';
import { evaluateField, compileField, meshFieldContext, registerFieldSource } from './mesh-fields.js';
import { selectedVertices, withPositions } from './mesh-field-edits.js';
import { registerModifierNormalizer, registerModifierRunner } from './mesh-modifiers.js';
import { editField, editInteger, GROUP_NAME_PATTERN } from './mesh-edit-field.js';
import { MAX_FIELD_WORK } from './mesh-operations.js';

// Repeat and simulate zones, as modifiers: a loop of field edits over the mesh. A zone holds up to 4 named values (a number
// or a vector per vertex, each starting from a field expression) and up to 4 steps. A step sets `position` or one value
// from a field expression, on the vertices of the faces its `select` rule picks. Every step reads what the steps before it
// left, as stacked set_position edits do, and the normals and neighbours are read again from the moved mesh each time.
//   { "op": "repeat", "count": 3, "steps": [{ "set": "position", "to": { "add": [{ "attr": "position" }, [0, 0.1, 0]] } }] }
//   { "op": "simulate", "frame": 24, "fps": 24, "state": { "velocity": [0, 0, 0] }, "steps": [
//     { "set": "velocity", "to": { "add": [{ "state": "velocity" }, { "mul": [[0, -9.8, 0], { "zone": "delta" }] }] } },
//     { "set": "position", "to": { "add": [{ "attr": "position" }, { "mul": [{ "state": "velocity" }, { "zone": "delta" }] }] } } ] }
// The input fields: { "state": name } is the value of a state, { "zone": "iteration" } counts from 0 and, in a simulate zone,
// "frame", "time" (seconds) and "delta" (seconds per substep) say where the run is. Simulate runs from frame 0 on every call
// (as build does), so a frame, a seek and a rerun give the same vertices. State lives inside the zone and is gone after it.

export const MAX_ZONE_REPEAT = 64;
export const MAX_ZONE_FRAME = 600;
export const MAX_ZONE_SUBSTEPS = 4;
export const MAX_ZONE_STATES = 4;
export const MAX_ZONE_STEPS = 4;
export const ZONE_INPUTS = Object.freeze(['iteration', 'frame', 'time', 'delta']);
const SIMULATE_ONLY_INPUTS = Object.freeze(['frame', 'time', 'delta']);
const STEP_KEYS = Object.freeze(['set', 'to', 'select']);
const EMPTY = new Float64Array(0);

function zoneError(message) {
  return new TypeError(`Field expression: ${message}`);
}

function requireZone(context, source) {
  if (!context.zone) {
    throw zoneError(`"${source}" reads a value of a zone, so use it in the steps of a repeat or simulate modifier, not outside one.`);
  }
  return context.zone;
}

function compileStateInput(node, state) {
  const zone = requireZone(state.context, 'state');
  const name = node.state;
  const kind = typeof name === 'string' ? zone.kinds.get(name) : undefined;
  if (!kind) throw zoneError(`state needs the name of a declared state, one of: ${[...zone.kinds.keys()].join(', ') || 'none declared'}.`);
  const data = zone.values.get(name);
  if (kind === 'scalar') return scalarValue(index => data[index]);
  return vectorValue(index => data[index * 3], index => data[index * 3 + 1], index => data[index * 3 + 2]);
}

function compileZoneInput(node, state) {
  const zone = requireZone(state.context, 'zone');
  const name = node.zone;
  if (!ZONE_INPUTS.includes(name)) throw zoneError(`zone must be one of ${ZONE_INPUTS.join(', ')}.`);
  if (SIMULATE_ONLY_INPUTS.includes(name) && zone.kind !== 'simulate') throw zoneError(`zone "${name}" only exists in a simulate modifier; a repeat modifier has "iteration".`);
  return scalarValue(() => zone[name]);
}

registerFieldSource('state', compileStateInput);
registerFieldSource('zone', compileZoneInput);

function newZone(kind) {
  return { kind, kinds: new Map(), values: new Map(), iteration: 0, frame: 0, time: 0, delta: 0 };
}

function validationContext(zone) {
  return { count: 0, positions: () => EMPTY, normals: () => EMPTY, tag: () => EMPTY, group: () => EMPTY, attribute: () => EMPTY, loadSurface: null, validationOnly: true, zone };
}

function checkedZoneField(expression, zone, index, label, kind) {
  let compiled;
  try {
    compiled = compileField(expression, validationContext(zone));
    if (kind && compiled.kind !== kind) throw zoneError(`expected a ${kind === 'scalar' ? 'number' : 'vector'} expression.`);
  } catch (error) {
    throw editField(index, label, expression, `a field expression that ${kind ? `gives a ${kind === 'scalar' ? 'number' : 'vector'} and ` : ''}uses only the inputs of this zone (${error.message})`);
  }
  return compiled.kind;
}

function normalizeStates(edit, zone, index) {
  const states = edit.state ?? {};
  if (!isPlainObject(states)) throw editField(index, 'state', states, 'an object of up to 4 named initial field expressions, such as { "velocity": [0, 0, 0] }');
  const names = Object.keys(states);
  if (names.length > MAX_ZONE_STATES) throw editField(index, 'state', names, `at most ${MAX_ZONE_STATES} named states`);
  const normalized = {};
  for (const name of names) {
    if (!GROUP_NAME_PATTERN.test(name) || name === 'position') throw editField(index, `state.${name.slice(0, 24)}`, name, '1 to 48 letters, digits, dots, dashes or underscores, not "position"');
    normalized[name] = states[name];
  }
  return normalized;
}

function normalizeSteps(edit, zone, index) {
  if (!Array.isArray(edit.steps) || edit.steps.length < 1 || edit.steps.length > MAX_ZONE_STEPS) {
    throw editField(index, 'steps', edit.steps, `a list of 1 to ${MAX_ZONE_STEPS} steps such as [{ "set": "position", "to": [0, 1, 0] }]`);
  }
  return edit.steps.map((step, position) => {
    const label = `steps[${position}]`;
    if (!isPlainObject(step)) throw editField(index, label, step, '{ set, to, select }');
    for (const key of Object.keys(step)) {
      if (!STEP_KEYS.includes(key)) throw editField(index, `${label}.${key.slice(0, 24)}`, step[key], `left out; a step takes ${STEP_KEYS.join(', ')}`);
    }
    const target = step.set === 'position' ? 'vector' : zone.kinds.get(step.set);
    if (!target) throw editField(index, `${label}.set`, step.set, `"position" or a declared state: ${[...zone.kinds.keys()].join(', ') || 'none declared'}`);
    checkedZoneField(step.to, zone, index, `${label}.to`, target);
    if (step.select !== undefined && !isPlainObject(step.select)) throw editField(index, `${label}.select`, step.select, 'a face rule such as { "tag": "top" }');
    return { set: step.set, to: step.to, ...(step.select ? { select: step.select } : {}) };
  });
}

function normalizeZone(edit, normalized, index, kind) {
  const zone = newZone(kind);
  normalized.state = normalizeStates(edit, zone, index);
  for (const [name, expression] of Object.entries(normalized.state)) {
    zone.kinds.set(name, checkedZoneField(expression, newZone(kind), index, `state.${name}`));
  }
  normalized.steps = normalizeSteps(edit, zone, index);
}

function normalizeRepeat(edit, normalized, index) {
  normalized.count = editInteger(edit.count, index, 'count', 1, MAX_ZONE_REPEAT);
  normalizeZone(edit, normalized, index, 'repeat');
}

function normalizeSimulate(edit, normalized, index, { finiteNumber }) {
  normalized.frame = edit.frame === undefined ? 0 : finiteNumber(edit.frame, index, 'frame', { minimum: 0, maximum: MAX_ZONE_FRAME });
  normalized.fps = edit.fps === undefined ? 24 : finiteNumber(edit.fps, index, 'fps', { minimum: 1, maximum: 240 });
  normalized.substeps = edit.substeps === undefined ? 1 : editInteger(edit.substeps, index, 'substeps', 1, MAX_ZONE_SUBSTEPS);
  normalizeZone(edit, normalized, index, 'simulate');
}

function zoneContext(mesh, zone) {
  return Object.assign(meshFieldContext(mesh, 'point', undefined), { zone });
}

// Nodes one pass over the vertices evaluates: every step and its select rule, counted once each.
function passNodes(edit, zone) {
  let nodes = 0;
  for (const step of edit.steps) nodes += compileField(step.to, validationContext(zone)).nodeCount + 1;
  return nodes;
}

function checkZoneWork(mesh, edit, zone, iterations) {
  const initialNodes = Object.values(edit.state).reduce((sum, expression) => sum + compileField(expression, validationContext(zone)).nodeCount, 0);
  const work = mesh.vertexCount * (initialNodes + iterations * passNodes(edit, zone));
  if (work > MAX_FIELD_WORK) {
    throw new RangeError(`${edit.op}: ${iterations} iterations of ${edit.steps.length} steps over ${mesh.vertexCount} vertices is ${work} node evaluations, over the work limit of ${MAX_FIELD_WORK}. Use fewer iterations or frames, fewer steps, a lower substeps or a smaller mesh.`);
  }
}

function applyStep(mesh, zone, step) {
  const { values } = evaluateField(step.to, zoneContext(mesh, zone), { kind: step.set === 'position' ? 'vector' : zone.kinds.get(step.set) });
  const flags = selectedVertices(mesh, step.select);
  const width = step.set !== 'position' && zone.kinds.get(step.set) === 'scalar' ? 1 : 3;
  const target = step.set === 'position' ? new Float32Array(mesh.positions) : zone.values.get(step.set);
  for (let vertex = 0; vertex < mesh.vertexCount; vertex++) {
    if (!flags[vertex]) continue;
    for (let part = 0; part < width; part++) target[vertex * width + part] = values[vertex * width + part];
  }
  return step.set === 'position' ? withPositions(mesh, target) : mesh;
}

/** Run a repeat or simulate edit: the shared loop. A simulate edit runs frame * substeps iterations from the input mesh. */
export function runZone(mesh, edit) {
  const simulate = edit.op === 'simulate';
  const zone = newZone(edit.op);
  const iterations = simulate ? Math.floor(edit.frame * edit.substeps + 1e-9) : edit.count;
  const delta = simulate ? 1 / (edit.fps * edit.substeps) : 0;
  const declared = newZone(edit.op);
  for (const [name, expression] of Object.entries(edit.state)) declared.kinds.set(name, compileField(expression, validationContext(newZone(edit.op))).kind);
  checkZoneWork(mesh, edit, declared, iterations);
  zone.delta = delta;
  for (const [name, expression] of Object.entries(edit.state)) {
    const { kind, values } = evaluateField(expression, zoneContext(mesh, zone));
    zone.kinds.set(name, kind);
    zone.values.set(name, values);
  }
  let current = mesh;
  for (let iteration = 0; iteration < iterations; iteration++) {
    zone.iteration = iteration;
    zone.frame = iteration / (edit.substeps ?? 1);
    zone.time = iteration * delta;
    for (const step of edit.steps) current = applyStep(current, zone, step);
  }
  return { mesh: current, result: { iterations } };
}

registerModifierNormalizer('repeat', normalizeRepeat);
registerModifierNormalizer('simulate', normalizeSimulate);
registerModifierRunner('repeat', runZone);
registerModifierRunner('simulate', runZone);

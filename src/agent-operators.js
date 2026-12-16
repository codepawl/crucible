import { invalidField } from './field-error.js';
import { operatorRunner } from './agent-apply-report.js';
import { ALIGN_OPERATORS } from './agent-align.js';
import { REVERT_OPERATORS } from './agent-revert-operation.js';
import { OBJECT_DATA_OPERATORS } from './agent-object-data.js';
import { PART_OPERATORS } from './agent-part-operators.js';
import { DISPLAY_OPERATORS } from './part-display.js';
import { PURGEABLE_COLLECTIONS, findUnusedEntries, removeEntries } from './recipe-unused-entries.js';

let simKeyBaker = null;
let sculptBaker = null;
let sculptBakeReporter = null;

/** Called by agent-bake-sim-keys.js when loaded on demand so scripts/agent-runtime stays free of scene engine imports. */
export function registerSimKeyBaker(baker) {
  simKeyBaker = baker;
}

/** Called by agent-bake-sculpt.js when loaded on demand so scripts/agent-runtime stays free of scene engine imports. */
export function registerSculptBaker(baker, reporter) {
  sculptBaker = baker;
  sculptBakeReporter = reporter;
}

function reportBakeSimKeys(working, fields, after) {
  const wasCloth = Boolean(working.cloth?.sheets?.some(sheet => sheet.node === fields.node));
  working.geometries = structuredClone(after.geometries ?? []);
  working.nodes = structuredClone(after.nodes ?? []);
  if (after.motion) working.motion = structuredClone(after.motion);
  else delete working.motion;
  if (after.cloth) working.cloth = structuredClone(after.cloth);
  else delete working.cloth;
  if (after.particles) working.particles = structuredClone(after.particles);
  else delete working.particles;
  const trackCount = after.motion?.tracks?.length ?? 0;
  return {
    summary: wasCloth
      ? `baked cloth sheet ${fields.node} to morph targets and tracks (${trackCount} total tracks)`
      : `baked particle emitter ${fields.node} to keyframed nodes (${trackCount} total tracks)`,
  };
}

// One-shot scene operators behind the single scene_apply operation `{ "type": "operator", "name": ..., ...fields }`.
// A new operator is one entry below: its field names, one line of what it does, and run(recipe, fields, context).
// run edits the candidate recipe scene_apply hands it, so it either applies fully or the whole batch is discarded, and the
// batch is one undo step. run returns { summary } for the answer of scene_apply.

const MAXIMUM_LISTED_IDS = 8;

function listIds(ids) {
  const shown = ids.slice(0, MAXIMUM_LISTED_IDS).join(', ');
  return ids.length > MAXIMUM_LISTED_IDS ? `${shown} and ${ids.length - MAXIMUM_LISTED_IDS} more` : shown;
}

function purgeSummary(unused, preview) {
  const parts = PURGEABLE_COLLECTIONS.filter(collection => unused[collection].length > 0).map(collection => `${collection} ${listIds(unused[collection])}`);
  if (parts.length === 0) return 'nothing unused to remove';
  return `${preview ? 'would remove' : 'removed'} ${parts.join('; ')}`;
}

function purgeUnused(recipe, fields, context) {
  const unused = findUnusedEntries(recipe);
  if (fields.preview !== true) {
    removeEntries(recipe, unused);
    for (const id of unused.materials) context.removedMaterials?.add(id);
  }
  return { summary: purgeSummary(unused, fields.preview === true), removed: unused };
}

const OPERATORS = new Map([
  ['purge-unused', {
    fields: ['preview'],
    describe: 'removes the materials and geometries that no node or other entry names (preview: true lists them and removes nothing); keeps everything referenced',
    run: purgeUnused,
  }],
  ...Object.entries(ALIGN_OPERATORS),
  ...Object.entries(REVERT_OPERATORS),
  ...Object.entries(OBJECT_DATA_OPERATORS),
  ...Object.entries(PART_OPERATORS),
  ...Object.entries(DISPLAY_OPERATORS),
  ['bake-sim-keys', {
    fields: ['node', 'start', 'end', 'framesPerSecond', 'tolerance', 'angleTolerance'],
    describe: 'bakes a cloth sheet (to mesh bakedMorphs + morph tracks) or an emitter particle system (to <node>-p<i> nodes + translation/rotation/scale/visible tracks) into keyframes and drops the live source',
    run(recipe, fields, context) {
      if (!simKeyBaker) {
        throw new Error('This recipe needs the bakeSimKeys code, which loads on demand: await loadAgentSceneModules(operations) before apply.');
      }
      return simKeyBaker(recipe, fields, context);
    },
    report: reportBakeSimKeys,
  }],
  ['bake-sculpt-to-low', {
    fields: ['node', 'lowGeometry', 'lowNode', 'targetFaces', 'resolution', 'cage', 'rayDistance', 'bleed', 'rays', 'seed', 'maps', 'hideHigh'],
    describe: 'decimates and unwraps a high-poly sculpt node (or uses lowGeometry) and bakes normal, ao and curvature (or orm/channel maps) via bakeSculptToLowMesh in one call, creating a low node and hiding the high node by default',
    run(recipe, fields, context) {
      if (!sculptBaker) {
        throw new Error('This recipe needs the bakeSculpt code, which loads on demand: await loadAgentSceneModules(operations) before apply.');
      }
      return sculptBaker(recipe, fields, context);
    },
    report(working, fields, after) {
      return sculptBakeReporter ? sculptBakeReporter(working, fields, after) : { summary: `baked sculpt ${fields.node} to low mesh` };
    },
  }],
]);

export const OPERATOR_NAMES = Object.freeze([...OPERATORS.keys()]);

/** Each operator's name, field names and one line of what it does, for scene_capabilities topic operators. */
export const OPERATOR_CAPABILITIES = Object.freeze(Object.fromEntries([...OPERATORS].map(([name, { fields, describe }]) => [name, `{ ${fields.join(', ')} }: ${describe}`])));

function operatorOf(operation) {
  const known = OPERATOR_NAMES.join(', ');
  if (typeof operation.name !== 'string' || !OPERATORS.has(operation.name)) {
    throw invalidField('name', operation.name, `one of the operators ${known}; scene_capabilities operators describes them`, TypeError);
  }
  return OPERATORS.get(operation.name);
}

function operatorFields(operation, operator) {
  const { type, name, ...fields } = operation;
  for (const key of Object.keys(fields)) {
    if (!operator.fields.includes(key)) {
      throw invalidField(`${name}.${key}`, fields[key], `one of the fields ${operator.fields.join(', ')} of operator ${name}; remove ${key}`, TypeError);
    }
  }
  if (fields.preview !== undefined && typeof fields.preview !== 'boolean') {
    throw invalidField(`${name}.preview`, fields.preview, 'true or false', TypeError);
  }
  return fields;
}

/**
 * Runs one `{ type: 'operator', name, ...fields }` operation on a candidate recipe.
 * @param {object} recipe The candidate recipe scene_apply edits; changed in place.
 * @param {object} operation The operation as the caller sent it.
 * @param {{ removedMaterials?: Set<string>, sourceGeometry?: Function, reportAgainst?: object }} [context] removedMaterials is filled with what was removed so the caller can release them; sourceGeometry(geometryId) generates a geometry for operators that measure; reportAgainst is the finished recipe when the apply report replays an operator.
 * @returns {{ summary: string }}
 */
export function runOperator(recipe, operation, context = {}) {
  const operator = operatorOf(operation);
  const fields = operatorFields(operation, operator);
  return context.reportAgainst && operator.report ? operator.report(recipe, fields, context.reportAgainst) : operator.run(recipe, fields, context);
}

operatorRunner.run = runOperator;

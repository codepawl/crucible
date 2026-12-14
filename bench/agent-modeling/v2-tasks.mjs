// Wave 3 v2 and spatial benchmark tasks kept separate from the 33 v1 BENCH_TASKS in suite.mjs.
// Exercises schemaVersion 2 inline geo, Semantic Anchors, 6-constraint DAG placement, CSG,
// occlusion recovery, and linter defect repair.

import { createAgentScene, loadAllAgentSceneModules, loadMeshBooleans, loadPhysicsEngine } from '../../src/agent-scene.js';
import { GEOMETRY_PROBLEMS } from '../../src/mesh-lint.js';
import { createSceneBvhCache, runSceneGate } from '../../packages/linter/index.mjs';
import { checkOne } from './check.mjs';
import { countTips, lineHits, sectionLoops, signedVolume, worldGeometry } from './measure.mjs';

const COMPILER_CODES = new Set([
  'UNKNOWN_REF',
  'CYCLIC_CONSTRAINT',
  'CONFLICTING_CONSTRAINTS',
  'INVALID_PARAM',
  'EMPTY_CSG_RESULT',
  'NON_MANIFOLD',
  'INVERTED_NORMALS',
  'SELF_INTERSECTION',
]);

const DESK_LAMP_START_NOTE = 'Use schemaVersion 2 with inline node.geo and declarative place constraints (rest_on, align, attach).';

const V2_DESK_PROMPT = `${DESK_LAMP_START_NOTE} Build a studio desk with a lamp resting on top:
1. "floor": box 3.0 m wide (X), 0.04 m thick (Y), 2.0 m deep (Z) resting on "ground".
2. Four corner legs ("leg_fl", "leg_fr", "leg_bl", "leg_br"): boxes 0.06 m x 0.7 m x 0.06 m resting on "floor" near the corners of a 1.3 m x 0.6 m footprint.
3. "top": desk top box 1.4 m wide (X), 0.05 m thick (Y), 0.7 m deep (Z), resting on "leg_fl" and aligned on X and Z with "floor".
4. "lamp_base": cylinder radius 0.1 m, height 0.04 m attached to the top of "top".
5. "lamp_stem": cylinder radius 0.015 m, height 0.24 m attached to the top of "lamp_base".
6. "lamp_shade": cone with radiusBottom 0.14 m, radiusTop 0.06 m, height 0.18 m attached to the top of "lamp_stem".
Ensure zero penetrations, zero floating parts, and export the final recipe with scene_export_recipe.`;

const V2_SHELF_KEEP_INSIDE_PROMPT = `${DESK_LAMP_START_NOTE} Build a tray with three cargo crates packed cleanly inside its footprint:
1. "tray": box 1.4 m wide (X), 0.06 m thick (Y), 0.9 m deep (Z) resting on "ground".
2. Three crates ("crate_a", "crate_b", "crate_c"): boxes [0.32, 0.24, 0.32], [0.28, 0.2, 0.28], and [0.3, 0.22, 0.3].
3. Place every crate with rest_on "tray", keep_inside "tray" on axes ["x", "z"] with margin 0.06 m, and clear_of the earlier crates with gap 0.05 m so none overlap or overhang the tray.
Export the final recipe with scene_export_recipe.`;

const V2_ROOM_OCCLUSION_START = {
  format: 'crucible.scene',
  schemaVersion: 2,
  materials: [
    { id: 'wall', color: [0.76, 0.75, 0.72], roughness: 0.85 },
    { id: 'wood', color: [0.52, 0.35, 0.2], roughness: 0.65 },
    { id: 'accent', color: [0.85, 0.28, 0.18], roughness: 0.45 },
  ],
  nodes: [
    {
      id: 'floor',
      geo: { type: 'box', width: 4.0, height: 0.08, depth: 4.0 },
      material: 'wall',
      place: { kind: 'rest_on', to: 'ground' },
    },
    {
      id: 'wall_back',
      geo: { type: 'box', width: 4.0, height: 2.4, depth: 0.12 },
      material: 'wall',
      translation: [0, 0, -1.94],
      place: { kind: 'rest_on', to: 'floor' },
    },
    {
      id: 'blocker',
      geo: { type: 'box', width: 1.6, height: 1.4, depth: 0.2 },
      material: 'wood',
      translation: [0, 0, 0.75],
      place: { kind: 'rest_on', to: 'floor' },
    },
    {
      id: 'pedestal',
      geo: { type: 'box', width: 0.8, height: 0.5, depth: 0.8 },
      material: 'wood',
      translation: [0, 0, -1.35],
      place: { kind: 'rest_on', to: 'floor' },
    },
    {
      id: 'prop',
      geo: { type: 'box', width: 0.32, height: 0.32, depth: 0.32 },
      material: 'accent',
      translation: [0, 0.96, -1.35],
    },
    {
      id: 'sconce',
      geo: { type: 'box', width: 0.24, height: 0.24, depth: 0.24 },
      material: 'accent',
      translation: [0.65, 0.9, -1.84],
    },
  ],
  camera: {
    eye: [0, 1.15, 3.2],
    target: [0, 0.8, 0],
    up: [0, 1, 0],
    fov: 45,
    near: 0.1,
    far: 50,
  },
};

const V2_ROOM_OCCLUSION_PROMPT = `The room scene below has a blocker screen hiding the rear pedestal, a floating cube ("prop"), and a wall-penetrating cube ("sconce") behind it from the front camera.
Use scene_look with camera: "auto" and overlays: true (or scene_review with nbv) to inspect the occluded space behind "blocker" and locate the spatial defects.
Fix "prop" with scene_apply so it rests cleanly on top of "pedestal" and fix "sconce" so it sits flush against "wall_back" without penetrating it (zero PENETRATION and zero FLOATING findings), while keeping "floor", "wall_back", "blocker", and "pedestal" unchanged.
Call scene_export_recipe once finished.`;

const V2_CSG_BRACKET_PROMPT = `${DESK_LAMP_START_NOTE} Build a machined mount block with an attached alignment pin:
1. "mount": a schemaVersion 2 csg difference node whose base is a beveled box (width 0.3 m, height 0.08 m, depth 0.2 m, bevel 0.006 m) with a centered vertical cylindrical through-hole (radius 0.03 m, height 0.2 m), resting on "ground".
2. "pin": a cylinder (radius 0.025 m, height 0.12 m, bevel 0.003 m) attached to the top of "mount" via an attach constraint.
Verify closed manifold topology with zero penetrations or floating parts and export via scene_export_recipe.`;

export const V2_REFERENCES = Object.freeze({
  'v2-desk-stack': {
    format: 'crucible.scene',
    schemaVersion: 2,
    materials: [
      { id: 'floor_mat', color: [0.7, 0.7, 0.68], roughness: 0.85 },
      { id: 'wood', color: [0.54, 0.36, 0.2], roughness: 0.6 },
      { id: 'brass', color: [0.85, 0.68, 0.28], metallic: 0.85, roughness: 0.28 },
      { id: 'shade', color: [0.92, 0.88, 0.78], roughness: 0.7 },
    ],
    nodes: [
      {
        id: 'floor',
        geo: { type: 'box', width: 3.0, height: 0.04, depth: 2.0 },
        material: 'floor_mat',
        place: { kind: 'rest_on', to: 'ground' },
      },
      {
        id: 'leg_fl',
        geo: { type: 'box', width: 0.06, height: 0.7, depth: 0.06 },
        material: 'wood',
        translation: [-0.62, 0, 0.27],
        place: { kind: 'rest_on', to: 'floor' },
      },
      {
        id: 'leg_fr',
        geo: { type: 'box', width: 0.06, height: 0.7, depth: 0.06 },
        material: 'wood',
        translation: [0.62, 0, 0.27],
        place: { kind: 'rest_on', to: 'floor' },
      },
      {
        id: 'leg_bl',
        geo: { type: 'box', width: 0.06, height: 0.7, depth: 0.06 },
        material: 'wood',
        translation: [-0.62, 0, -0.27],
        place: { kind: 'rest_on', to: 'floor' },
      },
      {
        id: 'leg_br',
        geo: { type: 'box', width: 0.06, height: 0.7, depth: 0.06 },
        material: 'wood',
        translation: [0.62, 0, -0.27],
        place: { kind: 'rest_on', to: 'floor' },
      },
      {
        id: 'top',
        geo: { type: 'box', width: 1.4, height: 0.05, depth: 0.7 },
        material: 'wood',
        place: [
          { kind: 'rest_on', to: 'leg_fl' },
          { kind: 'align', to: 'floor', axis: ['x', 'z'] },
        ],
      },
      {
        id: 'lamp_base',
        geo: { type: 'cylinder', radius: 0.1, height: 0.04 },
        material: 'brass',
        place: { kind: 'attach', to: 'top', from: 'bottom', at: 'top' },
      },
      {
        id: 'lamp_stem',
        geo: { type: 'cylinder', radius: 0.015, height: 0.24 },
        material: 'brass',
        place: { kind: 'attach', to: 'lamp_base', from: 'bottom', at: 'top' },
      },
      {
        id: 'lamp_shade',
        geo: { type: 'cone', radiusBottom: 0.14, radiusTop: 0.06, height: 0.18 },
        material: 'shade',
        place: { kind: 'attach', to: 'lamp_stem', from: 'bottom', at: 'top' },
      },
    ],
  },
  'v2-shelf-keep-inside': {
    format: 'crucible.scene',
    schemaVersion: 2,
    materials: [
      { id: 'tray_mat', color: [0.45, 0.42, 0.38], roughness: 0.75 },
      { id: 'crate_mat', color: [0.72, 0.52, 0.3], roughness: 0.65 },
    ],
    nodes: [
      {
        id: 'tray',
        geo: { type: 'box', width: 1.4, height: 0.06, depth: 0.9 },
        material: 'tray_mat',
        place: { kind: 'rest_on', to: 'ground' },
      },
      {
        id: 'crate_a',
        geo: { type: 'box', width: 0.32, height: 0.24, depth: 0.32 },
        material: 'crate_mat',
        translation: [-0.35, 0, 0],
        place: [
          { kind: 'rest_on', to: 'tray' },
          { kind: 'keep_inside', to: 'tray', margin: 0.06, axes: ['x', 'z'] },
        ],
      },
      {
        id: 'crate_b',
        geo: { type: 'box', width: 0.28, height: 0.2, depth: 0.28 },
        material: 'crate_mat',
        translation: [-0.3, 0, 0.02],
        place: [
          { kind: 'rest_on', to: 'tray' },
          { kind: 'keep_inside', to: 'tray', margin: 0.06, axes: ['x', 'z'] },
          { kind: 'clear_of', to: 'crate_a', gap: 0.05, mode: '2d' },
        ],
      },
      {
        id: 'crate_c',
        geo: { type: 'box', width: 0.3, height: 0.22, depth: 0.3 },
        material: 'crate_mat',
        translation: [0.05, 0, 0],
        place: [
          { kind: 'rest_on', to: 'tray' },
          { kind: 'keep_inside', to: 'tray', margin: 0.06, axes: ['x', 'z'] },
          { kind: 'clear_of', to: ['crate_a', 'crate_b'], gap: 0.05, mode: '2d' },
        ],
      },
    ],
  },
  'v2-room-occlusion': {
    ...structuredClone(V2_ROOM_OCCLUSION_START),
    nodes: [
      ...V2_ROOM_OCCLUSION_START.nodes.slice(0, 4).map(node => structuredClone(node)),
      {
        id: 'prop',
        geo: { type: 'box', width: 0.32, height: 0.32, depth: 0.32 },
        material: 'accent',
        translation: [0, 0, -1.35],
        place: [
          { kind: 'rest_on', to: 'pedestal' },
          { kind: 'clear_of', to: 'wall_back', gap: 0.05, mode: '2d' },
        ],
      },
      {
        id: 'sconce',
        geo: { type: 'box', width: 0.24, height: 0.24, depth: 0.24 },
        material: 'accent',
        translation: [0.65, 0.9, -1.7],
        place: { kind: 'attach', to: 'wall_back', from: 'back', at: 'front', alignNormals: false, offset: 0 },
      },
    ],
  },
  'v2-csg-bracket-attach': {
    format: 'crucible.scene',
    schemaVersion: 2,
    materials: [
      { id: 'steel', color: [0.65, 0.68, 0.72], metallic: 0.85, roughness: 0.3 },
      { id: 'brass', color: [0.85, 0.68, 0.28], metallic: 0.9, roughness: 0.25 },
    ],
    nodes: [
      {
        id: 'mount',
        geo: {
          type: 'csg',
          operation: 'difference',
          base: { type: 'box', width: 0.3, height: 0.08, depth: 0.2, bevel: 0.006, subdivisions: 4 },
          cutter: { type: 'cylinder', radius: 0.03, height: 0.2, segments: 24 },
        },
        material: 'steel',
        place: { kind: 'rest_on', to: 'ground' },
      },
      {
        id: 'pin',
        geo: { type: 'cylinder', radius: 0.025, height: 0.12, bevel: 0.003, segments: 24 },
        material: 'brass',
        place: { kind: 'attach', to: 'mount', from: 'bottom', at: 'top' },
      },
    ],
  },
});

export const V2_TASKS = [
  {
    id: 'v2-desk-stack',
    kind: 'scene',
    topics: ['constraints', 'sceneV2'],
    ownPreamble: true,
    prompt: V2_DESK_PROMPT,
    checks: [
      { kind: 'lint' },
      { kind: 'parts', min: 9 },
      { kind: 'ground' },
      { kind: 'touches', node: 'lamp_base', against: 'top', side: '+y' },
      { kind: 'touches', node: 'lamp_stem', against: 'lamp_base', side: '+y' },
      { kind: 'touches', node: 'lamp_shade', against: 'lamp_stem', side: '+y' },
    ],
    v2Checks: [
      { kind: 'schemaVersion', expected: 2 },
      { kind: 'placeKinds', required: ['rest_on', 'attach', 'align'] },
      { kind: 'linterClean', forbid: ['PENETRATION', 'FLOATING', 'UNSTABLE_COM'] },
    ],
  },
  {
    id: 'v2-shelf-keep-inside',
    kind: 'scene',
    topics: ['constraints', 'sceneV2'],
    ownPreamble: true,
    prompt: V2_SHELF_KEEP_INSIDE_PROMPT,
    checks: [
      { kind: 'lint' },
      { kind: 'parts', min: 4 },
      { kind: 'ground' },
      { kind: 'touches', node: 'crate_a', against: 'tray', side: '+y' },
      { kind: 'touches', node: 'crate_b', against: 'tray', side: '+y' },
      { kind: 'touches', node: 'crate_c', against: 'tray', side: '+y' },
    ],
    v2Checks: [
      { kind: 'schemaVersion', expected: 2 },
      { kind: 'placeKinds', required: ['rest_on', 'keep_inside', 'clear_of'] },
      { kind: 'insideBounds', container: 'tray', nodes: ['crate_a', 'crate_b', 'crate_c'], axes: ['x', 'z'], margin: 0.05 },
      { kind: 'clearOf', nodes: ['crate_a', 'crate_b', 'crate_c'], minGap: 0.02 },
      { kind: 'linterClean', forbid: ['PENETRATION', 'FLOATING'] },
    ],
  },
  {
    id: 'v2-room-occlusion',
    kind: 'look',
    topics: ['nbv', 'overlays', 'sceneV2'],
    startRecipe: V2_ROOM_OCCLUSION_START,
    ownPreamble: true,
    prompt: V2_ROOM_OCCLUSION_PROMPT,
    checks: [
      { kind: 'lint' },
      { kind: 'parts', min: 6, max: 6 },
      { kind: 'touches', node: 'prop', against: 'pedestal', side: '+y' },
      { kind: 'touches', node: 'sconce', against: 'wall_back', side: '+z' },
      { kind: 'toolCalled', tool: 'scene_look' },
    ],
    v2Checks: [
      { kind: 'schemaVersion', expected: 2 },
      { kind: 'linterClean', forbid: ['PENETRATION', 'FLOATING'] },
    ],
  },
  {
    id: 'v2-csg-bracket-attach',
    kind: 'modeling',
    topics: ['sceneV2', 'constraints'],
    ownPreamble: true,
    prompt: V2_CSG_BRACKET_PROMPT,
    checks: [
      { kind: 'lint' },
      { kind: 'parts', min: 2 },
      { kind: 'ground' },
      { kind: 'holes', equals: 1 },
      { kind: 'touches', node: 'pin', against: 'mount', side: '+y' },
    ],
    v2Checks: [
      { kind: 'schemaVersion', expected: 2 },
      { kind: 'placeKinds', required: ['rest_on', 'attach'] },
      { kind: 'linterClean', forbid: ['PENETRATION', 'FLOATING', 'UNSTABLE_COM'] },
    ],
  },
];

export const V2_BENCH_TASKS = Object.freeze(V2_TASKS.map(({ id, kind, topics }) => ({ id, kind, topics })));

export function v2TaskById(id) {
  const task = V2_TASKS.find(candidate => candidate.id === id);
  if (!task) {
    throw new RangeError(`Unknown v2 task ${id}. Tasks: ${V2_TASKS.map(candidate => candidate.id).join(', ')}.`);
  }
  return task;
}

function collectPlaceKinds(recipe) {
  const kinds = new Set();
  for (const node of recipe?.nodes ?? []) {
    if (!node?.place) {
      continue;
    }
    const list = Array.isArray(node.place) ? node.place : [node.place];
    for (const entry of list) {
      if (entry && typeof entry.kind === 'string') {
        kinds.add(entry.kind);
      }
    }
  }
  return kinds;
}

function boundsByNodeId(scene) {
  const boundsMap = new Map();
  for (const part of scene.parts) {
    const geometry = worldGeometry(part);
    const min = [Infinity, Infinity, Infinity];
    const max = [-Infinity, -Infinity, -Infinity];
    for (let vertex = 0; vertex < geometry.positions.length; vertex += 3) {
      for (let axis = 0; axis < 3; axis++) {
        min[axis] = Math.min(min[axis], geometry.positions[vertex + axis]);
        max[axis] = Math.max(max[axis], geometry.positions[vertex + axis]);
      }
    }
    boundsMap.set(part.name, { min, max });
  }
  return boundsMap;
}

function checkV2ConstraintSpec(check, recipe, scene, gateReport) {
  if (check.kind === 'schemaVersion') {
    const actual = recipe?.schemaVersion ?? 1;
    return {
      kind: check.kind,
      pass: actual === check.expected,
      detail: `schemaVersion ${actual} (expected ${check.expected})`,
    };
  }
  if (check.kind === 'placeKinds') {
    const found = collectPlaceKinds(recipe);
    const missing = check.required.filter(kind => !found.has(kind));
    return {
      kind: check.kind,
      pass: missing.length === 0,
      detail: missing.length === 0
        ? `place kinds present: ${check.required.join(', ')}`
        : `missing place kinds: ${missing.join(', ')}`,
    };
  }
  if (check.kind === 'linterClean') {
    const forbidden = new Set(check.forbid ?? ['PENETRATION', 'FLOATING']);
    const hits = gateReport.findings.filter(finding => forbidden.has(finding.code) || COMPILER_CODES.has(finding.code));
    return {
      kind: check.kind,
      pass: hits.length === 0,
      detail: hits.length === 0
        ? 'zero forbidden linter/compiler findings'
        : `findings: ${hits.map(finding => `${finding.code}(${finding.node_id ?? 'scene'})`).join(', ')}`,
    };
  }
  if (check.kind === 'insideBounds') {
    const boundsMap = boundsByNodeId(scene);
    const containerBounds = boundsMap.get(check.container);
    if (!containerBounds) {
      return { kind: check.kind, pass: false, detail: `no container node ${check.container}` };
    }
    const axes = (check.axes ?? ['x', 'z']).map(axis => ({ x: 0, y: 1, z: 2 }[axis]));
    const margin = check.margin ?? 0;
    const problems = [];
    for (const nodeId of check.nodes) {
      const nodeBounds = boundsMap.get(nodeId);
      if (!nodeBounds) {
        problems.push(`missing ${nodeId}`);
        continue;
      }
      for (const axis of axes) {
        const minGap = nodeBounds.min[axis] - containerBounds.min[axis];
        const maxGap = containerBounds.max[axis] - nodeBounds.max[axis];
        if (minGap < margin - 0.005 || maxGap < margin - 0.005) {
          problems.push(`${nodeId} exceeds ${'xyz'[axis]} margin (gaps ${minGap.toFixed(3)}, ${maxGap.toFixed(3)})`);
        }
      }
    }
    return {
      kind: check.kind,
      pass: problems.length === 0,
      detail: problems.length === 0 ? `${check.nodes.join(', ')} inside ${check.container}` : problems.join('; '),
    };
  }
  if (check.kind === 'clearOf') {
    const boundsMap = boundsByNodeId(scene);
    const minGap = check.minGap ?? 0.02;
    const problems = [];
    for (let leftIndex = 0; leftIndex < check.nodes.length; leftIndex++) {
      for (let rightIndex = leftIndex + 1; rightIndex < check.nodes.length; rightIndex++) {
        const leftId = check.nodes[leftIndex];
        const rightId = check.nodes[rightIndex];
        const leftBounds = boundsMap.get(leftId);
        const rightBounds = boundsMap.get(rightId);
        if (!leftBounds || !rightBounds) {
          problems.push(`missing ${!leftBounds ? leftId : rightId}`);
          continue;
        }
        const gapX = Math.max(leftBounds.min[0] - rightBounds.max[0], rightBounds.min[0] - leftBounds.max[0]);
        const gapZ = Math.max(leftBounds.min[2] - rightBounds.max[2], rightBounds.min[2] - leftBounds.max[2]);
        const planarGap = Math.max(gapX, gapZ);
        if (planarGap < minGap - 0.005) {
          problems.push(`${leftId} and ${rightId} planar gap ${planarGap.toFixed(3)} m < ${minGap} m`);
        }
      }
    }
    return {
      kind: check.kind,
      pass: problems.length === 0,
      detail: problems.length === 0 ? `${check.nodes.join(', ')} clear by >= ${minGap} m` : problems.join('; '),
    };
  }
  throw new TypeError(`Unknown v2 check kind ${check.kind}`);
}

let v2EnginesLoadedPromise = null;

async function ensureV2GradingEngines() {
  if (!v2EnginesLoadedPromise) {
    v2EnginesLoadedPromise = (async () => {
      await loadAllAgentSceneModules();
      await loadMeshBooleans();
      await loadPhysicsEngine();
    })();
  }
  return v2EnginesLoadedPromise;
}

function measureV2Scene(scene, recipe, toolsByName) {
  const geometries = scene.parts.map(worldGeometry);
  const inspected = scene.inspectMeshes();
  const meshReports = inspected?.meshes ?? [];
  const bounds = { min: [Infinity, Infinity, Infinity], max: [-Infinity, -Infinity, -Infinity] };
  let volume = 0;
  let triangles = 0;
  for (const geometry of geometries) {
    for (let vertex = 0; vertex < geometry.positions.length / 3; vertex += 1) {
      for (let axis = 0; axis < 3; axis += 1) {
        bounds.min[axis] = Math.min(bounds.min[axis], geometry.positions[vertex * 3 + axis]);
        bounds.max[axis] = Math.max(bounds.max[axis], geometry.positions[vertex * 3 + axis]);
      }
    }
    volume += signedVolume(geometry);
    triangles += geometry.indices.length / 3;
  }

  let parts = 0;
  let closedParts = 0;
  let eulerCharacteristic = 0;
  let lintProblems = 0;
  const problemKinds = new Set();
  const reportById = new Map(meshReports.map(report => [report.geometry, report]));
  const inspection = scene.inspect({ limit: 512 });
  const meshNodes = inspection.nodes.filter(node => node.geometry);
  for (const node of meshNodes) {
    const report = reportById.get(node.geometry);
    if (!report) {
      continue;
    }
    parts += report.parts.count;
    closedParts += report.parts.closed;
    eulerCharacteristic += report.counts.vertices - report.counts.edges + report.counts.faces;
    const gradedProblems = report.problems.filter(problem => !(problem.kind in GEOMETRY_PROBLEMS));
    for (const problem of gradedProblems) {
      problemKinds.add(problem.kind);
    }
    lintProblems += gradedProblems.length;
  }

  const allClosed = closedParts === parts;
  const boundsMap = boundsByNodeId(scene);
  return {
    recipe,
    toolsByName,
    parts,
    closedParts,
    holes: allClosed ? (2 * parts - eulerCharacteristic) / 2 : null,
    volume,
    triangles,
    bounds,
    size: [0, 1, 2].map(axis => bounds.max[axis] - bounds.min[axis]),
    lintProblems,
    problemKinds: [...problemKinds],
    tips: countTips(geometries, bounds),
    section: (axis, at) => sectionLoops(geometries, axis, at),
    lineHits: (axis, point) => lineHits(geometries, axis, point),
    nodeBounds: name => boundsMap.get(name) ?? null,
    nodePositions: name => {
      const part = scene.parts.find(candidate => candidate.name === name);
      return part ? worldGeometry(part).positions : null;
    },
  };
}

/** Grade a v2 task (standard geometric checks plus v2 constraint and linter checks). */
export async function gradeV2Task(task, recipe, toolsByName) {
  await ensureV2GradingEngines();
  const checks = Array.isArray(task.checks) ? task.checks : [];
  const v2Checks = Array.isArray(task.v2Checks) ? task.v2Checks : [];

  let scene;
  let gateReport;
  try {
    const bvhCache = createSceneBvhCache();
    scene = createAgentScene(recipe, {}, { bvhCache });
    gateReport = runSceneGate(
      {
        recipe: scene.exportRecipe(),
        parts: scene.parts,
        revision: scene.revision,
        bvhCache: scene.bvhCache,
      },
      { rules: { unstableCom: true } },
    );
  } catch (error) {
    const allChecks = [...checks, ...v2Checks];
    const results = allChecks.map(check => ({
      kind: check.kind,
      ...(check.label ? { label: check.label } : {}),
      pass: false,
      detail: `v2 grade failed: ${error.message}`,
    }));
    return { pass: false, passed: 0, total: results.length, results };
  }

  const measures = measureV2Scene(scene, recipe, toolsByName);
  const baseResults = checks.map(check => ({
    kind: check.kind,
    ...(check.label ? { label: check.label } : {}),
    ...checkOne(check, measures),
  }));
  const v2Results = v2Checks.map(check => checkV2ConstraintSpec(check, recipe, scene, gateReport));
  const results = [...baseResults, ...v2Results];
  const passed = results.filter(result => result.pass).length;
  return {
    pass: passed === results.length,
    passed,
    total: results.length,
    results,
  };
}

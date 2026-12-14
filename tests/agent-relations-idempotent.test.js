import './support/load-agent-scene-modules.mjs';
import assert from 'node:assert/strict';
import test from 'node:test';
import { createAgentScene } from '../src/agent-scene.js';

const FLOORS = {
  thin: { scale: [10, 0.1, 10] },
  'thin 0.2': { scale: [10, 0.2, 10] },
  'small thin': { scale: [4, 0.3, 4] },
  thick: { scale: [10, 0.5, 10] },
  scaled: { scale: [7.3, 0.37, 3.1], translation: [1.3, 0.7, -2.2] },
  rotated: { scale: [10, 0.1, 10], rotation: [0, 0.38268343, 0, 0.92387953], translation: [0.3, 0.1, 0.2] },
};

const KINDS = {
  attach: { kind: 'attach', to: 'floor', side: '+y' },
  'attach -x': { kind: 'attach', to: 'floor', side: '-x', offset: 0.013 },
  flush: { kind: 'flush', to: 'floor', side: '+y', offset: 0.007 },
  align: { kind: 'align', to: 'floor', axis: 'y', at: 'max', offset: 0.1 },
  centered: { kind: 'centered', to: 'floor', axes: ['x', 'z'] },
  gap: { kind: 'gap', to: 'floor', side: '+y', offset: 0.05 },
  level: { kind: 'level', at: 'bottom', y: 0.55 },
  connect: { kind: 'connect', to: 'floor', fromPort: 'in', toPort: 'out', offset: 0.01, roll: 30 },
};

const PARENTS = {
  none: {},
  moved: { parent: 'rig' },
};

function recipeFor({ floor, relation, parented, floorTranslation }) {
  const placed = parented ? { parent: 'rig' } : {};
  return {
    format: 'crucible.scene', schemaVersion: 1,
    geometries: [{ id: 'box', type: 'box', bevel: 0 }],
    materials: [{ id: 'paint', color: [1, 0, 0] }],
    nodes: [
      { id: 'rig', geometry: 'box', material: 'paint', translation: [0.3, 0.2, -0.7], rotation: [0.1305262, 0.2610524, 0.0, 0.9565], scale: [1.7, 1.3, 0.9] },
      { id: 'floor', geometry: 'box', material: 'paint', ...placed, ...floor, ...(floorTranslation ? { translation: floorTranslation } : {}), ports: { out: { position: [0.5, 0.2, 0], normal: [1, 0, 0], up: [0, 1, 0] } } },
      { id: 'part', geometry: 'box', material: 'paint', ...placed, scale: [0.4, 0.3, 0.2], ports: { in: { position: [-0.5, 0, 0], normal: [-1, 0, 0], up: [0, 1, 0] } }, relations: [relation] },
      { id: 'spare', geometry: 'box', material: 'paint', translation: [5, 0, 0] },
    ],
  };
}

function placedBytes(scene) {
  const part = scene.exportRecipe().nodes.find(node => node.id === 'part');
  return JSON.stringify([part.translation, part.rotation, part.scale]);
}

function placedVector(scene) {
  const part = scene.exportRecipe().nodes.find(node => node.id === 'part');
  return [...part.translation, ...(part.rotation ?? [])];
}

function noOpApply(scene) {
  scene.apply([{ type: 'set-node', id: 'spare', translation: [5, 0, 0] }], { expectedRevision: scene.revision });
}

function drift(scene, firstVector) {
  return Math.max(...placedVector(scene).map((value, index) => Math.abs(value - firstVector[index])));
}

for (const [floorName, floor] of Object.entries(FLOORS)) {
  for (const [kindName, relation] of Object.entries(KINDS)) {
    for (const [parentName, parent] of Object.entries(PARENTS)) {
      test(`a solved ${kindName} relation on a ${floorName} floor (parent ${parentName}) is byte-identical after no-op applies`, () => {
        const scene = createAgentScene(recipeFor({ floor, relation, parented: Boolean(parent.parent) }));
        const first = placedBytes(scene);
        const firstVector = placedVector(scene);
        let worst = 0;
        for (let count = 1; count <= 50; count++) {
          noOpApply(scene);
          worst = Math.max(worst, drift(scene, firstVector));
          if (count === 1 || count === 2 || count === 50) {
            assert.equal(placedBytes(scene), first, `after ${count} no-op applies (worst drift so far ${worst})`);
          }
        }
        if (process.env.PROBE_DRIFT) console.log(`DRIFT ${kindName} | ${floorName} | ${parentName} | ${worst}`);
      });
    }
  }
}

function floorMoveScene(kind = 'attach') {
  return createAgentScene(recipeFor({ floor: FLOORS.thin, relation: KINDS[kind], parented: false }));
}

function partY(scene) {
  return scene.exportRecipe().nodes.find(node => node.id === 'part').translation[1];
}

function moveFloorY(scene, y) {
  scene.apply([{ type: 'set-node', id: 'floor', translation: [0, y, 0] }], { expectedRevision: scene.revision });
}

test('moving the floor by 1e-3 and 1e-6 moves the attached part by the same step', () => {
  const scene = floorMoveScene();
  moveFloorY(scene, 0);
  const base = partY(scene);
  moveFloorY(scene, 1e-3);
  assert.ok(Math.abs(partY(scene) - base - 1e-3) < 1e-6);
  moveFloorY(scene, 1e-3 + 1e-5);
  assert.ok(Math.abs(partY(scene) - base - 1.01e-3) < 1e-6);
  moveFloorY(scene, 1e-3 + 1e-5 + 1e-6);
  assert.ok(Math.abs(partY(scene) - base - 1.011e-3) < 5e-7, 'a 1e-6 step registers');
});

test('a thousand sub-tolerance floor moves end where one move of the summed distance ends', () => {
  const step = 1e-9;
  const stepped = floorMoveScene();
  moveFloorY(stepped, 0);
  const start = partY(stepped);
  for (let count = 1; count <= 1000; count++) {
    moveFloorY(stepped, step * count);
  }
  const jumped = floorMoveScene();
  moveFloorY(jumped, step * 1000);
  assert.ok(Math.abs(partY(stepped) - partY(jumped)) <= 1e-6, 'the walk ends within the tolerance of the jump');
  assert.ok(Math.abs(partY(stepped) - start) <= 1e-6);
  moveFloorY(stepped, 1e-3);
  moveFloorY(jumped, 1e-3);
  assert.ok(Math.abs(partY(stepped) - partY(jumped)) <= 1e-6, 'a later real move catches up fully');
});

test('restoring the revision before a no-op apply gives the solved state byte for byte, and a no-op apply adds no change', () => {
  const scene = createAgentScene(recipeFor({ floor: FLOORS.thin, relation: KINDS.attach, parented: false }));
  const solved = placedBytes(scene);
  const solvedRevision = scene.revision;
  const solvedNodes = () => JSON.stringify(scene.exportRecipe().nodes.filter(node => node.id !== 'rig'));
  const solvedRecipe = solvedNodes();
  noOpApply(scene);
  assert.equal(solvedNodes(), solvedRecipe, 'the recipe bytes did not change on a no-op apply');
  moveFloorY(scene, 0.5);
  assert.notEqual(placedBytes(scene), solved);
  scene.restoreRevision(solvedRevision, { expectedRevision: scene.revision });
  assert.equal(placedBytes(scene), solved);
  noOpApply(scene);
  assert.equal(placedBytes(scene), solved);
});

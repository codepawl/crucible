import './support/load-agent-scene-modules.mjs';
import assert from 'node:assert/strict';
import test from 'node:test';
import { createAgentScene } from '../src/agent-scene.js';
import { createStudioController } from '../src/studio.js';
import { createMeshEditor } from '../src/studio-mesh-edit.js';
import { runnerOf } from '../src/studio-mesh-select-run.js';
import {
  SELECT_BY_ENTRIES,
  runSelectEntry,
  selectEntryAvailability,
  selectEntryById,
  selectionMessage,
} from '../src/studio-mesh-select-entries.js';

// The Select by entries of mesh edit mode (#3873): the mode each needs, the rule it calls and the count message, then the menu rows.
function mountBox() {
  const scene = createAgentScene({
    format: 'crucible.scene',
    schemaVersion: 1,
    materials: [{ id: 'grey', color: [0.6, 0.6, 0.6] }],
    geometries: [{ id: 'shape', type: 'mesh', base: { type: 'box', bevel: 0 } }],
    nodes: [{ id: 'hero', geometry: 'shape', material: 'grey' }],
    camera: { eye: [0.8, 1.4, 4.5], target: [0, 0, 0], up: [0, 1, 0], fov: 45, near: 0.1, far: 100 },
  });
  const controller = createStudioController({ scene, viewportWidth: 800, viewportHeight: 600 });
  controller.selectNode('hero');
  const editor = createMeshEditor({ controller, getRenderer: () => ({}), updatePart: () => {} });
  editor.enter();
  return { controller, editor };
}

async function run(editor, id, options) {
  return runSelectEntry(selectEntryById(id), editor, options);
}

test('every entry names its modes, a library rule and a unique id', () => {
  const ids = new Set(SELECT_BY_ENTRIES.map(candidate => candidate.id));
  assert.equal(ids.size, SELECT_BY_ENTRIES.length);
  for (const candidate of SELECT_BY_ENTRIES) {
    assert.ok(candidate.modes.length > 0 && candidate.modes.every(mode => ['vertex', 'edge', 'face'].includes(mode)), candidate.id);
    assert.equal(typeof candidate.rule, 'string');
    assert.equal(typeof runnerOf(candidate.id), 'function', candidate.id);
  }
  assert.deepEqual([...new Set(SELECT_BY_ENTRIES.map(candidate => candidate.group))], ['Problems', 'Direction', 'Shape', 'Similar', 'Walk', 'Expand', 'Pattern']);
});

test('availability explains itself: outside edit mode, in the wrong mode and with nothing selected', () => {
  const facing = selectEntryById('direction:up');
  assert.match(selectEntryAvailability(facing, { active: false }).reason, /Enter edit mode/);
  const wrongMode = selectEntryAvailability(facing, { active: true, mode: 'edge', selectedCount: 0 });
  assert.equal(wrongMode.enabled, false);
  assert.match(wrongMode.reason, /face mode; this is edge mode/);
  const linked = selectEntryById('linked');
  assert.match(selectEntryAvailability(linked, { active: true, mode: 'vertex', selectedCount: 0 }).reason, /Select vertices first/);
  assert.equal(selectEntryAvailability(linked, { active: true, mode: 'vertex', selectedCount: 2 }).enabled, true);
  assert.equal(selectionMessage('face', 1), '1 face selected');
  assert.equal(selectionMessage('vertex', 3), '3 vertices selected');
});

test('Facing up selects the one top face of a box and Shift adds to the selection', async () => {
  const { editor } = mountBox();
  editor.setMode('face');
  assert.deepEqual(await run(editor, 'direction:up'), { ok: true, count: 1, message: '1 face selected' });
  const top = editor.selection.indices;
  const added = await run(editor, 'direction:down', { extend: true });
  assert.equal(added.count, 2);
  assert.ok(editor.selection.indices.includes(top[0]));
  const replaced = await run(editor, 'direction:right');
  assert.equal(replaced.count, 1);
  assert.notDeepEqual(editor.selection.indices, top);
});

test('rules that start from the selection grow, link, mirror and thin it', async () => {
  const { editor } = mountBox();
  editor.setMode('face');
  await run(editor, 'direction:up');
  assert.equal((await run(editor, 'mirror:y')).count, 1);
  assert.equal((await run(editor, 'linked')).count, 6);
  assert.equal((await run(editor, 'checker')).count, 3);
  assert.equal((await run(editor, 'random')).count, 1);
  editor.selectNone();
  const refused = await run(editor, 'linked');
  assert.equal(refused.ok, false);
  assert.match(refused.message, /Select faces first/);
});

test('side and linked-up-to entries work from one active face and say why they refuse', async () => {
  const { editor } = mountBox();
  editor.setMode('face');
  await run(editor, 'direction:up');
  assert.equal((await run(editor, 'side:y:less')).count, 5);
  await run(editor, 'direction:up');
  assert.equal((await run(editor, 'side:y:greater')).count, 0);
  await run(editor, 'direction:up');
  assert.equal((await run(editor, 'side:y:aligned')).count, 1);
  assert.equal((await run(editor, 'linked:angle')).count, 1);
  assert.equal((await run(editor, 'linked:material')).count, 6);
  const noSeams = await run(editor, 'linked:seam');
  assert.equal(noSeams.ok, false);
  assert.match(noSeams.message, /seam marks/);
  await run(editor, 'direction:up');
  await run(editor, 'direction:down', { extend: true });
  const two = await run(editor, 'side:x:greater');
  assert.equal(two.ok, false);
  assert.match(two.message, /one face the inner rule selects, but it selects 2/);
  editor.setMode('edge');
  assert.equal((await run(editor, 'side:x:greater')).ok, false);
});

test('edge and vertex entries run in their own element kind', async () => {
  const { editor } = mountBox();
  editor.setMode('edge');
  assert.equal((await run(editor, 'along:x')).count, 4);
  assert.equal((await run(editor, 'loop')).count, 4);
  assert.equal((await run(editor, 'ring')).count, 4);
  assert.equal((await run(editor, 'similar:edge:length')).count, 12);
  assert.equal((await run(editor, 'sharp')).count, 12);
  const wrongMode = await run(editor, 'direction:up');
  assert.equal(wrongMode.ok, false);
  editor.setMode('vertex');
  assert.equal((await run(editor, 'similar:vertex:valence')).count, 8);
  assert.equal((await run(editor, 'grow')).count, 8);
});

test('problem entries load the checker and select nothing on a clean mesh', async () => {
  const { editor } = mountBox();
  editor.setMode('edge');
  assert.deepEqual(await run(editor, 'problem:non-manifold-edge'), { ok: true, count: 0, message: '0 edges selected' });
  editor.setMode('vertex');
  assert.equal((await run(editor, 'problem:loose-vertex')).count, 0);
  editor.setMode('face');
  assert.equal((await run(editor, 'problem:loose-vertex')).ok, false);
});

test('a refusal from the library reaches the message', async () => {
  const { editor } = mountBox();
  editor.setMode('vertex');
  editor.selectNone();
  const refused = await runSelectEntry(selectEntryById('similar:vertex:normal'), editor);
  assert.equal(refused.ok, false);
  assert.ok(refused.message.length > 0);
  assert.equal((await runSelectEntry(selectEntryById('direction:up'), null)).ok, false);
});

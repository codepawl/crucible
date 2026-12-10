import './support/load-agent-scene-modules.mjs';
import assert from 'node:assert/strict';
import test from 'node:test';
import { createStudio } from '../src/studio.js';
import { describeStatus, faceRuleItem } from '../src/studio-face-rule-tab.js';
import { registeredStudioTabs } from '../src/studio-registry.js';
import { createFakeRenderer, dispatch, installStudioDom } from './support/studio-dom.mjs';

const CAMERA = { eye: [0.8, 1.4, 4.5], target: [0, 0, 0], up: [0, 1, 0], fov: 45, near: 0.1, far: 100 };
// A triangle on the edge between vertices 0 and 1 gives the mesh problems tab a three-face pick to select.
const THIRD_FACE_ON_AN_EDGE = { op: 'make_face', vertices: [0, 1, 6] };

function recipe() {
  return {
    format: 'crucible.scene',
    schemaVersion: 1,
    materials: [{ id: 'grey', color: [0.6, 0.6, 0.6] }],
    geometries: [{ id: 'shape', type: 'mesh', base: { type: 'box', bevel: 0 }, edits: [THIRD_FACE_ON_AN_EDGE] }],
    nodes: [{ id: 'hero', geometry: 'shape', material: 'grey' }],
    camera: CAMERA,
  };
}

test('the tab is registered for Build', () => {
  const tab = registeredStudioTabs().find(candidate => candidate.id === 'face-rule');
  assert.equal(tab.label, 'Face rule');
  assert.deepEqual(tab.workspaces.map(workspace => workspace.id), ['build']);
});

test('the status line says exact, or how far off the closest rule is', () => {
  assert.match(describeStatus({ exact: true }), /^Exact: .*rebuilt/);
  assert.match(describeStatus({ exact: false, recall: 0.5, precision: 0.25 }), /50% of the picked faces .* 25% of what it selects/);
});

test('the context item carries the sentence as its label and the rule for a select field', () => {
  const item = faceRuleItem('hero', { sentence: 'the 3 faces facing up', rule: { normal: [0, 1, 0], maxAngle: 5 }, exact: true });
  assert.deepEqual(item, { kind: 'faces', id: 'hero', label: 'the 3 faces facing up', rule: { normal: [0, 1, 0], maxAngle: 5 }, exact: true });
});

test('picked faces are described, attached to the next message and removed, with no recipe change', async testContext => {
  const dom = installStudioDom();
  const added = [];
  const removed = [];
  globalThis.crucibleShell = { agentContext: { addToChat: items => added.push(...items), removeFromChat: items => removed.push(...items) } };
  const studio = createStudio(dom.container, { recipe: recipe(), renderer: createFakeRenderer() });
  testContext.after(() => {
    studio.dispose();
    dom.uninstall();
    delete globalThis.crucibleShell;
  });
  const root = dom.container.firstElementChild;
  studio.renderNow();
  studio.controller.selectNode('hero');

  studio.setActiveTab('face-rule');
  const panel = root.querySelector('.crucible-studio-facerule');
  assert.match(panel.querySelector('.crucible-studio-facerule-empty').textContent, /Press Tab to edit the mesh/);

  // The mesh problems tab selects the three faces on the shared edge and enters Edit mode.
  studio.setActiveTab('mesh-problems');
  dom.runAnimationFrames(0);
  dom.runTimers();
  await dom.settle();
  const row = root.querySelectorAll('.crucible-studio-problems-row').find(candidate => candidate.dataset.code === 'non-manifold-edge');
  dispatch(row, 'click');
  await dom.settleUntil(() => root.dataset.meshEdit === 'true' && /Selected/.test(root.querySelector('.crucible-studio-status').textContent));
  const historyBefore = JSON.stringify(studio.controller.exportRecipe());

  studio.setActiveTab('face-rule');
  assert.match(panel.querySelector('.crucible-studio-facerule-status').textContent, /^3 faces picked\.$/);
  dispatch(panel.querySelector('.crucible-studio-facerule-describe'), 'click');
  await dom.settleUntil(() => panel.querySelector('.crucible-studio-facerule-sentence').textContent !== '');
  const sentence = panel.querySelector('.crucible-studio-facerule-sentence').textContent;
  assert.match(sentence, /face/);
  const ruleJson = panel.querySelector('.crucible-studio-facerule-rule').textContent;
  assert.doesNotThrow(() => JSON.parse(ruleJson));

  dispatch(panel.querySelector('.crucible-studio-facerule-attach'), 'click');
  assert.equal(added.length, 1);
  assert.equal(added[0].kind, 'faces');
  assert.equal(added[0].id, 'hero');
  assert.equal(added[0].label, sentence.slice(0, 120));
  assert.equal(JSON.stringify(added[0].rule), ruleJson);
  assert.equal(panel.querySelector('.crucible-studio-facerule-chip').hidden, false);

  dispatch(panel.querySelector('.crucible-studio-facerule-remove'), 'click');
  assert.equal(removed.length, 1);
  assert.equal(panel.querySelector('.crucible-studio-facerule-chip').hidden, true);
  assert.equal(JSON.stringify(studio.controller.exportRecipe()), historyBefore, 'describing and attaching never edit the recipe');
});

import './support/load-agent-scene-modules.mjs';
import assert from 'node:assert/strict';
import test from 'node:test';
import { createStudio } from '../src/studio.js';
import { faceRuleMessageBlock, getAgentAttachment, setAgentAttachment, takeAgentAttachmentText } from '../src/studio-agent-attachments.js';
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

const RULE_RESULT = { sentence: 'the 3 faces facing up', rule: { normal: [0, 1, 0], maxAngle: 45 }, exact: true, robust: true };

test('the tab is registered for Build', () => {
  const tab = registeredStudioTabs().find(candidate => candidate.id === 'face-rule');
  assert.equal(tab.label, 'Face rule');
  assert.deepEqual(tab.workspaces.map(workspace => workspace.id), ['build']);
});

test('the status is one short line that says whether the rule holds when the mesh is rebuilt', () => {
  assert.deepEqual(describeStatus({ exact: true, robust: true }), { outcome: 'pass', text: 'Exact, and holds when the mesh is rebuilt' });
  assert.deepEqual(describeStatus({ exact: true, robust: false }), { outcome: 'warning', text: 'Exact on this mesh; may drift after a rebuild' });
  assert.match(describeStatus({ exact: false, recall: 0.5, precision: 0.25 }).text, /^Not exact: finds 50% .* 25%/);
});

test('the context item carries the sentence, the rule and how far to trust it', () => {
  assert.deepEqual(faceRuleItem('hero', RULE_RESULT), { kind: 'faces', id: 'hero', label: RULE_RESULT.sentence, rule: RULE_RESULT.rule, exact: true, robust: true });
});

test('the message block names the part, the sentence, the rule and the quality; taking it clears it', () => {
  const item = faceRuleItem('hero', RULE_RESULT);
  const block = faceRuleMessageBlock(item);
  assert.match(block, /part "hero": the 3 faces facing up/);
  assert.ok(block.includes(JSON.stringify(RULE_RESULT.rule)));
  assert.match(block, /holds when the mesh is rebuilt/);
  setAgentAttachment(item);
  assert.equal(getAgentAttachment(), item);
  assert.ok(takeAgentAttachmentText().includes(JSON.stringify(RULE_RESULT.rule)));
  assert.equal(getAgentAttachment(), null);
  assert.equal(takeAgentAttachmentText(), '');
  assert.throws(() => setAgentAttachment({ kind: 'nodes' }), /kind: "faces"/);
});

test('picked faces are described, attached, sent with the next chat message and the chip clears', async testContext => {
  const dom = installStudioDom();
  const sent = [];
  globalThis.crucibleShell = {
    agentChat: { send: text => { sent.push(text); return Promise.resolve(); }, stop() {}, subscribe: () => () => {} },
  };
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
  const recipeBefore = JSON.stringify(studio.controller.exportRecipe());

  studio.setActiveTab('face-rule');
  assert.match(panel.querySelector('.crucible-studio-facerule-count').textContent, /^3 faces picked\.$/);
  const describeButton = panel.querySelector('.crucible-studio-facerule-describe');
  assert.equal(describeButton.dataset.primary, 'true', 'Describe is the primary action before a description exists');
  dispatch(describeButton, 'click');
  await dom.settleUntil(() => panel.querySelector('.crucible-studio-facerule-sentence').textContent !== '');
  const sentence = panel.querySelector('.crucible-studio-facerule-sentence').textContent;
  const ruleJson = panel.querySelector('.crucible-studio-facerule-rule pre').textContent;
  assert.doesNotThrow(() => JSON.parse(ruleJson));
  assert.equal(panel.querySelector('.crucible-studio-facerule-rule').open, false, 'the rule sits behind a closed disclosure');
  assert.equal(describeButton.hidden, true, 'the Attach button takes over as the primary action');

  dispatch(panel.querySelector('.crucible-studio-facerule-attach'), 'click');
  assert.equal(getAgentAttachment().kind, 'faces');
  assert.equal(panel.querySelector('.crucible-studio-facerule-chip').hidden, false);
  assert.equal(panel.querySelector('.crucible-studio-facerule-chip-label').textContent, 'Will be sent with your next message');

  const field = root.querySelector('.crucible-studio-agent-field');
  field.value = 'paint this part red';
  dispatch(field, 'keydown', { key: 'Enter' });
  await dom.settle();
  assert.equal(sent.length, 1);
  assert.ok(sent[0].startsWith('paint this part red'));
  assert.ok(sent[0].includes(ruleJson), 'the sent text carries the rule');
  assert.ok(sent[0].includes('part "hero"'));
  assert.ok(root.querySelectorAll('.crucible-studio-agent-message').some(message => message.textContent.includes(ruleJson)), 'the chat shows what was sent');
  assert.equal(panel.querySelector('.crucible-studio-facerule-chip').hidden, true, 'the chip clears after the send');
  assert.equal(getAgentAttachment(), null);
  assert.equal(JSON.stringify(studio.controller.exportRecipe()), recipeBefore, 'describing and attaching never edit the recipe');
});

test('without a Studio chat, a host that takes context gets the item and its removal', async testContext => {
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
  studio.setActiveTab('mesh-problems');
  dom.runAnimationFrames(0);
  dom.runTimers();
  await dom.settle();
  const row = root.querySelectorAll('.crucible-studio-problems-row').find(candidate => candidate.dataset.code === 'non-manifold-edge');
  dispatch(row, 'click');
  await dom.settleUntil(() => root.dataset.meshEdit === 'true' && /Selected/.test(root.querySelector('.crucible-studio-status').textContent));
  studio.setActiveTab('face-rule');
  const panel = root.querySelector('.crucible-studio-facerule');
  dispatch(panel.querySelector('.crucible-studio-facerule-describe'), 'click');
  await dom.settleUntil(() => panel.querySelector('.crucible-studio-facerule-sentence').textContent !== '');
  dispatch(panel.querySelector('.crucible-studio-facerule-attach'), 'click');
  assert.equal(added.length, 1);
  assert.equal(added[0].kind, 'faces');
  assert.equal(getAgentAttachment(), null, 'the Studio chat slot is not used');
  dispatch(panel.querySelector('.crucible-studio-facerule-remove'), 'click');
  assert.equal(removed.length, 1);
  assert.equal(panel.querySelector('.crucible-studio-facerule-chip').hidden, true);
});

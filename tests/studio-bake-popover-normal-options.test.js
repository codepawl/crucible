import assert from 'node:assert/strict';
import test from 'node:test';
import { createBakePopover } from '../src/studio-bake-popover.js';
import { byDataset, dispatch, installStudioDom } from './support/studio-dom.mjs';

function openPopover(testContext) {
  const dom = installStudioDom();
  testContext.after(() => dom.uninstall());
  const bakeRequests = [];
  const popover = createBakePopover({
    documentReference: dom.document,
    createIcon: iconName => {
      const icon = dom.document.createElement('svg');
      icon.dataset.icon = iconName;
      return icon;
    },
    onStartBake: async request => {
      bakeRequests.push(request);
      return { summary: `Baked ${request.kind}` };
    },
  });
  return { dom, popover, bakeRequests };
}

function typeInto(popover, datasetKey, text) {
  const input = byDataset(popover.element, datasetKey, 'true');
  input.value = text;
  dispatch(input, 'input');
  return input;
}

test('the normal bake fields sit directly above the Bake Normal button and start empty', testContext => {
  const { popover } = openPopover(testContext);
  const rayDistanceInput = byDataset(popover.element, 'bakeRayDistance', 'true');
  const edgePaddingInput = byDataset(popover.element, 'bakeEdgePadding', 'true');
  assert.equal(rayDistanceInput.value, '');
  assert.equal(edgePaddingInput.value, '');
  assert.equal(rayDistanceInput.getAttribute('placeholder'), 'Default');
  const fieldRow = rayDistanceInput.parentNode.parentNode;
  assert.equal(edgePaddingInput.parentNode.parentNode, fieldRow);
  const normalButton = byDataset(popover.element, 'bakeKind', 'normal');
  assert.equal(fieldRow.nextSibling ?? fieldRow.nextElementSibling, normalButton.parentNode);
});

test('empty fields send no ray distance or edge padding', async testContext => {
  const { popover, bakeRequests } = openPopover(testContext);
  await popover.startBake('normal');
  assert.deepEqual(Object.keys(bakeRequests[0].options).sort(), ['rays', 'resolution']);
});

test('typed values reach the normal bake as rayDistance and bleed, and no other kind', async testContext => {
  const { popover, bakeRequests } = openPopover(testContext);
  typeInto(popover, 'bakeRayDistance', '0.25');
  typeInto(popover, 'bakeEdgePadding', '8');
  await popover.startBake('normal');
  await popover.startBake('ao');
  await popover.startBake('lightmap');
  assert.equal(bakeRequests[0].options.rayDistance, 0.25);
  assert.equal(bakeRequests[0].options.bleed, 8);
  assert.equal('rayDistance' in bakeRequests[1].options, false);
  assert.equal('bleed' in bakeRequests[1].options, false);
  assert.equal('rayDistance' in bakeRequests[2].options, false);
  assert.equal('bleed' in bakeRequests[2].options, false);
});

test('out of range values clamp like the sibling fields and clearing a field sends nothing again', async testContext => {
  const { popover, bakeRequests } = openPopover(testContext);
  typeInto(popover, 'bakeEdgePadding', '500');
  typeInto(popover, 'bakeRayDistance', '-3');
  assert.equal(popover.getSettings().normalEdgePadding, 64);
  assert.equal(popover.getSettings().normalRayDistance, 1e-9);
  typeInto(popover, 'bakeEdgePadding', '2.6');
  assert.equal(popover.getSettings().normalEdgePadding, 3);
  typeInto(popover, 'bakeEdgePadding', '0');
  assert.equal(popover.getSettings().normalEdgePadding, 0);
  typeInto(popover, 'bakeEdgePadding', '');
  typeInto(popover, 'bakeRayDistance', 'abc');
  await popover.startBake('normal');
  assert.equal('bleed' in bakeRequests[0].options, false);
  assert.equal('rayDistance' in bakeRequests[0].options, false);
});

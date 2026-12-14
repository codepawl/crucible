import './support/load-agent-scene-modules.mjs';
import assert from 'node:assert/strict';
import test from 'node:test';
import { createStudio } from '../src/studio.js';
import { createFakeRenderer, dispatch, installStudioDom } from './support/studio-dom.mjs';
import { baseRecipe, createHost, installImageDecoder, installImmediateScheduler, tinyPng } from './support/studio-import-fixtures.mjs';

function mountWithSetRow(testContext) {
  installImmediateScheduler(testContext);
  installImageDecoder(testContext);
  const dom = installStudioDom();
  const host = createHost();
  const container = dom.document.createElement('div');
  dom.document.body.append(container);
  const studio = createStudio(container, { recipe: baseRecipe(), renderer: createFakeRenderer(), catalog: host.hooks });
  testContext.after(() => {
    studio.dispose();
    dom.uninstall();
  });
  const root = container.firstElementChild;
  const row = root.querySelectorAll('div').find(element => element.dataset.textureSetRow === 'true');
  return { dom, host, studio, root, row, status: () => root.querySelector('.crucible-studio-status').textContent };
}

function imageFile(name, size) {
  return { name, bytes: tinyPng(size, size) };
}

async function dropFiles({ dom, row, status }, files) {
  dispatch(row, 'drop', { dataTransfer: { files } });
  await dom.settleUntil(() => status() !== '');
}

test('Add texture set puts every recognised map on the material in one undo step and lists the skipped files', async testContext => {
  const session = mountWithSetRow(testContext);
  assert.ok(session.row, 'the Texture maps list ends with the Add texture set row');
  session.studio.controller.selectNode('floor');
  const before = JSON.stringify(session.studio.controller.exportRecipe());
  await dropFiles(session, [
    imageFile('wall_BaseColor.png', 2),
    imageFile('wall_Normal_DX.png', 3),
    imageFile('wall_Normal_GL.png', 4),
    imageFile('wall_roughness.png', 5),
    imageFile('wall_ao.png', 6),
    imageFile('wall_emissive.png', 7),
    imageFile('thumbnail.png', 8),
  ]);
  const grass = session.studio.controller.exportRecipe().materials.find(material => material.id === 'grass');
  for (const field of ['colorMap', 'normalMap', 'roughnessMap', 'occlusionMap']) {
    assert.match(grass[field], /^[a-f0-9]{64}$/, `${field} is set`);
  }
  assert.equal(grass.metallicMap, undefined);
  assert.equal(grass.heightMap, undefined);
  assert.equal(grass.normalConvention, undefined, 'the OpenGL normal map was used');
  assert.equal(grass.roughness, 1, 'a roughness map drives the surface directly, as with a single import');
  assert.deepEqual(session.host.storeCalls.map(call => call.name).sort(), ['wall_BaseColor.png', 'wall_Normal_GL.png', 'wall_ao.png', 'wall_roughness.png']);
  const text = session.status();
  assert.match(text, /^Texture set: 4 maps set \(base colour, normal, roughness, occlusion\)\./);
  assert.match(text, /wall_Normal_DX\.png \(an OpenGL normal map/);
  assert.match(text, /thumbnail\.png \(the name has no map word/);
  assert.match(text, /wall_emissive\.png \(a material has no emission image slot yet\)/);
  const controller = session.studio.controller;
  controller.undo();
  assert.equal(JSON.stringify(controller.exportRecipe()), before, 'one undo takes the whole set back');
  assert.equal(controller.canUndo, false, 'the set was a single step');
});

test('a set with no recognised map assigns nothing and says what to name the files', async testContext => {
  const session = mountWithSetRow(testContext);
  session.studio.controller.selectNode('floor');
  const before = JSON.stringify(session.studio.controller.exportRecipe());
  await dropFiles(session, [imageFile('photo.png', 2)]);
  assert.equal(JSON.stringify(session.studio.controller.exportRecipe()), before);
  assert.equal(session.studio.controller.canUndo, false);
  assert.match(session.status(), /^No map was set\. Skipped photo\.png \(the name has no map word/);
});

test('a refused file is skipped with its own reason while the rest of the set still lands', async testContext => {
  const session = mountWithSetRow(testContext);
  session.studio.controller.selectNode('floor');
  await dropFiles(session, [imageFile('a_albedo.png', 2), { name: 'a_normal.png', bytes: new TextEncoder().encode('not an image') }]);
  const grass = session.studio.controller.exportRecipe().materials.find(material => material.id === 'grass');
  assert.match(grass.colorMap, /^[a-f0-9]{64}$/);
  assert.equal(grass.normalMap, undefined);
  assert.match(session.status(), /1 map set \(base colour\)\. Skipped a_normal\.png \(a_normal\.png is not a file Studio can import/);
});

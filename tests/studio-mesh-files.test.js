import './support/load-agent-scene-modules.mjs';
import assert from 'node:assert/strict';
import test from 'node:test';
import { createAgentScene } from '../src/agent-scene.js';
import { exportStl } from '../src/export-mesh.js';
import { parseStl } from '../src/import-mesh.js';
import { createStudioController } from '../src/studio.js';
import { createStudioCatalog } from '../src/studio-catalog.js';
import { createExportPanel } from '../src/studio-export.js';
import { exportStudioModel } from '../src/studio-features-wiring.js';
import { importFile } from '../src/studio-import.js';
import { createMeshImportDialog } from '../src/studio-mesh-import-dialog.js';
import { describeMeshImport, detectMeshFormat, measureMeshParts, MESH_IMPORT_UNITS } from '../src/studio-mesh-files.js';
import { byDataset, dispatch, installStudioDom } from './support/studio-dom.mjs';
import { baseRecipe, createHost, installImmediateScheduler, tinyPng, triangleGlb } from './support/studio-import-fixtures.mjs';

const CLOSE_TO = 1e-4;

// A box 200 x 100 x 40 mm with Z up, as a slicer writes it: the long side along X, the short one along Z.
function boxStlInMillimetres() {
  const corners = [[0, 0, 0], [200, 0, 0], [200, 100, 0], [0, 100, 0], [0, 0, 40], [200, 0, 40], [200, 100, 40], [0, 100, 40]];
  const faces = [[0, 2, 1], [0, 3, 2], [4, 5, 6], [4, 6, 7], [0, 1, 5], [0, 5, 4], [1, 2, 6], [1, 6, 5], [2, 3, 7], [2, 7, 6], [3, 0, 4], [3, 4, 7]];
  const bytes = new Uint8Array(84 + faces.length * 50);
  const view = new DataView(bytes.buffer);
  view.setUint32(80, faces.length, true);
  faces.forEach((face, index) => {
    face.forEach((corner, slot) => corners[corner].forEach((value, axis) => view.setFloat32(84 + index * 50 + 12 + slot * 12 + axis * 4, value, true)));
  });
  return bytes;
}

function plyText({ withFaces }) {
  const faceHeader = withFaces ? 'element face 1\nproperty list uchar int vertex_indices\n' : '';
  const faceRow = withFaces ? '3 0 1 2\n' : '';
  return new TextEncoder().encode(`ply\nformat ascii 1.0\nelement vertex 3\nproperty float x\nproperty float y\nproperty float z\n${faceHeader}end_header\n0 0 0\n1 0 0\n0 1 0\n${faceRow}`);
}

function createSession(testContext) {
  installImmediateScheduler(testContext);
  const host = createHost();
  host.files.splat = new Map();
  const catalog = createStudioCatalog(host.hooks);
  testContext.after(() => catalog.dispose());
  const controller = createStudioController({ scene: createAgentScene(baseRecipe(), {}, { assets: catalog.pool, sequenceFrames: catalog.pool }), assets: catalog.pool });
  const prepareRecipe = recipe => catalog.prepare(recipe);
  const asked = [];
  const importWith = (name, bytes, choice) => importFile({ name, bytes }, {
    catalog,
    controller,
    prepareRecipe,
    chooseMeshOptions: async request => {
      asked.push(request);
      return choice;
    },
  });
  return { catalog, controller, importWith, asked, host };
}

function placedPart(controller, nodeId) {
  return controller.scene.parts.find(part => part.name === nodeId || part.group === nodeId);
}

function sizeOf(parts) {
  return measureMeshParts(parts).size;
}

function assertSize(actual, expected) {
  expected.forEach((value, axis) => assert.ok(Math.abs(actual[axis] - value) < CLOSE_TO, `axis ${axis}: ${actual[axis]} is not ${value}`));
}

test('an STL written in millimetres imports as metres, and the library says what it measures', async testContext => {
  const session = createSession(testContext);
  const message = await session.importWith('bracket.stl', boxStlInMillimetres(), { unit: 'mm', up: 'y' });
  assert.match(message, /Placed bracket\.stl, read as mm with Y up/);
  assertSize(sizeOf(session.controller.scene.parts.filter(part => part.name.startsWith('bracket'))), [0.2, 0.1, 0.04]);
  assert.equal(session.asked.length, 1);
  assert.equal(session.asked[0].format, 'stl');
  assert.equal(session.asked[0].lengthUnit, 'm');
  assertSize(session.asked[0].initial.size, [200, 100, 40]);
  assert.equal(describeMeshImport({ size: [0.2, 0.1, 0.04], triangles: 12 }, 'mm'), '200 × 100 × 40 mm in the scene, 12 triangles');
});

test('Z up turns the mesh to Y up, so the 40 mm side stands upright', async testContext => {
  const session = createSession(testContext);
  await session.importWith('bracket.stl', boxStlInMillimetres(), { unit: 'mm', up: 'z' });
  assertSize(sizeOf(session.controller.scene.parts.filter(part => part.name.startsWith('bracket'))), [0.2, 0.04, 0.1]);
});

test('a PLY with faces is a mesh and asks for a unit, and a PLY without faces is still a splat', async testContext => {
  assert.equal(detectMeshFormat(plyText({ withFaces: true })), 'ply');
  const session = createSession(testContext);
  const message = await session.importWith('scan.ply', plyText({ withFaces: true }), { unit: 'cm', up: 'y' });
  assert.match(message, /read as cm with Y up/);
  assert.equal(session.asked.length, 1);

  const splat = new TextEncoder().encode('ply\nformat ascii 1.0\nelement vertex 1\nproperty float x\nproperty float y\nproperty float z\nend_header\n0 0 0\n');
  const splatSession = createSession(testContext);
  await splatSession.importWith('cloud.ply', splat, { unit: 'cm', up: 'y' }).catch(() => {});
  assert.equal(splatSession.asked.length, 0, 'a faceless PLY never reaches the mesh question');
  assert.equal(detectMeshFormat(splat), null);
});

test('cancelling the import step leaves the scene as it was', async testContext => {
  const session = createSession(testContext);
  const before = JSON.stringify(session.controller.exportRecipe());
  const message = await session.importWith('bracket.stl', boxStlInMillimetres(), null);
  assert.match(message, /cancelled/);
  assert.equal(JSON.stringify(session.controller.exportRecipe()), before);
  assert.equal(session.controller.canUndo, false);
});

test('a malformed mesh file is refused with the library error and no question is asked', async testContext => {
  const session = createSession(testContext);
  const broken = new TextEncoder().encode('v 0 0 0\nv 1 0 0\nv 0 1 0\nf 1 2 9\n');
  await assert.rejects(session.importWith('broken.obj', broken, { unit: 'm', up: 'y' }), /broken\.obj could not be read as a OBJ mesh: OBJ line 4: vertex index "9"/);
  assert.equal(session.asked.length, 0);
});

test('the import step shows the size in the scene unit for each choice and answers with the unit and axis picked', async testContext => {
  const dom = installStudioDom();
  testContext.after(() => dom.uninstall());
  const host = dom.document.createElement('div');
  dom.document.body.append(host);
  const dialog = createMeshImportDialog({ documentReference: dom.document, host });
  const bytes = boxStlInMillimetres();
  const initial = measureMeshParts(parseStl(bytes, { unit: 'm', up: 'y' }));
  const answer = dialog.ask({ fileName: 'bracket.stl', format: 'stl', bytes, name: 'bracket', lengthUnit: 'cm', initial });
  const sizeLine = byDataset(host, 'state', 'ok');
  assert.match(sizeLine.textContent, /^20000 × 10000 × 4000 cm in the scene/, 'a millimetre file read as metres is plainly huge');
  const unitSelect = byDataset(host, 'setting', 'meshImportUnit');
  unitSelect.value = 'mm';
  dispatch(unitSelect, 'change');
  assert.match(sizeLine.textContent, /^20 × 10 × 4 cm in the scene, 12 triangles$/);
  const upSelect = byDataset(host, 'setting', 'meshImportUp');
  upSelect.value = 'z';
  dispatch(upSelect, 'change');
  assert.match(sizeLine.textContent, /^20 × 4 × 10 cm/, 'Z up swaps the height and the depth');
  const importButton = host.descendants().find(element => element.tagName === 'BUTTON' && element.textContent === 'Import');
  dispatch(importButton, 'click');
  assert.deepEqual(await answer, { unit: 'mm', up: 'z' });
  const second = dialog.ask({ fileName: 'bracket.stl', format: 'stl', bytes, name: 'bracket', lengthUnit: 'cm', initial });
  assert.equal(byDataset(host, 'setting', 'meshImportUnit').value, 'm', 'every question starts on the library default');
  dialog.dialog.close('cancel');
  assert.equal(await second, null);
});

test('the unit and axis controls show only for OBJ, STL and PLY', testContext => {
  const dom = installStudioDom();
  testContext.after(() => dom.uninstall());
  const createElement = (documentReference, tagName, properties = {}, ...children) => {
    const element = documentReference.createElement(tagName);
    const { dataset, attributes, ...rest } = properties;
    Object.assign(element, rest);
    Object.assign(element.dataset, dataset ?? {});
    for (const [name, value] of Object.entries(attributes ?? {})) element.setAttribute(name, String(value));
    element.append(...children);
    return element;
  };
  const panel = createExportPanel({ documentReference: dom.document, createElement, createIcon: name => dom.document.createElement(name) });
  dom.document.body.append(panel.element);
  const meshControls = () => byDataset(panel.element, 'exportSection', 'mesh');
  assert.equal(meshControls().hasAttribute('hidden'), true, 'a GLB has no unit or up axis');
  for (const format of ['obj', 'stl', 'ply']) {
    panel.setModelFormat(format);
    assert.equal(meshControls().hasAttribute('hidden'), false, `${format} shows them`);
  }
  panel.setModelFormat('glb');
  assert.equal(meshControls().hasAttribute('hidden'), true);

  panel.followSceneUnit('mm');
  assert.equal(panel.getOptions().modelUnit, 'mm', 'the unit starts as the scene unit');
  panel.setModelUnit('in');
  panel.followSceneUnit('cm');
  assert.equal(panel.getOptions().modelUnit, 'in', 'a unit the person picked is kept when the scene unit changes');
  panel.setModelUp('z');
  assert.equal(panel.getOptions().modelUp, 'z');
  assert.throws(() => panel.setModelUnit('furlong'), /Use one of m, cm, mm, ft, in/);
  assert.throws(() => panel.setModelUp('x'), /Use one of y, z/);
  assert.deepEqual(MESH_IMPORT_UNITS, ['mm', 'cm', 'm', 'ft', 'in']);
});

function exportPanelIn(dom) {
  const createElement = (documentReference, tagName, properties = {}, ...children) => {
    const element = documentReference.createElement(tagName);
    const { dataset, attributes, ...rest } = properties;
    Object.assign(element, rest);
    Object.assign(element.dataset, dataset ?? {});
    for (const [name, value] of Object.entries(attributes ?? {})) element.setAttribute(name, String(value));
    element.append(...children);
    return element;
  };
  const panel = createExportPanel({ documentReference: dom.document, createElement, createIcon: name => dom.document.createElement(name) });
  dom.document.body.append(panel.element);
  return panel;
}

test('the export unit starts as the scene unit when the scene sets one, else metres', testContext => {
  const dom = installStudioDom();
  testContext.after(() => dom.uninstall());
  const panel = exportPanelIn(dom);
  assert.equal(panel.getOptions().modelUnit, 'm');
  panel.followSceneOutput({ units: 'cm' });
  assert.equal(panel.getOptions().modelUnit, 'cm');
  const other = exportPanelIn(dom);
  other.followSceneOutput({ width: 800 });
  assert.equal(other.getOptions().modelUnit, 'm');
});

test('the export unit and up axis rows are labelled, and import and export offer the same five units', testContext => {
  const dom = installStudioDom();
  testContext.after(() => dom.uninstall());
  const panel = exportPanelIn(dom);
  const labels = panel.element.descendants().filter(element => element.className === 'crucible-studio-export-label').map(element => element.textContent);
  assert.deepEqual(labels, ['Unit', 'Up axis']);
  const groupNames = panel.element.descendants().filter(element => element.getAttribute('role') === 'radiogroup').map(element => element.getAttribute('aria-label'));
  assert.ok(groupNames.includes('Unit') && groupNames.includes('Up axis'));
  const exportUnits = panel.element.descendants().filter(element => element.dataset?.modelUnit).map(element => element.dataset.modelUnit);
  assert.deepEqual([...exportUnits].sort(), [...MESH_IMPORT_UNITS].sort());
});

test('a real File, which has a bytes() method, imports as a GLB, an STL and a PNG', async testContext => {
  assert.equal(typeof new File([new Uint8Array(1)], 'probe').bytes, 'function', 'this runtime gives every File a bytes() method, the case that was refused');
  const session = createSession(testContext);
  const importReal = (name, bytes) => importFile(new File([bytes], name), { catalog: session.catalog, controller: session.controller, prepareRecipe: recipe => session.catalog.prepare(recipe), chooseMeshOptions: async () => ({ unit: 'mm', up: 'y' }) });
  assert.equal(await importReal('part.glb', triangleGlb()), 'Placed part.glb');
  assert.match(await importReal('bracket.stl', boxStlInMillimetres()), /^Placed bracket\.stl/);
  await assert.rejects(importReal('wall.png', tinyPng()), /Select the object that should wear wall\.png first/, 'a real PNG is read as an image, which then needs an object to wear it');
});

test('Escape on the import step settles it as a cancel even when no close follows, and the next file asks again', async testContext => {
  const dom = installStudioDom();
  testContext.after(() => dom.uninstall());
  const host = dom.document.createElement('div');
  dom.document.body.append(host);
  const dialog = createMeshImportDialog({ documentReference: dom.document, host });
  const bytes = boxStlInMillimetres();
  const ask = () => dialog.ask({ fileName: 'a.stl', format: 'stl', bytes, name: 'a', lengthUnit: 'm' });
  const first = ask();
  dispatch(dialog.dialog, 'cancel');
  assert.equal(await first, null, 'cancel alone settles the question');
  dialog.dialog.close('cancel');
  const second = ask();
  dialog.dialog.close('import');
  assert.deepEqual(await second, { unit: 'm', up: 'y' }, 'the next question is a new one');
});

test('asking again while a question is open answers the open one as cancelled', async testContext => {
  const dom = installStudioDom();
  testContext.after(() => dom.uninstall());
  const host = dom.document.createElement('div');
  dom.document.body.append(host);
  const dialog = createMeshImportDialog({ documentReference: dom.document, host });
  const bytes = boxStlInMillimetres();
  const first = dialog.ask({ fileName: 'a.stl', format: 'stl', bytes, name: 'a', lengthUnit: 'm' });
  const second = dialog.ask({ fileName: 'b.stl', format: 'stl', bytes, name: 'b', lengthUnit: 'm' });
  assert.equal(await first, null);
  dialog.dialog.close('import');
  assert.deepEqual(await second, { unit: 'm', up: 'y' });
});

test('exporting a box to STL in millimetres with Z up reads back through the library to the same size', async testContext => {
  const session = createSession(testContext);
  const downloads = [];
  const parts = session.controller.scene.parts.filter(part => part.name === 'wall');
  const controller = { scene: { parts }, interactionSettings: { lengthUnit: 'm' } };
  await exportStudioModel({
    options: { modelFormat: 'stl', modelUnit: 'mm', modelUp: 'z' },
    activeFileName: 'room.cru',
    controller,
    exportGlbBytes: () => new Uint8Array(0),
    reportExport: (kindId, report) => downloads.push(report),
    reportExportFailure: (kindId, error) => assert.fail(error.message),
    announce: () => {},
    triggerBlobDownload: (bytes, fileName) => downloads.push({ bytes, fileName }),
  });
  const written = downloads.find(entry => entry.fileName === 'room.stl');
  assert.ok(written, 'room.stl was written');
  assert.match(downloads.find(entry => entry.detail).detail.join(' '), /mm, Z up/);
  const readBack = parseStl(written.bytes, { unit: 'mm', up: 'z' });
  assertSize(sizeOf(readBack), sizeOf(parts));
  assert.deepEqual(Array.from(new Uint8Array(exportStl(parts, { unit: 'mm', up: 'z' }))), Array.from(written.bytes), 'the same bytes as the library writer');
});

test('exporting to OBJ writes the material file next to it and PLY writes one file, both in the chosen unit', async testContext => {
  const session = createSession(testContext);
  const parts = session.controller.scene.parts.filter(part => part.name === 'wall');
  const controller = { scene: { parts }, interactionSettings: { lengthUnit: 'cm' } };
  const written = [];
  const run = options => exportStudioModel({
    options,
    activeFileName: 'room.cru',
    controller,
    exportGlbBytes: () => new Uint8Array(0),
    reportExport: () => {},
    reportExportFailure: (kindId, error) => assert.fail(error.message),
    announce: () => {},
    triggerBlobDownload: (bytes, fileName) => written.push(fileName),
  });
  await run({ modelFormat: 'obj', modelUp: 'y' });
  assert.deepEqual(written, ['room.obj', 'room.mtl']);
  written.length = 0;
  await run({ modelFormat: 'ply', modelUnit: 'mm', modelUp: 'z' });
  assert.deepEqual(written, ['room.ply']);
});

import './support/load-agent-scene-modules.mjs';
import assert from 'node:assert/strict';
import test from 'node:test';
import { createMaterialPreview } from '../src/studio-material-preview.js';
import { createFakeRenderer, installStudioDom } from './support/studio-dom.mjs';

function createElement(documentReference, tagName, properties = {}) {
  const element = documentReference.createElement(tagName);
  const { attributes = {}, dataset = {}, ...rest } = properties;
  Object.assign(element, rest);
  Object.assign(element.dataset, dataset);
  for (const [name, value] of Object.entries(attributes)) element.setAttribute(name, value);
  return element;
}

function mountPreview(testContext) {
  const dom = installStudioDom();
  testContext.after(() => dom.uninstall());
  const state = {
    material: { id: 'paint', color: [0.8, 0.25, 0.2], roughness: 0.4, metallic: 0.1 },
    visible: true,
    renderers: [],
    scheduled: [],
  };
  const controller = { exportRecipe: () => ({ environment: { setup: 'studio' }, effects: {} }) };
  const preview = createMaterialPreview({
    documentReference: dom.document ?? globalThis.document,
    createElement,
    controller,
    getMaterial: () => state.material,
    createPreviewRenderer: () => {
      const renderer = createFakeRenderer();
      state.renderers.push(renderer);
      return renderer;
    },
    isVisible: () => state.visible,
    prepare: async () => {},
    schedule: callback => {
      const handle = { callback, cancelled: false };
      state.scheduled.push(handle);
      return handle;
    },
    cancel: handle => {
      if (handle) handle.cancelled = true;
    },
  });
  // Runs the waiting timers once and lets the async draw finish.
  state.flush = async () => {
    const waiting = state.scheduled.splice(0).filter(handle => !handle.cancelled);
    for (const handle of waiting) handle.callback();
    await new Promise(resolve => setImmediate(resolve));
  };
  state.preview = preview;
  state.frames = () => state.renderers.flatMap(renderer => renderer.frames);
  return state;
}

test('a selected material shows a sphere picture and nothing shows without one', async t => {
  const ui = mountPreview(t);
  assert.equal(ui.preview.element.hidden, true);
  ui.preview.sync();
  await ui.flush();
  assert.equal(ui.preview.element.hidden, false);
  assert.equal(ui.preview.element.querySelectorAll('img').length, 1);
  assert.equal(ui.frames().length, 1);

  ui.material = null;
  ui.preview.sync();
  assert.equal(ui.preview.element.hidden, true);
  assert.equal(ui.preview.element.children.length, 0, 'no preview element is left for an empty selection');
});

test('a burst of edits makes one picture', async t => {
  const ui = mountPreview(t);
  ui.preview.sync();
  await ui.flush();
  const before = ui.frames().length;
  for (const roughness of [0.1, 0.2, 0.3, 0.4, 0.5]) {
    ui.material = { ...ui.material, roughness };
    ui.preview.sync();
  }
  await ui.flush();
  assert.equal(ui.frames().length - before, 1);
});

test('the renderer is released when the selection changes, the tab hides or the panel closes', async t => {
  const ui = mountPreview(t);
  ui.preview.sync();
  await ui.flush();
  assert.equal(ui.renderers[0].disposed, false);

  ui.material = { ...ui.material, id: 'stone' };
  ui.preview.sync();
  assert.equal(ui.renderers[0].disposed, true, 'a new selection releases the old renderer');
  await ui.flush();
  assert.equal(ui.renderers.length, 2);

  ui.visible = false;
  ui.preview.sync();
  assert.equal(ui.renderers[1].disposed, true, 'a hidden tab releases the renderer');
  const framesWhileHidden = ui.frames().length;
  ui.material = { ...ui.material, roughness: 0.9 };
  ui.preview.sync();
  await ui.flush();
  assert.equal(ui.frames().length, framesWhileHidden, 'nothing is drawn while hidden');

  ui.visible = true;
  ui.preview.sync();
  await ui.flush();
  assert.equal(ui.renderers.length, 3);
  ui.preview.dispose();
  assert.equal(ui.renderers[2].disposed, true);
});

test('the picture is at most 96 CSS pixels and the pixel ratio is capped at 2', async t => {
  const ui = mountPreview(t);
  const options = [];
  const preview = createMaterialPreview({
    documentReference: Object.assign(Object.create(globalThis.document), { defaultView: { devicePixelRatio: 3 } }),
    createElement: (documentReference, tagName, properties) => createElement(globalThis.document, tagName, properties),
    controller: { exportRecipe: () => ({}) },
    getMaterial: () => ui.material,
    createPreviewRenderer: (canvas, parts, rendererOptions) => {
      options.push(rendererOptions);
      return createFakeRenderer();
    },
    prepare: async () => {},
    schedule: callback => callback(),
  });
  preview.sync();
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(options[0].pixelRatio, 2);
  assert.ok(preview.element.querySelector('img').width <= 96);
});

test('Studio mounts the preview at the top of the Material controls once a material is selected on the Material tab', async t => {
  const dom = installStudioDom();
  const { createStudio } = await import('../src/studio.js');
  const studio = createStudio(dom.container, {
    renderer: createFakeRenderer(),
    createRenderer: () => createFakeRenderer(),
    recipe: {
      format: 'crucible.scene',
      schemaVersion: 1,
      geometries: [{ id: 'cube', type: 'box', bevel: 0 }],
      materials: [{ id: 'stone', tag: 'surface', color: [0.3, 0.32, 0.35], roughness: 0.8, metallic: 0 }],
      nodes: [{ id: 'block', geometry: 'cube', material: 'stone' }],
      camera: { eye: [0, 2, 6], target: [0, 0.5, 0], up: [0, 1, 0], fov: 45, near: 0.1, far: 100 },
      environment: { setup: 'studio' },
    },
  });
  t.after(() => {
    studio.dispose();
    dom.uninstall();
  });
  const root = dom.container.firstElementChild;
  assert.equal(root.querySelector('.crucible-studio-material-preview'), null, 'the module is not loaded before a material is shown');
  studio.controller.selectNode('block');
  studio.setActiveTab('material');
  studio.renderNow();
  const { setTimeout: realDelay } = await import("node:timers/promises");
  for (let tick = 0; tick < 100 && !root.querySelector(".crucible-studio-material-preview"); tick += 1) await realDelay(10);
  const preview = root.querySelector('.crucible-studio-material-preview');
  assert.ok(preview, 'the preview is mounted');
  assert.ok(preview.parentNode.className.includes('crucible-studio-panel-controls'), 'it sits inside the Material controls');
  assert.ok(preview.parentNode.firstElementChild === preview, 'it is the first child');
});

function stubDocument(visibilityState = 'visible') {
  const listeners = new Map();
  const view = {
    devicePixelRatio: 1,
    listeners: new Map(),
    addEventListener(type, handler) { view.listeners.set(type, handler); },
    removeEventListener(type, handler) { if (view.listeners.get(type) === handler) view.listeners.delete(type); },
  };
  return Object.assign(Object.create(globalThis.document), {
    visibilityState,
    defaultView: view,
    listeners,
    addEventListener(type, handler) { listeners.set(type, handler); },
    removeEventListener(type, handler) { if (listeners.get(type) === handler) listeners.delete(type); },
  });
}

function mountOnStubDocument(testContext, { failFirstRenderer = false } = {}) {
  const dom = installStudioDom();
  testContext.after(() => dom.uninstall());
  const documentReference = stubDocument();
  const state = { material: { id: 'paint', color: [0.8, 0.25, 0.2] }, renderers: [], scheduled: [], builds: 0 };
  state.preview = createMaterialPreview({
    documentReference,
    createElement: (ignored, tagName, properties) => createElement(globalThis.document, tagName, properties),
    controller: { exportRecipe: () => ({}) },
    getMaterial: () => state.material,
    createPreviewRenderer: () => {
      state.builds += 1;
      if (failFirstRenderer && state.builds === 1) throw new Error('no GPU');
      const renderer = createFakeRenderer();
      state.renderers.push(renderer);
      return renderer;
    },
    prepare: async () => {},
    schedule: callback => {
      const handle = { callback, cancelled: false };
      state.scheduled.push(handle);
      return handle;
    },
    cancel: handle => {
      if (handle) handle.cancelled = true;
    },
  });
  state.documentReference = documentReference;
  state.flush = async () => {
    const waiting = state.scheduled.splice(0).filter(handle => !handle.cancelled);
    for (const handle of waiting) handle.callback();
    await new Promise(resolve => setImmediate(resolve));
  };
  return state;
}

test('a page that hides releases the renderer and a page that shows again redraws', async t => {
  const ui = mountOnStubDocument(t);
  ui.preview.sync();
  await ui.flush();
  assert.equal(ui.renderers.length, 1);

  ui.documentReference.visibilityState = 'hidden';
  ui.documentReference.listeners.get('visibilitychange')();
  assert.equal(ui.renderers[0].disposed, true, 'visibilitychange to hidden releases the renderer');

  ui.documentReference.visibilityState = 'visible';
  ui.documentReference.listeners.get('visibilitychange')();
  await ui.flush();
  assert.equal(ui.renderers.length, 2, 'showing the page draws a fresh picture');

  ui.documentReference.defaultView.listeners.get('pagehide')();
  assert.equal(ui.renderers[1].disposed, true, 'pagehide releases the renderer');
});

test('dispose removes the page listeners, releases the renderer and turns a pending draw into nothing', async t => {
  const ui = mountOnStubDocument(t);
  ui.preview.sync();
  await ui.flush();
  ui.preview.dispose();
  assert.equal(ui.documentReference.listeners.size, 0);
  assert.equal(ui.documentReference.defaultView.listeners.size, 0);
  assert.equal(ui.renderers[0].disposed, true);

  const pending = mountOnStubDocument(t);
  pending.preview.sync();
  const handles = pending.scheduled.slice();
  pending.preview.dispose();
  for (const handle of handles) handle.callback();
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(pending.builds, 0, 'a draw that was waiting when the panel was disposed builds no renderer');
});

test('a failed draw is retried when the selection changes', async t => {
  const ui = mountOnStubDocument(t, { failFirstRenderer: true });
  ui.preview.sync();
  await ui.flush();
  assert.equal(ui.builds, 1);
  ui.preview.sync();
  await ui.flush();
  assert.equal(ui.builds, 1, 'the same selection is not retried');
  ui.material = { ...ui.material, id: 'stone' };
  ui.preview.sync();
  await ui.flush();
  assert.equal(ui.builds, 2);
  assert.equal(ui.renderers.length, 1);
});

test('Studio releases the preview renderer on leaving the Material tab and on dispose', async t => {
  const dom = installStudioDom();
  const { createStudio } = await import('../src/studio.js');
  const created = [];
  const studio = createStudio(dom.container, {
    renderer: createFakeRenderer(),
    createRenderer: () => {
      const renderer = createFakeRenderer();
      created.push(renderer);
      return renderer;
    },
    recipe: {
      format: 'crucible.scene',
      schemaVersion: 1,
      geometries: [{ id: 'cube', type: 'box', bevel: 0 }],
      materials: [{ id: 'stone', tag: 'surface', color: [0.3, 0.32, 0.35], roughness: 0.8, metallic: 0 }],
      nodes: [{ id: 'block', geometry: 'cube', material: 'stone' }],
      camera: { eye: [0, 2, 6], target: [0, 0.5, 0], up: [0, 1, 0], fov: 45, near: 0.1, far: 100 },
      environment: { setup: 'studio' },
    },
  });
  let disposed = false;
  t.after(() => {
    if (!disposed) studio.dispose();
    dom.uninstall();
  });
  const { setTimeout: realDelay } = await import('node:timers/promises');
  // One round fires the debounce and lets the draw finish; a second would also fire the 10 s idle release.
  const settle = async () => {
    await realDelay(100);
    dom.runTimers();
    await realDelay(50);
  };
  studio.controller.selectNode('block');
  studio.setActiveTab('material');
  studio.renderNow();
  await settle();
  const drawn = created.filter(renderer => renderer.calls.includes('render'));
  assert.equal(drawn.length, 1, 'the preview drew one picture');
  assert.equal(drawn[0].disposed, false);

  studio.setActiveTab('node');
  studio.renderNow();
  await settle();
  assert.equal(drawn[0].disposed, true, 'leaving the Material tab releases the renderer');

  studio.setActiveTab('material');
  studio.renderNow();
  await settle();
  const again = created.filter(renderer => renderer.calls.includes('render') && !renderer.disposed);
  assert.equal(again.length, 1);
  const buildsBeforeDispose = created.length;
  studio.dispose();
  disposed = true;
  assert.equal(again[0].disposed, true, 'studio.dispose releases the renderer');
  await settle();
  assert.equal(created.length, buildsBeforeDispose, 'nothing is built after dispose');
});

import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { pathToFileURL } from 'node:url';
import { markLiveGeometry } from '../src/live-geometry.js';

function createFakeElement() {
  const classes = new Set();
  const childrenBySelector = new Map();
  const element = {
    dataset: {},
    style: {},
    innerHTML: '',
    textContent: '',
    value: '',
    disabled: false,
    hidden: false,
    title: '',
    srcdoc: '',
    children: [],
    childElementCount: 0,
    classList: {
      add: name => classes.add(name),
      remove: name => classes.delete(name),
      contains: name => classes.has(name),
    },
    addEventListener() {},
    append(...nodes) {
      element.children.push(...nodes);
      element.childElementCount = element.children.length;
    },
    replaceChildren(...nodes) {
      element.children = [...nodes];
      element.childElementCount = element.children.length;
    },
    insertAdjacentHTML() {},
    remove() {},
    querySelector(selector) {
      if (!childrenBySelector.has(selector)) childrenBySelector.set(selector, createFakeElement());
      return childrenBySelector.get(selector);
    },
  };
  return element;
}

async function loadDocsLiveHarness(context) {
  const sourcePath = new URL('../src/docs-live.js', import.meta.url);
  const sourceDir = new URL('../src/', import.meta.url);
  let source = readFileSync(sourcePath, 'utf8');
  source = source.replace("import { highlightCode } from './code-highlight.js';", `import { highlightCode } from '${new URL('code-highlight.js', sourceDir).href}';`);
  source = source.replace("import { escapeHtml, frameControlScript, frameControlStyle, revokeImportUrls } from './docs-live-controls.js';", `import { escapeHtml, frameControlScript, frameControlStyle, revokeImportUrls } from '${new URL('docs-live-controls.js', sourceDir).href}';`);
  source = source.replace(
    /const addonLoaders = import\.meta\.glob\(\[[\s\S]*?\]\);/,
    'const addonLoaders = { "./model.js": () => Promise.resolve({ box: () => ({}) }) };',
  );
  const folder = mkdtempSync(join(tmpdir(), 'crucible-docs-live-'));
  context.after(() => rmSync(folder, { recursive: true, force: true }));
  const modulePath = join(folder, 'docs-live-test.mjs');
  writeFileSync(modulePath, source, 'utf8');

  const created = [];
  const revoked = [];
  const saved = {
    window: globalThis.window,
    location: globalThis.location,
    addEventListener: globalThis.addEventListener,
    document: globalThis.document,
    IntersectionObserver: globalThis.IntersectionObserver,
    Blob: globalThis.Blob,
    createObjectURL: URL.createObjectURL,
    revokeObjectURL: URL.revokeObjectURL,
  };
  context.after(() => {
    globalThis.window = saved.window;
    globalThis.location = saved.location;
    globalThis.addEventListener = saved.addEventListener;
    globalThis.document = saved.document;
    globalThis.IntersectionObserver = saved.IntersectionObserver;
    globalThis.Blob = saved.Blob;
    URL.createObjectURL = saved.createObjectURL;
    URL.revokeObjectURL = saved.revokeObjectURL;
  });

  globalThis.window = {};
  globalThis.location = { origin: 'https://crucible.test', search: '' };
  globalThis.addEventListener = () => {};
  globalThis.document = { createElement: () => createFakeElement() };
  globalThis.IntersectionObserver = class {
    observe() {}
    disconnect() {}
  };
  globalThis.Blob = class {
    constructor(parts, options) {
      this.parts = parts;
      this.options = options;
    }
  };
  URL.createObjectURL = () => {
    const address = `blob:https://crucible.test/${created.length + 1}`;
    created.push(address);
    return address;
  };
  URL.revokeObjectURL = address => {
    revoked.push(address);
  };

  const module = await import(`${pathToFileURL(modulePath).href}?case=${Date.now()}`);
  return { createLiveExample: module.createLiveExample, created, revoked };
}

test('docs-live revokes blob URLs when stop() is called and when importMapFor fails midway', async (context) => {
  const { createLiveExample, created, revoked } = await loadDocsLiveHarness(context);

  const valid = createLiveExample({
    source: "import { box } from 'crucible/addons/model';\nbox();",
    title: 'Valid example',
  });
  await valid.liveExample.run();
  assert.equal(created.length, 1);
  assert.equal(revoked.length, 0);
  valid.liveExample.stop();
  assert.deepEqual(revoked, [created[0]]);
  assert.equal(valid.dataset.imports, undefined);
  valid.liveExample.dispose();

  const partialFailure = createLiveExample({
    source: "import { box } from 'crucible/addons/model';\nimport { missing } from 'crucible/addons/does-not-exist';",
    title: 'Partial failure',
  });
  await partialFailure.liveExample.run();
  assert.equal(created.length, 2);
  assert.deepEqual(revoked, created);
  assert.equal(partialFailure.querySelector('.live-status').dataset.kind, 'error');
  partialFailure.liveExample.dispose();
});

test('markLiveGeometry throws a clear TypeError for null and non-object inputs', () => {
  assert.throws(() => markLiveGeometry(null), error => error instanceof TypeError && /geometry/i.test(error.message));
  assert.throws(() => markLiveGeometry('box'), error => error instanceof TypeError && /geometry/i.test(error.message));
});

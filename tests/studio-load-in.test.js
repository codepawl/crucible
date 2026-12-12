import assert from 'node:assert/strict';
import test from 'node:test';
import { revealStudio } from '../src/studio-boot.js';
import {
  prepareStudioLoadIn,
  STUDIO_LOAD_IN_ATTRIBUTE,
  STUDIO_LOAD_IN_DISTANCE_PIXELS,
  STUDIO_LOAD_IN_DURATION_MILLISECONDS,
  STUDIO_LOAD_IN_HOST_SLOT_ATTRIBUTE,
  STUDIO_LOAD_IN_SLOTS,
  STUDIO_LOAD_IN_STAGGER_MILLISECONDS,
  STUDIO_LOAD_IN_TOTAL_MILLISECONDS,
  studioLoadInCss,
} from '../src/studio-load-in.js';

const EXPECTED_ORDER = ['top-bar', 'left-panel', 'tools', 'viewport', 'properties'];

// A page with a head, a root element that records its attribute and a region whose style the sequence must never touch.
function createFakePage({ reducedMotionSystem = false, reducedMotionPreference = false } = {}) {
  const attributeHistory = [];
  const attributes = new Map();
  const appended = [];
  const region = { style: {}, hasAttribute: () => false };
  const documentReference = {
    defaultView: { matchMedia: query => ({ matches: reducedMotionSystem && query.includes('reduce') }) },
    querySelector: selector => (reducedMotionPreference && selector.includes('data-motion="reduced"') ? region : null),
    createElement: tagName => ({
      tagName,
      id: '',
      textContent: '',
      removed: false,
      remove() {
        this.removed = true;
      },
    }),
    head: { append: element => appended.push(element) },
    documentElement: {
      setAttribute(name, value) {
        attributes.set(name, value);
        attributeHistory.push(value);
      },
      removeAttribute(name) {
        attributes.delete(name);
        attributeHistory.push(null);
      },
      getAttribute: name => attributes.get(name) ?? null,
    },
  };
  return { documentReference, attributes, attributeHistory, appended, region };
}

function delaysBySlot() {
  const rules = [...studioLoadInCss().matchAll(/([^{}]*)\{\n  --studio-load-in-from:[^\n]*\n  animation: [^\n]* (\d+)ms both paused;\n\}/g)];
  return rules.map(([, selectors, delay]) => ({ name: /data-studio-load-in-slot="([^"]+)"/.exec(selectors)[1], delay: Number(delay) }));
}

test('the regions arrive in the order top bar, left panel, tools, viewport, properties', () => {
  assert.deepEqual(STUDIO_LOAD_IN_SLOTS.map(slot => slot.name), EXPECTED_ORDER);
  assert.deepEqual(delaysBySlot().map(entry => entry.name), EXPECTED_ORDER);
});

test('each region starts one stagger after the one before, and the whole sequence stays under 600 ms', () => {
  assert.ok(STUDIO_LOAD_IN_STAGGER_MILLISECONDS >= 60 && STUDIO_LOAD_IN_STAGGER_MILLISECONDS <= 90);
  assert.deepEqual(delaysBySlot().map(entry => entry.delay), EXPECTED_ORDER.map((_, index) => index * STUDIO_LOAD_IN_STAGGER_MILLISECONDS));
  assert.equal(STUDIO_LOAD_IN_TOTAL_MILLISECONDS, STUDIO_LOAD_IN_DURATION_MILLISECONDS + 4 * STUDIO_LOAD_IN_STAGGER_MILLISECONDS);
  assert.ok(STUDIO_LOAD_IN_TOTAL_MILLISECONDS <= 600);
});

test('the motion uses the Studio tokens, moves only opacity and translate by 4 to 8 px, and has no literal colour', () => {
  const css = studioLoadInCss();
  assert.match(css, /var\(--studio-motion-travel, 360ms\)/);
  assert.match(css, /var\(--studio-ease-out, cubic-bezier\(0\.2, 0, 0, 1\)\)/);
  assert.ok(STUDIO_LOAD_IN_DISTANCE_PIXELS >= 4 && STUDIO_LOAD_IN_DISTANCE_PIXELS <= 8);
  const keyframes = /@keyframes studio-load-in \{([^@]*?)\n\}/.exec(css)[1];
  assert.deepEqual([...keyframes.matchAll(/([a-z-]+):/g)].map(match => match[1]).filter(name => name !== 'from' && name !== 'to').sort(), ['opacity', 'opacity', 'translate', 'translate']);
  assert.doesNotMatch(css, /#[0-9a-f]{3,8}\b|(?:^|[\s{;])(?:width|height|margin|top|left|inset)\s*:|transition: all/m);
});

test('the sequence sits behind the reduced-motion media query, and a host joins a slot by attribute', () => {
  const css = studioLoadInCss();
  assert.ok(css.startsWith('@media (prefers-reduced-motion: no-preference) {'));
  for (const slot of STUDIO_LOAD_IN_SLOTS) {
    assert.ok(css.includes(`html[${STUDIO_LOAD_IN_ATTRIBUTE}] [${STUDIO_LOAD_IN_HOST_SLOT_ATTRIBUTE}="${slot.name}"]`), `${slot.name} has a host selector`);
  }
});

test('the left panel slot never matches a dock twice, and nothing moves a region in the document order', () => {
  const leftPanel = STUDIO_LOAD_IN_SLOTS.find(slot => slot.name === 'left-panel');
  assert.deepEqual(leftPanel.selectors, ['.crucible-studio > .crucible-studio-side-left', '.crucible-studio > .crucible-studio-side > .crucible-studio-outliner']);
  assert.doesNotMatch(studioLoadInCss(), /(?:^|[\s{;])(?:order|position|display|z-index|pointer-events)\s*:|tabindex/m);
});

test('the sequence hides under the loading state, plays once, and takes its attribute and stylesheet away at the end', async () => {
  const page = createFakePage();
  const timers = [];
  const handle = prepareStudioLoadIn(page.documentReference, { schedule: (callback, milliseconds) => timers.push({ callback, milliseconds }) });
  assert.equal(page.attributes.get(STUDIO_LOAD_IN_ATTRIBUTE), 'waiting');
  assert.equal(page.appended.length, 1);
  assert.equal(page.appended[0].textContent, studioLoadInCss());
  const finished = handle.play();
  assert.equal(page.attributes.get(STUDIO_LOAD_IN_ATTRIBUTE), 'playing');
  assert.equal(timers.length, 1);
  assert.equal(timers[0].milliseconds, STUDIO_LOAD_IN_TOTAL_MILLISECONDS);
  assert.equal(page.appended[0].removed, false, 'the stylesheet stays while the regions arrive');
  timers[0].callback();
  await finished;
  assert.equal(page.attributes.has(STUDIO_LOAD_IN_ATTRIBUTE), false);
  assert.equal(page.appended[0].removed, true);
  assert.deepEqual(page.attributeHistory, ['waiting', 'playing', null]);
  assert.deepEqual(page.region.style, {}, 'no inline style is written on any region');
});

test('it ends when the browser reports the arrivals finished, not only on the timer', async () => {
  const page = createFakePage();
  let finishArrival;
  page.documentReference.getAnimations = () => [{ animationName: 'studio-load-in', finished: new Promise(resolve => { finishArrival = resolve; }) }, { animationName: 'other', finished: new Promise(() => {}) }];
  const handle = prepareStudioLoadIn(page.documentReference, { schedule: () => {} });
  const finished = handle.play();
  finishArrival();
  await finished;
  assert.equal(page.attributes.has(STUDIO_LOAD_IN_ATTRIBUTE), false);
  assert.equal(page.appended[0].removed, true);
});

test('it runs once per page load', () => {
  const page = createFakePage();
  assert.ok(prepareStudioLoadIn(page.documentReference, { schedule: () => {} }));
  assert.equal(prepareStudioLoadIn(page.documentReference, { schedule: () => {} }), null);
  assert.equal(page.appended.length, 1);
});

test('with reduced motion, by the system or by the Studio preference, nothing is hidden and nothing is added', () => {
  for (const variant of [{ reducedMotionSystem: true }, { reducedMotionPreference: true }]) {
    const page = createFakePage(variant);
    assert.equal(prepareStudioLoadIn(page.documentReference), null);
    assert.equal(page.appended.length, 0);
    assert.deepEqual(page.attributeHistory, []);
  }
});

test('a cancelled sequence leaves nothing behind', () => {
  const page = createFakePage();
  prepareStudioLoadIn(page.documentReference).cancel();
  assert.equal(page.attributes.has(STUDIO_LOAD_IN_ATTRIBUTE), false);
  assert.equal(page.appended[0].removed, true);
});

test('revealStudio hides the regions before the loading state goes and starts them after it is gone', async () => {
  const page = createFakePage();
  const events = [];
  const record = page.documentReference.documentElement;
  const baseSet = record.setAttribute;
  record.setAttribute = (name, value) => {
    baseSet.call(record, name, value);
    events.push(`attribute ${value}`);
  };
  record.removeAttribute = name => {
    page.attributes.delete(name);
    events.push(name === 'data-theme' ? 'theme removed' : 'attribute removed');
  };
  const loadingElement = { dataset: {}, remove: () => events.push('loading removed'), querySelector: () => null };
  page.documentReference.getElementById = id => (id === 'studio-loading' ? loadingElement : null);
  const pendingFrames = [];
  const requestFrame = callback => pendingFrames.push(callback);
  const revealed = revealStudio({ studio: { ready: Promise.resolve(), setupDone: true }, setupParameter: 'off', documentReference: page.documentReference, requestFrame });
  await new Promise(resolve => setImmediate(resolve));
  pendingFrames.splice(0).forEach(callback => callback());
  await new Promise(resolve => setImmediate(resolve));
  pendingFrames.splice(0).forEach(callback => callback());
  await revealed;
  assert.deepEqual(events.slice(0, 4), ['attribute waiting', 'loading removed', 'theme removed', 'attribute playing']);
});
